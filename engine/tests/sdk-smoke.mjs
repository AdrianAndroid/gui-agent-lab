#!/usr/bin/env node
// Node SDK 冒烟：验证两语言同构（同名方法、同样的返回值形状）。
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const { Engine, open } = require(path.join(ROOT, 'engine', 'sdk-node', 'index.js'));

const PASS = [];
const FAIL = [];
function check(name, cond, detail = '') {
  (cond ? PASS : FAIL).push(name);
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${name} ${detail}`);
}

const eng = await open({});
const status = await eng.status();
check('Node SDK: engine.status', typeof status.channel === 'string', `channel=${status.channel}`);

const tab = await eng.tab();
check('Node SDK: tabs.get', Boolean(tab.tabId), `id=${String(tab.tabId).slice(0, 8)}`);

const fixture = `file://${path.join(ROOT, 'engine', 'tests', 'fixtures', 'local-page.html')}`;
await tab.navigate(fixture);

const snap = await tab.axWrite({ disableDiffing: true });
check('Node SDK: 快照形状与 Python 一致',
  ['target', 'takenAtMs', 'channel', 'mode', 'nodes', 'truncated'].every((k) => k in snap),
  `mode=${snap.mode} nodes=${snap.nodes.length}`);

const btn = snap.nodes.find((n) => n.role === 'button' && n.name.includes('点我计数'));
check('Node SDK: 找到按钮', Boolean(btn && btn.actionable), `index=${btn && btn.index}`);

const before = await tab.eval("document.getElementById('counter-out').textContent");
await tab.axClick(btn.index);
const after = await tab.eval("document.getElementById('counter-out').textContent");
check('Node SDK: 点击生效', before === '0' && after === '1', `${before} -> ${after}`);

const diff = await tab.axWrite();
check('Node SDK: 默认返回 diff', 'diff' in diff);

eng.close();
console.log(`\nNode SDK：${PASS.length} passed, ${FAIL.length} failed`);
if (FAIL.length) { console.log('失败项：' + FAIL.join(', ')); process.exit(1); }
