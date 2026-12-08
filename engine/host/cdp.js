'use strict';
// 极简 JSON-RPC over CDP-WebSocket 客户端 + /json 目标发现。
// 依赖：Node 内置 fetch 与 WebSocket（Node >= 22）。无第三方包。

const { EngineError, cdpError } = require('./errors');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function discover(httpBase, { retries = 10, retryMs = 250 } = {}) {
  let lastError;
  for (let i = 0; i < retries; i += 1) {
    try {
      const res = await fetch(`${httpBase}/json/list`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      return list.filter((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch (err) {
      lastError = err;
      await sleep(retryMs);
    }
  }
  throw new EngineError('NOT_CONNECTED',
    `Could not reach CDP at ${httpBase} (${lastError && lastError.message})`);
}

class CdpConnection {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
  }

  static async connect(wsUrl, { timeoutMs = 8000 } = {}) {
    const conn = new CdpConnection(wsUrl);
    await conn._open(timeoutMs);
    return conn;
  }

  _open(timeoutMs) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      const timer = setTimeout(() => reject(new EngineError('TIMEOUT', 'WebSocket open timed out')), timeoutMs);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', (ev) => {
        clearTimeout(timer);
        reject(new EngineError('NOT_CONNECTED', `WebSocket error: ${ev && ev.message || 'unknown'}`));
      });
      ws.addEventListener('close', () => {
        this.closed = true;
        for (const [, p] of this.pending) p.reject(new EngineError('NOT_CONNECTED', 'Connection closed'));
        this.pending.clear();
      });
      ws.addEventListener('message', (ev) => this._onMessage(ev.data));
    });
  }

  _onMessage(raw) {
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString());
    } catch {
      return;
    }
    if (msg.id && this.pending.has(msg.id)) {
      const { resolve, reject } = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (msg.error) reject(cdpError('response', msg.error));
      else resolve(msg.result);
      return;
    }
    if (msg.method) {
      const handlers = this.listeners.get(msg.method) || [];
      for (const fn of handlers) {
        try { fn(msg.params); } catch { /* 观察者不该影响主流程 */ }
      }
    }
  }

  on(method, fn) {
    const list = this.listeners.get(method) || [];
    list.push(fn);
    this.listeners.set(method, list);
    return () => {
      const now = (this.listeners.get(method) || []).filter((f) => f !== fn);
      this.listeners.set(method, now);
    };
  }

  send(method, params = {}, { timeoutMs = 20000 } = {}) {
    if (this.closed) return Promise.reject(new EngineError('NOT_CONNECTED', 'Connection closed'));
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new EngineError('TIMEOUT', `CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      try {
        this.ws.send(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new EngineError('NOT_CONNECTED', `send failed: ${err.message}`));
      }
    });
  }

  async trySend(method, params) {
    try {
      return await this.send(method, params);
    } catch {
      return null;
    }
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

module.exports = { CdpConnection, discover, sleep };
