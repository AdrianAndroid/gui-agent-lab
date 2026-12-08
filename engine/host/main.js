'use strict';
// 入口：两种形态
//   node main.js --channel port --port 9222 [--socket <path>]
//   node main.js --channel extension            （由 Chrome 以 native messaging 宿主身份拉起）
// 两者都同时提供本地 Unix socket 服务给客户端 SDK。

const path = require('path');
const { Engine } = require('./engine');
const { Audit } = require('./audit');
const { SocketServer, socketPath } = require('./socket-server');
const { PortTransport } = require('./transport-port');
const { ExtensionTransport } = require('./transport-ext');
const { homeDir } = require('./auth');
const { EngineError } = require('./errors');

const VERSION = require('./version');

function parseArgs(argv) {
  const out = { channel: 'port', port: 9222, tabId: null, socket: null, stdio: false, once: false };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--channel') out.channel = argv[++i];
    else if (a === '--port') out.port = Number(argv[++i]);
    else if (a === '--tab-id') out.tabId = argv[++i];
    else if (a === '--socket') out.socket = argv[++i];
    else if (a === '--stdio') out.stdio = true;
    else if (a === '--once') out.once = true;
    else if (a === '--help') out.help = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    process.stdout.write('usage: node main.js [--channel port|extension] [--port 9222] [--tab-id id] [--socket path]\n');
    return 0;
  }
  if (args.socket) process.env.CHROME_CONTROL_SOCKET = args.socket;

  const audit = new Audit({ dir: path.join(homeDir(), 'logs') });
  let transport;
  if (args.channel === 'extension') {
    transport = new ExtensionTransport({ extensionId: process.argv[2] || 'unknown' });
    transport.attachStreams({ input: process.stdin, output: process.stdout });
  } else {
    transport = new PortTransport({ port: args.port, tabId: args.tabId });
  }

  const engine = new Engine({ transport, audit, version: VERSION });
  const server = new SocketServer({ engine, audit });
  const file = await server.listen();

  process.stderr.write(`[chrome-control] channel=${transport.channel} socket=${file} version=${VERSION}\n`);

  const shutdown = async (code = 0) => {
    server.close();
    transport.close();
    process.exit(code);
  };
  process.on('SIGINT', () => shutdown(0));
  process.on('SIGTERM', () => shutdown(0));

  if (args.once) {
    // 只做一次自检，给 install.sh / doctor 用
    const status = await engine.status().catch((err) => ({ error: err.toJSON ? err.toJSON() : String(err) }));
    process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
    await shutdown(status.error ? 1 : 0);
  }
  return null;
}

main().catch((err) => {
  const payload = err instanceof EngineError ? err.toJSON() : { code: 'INTERNAL', message: String(err && err.stack || err) };
  process.stderr.write(`[chrome-control] fatal: ${JSON.stringify(payload)}\n`);
  process.exit(1);
});

module.exports = { parseArgs };
