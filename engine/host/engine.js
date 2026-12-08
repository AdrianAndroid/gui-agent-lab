'use strict';
// 引擎内核：把 transport 之上的 CDP 能力，收敛成 PROTOCOL.md 里的方法。
// 一个 Engine 实例 = 一个通道 + 若干 target。

const { EngineError } = require('./errors');
const { takeSnapshot, diff, render } = require('./snapshot');
const A = require('./actions');
const W = require('./wait');

class Engine {
  constructor({ transport, audit, version }) {
    this.transport = transport;
    this.audit = audit;
    this.version = version || '0.0.0';
    this.snapshots = new Map(); // tabId -> 上一次快照（用于 diff）
    this.lastSnapshot = null;
  }

  async status() {
    const tabs = await this.transport.listTabs();
    return {
      version: this.version,
      channel: this.transport.channel,
      targets: tabs,
      tabs: tabs.length,
    };
  }

  async tabsList() {
    return this.transport.listTabs();
  }

  async tabGet(tabId) {
    const conn = await this.transport.connection(tabId);
    const tab = await this.transport.tabInfo(tabId);
    return { tab, conn };
  }

  async withTab(tabId, fn) {
    const conn = await this.transport.connection(tabId);
    const started = Date.now();
    const before = await A.probe(conn);
    const result = await fn(conn);
    const waited = await W.awaitStable(conn, { timeoutMs: 4000, quietMs: 250 });
    const after = await A.probe(conn);
    const effect = W.describeEffect(before, after);
    const out = {
      ok: result.ok !== false,
      effect: result.effect || effect,
      observed: { urlChanged: effect === 'navigation', nodesChanged: effect === 'dom-change' },
      elapsedMs: Date.now() - started,
      waitedMs: waited.waitedMs,
      stable: waited.stable,
    };
    if (result.fallback) out.fallback = result.fallback;
    if (result.detail) out.detail = result.detail;
    return out;
  }

  async snapshot(tabId, opts = {}) {
    const conn = await this.transport.connection(tabId);
    const tab = await this.transport.tabInfo(tabId);
    const previous = this.snapshots.get(tabId);
    const taken = await takeSnapshot(conn, opts);
    const snapshot = {
      target: { id: tabId, title: tab.title, url: tab.url },
      takenAtMs: Date.now(),
      channel: this.transport.channel,
      mode: taken.mode,
      nodes: taken.nodes,
      truncated: taken.truncated,
      examined: taken.examined,
      kept: taken.kept,
    };

    if (previous && taken.mode === 'ax' && !opts.disableDiffing) {
      snapshot.diff = diff(previous.nodes, taken.nodes);
      delete snapshot.nodes;
    }
    this.snapshots.set(tabId, { nodes: taken.nodes });
    this.lastSnapshot = { tabId, snapshot: { ...snapshot, nodes: taken.nodes } };
    if (opts.text !== false) {
      snapshot.text = render({ ...snapshot, nodes: taken.nodes, diff: snapshot.diff });
    }
    return snapshot;
  }

  async action(tabId, kind, params = {}) {
    const node = params.index === undefined || params.index === null
      ? null
      : A.findNode(this.lastSnapshot ? this.lastSnapshot.snapshot : null, params.index);

    const out = await this.withTab(tabId, async (conn) => {
      switch (kind) {
        case 'click': {
          try {
            const info = await A.click(conn, node, params.opts || {});
            return { detail: { at: { x: Math.round(info.x), y: Math.round(info.y) }, button: info.button } };
          } catch (err) {
            if (err instanceof EngineError && err.code === 'NOT_ACTIONABLE') {
              const ok = await A.runtimeClick(conn, node);
              if (ok) return { fallback: 'runtime-click' };
            }
            throw err;
          }
        }
        case 'type': {
          const info = await A.typeText(conn, node, params.text ?? '', params.opts || {});
          return { effect: 'value-change', detail: info };
        }
        case 'setValue': {
          const info = await A.setValue(conn, node, params.value ?? '');
          return { effect: 'value-change', detail: info };
        }
        case 'pressKey': {
          const info = await A.pressKey(conn, node, params.keys, params.opts || {});
          return { effect: 'unknown', detail: info };
        }
        case 'scroll': {
          const info = await A.scroll(conn, { ...(params.opts || {}), direction: params.direction, amount: params.amount, node });
          return { effect: 'none', detail: info };
        }
        case 'navigate': {
          await A.navigate(conn, params.url, params.opts || {});
          return { effect: 'navigation', detail: { url: params.url } };
        }
        default:
          throw new EngineError('INTERNAL', `Unknown action ${kind}`);
      }
    });
    this.audit.record({ method: `tab.ax.${kind}`, target: tabId, ok: out.ok, code: 'OK', elapsedMs: out.elapsedMs });
    return out;
  }

  async screenshot(tabId, opts = {}) {
    const conn = await this.transport.connection(tabId);
    const shot = await A.screenshot(conn, opts);
    return { tabId, ...shot };
  }

  async evaluate(tabId, expression, opts = {}) {
    const conn = await this.transport.connection(tabId);
    return A.evaluate(conn, expression, opts);
  }

  async cdpSend(tabId, method, params = {}) {
    const conn = await this.transport.connection(tabId);
    const allow = this.transport.cdpAllowlist;
    if (!allow || !allow(method)) {
      throw new EngineError('UNAUTHORIZED', `CDP method ${method} is not allowlisted`,
        { hint: 'Only observation/input domains are exposed by default; see PROTOCOL.md.' });
    }
    return conn.send(method, params, { timeoutMs: 30000 });
  }
}

module.exports = { Engine };
