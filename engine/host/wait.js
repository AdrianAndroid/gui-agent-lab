'use strict';
// 动作后一致性：有界等待，不靠调用方 sleep。
// 判定：url / readyState / 节点数 三项指纹稳定 quietMs，或到达 timeoutMs。
const { sleep } = require('./cdp');

const PROBE = 'JSON.stringify({u: location.href, r: document.readyState, n: document.querySelectorAll("*").length})';

async function awaitStable(conn, opts = {}) {
  const timeoutMs = opts.timeoutMs || 4000;
  const quietMs = opts.quietMs || 250;
  const started = Date.now();
  let last = null;
  let quietSince = 0;
  let probes = 0;

  while (Date.now() - started < timeoutMs) {
    probes += 1;
    const res = await conn.trySend('Runtime.evaluate', { expression: PROBE, returnByValue: true });
    const value = res && res.result ? res.result.value : null;
    if (value === last) {
      if (!quietSince) quietSince = Date.now();
      if (Date.now() - quietSince >= quietMs) {
        return { stable: true, waitedMs: Date.now() - started, probes };
      }
    } else {
      last = value;
      quietSince = 0;
    }
    await sleep(80);
  }
  return { stable: false, waitedMs: Date.now() - started, probes, timedOut: true };
}

function describeEffect(before, after) {
  if (!before || !after) return 'unknown';
  try {
    const b = typeof before === 'string' ? JSON.parse(before) : before;
    const a = typeof after === 'string' ? JSON.parse(after) : after;
    if (b.u !== a.u) return 'navigation';
    if (b.n !== a.n) return 'dom-change';
    if (b.r !== a.r) return 'load-state-change';
    return 'none';
  } catch {
    return 'unknown';
  }
}

module.exports = { awaitStable, describeEffect, PROBE };
