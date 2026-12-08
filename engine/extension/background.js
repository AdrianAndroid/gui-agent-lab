'use strict';
/**
 * Chrome Control Engine — MV3 service worker.
 *
 * 职责（对齐参照实现的机制，实现是我们自己的）：
 *  1. 用 chrome.runtime.connectNative 连本机宿主（native messaging, stdio）；
 *  2. 用 chrome.debugger 权限走 CDP，因此**不需要 --remote-debugging-port**，可直接操作现有标签页；
 *  3. 把 CDP 事件转发给宿主；
 *  4. 注入可见光标叠加层（data-cc-overlay，pointer-events:none，导航后重注入）。
 *
 * 消息契约（4 字节长度前缀 + JSON）：
 *   宿主 → 扩展： {type:'cmd', reqId, action:'listTabs'}
 *                {type:'cdp', reqId, tabId, method, params}
 *                {type:'detach', tabId}
 *   扩展 → 宿主： {type:'ready'}
 *                {type:'tabs', tabs:[{id,title,url,active}]}
 *                {type:'cdpResult', reqId, result|error}
 *                {type:'cdpEvent', tabId, method, params}
 */

const HOST_NAME = 'com.chromecontrol.host';
const PROTOCOL_VERSION = '1.3';
const attached = new Set();

let port = null;
let reconnectTimer = null;

function log(...args) {
  console.log('[chrome-control]', ...args);
}

function connectHost() {
  if (port) return port;
  try {
    port = chrome.runtime.connectNative(HOST_NAME);
  } catch (err) {
    log('connectNative failed', err && err.message);
    return null;
  }
  port.onMessage.addListener(handleHostMessage);
  port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError;
    log('host disconnected', err && err.message);
    port = null;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectHost, 2000);
  });
  send({ type: 'ready', version: chrome.runtime.getManifest().version });
  return port;
}

function send(msg) {
  if (!port) return;
  try {
    port.postMessage(msg);
  } catch (err) {
    log('postMessage failed', err && err.message);
  }
}

async function listTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.map((t) => ({
    id: String(t.id),
    title: t.title || '',
    url: t.url || '',
    active: Boolean(t.active),
  }));
}

async function ensureAttached(tabId) {
  const numeric = Number(tabId);
  if (attached.has(numeric)) return;
  try {
    await chrome.debugger.attach({ tabId: numeric }, PROTOCOL_VERSION);
  } catch (err) {
    const message = String(err && err.message || err);
    if (!/already attached/i.test(message)) throw err;
  }
  attached.add(numeric);
}

async function sendCommand(tabId, method, params) {
  await ensureAttached(tabId);
  const result = await chrome.debugger.sendCommand({ tabId: Number(tabId) }, method, params || {});
  return result;
}

const OVERLAY_SCRIPT = `(() => {
  if (window.__ccOverlay) return 'already';
  const style = document.createElement('style');
  style.setAttribute('data-cc-overlay', 'style');
  style.textContent = [
    '@keyframes cc-ripple { 0% { transform: translate(-50%,-50%) scale(.3); opacity:.9 } 100% { transform: translate(-50%,-50%) scale(2); opacity:0 } }',
    '#__cc_cursor { position: fixed; left:0; top:0; width:22px; height:22px; pointer-events:none; z-index:2147483647;',
    '  transition: transform 90ms ease-out; will-change: transform; opacity:0 }',
    '#__cc_cursor svg { overflow: visible }',
    '.cc-ripple { position: fixed; width:28px; height:28px; border-radius:50%; border:2px solid #f5a55c;',
    '  pointer-events:none; z-index:2147483646; animation: cc-ripple .45s ease-out forwards }'
  ].join('\\n');
  document.documentElement.appendChild(style);
  const cursor = document.createElement('div');
  cursor.id = '__cc_cursor';
  cursor.setAttribute('data-cc-overlay', 'cursor');
  cursor.setAttribute('aria-hidden', 'true');
  cursor.innerHTML = '<svg width="22" height="22" viewBox="0 0 22 24"><path d="M 0 0 L 16 6 L 8 9.5 L 5 19 Z" fill="#f5a55c" stroke="rgba(0,0,0,.45)" stroke-width=".8" stroke-linejoin="round"/></svg>';
  document.documentElement.appendChild(cursor);
  window.__ccOverlay = {
    move(x, y) {
      cursor.style.opacity = '1';
      cursor.style.transform = 'translate(' + (x - 4) + 'px,' + (y - 3) + 'px)';
    },
    ripple(x, y) {
      const el = document.createElement('div');
      el.className = 'cc-ripple';
      el.setAttribute('data-cc-overlay', 'ripple');
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      document.documentElement.appendChild(el);
      setTimeout(() => el.remove(), 520);
    },
    hide() { cursor.style.opacity = '0'; }
  };
  return 'installed';
})()`;

async function installOverlay(tabId) {
  try {
    await sendCommand(tabId, 'Page.addScriptToEvaluateOnNewDocument', { source: OVERLAY_SCRIPT });
    await sendCommand(tabId, 'Runtime.evaluate', { expression: OVERLAY_SCRIPT, returnByValue: true });
  } catch (err) {
    log('overlay install skipped', err && err.message);
  }
}

async function paintCursor(tabId, method, params) {
  if (method !== 'Input.dispatchMouseEvent') return;
  if (!params || typeof params.x !== 'number') return;
  const expr = params.type === 'mousePressed'
    ? `window.__ccOverlay && (window.__ccOverlay.move(${params.x}, ${params.y}), window.__ccOverlay.ripple(${params.x}, ${params.y}))`
    : `window.__ccOverlay && window.__ccOverlay.move(${params.x}, ${params.y})`;
  try {
    await sendCommand(tabId, 'Runtime.evaluate', { expression: expr, returnByValue: true });
  } catch {
    // 叠加层失败不该影响动作本身
  }
}

async function handleCdp(msg) {
  const { reqId, tabId, method, params } = msg;
  try {
    if (method === 'Page.enable') await installOverlay(tabId);
    const result = await sendCommand(tabId, method, params);
    await paintCursor(tabId, method, params);
    send({ type: 'cdpResult', reqId, result: result === undefined ? null : result });
  } catch (err) {
    send({
      type: 'cdpResult',
      reqId,
      error: { message: String(err && err.message || err) },
    });
  }
}

async function handleHostMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'cmd' && msg.action === 'listTabs') {
    try {
      send({ type: 'tabs', reqId: msg.reqId, tabs: await listTabs() });
    } catch (err) {
      send({ type: 'cdpResult', reqId: msg.reqId, error: { message: String(err && err.message || err) } });
    }
    return;
  }
  if (msg.type === 'cdp') {
    await handleCdp(msg);
    return;
  }
  if (msg.type === 'detach') {
    const numeric = Number(msg.tabId);
    attached.delete(numeric);
    try { await chrome.debugger.detach({ tabId: numeric }); } catch { /* 已分离 */ }
  }
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (!source || source.tabId === undefined) return;
  send({ type: 'cdpEvent', tabId: String(source.tabId), method, params });
});

chrome.debugger.onDetach.addListener((source) => {
  if (source && source.tabId !== undefined) attached.delete(Number(source.tabId));
});

chrome.tabs.onRemoved.addListener((tabId) => attached.delete(tabId));

chrome.runtime.onStartup.addListener(connectHost);
chrome.runtime.onInstalled.addListener(connectHost);
connectHost();
