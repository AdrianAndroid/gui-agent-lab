'use strict';
// 本地鉴权：token 文件 + HMAC 握手。
// 强度说明（诚实标注）：我们只做到「同用户进程 + token」，Codex 用 audit token 校验代码签名身份，更强。
// 详见 docs/05-codex-chrome-mechanism.md 的「已知差距」。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EngineError } = require('./errors');

function homeDir() {
  return process.env.CHROME_CONTROL_HOME || path.join(process.env.HOME || '/tmp', '.chrome-control');
}

function tokenPath() {
  return path.join(homeDir(), 'token');
}

function ensureToken() {
  const dir = homeDir();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = tokenPath();
  if (!fs.existsSync(file)) {
    const token = crypto.randomBytes(32).toString('hex');
    fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
    return token;
  }
  return fs.readFileSync(file, 'utf8').trim();
}

function mac(token, clientId, nonce) {
  return crypto.createHmac('sha256', token).update(`${clientId}:${nonce}`).digest('hex');
}

function verifyHandshake(token, hello) {
  if (!hello || typeof hello !== 'object') {
    throw new EngineError('UNAUTHORIZED', 'First message must be a handshake object');
  }
  const { clientId, nonce, mac: given } = hello;
  if (!clientId || !nonce || !given) {
    throw new EngineError('UNAUTHORIZED', 'Handshake needs clientId, nonce and mac');
  }
  const expected = mac(token, clientId, nonce);
  const a = Buffer.from(String(given), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new EngineError('UNAUTHORIZED', 'Handshake MAC mismatch');
  }
  return { clientId, nonce };
}

module.exports = { ensureToken, tokenPath, verifyHandshake, mac, homeDir };
