'use strict';
// 动作引擎：语义优先（元素索引），坐标只是兜底。
// 每个动作都返回 ActionResult，带「是否生效」的证据，不返回 void。

const { EngineError } = require('./errors');
const { sleep } = require('./cdp');

const MOD_BITS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, super: 4, shift: 8 };
const SPECIAL_KEYS = {
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  up: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  home: { key: 'Home', code: 'Home', keyCode: 36 },
  end: { key: 'End', code: 'End', keyCode: 35 },
};

function keyOf(token) {
  const lower = token.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  if (/^[a-z]$/.test(lower)) {
    const upper = lower.toUpperCase();
    return { key: lower, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: lower };
  }
  if (/^[0-9]$/.test(lower)) return { key: lower, code: `Digit${lower}`, keyCode: lower.charCodeAt(0), text: lower };
  if (/^f([1-9]|1[0-2])$/.test(lower)) {
    const n = Number(lower.slice(1));
    return { key: lower.toUpperCase(), code: lower.toUpperCase(), keyCode: 111 + n };
  }
  return { key: token, code: undefined, keyCode: 0 };
}

function parseKeys(combo) {
  const parts = String(combo).split('+').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) throw new EngineError('INTERNAL', 'Empty key combination');
  const main = parts[parts.length - 1];
  const modifiers = parts.slice(0, -1).reduce((acc, m) => acc | (MOD_BITS[m.toLowerCase()] || 0), 0);
  return { modifiers, main: keyOf(main) };
}

function findNode(snapshot, index) {
  if (snapshot === null) throw new EngineError('STALE_INDEX', 'No snapshot taken yet');
  const node = snapshot.nodes.find((n) => n.index === index);
  if (!node) {
    throw new EngineError('STALE_INDEX', `element_index ${index} is not in the current snapshot (1..${snapshot.nodes.length})`);
  }
  if (!node.backendNodeId) throw new EngineError('NOT_ACTIONABLE', `element_index ${index} has no DOM node`);
  if (node.actionable === false) {
    const why = (node.states || []).filter((x) => x === 'disabled' || x === 'occluded').join(',') || 'not actionable';
    throw new EngineError('NOT_ACTIONABLE', `element_index ${index} is ${why}`);
  }
  return node;
}

async function probe(conn) {
  const res = await conn.trySend('Runtime.evaluate', {
    expression: 'JSON.stringify({u: location.href, r: document.readyState, n: document.querySelectorAll("*").length})',
    returnByValue: true,
  });
  return (res && res.result && res.result.value) || null;
}

async function prepare(conn, node) {
  await conn.trySend('DOM.enable');
  await conn.trySend('DOM.scrollIntoViewIfNeeded', { backendNodeId: node.backendNodeId });
  const model = await conn.trySend('DOM.getBoxModel', { backendNodeId: node.backendNodeId });
  return model && model.model ? model.model : null;
}

function centerOf(model) {
  const q = model.border || model.content;
  return {
    x: (q[0] + q[2] + q[4] + q[6]) / 4,
    y: (q[1] + q[3] + q[5] + q[7]) / 4,
  };
}

async function click(conn, node, opts = {}) {
  const model = await prepare(conn, node);
  if (!model) throw new EngineError('NOT_ACTIONABLE', 'No box model for element (off-screen or detached)');
  const { x, y } = centerOf(model);
  const button = opts.button || 'left';
  const buttons = button === 'right' ? 2 : button === 'middle' ? 4 : 1;
  const clicks = Math.max(1, opts.clicks || 1);

  await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  await conn.send('Input.dispatchMouseEvent', {
    type: 'mousePressed', x, y, button, buttons, clickCount: clicks,
  });
  if (opts.holdMs) await sleep(opts.holdMs);
  await conn.send('Input.dispatchMouseEvent', {
    type: 'mouseReleased', x, y, button, buttons: 0, clickCount: clicks,
  });
  return { x, y, button, clicks };
}

async function runtimeClick(conn, node) {
  const resolved = await conn.trySend('DOM.resolveNode', { backendNodeId: node.backendNodeId });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  if (!objectId) return false;
  await conn.trySend('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: 'function(){ this.click(); return true; }',
    returnByValue: true,
  });
  return true;
}

async function focus(conn, node) {
  if (!node) return false;
  const res = await conn.trySend('DOM.focus', { backendNodeId: node.backendNodeId });
  return res !== null;
}

async function insertText(conn, text) {
  await conn.send('Input.insertText', { text });
}

async function typeText(conn, node, text, opts = {}) {
  if (node) await focus(conn, node);
  if (!opts.perCharMs) {
    await insertText(conn, text);
    return { mode: 'insertText', length: text.length };
  }
  for (const ch of text) {
    await insertText(conn, ch);
    await sleep(opts.perCharMs);
  }
  return { mode: 'insertText-per-char', length: text.length, perCharMs: opts.perCharMs };
}

async function setValue(conn, node, value) {
  const resolved = await conn.trySend('DOM.resolveNode', { backendNodeId: node.backendNodeId });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  if (!objectId) throw new EngineError('NOT_ACTIONABLE', 'Cannot resolve element to an object');
  await conn.send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: `function (v) {
      if (this.focus) this.focus();
      if ('value' in this) { this.value = v; } else { this.textContent = v; }
      this.dispatchEvent(new Event('input', { bubbles: true }));
      this.dispatchEvent(new Event('change', { bubbles: true }));
      return this.value !== undefined ? this.value : true;
    }`,
    arguments: [{ value }],
    returnByValue: true,
  });
  return { value };
}

async function pressKey(conn, node, keys, opts = {}) {
  if (node) await focus(conn, node);
  const { modifiers, main } = parseKeys(keys);
  const base = {
    modifiers,
    key: main.key,
    code: main.code,
    windowsVirtualKeyCode: main.keyCode,
    nativeVirtualKeyCode: main.keyCode,
  };
  await conn.send('Input.dispatchKeyEvent', {
    type: main.text ? 'keyDown' : 'rawKeyDown', ...base, text: main.text,
  });
  if (opts.holdMs) await sleep(opts.holdMs);
  await conn.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
  return { keys, modifiers, key: main.key };
}

async function scroll(conn, opts = {}) {
  const amount = opts.amount || 1;
  const delta = 400 * amount;
  let x = 400; let y = 300;
  if (opts.point) { x = opts.point.x; y = opts.point.y; }
  if (opts.node && opts.node.center) { x = opts.node.center.x; y = opts.node.center.y; }
  const down = (opts.direction || 'down') === 'down';
  await conn.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x, y, deltaX: 0, deltaY: down ? delta : -delta,
  });
  return { direction: opts.direction || 'down', delta };
}

async function navigate(conn, url, opts = {}) {
  await conn.send('Page.enable');
  await conn.send('Page.navigate', { url });
  return { url, waitUntil: opts.waitUntil || 'stable' };
}

async function screenshot(conn, opts = {}) {
  const params = { format: opts.format || 'png' };
  if (opts.clip) params.clip = { ...opts.clip, scale: opts.scale || 1 };
  const res = await conn.send('Page.captureScreenshot', params);
  return { format: params.format, base64: res.data, bytes: Math.round((res.data.length * 3) / 4) };
}

async function evaluate(conn, expression, opts = {}) {
  const res = await conn.send('Runtime.evaluate', {
    expression,
    returnByValue: opts.returnByValue !== false,
    awaitPromise: opts.awaitPromise !== false,
    userGesture: true,
  });
  if (res.exceptionDetails) {
    throw new EngineError('INTERNAL', `eval threw: ${res.exceptionDetails.text || 'exception'}`,
      { detail: res.exceptionDetails });
  }
  return res.result ? (opts.returnByValue === false ? res.result : res.result.value) : null;
}

module.exports = {
  click, runtimeClick, typeText, setValue, pressKey, scroll, navigate, screenshot, evaluate,
  focus, findNode, probe, insertText, centerOf, parseKeys,
};
