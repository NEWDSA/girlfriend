'use strict';

// 测试门禁：跑完整 npm test，并把 TAP 里的 fail / cancelled 当成硬失败。
// 背景：pc-input.test.js 曾出现 15 项 cancelled，但 npm test 仍可能以非预期方式被误判通过。

const { spawnSync } = require('node:child_process');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const isWin = process.platform === 'win32';
const shell = isWin ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh';
const shellArgs = isWin ? ['/d', '/s', '/c'] : ['-c'];

const env = { ...process.env, NODE_OPTIONS: '' };
const result = spawnSync(shell, [...shellArgs, 'npm test'], {
  cwd: root,
  env,
  encoding: 'utf8',
  maxBuffer: 32 * 1024 * 1024,
});

const output = `${result.stdout || ''}${result.stderr || ''}`;
process.stdout.write(output);

function total(key) {
  const re = new RegExp(`^(?:#|ℹ)\\s+${key}\\s+(\\d+)\\s*$`, 'gm');
  let sum = 0;
  let match;
  while ((match = re.exec(output))) sum += Number(match[1]);
  return sum;
}

const stats = {
  tests: total('tests'),
  pass: total('pass'),
  fail: total('fail'),
  cancelled: total('cancelled'),
  skipped: total('skipped'),
  todo: total('todo'),
};

console.log('[test-gate] ' + JSON.stringify(stats));

const problems = [];
if (result.error) problems.push(`测试进程启动失败: ${result.error.message}`);
if (result.status !== 0) problems.push(`npm test 退出码 ${result.status}`);
if (stats.fail > 0) problems.push(`失败 ${stats.fail} 项`);
if (stats.cancelled > 0) problems.push(`被取消 ${stats.cancelled} 项`);
if (stats.tests === 0) problems.push('没有采集到任何 TAP 测试结果');

if (problems.length) {
  console.error('[test-gate] 门禁未通过: ' + problems.join('；'));
  process.exit(1);
}

console.log('[test-gate] 门禁通过');
