'use strict';
// 审计日志：谁在什么时候对哪个 target 做了什么。字段固定。
const fs = require('fs');
const path = require('path');

const FIELDS = ['ts', 'clientId', 'method', 'target', 'ok', 'code', 'elapsedMs', 'waitedMs'];

class Audit {
  constructor({ dir, enabled = true, maxBytes = 4 * 1024 * 1024 } = {}) {
    this.dir = dir;
    this.enabled = enabled;
    this.maxBytes = maxBytes;
    this.records = [];
    if (this.enabled && dir) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        this.file = path.join(dir, 'audit.jsonl');
      } catch {
        this.enabled = false;
      }
    }
  }

  record(entry) {
    const row = {
      ts: new Date().toISOString(),
      clientId: entry.clientId || 'unknown',
      method: entry.method || 'unknown',
      target: entry.target || null,
      ok: entry.ok !== false,
      code: entry.code || 'OK',
      elapsedMs: entry.elapsedMs ?? null,
      waitedMs: entry.waitedMs ?? null,
    };
    this.records.push(row);
    if (this.records.length > 500) this.records.shift();
    if (!this.enabled || !this.file) return row;
    try {
      fs.appendFileSync(this.file, `${JSON.stringify(row)}\n`);
      const { size } = fs.statSync(this.file);
      if (size > this.maxBytes) {
        fs.renameSync(this.file, `${this.file}.1`);
      }
    } catch {
      // 日志写不进去不该影响主流程
    }
    return row;
  }

  recent(n = 20) {
    return this.records.slice(-n);
  }
}

module.exports = { Audit, FIELDS };
