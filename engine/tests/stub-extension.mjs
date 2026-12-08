#!/usr/bin/env node
'use strict';
/**
 * stub-extension：用 Node 冒充「扩展 + native messaging」这一端。
 *
 * 为什么要它：Google Chrome（品牌版）禁止 `--load-extension`，无法在无人值守环境里
 * 自动加载我们的 MV3 扩展，所以 `chrome.debugger` 那一步只能人工加载后验证。
 * 本桩件把「扩展 ⇄ 宿主」的 NM 协议**按真实格式**跑一遍，并把这端访问 Chrome 的方式
 * 换成调试端口 CDP —— 于是 host/transport-ext/socket/SDK 全链路都得到真实验证，
 * 只有 `chrome.debugger.sendCommand` 这一句被等价替换。
 *
 * 用法：node engine/tests/stub-extension.mjs --port 9333 [--host-main ../host/main.js]
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

const argv = process.argv.slice(2);
function opt(name, fallback) {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : fallback;
}

const PORT = Number(opt('port', 9333));
const HOST_MAIN = opt('host-main', path.join(ROOT, 'engine', 'host', 'main.js'));
const BASE = `http://127.0.0.1:${PORT}`;

const host = spawn(process.execPath, [HOST_MAIN, '--channel', 'extension', '--socket', opt('socket', '')].filter(Boolean), {
  stdio: ['pipe', 'pipe', 'inherit'],
});

let buf = Buffer.alloc(0);
function send(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  host.stdout.write ? host.stdout.write(Buffer.concat([head, body])) : process.stdout.write(Buffer.concat([head, body]));
}
// host.stdout 是 Readable：写回宿主要走 host.stdin
function reply(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  host.stdin.write(Buffer.concat([head, body]));
}

host.stdout.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  for (;;) {
    if (buf.length < 4) return;
    const size = buf.readUInt32LE(0);
    if (buf.length < 4 + size) return;
    const msg = JSON.parse(buf.slice(4, 4 + size).toString('utf8'));
    buf = buf.slice(4 + size);
    handle(msg).catch((err) => {
      if (msg.reqId) reply({ type: 'cdpResult', reqId: msg.reqId, error: { message: String(err && err.message || err) } });
    });
  }
});

const sockets = new Map();
let nextId = 1;
function cdp(tabId, method, params = {}) {
  return new Promise(async (resolve, reject) => {
    let ws = sockets.get(tabId);
    if (!ws) {
      const list = await (await fetch(`${BASE}/json/list`)).json();
      const target = list.find((t) => t.id === tabId) || list.find((t) => t.type === 'page');
      if (!target) return reject(new Error(`no target ${tabId}`));
      ws = new WebSocket(target.webSocketDebuggerUrl);
      await new Promise((res, rej) => {
        ws.addEventListener('open', res);
        ws.addEventListener('error', () => rej(new Error('ws error')));
      });
      sockets.set(tabId, ws);
    }
    const id = nextId++;
    const onMessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id !== id) return;
      ws.removeEventListener('message', onMessage);
      if (m.error) reject(new Error(`${method}: ${m.error.message}`));
      else resolve(m.result);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function handle(msg) {
  if (msg.type === 'cmd' && msg.action === 'listTabs') {
    const list = await (await fetch(`${BASE}/json/list`)).json();
    reply({
      type: 'tabs',
      reqId: msg.reqId,
      tabs: list.filter((t) => t.type === 'page').map((t, i) => ({
        id: t.id, title: t.title, url: t.url, active: i === 0,
      })),
    });
    return;
  }
  if (msg.type === 'cdp') {
    try {
      const result = await cdp(msg.tabId, msg.method, msg.params || {});
      reply({ type: 'cdpResult', reqId: msg.reqId, result: result === undefined ? null : result });
    } catch (err) {
      reply({ type: 'cdpResult', reqId: msg.reqId, error: { message: String(err.message) } });
    }
  }
}

for (;;) {
  try {
    await fetch(`${BASE}/json/version`);
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 250));
  }
}

// 冒充扩展握手：告诉宿主「我来了」
reply({ type: 'ready', version: 'stub' });
process.stderr.write('[stub-extension] ready, bridging to ' + BASE + '\n');

process.on('SIGTERM', () => { host.kill(); process.exit(0); });
process.on('SIGINT', () => { host.kill(); process.exit(0); });
