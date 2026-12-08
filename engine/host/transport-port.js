'use strict';
// TransportPort：直连 --remote-debugging-port 的 Chromium。
// 无扩展依赖，任何 Chromium 都能用；与扩展通道共用同一 Engine 内核。

const { CdpConnection, discover } = require('./cdp');
const { EngineError } = require('./errors');

const CDP_DOMAINS = new Set([
  'Page', 'DOM', 'DOMSnapshot', 'Runtime', 'Input', 'Accessibility', 'Network',
  'Log', 'Target', 'Emulation', 'Performance', 'Tracing',
]);

class PortTransport {
  constructor({ host = '127.0.0.1', port = 9222, tabId = null }) {
    this.channel = 'port';
    this.httpBase = `http://${host}:${port}`;
    this.preferredTabId = tabId;
    this.conns = new Map();
    this.tabs = [];
    this.cdpAllowlist = (method) => CDP_DOMAINS.has(String(method).split('.')[0]);
  }

  async listTabs() {
    const list = await discover(this.httpBase);
    this.tabs = list.map((t) => ({
      id: t.id,
      title: t.title,
      url: t.url,
      active: this.preferredTabId ? t.id === this.preferredTabId : false,
      wsUrl: t.webSocketDebuggerUrl,
    }));
    return this.tabs.map(({ wsUrl, ...rest }) => rest);
  }

  async pickTab(tabId) {
    if (!this.tabs.length) await this.listTabs();
    if (tabId) {
      const hit = this.tabs.find((t) => t.id === tabId);
      if (!hit) throw new EngineError('NO_TARGET', `No tab with id ${tabId}`);
      return hit;
    }
    if (this.preferredTabId) {
      const hit = this.tabs.find((t) => t.id === this.preferredTabId);
      if (hit) return hit;
    }
    const page = this.tabs.find((t) => /^https?:|^file:/.test(t.url)) || this.tabs[0];
    if (!page) throw new EngineError('NO_TARGET', 'No debuggable page target found');
    return page;
  }

  async tabInfo(tabId) {
    const tab = await this.pickTab(tabId);
    const conn = await this.connection(tabId);
    const probe = await conn.trySend('Runtime.evaluate', {
      expression: '({t: document.title, u: location.href})', returnByValue: true,
    });
    const value = (probe && probe.result && probe.result.value) || {};
    return { id: tab.id, title: value.t || tab.title, url: value.u || tab.url };
  }

  async connection(tabId) {
    const tab = await this.pickTab(tabId);
    const existing = this.conns.get(tab.id);
    if (existing && !existing.closed) return existing;
    const conn = await CdpConnection.connect(tab.wsUrl);
    await conn.trySend('Page.enable');
    await conn.trySend('DOM.enable');
    this.conns.set(tab.id, conn);
    return conn;
  }

  close() {
    for (const conn of this.conns.values()) conn.close();
    this.conns.clear();
  }
}

module.exports = { PortTransport };
