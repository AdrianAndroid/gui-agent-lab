'use strict';
// Unix socket 服务：0700 目录 / 0600 socket / HMAC 握手 / 换行分隔 JSON-RPC。
// 对齐参照实现的目的（owner-only + 清理残留），实现是我们自己的。

const fs = require('fs');
const net = require('net');
const path = require('path');
const { EngineError } = require('./errors');
const { ensureToken, verifyHandshake, homeDir } = require('./auth');

function socketPath() {
  if (process.env.CHROME_CONTROL_SOCKET) return process.env.CHROME_CONTROL_SOCKET;
  return path.join(homeDir(), 'run', 'engine.sock');
}

function removeStale(file) {
  try {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    // 不存在或没权限都从这里走；接下来 bind 会给出真正的错误
  }
}

class SocketServer {
  constructor({ engine, audit, maxInFlight = 8 }) {
    this.engine = engine;
    this.audit = audit;
    this.maxInFlight = maxInFlight;
    this.inFlight = 0;
    this.clients = new Set();
  }

  listen() {
    const file = socketPath();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    removeStale(file);
    const token = ensureToken();
    this.token = token;

    this.server = net.createServer((sock) => this.onClient(sock));
    return new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(file, () => {
        try { fs.chmodSync(file, 0o600); } catch { /* 某些 fs 不支持 */ }
        this.file = file;
        resolve(file);
      });
    });
  }

  onClient(sock) {
    this.clients.add(sock);
    let authorized = false;
    let buffer = '';

    const reply = (payload) => {
      try { sock.write(`${JSON.stringify(payload)}\n`); } catch { /* 对端已断 */ }
    };

    sock.on('data', async (chunk) => {
      buffer += chunk.toString('utf8');
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          reply({ jsonrpc: '2.0', id: null, error: new EngineError('INTERNAL', 'Malformed JSON line').toJSON() });
          continue;
        }

        if (!authorized) {
          try {
            const { clientId } = verifyHandshake(this.token, msg.handshake || msg);
            authorized = true;
            this.audit.record({ clientId, method: 'engine.handshake', ok: true });
            reply({ jsonrpc: '2.0', id: null, result: { ok: true, channel: this.engine.transport.channel } });
          } catch (err) {
            this.audit.record({ method: 'engine.handshake', ok: false, code: err.code || 'UNAUTHORIZED' });
            reply({ jsonrpc: '2.0', id: null, error: err.toJSON ? err.toJSON() : { code: 'UNAUTHORIZED' } });
            sock.end();
          }
          continue;
        }

        this.handle(msg).then(
          (result) => reply({ jsonrpc: '2.0', id: msg.id ?? null, result }),
          (err) => {
            reply({
              jsonrpc: '2.0',
              id: msg.id ?? null,
              error: err instanceof EngineError ? err.toJSON() : new EngineError('INTERNAL', String(err && err.message)).toJSON(),
            });
          },
        );
      }
    });

    sock.on('error', () => this.clients.delete(sock));
    sock.on('close', () => this.clients.delete(sock));
  }

  async handle(msg) {
    if (this.inFlight >= this.maxInFlight) {
      throw new EngineError('OVERLOADED', `More than ${this.maxInFlight} requests in flight`);
    }
    this.inFlight += 1;
    try {
      const method = msg.method || '';
      const params = msg.params || {};
      const engine = this.engine;
      switch (method) {
        case 'engine.status':
          return await engine.status();
        case 'engine.audit.recent':
          return this.audit.recent(params.limit || 20);
        case 'tabs.list':
          return await engine.tabsList();
        case 'tabs.get': {
          const info = await engine.transport.tabInfo(params.tabId);
          return info;
        }
        case 'tab.navigate':
          return await engine.action(params.tabId, 'navigate', params);
        case 'tab.ax.write':
          return await engine.snapshot(params.tabId, params);
        case 'tab.ax.click':
          return await engine.action(params.tabId, 'click', params);
        case 'tab.ax.type':
          return await engine.action(params.tabId, 'type', params);
        case 'tab.ax.setValue':
          return await engine.action(params.tabId, 'setValue', params);
        case 'tab.ax.pressKey':
          return await engine.action(params.tabId, 'pressKey', params);
        case 'tab.ax.scroll':
          return await engine.action(params.tabId, 'scroll', params);
        case 'tab.screenshot':
          return await engine.screenshot(params.tabId, params);
        case 'tab.eval':
          return await engine.evaluate(params.tabId, params.expression, params);
        case 'tab.cdp.send':
          return await engine.cdpSend(params.tabId, params.cdpMethod || params.method, params.cdpParams || {});
        default:
          throw new EngineError('INTERNAL', `Unknown method ${method}`);
      }
    } finally {
      this.inFlight -= 1;
    }
  }

  close() {
    for (const c of this.clients) c.destroy();
    this.clients.clear();
    if (this.server) this.server.close();
    removeStale(this.file || socketPath());
  }
}

module.exports = { SocketServer, socketPath };
