'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { runCodeCommand, detectIdes, findIde, clipOutput } = require('../desktop/code-runtime');

test('项目命令在指定 cwd 执行并返回退出码、stdout/stderr', async () => {
  const cwd = process.cwd();
  const ok = await runCodeCommand(process.platform === 'win32' ? 'cd' : 'pwd', { cwd, timeoutMs: 10000 });
  assert.equal(ok.timedOut, false);
  assert.equal(ok.cwd, path.resolve(cwd));
  assert.match(ok.stdout, new RegExp(path.basename(cwd).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));

  const failed = await runCodeCommand(process.platform === 'win32'
    ? 'node -e "console.error(\'bad\');process.exit(7)"'
    : 'node -e "console.error(\'bad\');process.exit(7)"', { cwd, timeoutMs: 10000 });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 7);
  assert.match(failed.stderr, /bad/);
});

test('命令超时被标记，输出限制长度', async () => {
  const r = await runCodeCommand('node -e "setTimeout(()=>{},5000)"', { cwd: process.cwd(), timeoutMs: 1200 });
  assert.equal(r.timedOut, true);
  assert.equal(r.ok, false);
  assert.ok(clipOutput('x'.repeat(20000), 100).length < 200);
});

test('IDE 检测包含系统兜底，自动选择遵循 Trae/VS Code 顺序', () => {
  const ides = detectIdes();
  assert.ok(ides.some(x => x.id === 'system'));
  const auto = findIde('auto');
  assert.ok(auto && auto.name);
  if (ides.some(x => x.id === 'trae-cn')) assert.equal(auto.id, 'trae-cn');
  const missing = findIde('definitely-not-installed');
  assert.equal(missing, null);
});
