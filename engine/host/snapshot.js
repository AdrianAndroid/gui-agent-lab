'use strict';
// 快照引擎：无障碍树优先，几何取自 DOM.getBoxModel（不经页面 JS）。
// 输出契约见 engine/PROTOCOL.md 的 Snapshot / AxNode。

const DEFAULT_MAX_NODES = 500;

const ACTIONABLE_ROLES = new Set([
  'button', 'link', 'textbox', 'textarea', 'searchbox', 'checkbox', 'radio',
  'combobox', 'listbox', 'option', 'menuitem', 'menuitemcheckbox', 'menuitemradio',
  'tab', 'switch', 'slider', 'spinbutton', 'popupbutton',
]);

const NOISE_ROLES = new Set([
  'none', 'generic', 'inlinetextbox', 'linebreak', 'statictext', 'paragraph',
  'genericcontainer', 'section', 'group', 'list', 'listitem', 'row', 'rootwebarea',
]);

function val(node, field) {
  const v = node[field];
  return v && typeof v === 'object' && 'value' in v ? v.value : v;
}

function stateOf(node) {
  const states = [];
  for (const prop of node.properties || []) {
    const name = prop.name;
    const value = prop.value && prop.value.value;
    if (name === 'disabled' && value === true) states.push('disabled');
    if (name === 'focused' && value === true) states.push('focused');
    if (name === 'checked' && (value === true || value === 'true')) states.push('checked');
    if (name === 'expanded' && value === true) states.push('expanded');
    if (name === 'required' && value === true) states.push('required');
  }
  return states;
}

function boxOf(model) {
  const q = model && (model.border || model.content);
  if (!q || q.length < 8) return null;
  const xs = [q[0], q[2], q[4], q[6]];
  const ys = [q[1], q[3], q[5], q[7]];
  const x1 = Math.min(...xs); const x2 = Math.max(...xs);
  const y1 = Math.min(...ys); const y2 = Math.max(...ys);
  return {
    x: Math.round(x1), y: Math.round(y1),
    w: Math.round(x2 - x1), h: Math.round(y2 - y1),
    cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2),
  };
}

function fingerprint(node) {
  const center = node.center ? `${node.center.x},${node.center.y}` : '?';
  return `${node.role}|${node.name}|${center}`;
}

function diff(prevNodes, nodes) {
  const prev = new Map();
  for (const n of prevNodes) prev.set(fingerprint(n), n);
  const next = new Map();
  for (const n of nodes) next.set(fingerprint(n), n);

  const added = [];
  for (const [key, n] of next) if (!prev.has(key)) added.push(n);

  const removed = [];
  for (const [key, n] of prev) if (!next.has(key)) removed.push(n.index);

  const changed = [];
  for (const [key, n] of next) {
    const before = prev.get(key);
    if (!before) continue;
    const fields = [];
    if (before.value !== n.value) fields.push('value');
    if (before.states.join() !== n.states.join()) fields.push('states');
    if (fields.length) changed.push({ index: n.index, fields });
  }
  return { added, removed, changed };
}

async function takeSnapshot(conn, opts = {}) {
  const maxNodes = opts.maxNodes || DEFAULT_MAX_NODES;
  const state = await conn.trySend('Accessibility.enable') === null ? null : true;
  const tree = await conn.send('Accessibility.getFullAXTree', {});
  if (state === null) {
    return { mode: 'dom', nodes: [], truncated: false, note: 'Accessibility domain unavailable' };
  }

  const raw = (tree && tree.nodes) || [];
  const candidates = [];
  for (const node of raw) {
    if (node.ignored) continue;
    const role = String(val(node, 'role') || '').toLowerCase();
    const name = String(val(node, 'name') || '').trim();
    if (!role) continue;
    const actionable = ACTIONABLE_ROLES.has(role);
    if (!actionable && (!name || NOISE_ROLES.has(role))) continue;
    candidates.push({ node, role, name, actionable });
  }

  const nodes = [];
  for (const c of candidates) {
    if (nodes.length >= maxNodes) break;
    let box = null;
    let hit = null;
    if (c.node.backendDOMNodeId) {
      const model = await conn.trySend('DOM.getBoxModel', { backendNodeId: c.node.backendDOMNodeId });
      box = boxOf(model && model.model);
      if (box && c.actionable) {
        // 遮挡检测（对齐参照实现用 computedStyle overlay 判定的目的）：
        // 取该点最顶层节点，若它不是目标本身，说明被别的层挡住。
        const top = await conn.trySend('DOM.getNodeForLocation', {
          x: box.cx, y: box.cy, includeUserAgentShadowDOM: false, ignorePointerEventsNone: true,
        });
        if (top && top.backendNodeId !== undefined) {
          hit = top.backendNodeId === c.node.backendDOMNodeId ? 'self' : 'other';
        }
      }
    }
    const states = stateOf(c.node);
    if (hit === 'other') states.push('occluded');
    const actionable = c.actionable && !states.includes('disabled') && !states.includes('occluded')
      && box !== null && box.w > 0 && box.h > 0;
    nodes.push({
      index: nodes.length + 1,
      role: c.role,
      name: c.name,
      value: val(c.node, 'value') !== undefined ? String(val(c.node, 'value')) : undefined,
      states,
      actionable,
      box: box ? { x: box.x, y: box.y, w: box.w, h: box.h } : undefined,
      center: box ? { x: box.cx, y: box.cy } : undefined,
      backendNodeId: c.node.backendDOMNodeId || undefined,
    });
  }

  return {
    mode: 'ax',
    nodes,
    truncated: candidates.length > nodes.length,
    examined: raw.length,
    kept: nodes.length,
  };
}

function render(snapshot, limit = 120) {
  const lines = [`# ${snapshot.target.title || ''} ${snapshot.target.url || ''}`.trim()];
  if (snapshot.mode !== 'ax') lines.push(`! mode=${snapshot.mode} (${snapshot.note || 'degraded'})`);
  const list = snapshot.diff ? snapshot.diff.added : snapshot.nodes;
  for (const n of list.slice(0, limit)) {
    const pos = n.center ? ` center=(${n.center.x},${n.center.y})` : '';
    const st = n.states && n.states.length ? ` [${n.states.join(',')}]` : '';
    const mark = n.actionable ? '*' : ' ';
    lines.push(`${mark}[${n.index}] ${n.role} "${n.name}"${st}${pos}`);
  }
  if (snapshot.diff) {
    if (snapshot.diff.removed.length) lines.push(`- removed ${snapshot.diff.removed.length} node(s)`);
    if (snapshot.diff.changed.length) lines.push(`~ changed ${snapshot.diff.changed.length} node(s)`);
  }
  if (snapshot.truncated) lines.push('… truncated (raise maxNodes to see more)');
  return lines.join('\n');
}

module.exports = { takeSnapshot, diff, render, fingerprint, ACTIONABLE_ROLES };
