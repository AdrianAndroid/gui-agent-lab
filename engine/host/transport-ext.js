'use strict';
// TransportExt：通过「原生宿主 ⇄ native messaging ⇄ 扩展」操作**用户现有的 Chrome**。
// 关键点：扩展持 debugger 权限，用 chrome.debugger.sendCommand 走 CDP —— 不需要 9222，也不用重启浏览器。

const { EngineError } = require('./errors');
const { FramedReader, write } = require('./native-messaging');

const CDP_DOMAINS = new Set([
  'Page', 'DOM', 'DOMSnapshot', 'Runtime', 'Input', 'Accessibility', 'Network',
  'Log', 'Target', 'Emulation', 'Performance',
]);

class ExtCdpConnection {
  constructor(transport, tabId) {
    this.transport = transport;
    this.tabId = tabId;
    this.closed = false;
    this.listeners = new Map();
  }

  send(method, params = {}, { timeoutMs = 20000 } = {}) {
    return this.transport.call(this.tabId, method, params, timeoutMs);
  }

  async trySend(method, params) {
    try {
      return await this.send(method, params);
    } catch {
      return null;
    }
  }

  on(method, fn) {
    const list = this.listeners.get(method) || [];
    list.push(fn);
    this.listeners.set(method, list);
    return () => {
      this.listeners.set(method, (this.listeners.get(method) || []).filter((f) => f !== fn));
    };
  }

  dispatch(method, params) {
    for (const fn of this.listeners.get(method) || []) {
      try { fn(params); } catch { /* 观察者不该影响主流程 */ }
    }
  }

  close() {
    this.closed = true;
  }
}

class ExtensionTransport {
  constructor({ extensionId, clientId = 'engine' } = {}) {
    this.channel = 'extension';
    this.extensionId = extensionId || 'unknown';
    this.clientId = clientId;
    this.pending = new Map();
    this.nextReq = 1;
    this.tabs = [];
    this.conns = new Map();
    this.ready = false;
    this.cdpAllowlist = (method) => CDP_DOMAINS.has(String(method).split('.')[0]);
    this.waiters = [];
  }

  attachStreams({ input = process.stdin, output = process.stdout } = {}) {
    this.output = output;
    this.reader = new FramedReader(input, (msg) => this.onMessage(msg));
  }

  onMessage(msg) {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      this.ready = true;
      const w = this.waiters.splice(0);
      for (const fn of w) fn();
      return;
    }
    if (msg.type === 'tabs') {
      this.tabs = msg.tabs || [];
      const entry = this.pending.get(msg.reqId);
      if (entry) {
        this.pending.delete(msg.reqId);
        entry.resolve(this.tabs);
      }
      return;
    }
    if (msg.type === 'cdpResult') {
      const entry = this.pending.get(msg.reqId);
      if (!entry) return;
      this.pending.delete(msg.reqId);
      if (msg.error) entry.reject(new EngineError('CDP_ERROR', msg.error.message || 'extension error', { detail: msg.error }));
      else entry.resolve(msg.result);
      return;
    }
    if (msg.type === 'cdpEvent') {
      const conn = this.conns.get(msg.tabId);
      if (conn) conn.dispatch(msg.method, msg.params);
    }
  }

  send(msg) {
    write(msg);
  }

  async waitReady(timeoutMs = 15000) {
    if (this.ready) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new EngineError('NOT_CONNECTED',
        'Extension did not say ready', { hint: 'Load engine/extension at chrome://extensions and reload the tab.' })), timeoutMs);
      this.waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }

  async listTabs() {
    await this.waitReady();
    const reqId = this.nextReq++;
    const reply = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new EngineError('TIMEOUT', 'listTabs timed out'));
      }, 10000);
      this.pending.set(reqId, {
        resolve: () => { clearTimeout(timer); resolve(); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
    });
    this.send({ type: 'cmd', reqId, action: 'listTabs' });
    await reply;
    return this.tabs.map(({ wsUrl, ...rest }) => rest);
  }

  async pickTab(tabId) {
    if (!this.tabs.length) await this.listTabs();
    const hit = tabId ? this.tabs.find((t) => t.id === tabId) : this.tabs.find((t) => t.active) || this.tabs[0];
    if (!hit) throw new EngineError('NO_TARGET', 'No tab exposed by the extension');
    return hit;
  }

  async tabInfo(tabId) {
    const tab = await this.pickTab(tabId);
    return { id: tab.id, title: tab.title, url: tab.url };
  }

  async connection(tabId) {
    const tab = await this.pickTab(tabId);
    const existing = this.conns.get(tab.id);
    if (existing && !existing.closed) return existing;
    const conn = new ExtCdpConnection(this, tab.id);
    await conn.trySend('Page.enable');
    await conn.trySend('DOM.enable');
    this.conns.set(tab.id, conn);
    return conn;
  }

  call(tabId, method, params, timeoutMs = 20000) {
    if (!this.cdpAllowlist(method)) {
      return Promise.reject(new EngineError('UNAUTHORIZED', `CDP method ${method} is not allowlisted`));
    }
    const reqId = this.nextReq++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new EngineError('TIMEOUT', `extension did not answer ${method}`));
      }, timeoutMs);
      this.pending.set(reqId, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.send({ type: 'cdp', reqId, tabId, method, params });
    });
  }

  close() {
    for (const conn of this.conns.values()) conn.close();
    this.conns.clear();
  }
}

module.exports = { ExtensionTransport };
