'use strict';
// Chrome native messaging 编解码：4 字节小端长度 + UTF-8 JSON。
// 宿主由 Chrome 拉起，argv[2] 是发起连接的扩展 id（native messaging 约定）。

const MAX_MESSAGE = 1024 * 1024; // Chrome 侧上限 1MB

function encode(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(body.length, 0);
  return Buffer.concat([head, body]);
}

class FramedReader {
  constructor(stream, onMessage) {
    this.stream = stream;
    this.onMessage = onMessage;
    this.buffer = Buffer.alloc(0);
    stream.on('data', (chunk) => this.push(chunk));
  }

  push(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      if (this.buffer.length < 4) return;
      const size = this.buffer.readUInt32LE(0);
      if (size > MAX_MESSAGE) {
        throw new Error(`native message too large: ${size}`);
      }
      if (this.buffer.length < 4 + size) return;
      const body = this.buffer.slice(4, 4 + size);
      this.buffer = this.buffer.slice(4 + size);
      try {
        this.onMessage(JSON.parse(body.toString('utf8')));
      } catch (err) {
        this.onMessage({ type: 'error', message: `malformed native message: ${err.message}` });
      }
    }
  }
}

function write(obj) {
  const buf = encode(obj);
  process.stdout.write(buf);
}

module.exports = { encode, FramedReader, write, MAX_MESSAGE };
