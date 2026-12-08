'use strict';
/**
 * Node SDK：与 Python SDK 同构（同名方法 camelCase）。
 *   const { Engine } = require('./engine/sdk-node');
 *   const eng = new Engine();
 *   const tab = await eng.tab();
 *   const snap = await tab.axWrite();
 *   await tab.axClick(42);
 */
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = process.env.CHROME_CONTROL_HOME || path.join(os.homedir(), '.chrome-control');
const SOCKET = process.env.CHROME_CONTROL_SOCKET || path.join(HOME, 'run', 'engine.sock');
const TOKEN_FILE = path.join(HOME, 'token');

class ChromeControlError extends Error {
  constructor(payload) {
    super(`${(payload && payload.code) || 'INTERNAL'}: ${(payload && payload.message) || ''}`);
    this.payload = payload || {};
    this.code = this.payload.code || 'INTERNAL';
    this.hint = this.payload.hint;
  }
}

class Engine {
  constructor({ socketFile = SOCKET, token = null, clientId = null, timeoutMs = 30000 } = {}) {
    this.socketFile = socketFile;
    this.token = token || fs.readFileSync(TOKEN_FILE, 'utf8').trim();
    this.clientId = clientId || `node-${crypto.randomBytes(4).toString('hex')}`;
    this.timeoutMs = timeoutMs;
    this.buffer = '';
    this.nextId = 1;
    this.inflight = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.sock = net.createConnection(this.socketFile);
      this.sock.setEncoding('utf8');
      this.sock.once('error', (err) => reject(new ChromeControlError({
        code: 'NOT_CONNECTED', message: `cannot connect to ${this.socketFile}: ${err.message}`,
        hint: 'Start the engine: node engine/host/main.js --channel port',
      })));
      this.sock.on('data', (chunk) => this.onData(chunk));
      this.sock.once('connect', async () => {
        try {
          await this.handshake();
          resolve(this);
        } catch (err) {
          reject(err);
        }
      });
    });
  }

  onData(chunk) {
    this.buffer += chunk;
    let idx;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id && this.inflight.has(msg.id)) {
        const { resolve, reject } = this.inflight.get(msg.id);
        this.inflight.delete(msg.id);
        if (msg.error) reject(new ChromeControlError(msg.error));
        else resolve(msg.result);
      } else if (this.handshakeResolve) {
        const fn = this.handshakeResolve;
        this.handshakeResolve = null;
        fn(msg);
      }
    }
  }

  handshake() {
    const nonce = crypto.randomBytes(16).toString('hex');
    const mac = crypto.createHmac('sha256', this.token)
      .update(`${this.clientId}:${nonce}`).digest('hex');
    return new Promise((resolve, reject) => {
      this.handshakeResolve = (msg) => (msg.error ? reject(new ChromeControlError(msg.error)) : resolve());
      this.sock.write(`${JSON.stringify({ handshake: { clientId: this.clientId, nonce, mac } })}\n`);
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.inflight.set(id, { resolve, reject });
      this.sock.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  async status() { return this.request('engine.status'); }
  async audit(limit = 20) { return this.request('engine.audit.recent', { limit }); }
  async tabs() { return this.request('tabs.list'); }
  async tab(tabId) { const info = await this.request('tabs.get', { tabId }); return new Tab(this, info); }
  close() { try { this.sock.end(); } catch { /* already closed */ } }
}

class Tab {
  constructor(engine, info) {
    this.engine = engine;
    this.info = info;
    this.tabId = info && info.id;
  }

  axWrite(opts = {}) {
    const params = { tabId: this.tabId };
    if (opts.disableDiffing) params.disableDiffing = true;
    if (opts.maxNodes) params.maxNodes = opts.maxNodes;
    return this.engine.request('tab.ax.write', params);
  }

  axClick(index, opts = {}) { return this.engine.request('tab.ax.click', { tabId: this.tabId, index, opts }); }
  axType(text, index = null, opts = {}) {
    const params = { tabId: this.tabId, text, opts };
    if (index !== null) params.index = index;
    return this.engine.request('tab.ax.type', params);
  }
  axSetValue(index, value) { return this.engine.request('tab.ax.setValue', { tabId: this.tabId, index, value }); }
  axPressKey(index, keys, opts = {}) {
    const params = { tabId: this.tabId, keys, opts };
    if (index !== null) params.index = index;
    return this.engine.request('tab.ax.pressKey', params);
  }
  axScroll(direction = 'down', amount = 1, opts = {}) {
    return this.engine.request('tab.ax.scroll', { tabId: this.tabId, direction, amount, opts });
  }
  navigate(url, opts = {}) { return this.engine.request('tab.navigate', { tabId: this.tabId, url, opts }); }
  screenshot(opts = {}) { return this.engine.request('tab.screenshot', { tabId: this.tabId, ...opts }); }
  eval(expression, opts = {}) { return this.engine.request('tab.eval', { tabId: this.tabId, expression, ...opts }); }
  cdp(cdpMethod, cdpParams = {}) {
    return this.engine.request('tab.cdp.send', { tabId: this.tabId, cdpMethod, cdpParams });
  }
}

async function open(opts) {
  const engine = new Engine(opts);
  await engine.connect();
  return engine;
}

module.exports = { Engine, Tab, ChromeControlError, open, SOCKET, TOKEN_FILE };
