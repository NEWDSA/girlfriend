'use strict';

// 回归测试：托盘菜单「片源解析桥」点击不应报错。
//
// 背景：cms-bridge-manager.status() 是同步函数（返回普通对象），
// 托盘菜单旧写法直接对它调 .then → TypeError，用户点一下就弹错误框。
// 这里从真实 desktop/main.js 抽出 click 函数体执行，覆盖启动/停止/失败/异常四条路径。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'desktop', 'main.js'), 'utf8');

/** 从托盘菜单模板里抽出「片源解析桥」的 click 函数体（花括号配平，忽略字符串/注释内的括号）。 */
function extractTrayClickBody(code) {
  const label = code.indexOf("label: '片源解析桥'");
  assert.ok(label >= 0, '托盘菜单应存在「片源解析桥」项');
  const head = code.indexOf('click: async () => {', label);
  assert.ok(head >= 0, 'click 应为 async 函数');
  const open = code.indexOf('{', head);
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const ch = code[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return code.slice(open + 1, i);
    }
  }
  throw new Error('click 函数体花括号不配平');
}

/** 用假 cmsBridge / Notification 执行真实 click 体，返回通知文本与调用记录。 */
async function runClick(body, bridge) {
  const notes = [];
  const calls = [];
  const Notification = class {
    static isSupported() { return true; }
    constructor(opts) { this.opts = opts; }
    show() { notes.push(this.opts.title + '|' + this.opts.body); }
  };
  const wrapped = {
    status: async (...a) => { calls.push('status'); return bridge.status(...a); },
    start: async (...a) => { calls.push('start'); return bridge.start(...a); },
    stop: async (...a) => { calls.push('stop'); return bridge.stop(...a); },
  };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const fn = new AsyncFunction('cmsBridge', 'Notification', 'ICON', body);
  await fn(wrapped, Notification, 'icon.png');
  return { notes, calls };
}

async function main() {
  // 静态结构：禁止旧写法、要求 await + 兜底
  const tray = src.slice(src.indexOf("label: '片源解析桥'"), src.indexOf("label: '试一条提醒'"));
  assert.ok(!tray.includes('cmsBridge.status().then('), '不得再对同步 status() 直接调 then');
  assert.ok(/await cmsBridge\.status\(\)/.test(tray), '应用 await 兼容同步返回');
  assert.ok(/catch \(err\)/.test(tray), 'click 必须兜底异常，避免 Electron 弹错误框');
  assert.ok(/操作失败/.test(tray), '异常应转成可见通知');

  const body = extractTrayClickBody(src);

  // ① 桥已运行 → 只停止，不再启动
  let r = await runClick(body, {
    status: () => ({ ok: true, running: true, port: 8899, urls: ['http://10.0.0.5:8899'] }),
    start: () => ({ ok: true }), stop: () => ({ ok: true }),
  });
  assert.deepEqual(r.calls, ['status', 'stop'], '已运行时应走停止分支');
  assert.equal(r.notes.length, 1);
  assert.match(r.notes[0], /已停止/);

  // ② 未运行 → 启动成功并给出手机端地址
  r = await runClick(body, {
    status: () => ({ ok: true, running: false, port: 8899, urls: [] }),
    start: () => ({ ok: true, running: true, port: 8899, urls: ['http://10.0.0.5:8899'], siteCount: 14 }),
    stop: () => ({ ok: true }),
  });
  assert.deepEqual(r.calls, ['status', 'start']);
  assert.match(r.notes[0], /片源解析桥已启动\|/);
  assert.match(r.notes[0], /http:\/\/10\.0\.0\.5:8899\/site\//);
  assert.match(r.notes[0], /14 个站点/);

  // ③ 启动失败 → 明确文案，不抛异常
  r = await runClick(body, {
    status: () => ({ ok: true, running: false, port: 8899, urls: [] }),
    start: () => ({ ok: false, error: 'EADDRINUSE' }), stop: () => ({ ok: true }),
  });
  assert.match(r.notes[0], /启动失败：EADDRINUSE/);

  // ④ status 抛错（模拟旧版管理器/异常）→ 兜底通知，不产生未捕获异常
  r = await runClick(body, {
    status: () => { throw new Error('boom'); },
    start: () => ({ ok: true }), stop: () => ({ ok: true }),
  });
  assert.deepEqual(r.calls, ['status']);
  assert.match(r.notes[0], /操作失败：boom/);

  console.log('cms-bridge-tray: 托盘菜单点击断言通过');
}

main().catch(e => { console.error(e); process.exit(1); });
