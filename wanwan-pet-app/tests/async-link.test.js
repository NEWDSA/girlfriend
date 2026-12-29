'use strict';

// 回归测试：手机端「设备互联」发现同网络设备时页面卡住的根因——
// linkDiscover / linkTrustChallenge / linkTrustedConnect 都是同步 @JavascriptInterface，
// 阻塞调用占住 WebView 渲染主线程 2.2~3.1 秒（发现）甚至更久（HTTP）。
// 修复为异步桥：原生后台线程执行 + 结果按 requestId 回推 + JS 侧 Promise。
// 本测试锁死：① 异步调用立刻返回 Promise；② 结果按 requestId 匹配；③ 错误 requestId 被忽略；
// ④ 并发不串结果；⑤ 超时有明确文案；⑥ 旧 APK 无异步方法时回退同步；⑦ Java/前端改动的静态结构。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const BRIDGE = { calls: [] };
const platformMock = `
  export const isElectron = false;
  export const isPhoneApp = true;
  export const nativeBridge = globalThis.__BRIDGE;
`;

async function buildLink() {
  const built = await esbuild.build({
    entryPoints: [path.join(root, 'wanwan-pet', 'src', 'link.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'mock-platform',
      setup(build) {
        build.onResolve({ filter: /platform\.js$/ }, args => ({ path: args.path, namespace: 'mock-platform' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-platform' }, () => ({ contents: platformMock, loader: 'js' }));
      },
    }],
  });
  globalThis.window = {};
  globalThis.__BRIDGE = BRIDGE;
  const mod = new Module('link.cjs');
  mod._compile(built.outputFiles[0].text, 'link.cjs');
  return mod.exports;
}

function resetBridge(withAsync = true) {
  BRIDGE.calls.length = 0;
  delete BRIDGE.linkDiscoverAsync;
  delete BRIDGE.linkTrustChallengeAsync;
  delete BRIDGE.linkTrustedConnectAsync;
  if (withAsync) {
    BRIDGE.linkDiscoverAsync = (...args) => BRIDGE.calls.push({ type: 'discover', args });
    BRIDGE.linkTrustChallengeAsync = (...args) => BRIDGE.calls.push({ type: 'challenge', args });
    BRIDGE.linkTrustedConnectAsync = (...args) => BRIDGE.calls.push({ type: 'connect', args });
  }
  BRIDGE.linkDiscover = () => JSON.stringify({ ok: true, devices: [{ host: '10.0.0.2' }] });
  BRIDGE.linkTrustChallenge = () => JSON.stringify({ ok: true, nonce: 'sync-nonce' });
  BRIDGE.linkTrustedConnect = () => JSON.stringify({ ok: true, token: 'sync-token' });
}

async function main() {
  const link = await buildLink();

  // ---- 1) 异步发现：立刻返回 Promise，带 requestId 调用原生异步桥，不阻塞 ----
  resetBridge(true);
  const p1 = link.phoneDiscoverAsync();
  assert.ok(p1 && typeof p1.then === 'function', 'phoneDiscoverAsync 应返回 Promise');
  assert.equal(BRIDGE.calls.length, 1, '应调用一次原生异步桥');
  assert.equal(BRIDGE.calls[0].type, 'discover');
  const id1 = BRIDGE.calls[0].args[0];
  assert.match(id1, /^la_/, 'requestId 应带 la_ 前缀，便于配对回调');

  // 错误 requestId 不应结算
  let settled = false;
  p1.then(() => { settled = true; });
  window.__wanwanDiscoverResult({ requestId: 'wrong-id', result: { ok: true, devices: [] } });
  await new Promise(r => setTimeout(r, 15));
  assert.equal(settled, false, '错误 requestId 必须被忽略，防止结果串包');

  // 正确 requestId 结算
  window.__wanwanDiscoverResult({ requestId: id1, result: { ok: true, devices: [{ host: '192.168.1.9', port: 47820 }] } });
  const r1 = await p1;
  assert.equal(r1.ok, true);
  assert.equal(r1.devices[0].host, '192.168.1.9');
  assert.equal(BRIDGE.calls[0].args.length, 1, '发现桥只传 requestId');

  // ---- 2) 并发请求不串结果：两个发现，逆序回推 ----
  resetBridge(true);
  const pA = link.phoneDiscoverAsync();
  const pB = link.phoneDiscoverAsync();
  const idA = BRIDGE.calls[0].args[0];
  const idB = BRIDGE.calls[1].args[0];
  assert.notEqual(idA, idB, '并发调用 requestId 必须不同');
  window.__wanwanDiscoverResult({ requestId: idB, result: { ok: true, tag: 'B' } });
  window.__wanwanDiscoverResult({ requestId: idA, result: { ok: true, tag: 'A' } });
  const rA = await pA, rB = await pB;
  assert.equal(rA.tag, 'A', '先发请求应拿到自己的结果');
  assert.equal(rB.tag, 'B', '后发请求应拿到自己的结果');

  // ---- 3) 挑战 / 连接异步桥：参数顺序与结果透传 ----
  resetBridge(true);
  const pc = link.phoneTrustChallengeAsync('10.0.0.5', 47820, 'dev-1');
  const cc = BRIDGE.calls[0];
  assert.equal(cc.type, 'challenge');
  assert.equal(cc.args[1], '10.0.0.5');
  assert.equal(cc.args[2], 47820);
  assert.equal(cc.args[3], 'dev-1');
  window.__wanwanTrustChallengeResult({ requestId: cc.args[0], result: { ok: true, nonce: 'n-9' } });
  assert.equal((await pc).nonce, 'n-9');

  const pl = link.phoneTrustedConnectAsync('10.0.0.5', 47820, 'dev-1', 'n-9');
  const lc = BRIDGE.calls[1];
  assert.equal(lc.type, 'connect');
  assert.equal(lc.args[4], 'n-9');
  window.__wanwanTrustedConnectResult({ requestId: lc.args[0], result: { ok: true, token: 't-1' } });
  assert.equal((await pl).token, 't-1');

  // ---- 4) 结果以字符串回推也能解析（原生 evaluateJavascript 两种形态都兼容） ----
  resetBridge(true);
  const ps = link.phoneDiscoverAsync();
  const sid = BRIDGE.calls[0].args[0];
  window.__wanwanDiscoverResult(JSON.stringify({ requestId: sid, result: { ok: false, error: 'discover-failed' } }));
  const rs = await ps;
  assert.equal(rs.ok, false);
  assert.equal(rs.error, 'discover-failed');
  assert.match(link.pairErrorText('link-timeout'), /超时/);

  // ---- 5) 旧 APK 无异步方法：回退同步桥，功能不丢 ----
  resetBridge(false);
  const rf = await link.phoneDiscoverAsync();
  assert.equal(rf.ok, true, '旧桥应回退同步发现');
  assert.equal(rf.devices[0].host, '10.0.0.2');
  const cf = await link.phoneTrustChallengeAsync('h', 1, 'd');
  assert.equal(cf.nonce, 'sync-nonce', '旧桥应回退同步挑战');
  const lf = await link.phoneTrustedConnectAsync('h', 1, 'd', 'n');
  assert.equal(lf.token, 'sync-token', '旧桥应回退同步连接');

  // ---- 6) 原生抛异常时也回退同步，不悬置 Promise ----
  resetBridge(false);
  BRIDGE.linkDiscoverAsync = () => { throw new Error('bridge gone'); };
  const re = await link.phoneDiscoverAsync();
  assert.equal(re.ok, true, '异步桥抛错应回退同步，避免 Promise 永不结算');

  // ---- 7) 超时：注册定时器并在超时时给出明确文案 ----
  resetBridge(true);
  const origSet = globalThis.setTimeout;
  const origClear = globalThis.clearTimeout;
  const timers = [];
  globalThis.setTimeout = (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; };
  globalThis.clearTimeout = t => { if (t && typeof t === 'object') t.cleared = true; };
  let pt;
  try { pt = link.phoneDiscoverAsync(); }
  finally { globalThis.setTimeout = origSet; globalThis.clearTimeout = origClear; }
  assert.equal(timers.length, 1, '应为每次异步调用注册超时定时器');
  assert.ok(timers[0].ms >= 20000, `发现超时阈值应覆盖原生 2.2 秒窗口，实测 ${timers[0].ms}`);
  timers[0].fn();
  const rt = await pt;
  assert.equal(rt.ok, false);
  assert.equal(rt.error, 'link-timeout');

  // ---- 8) 静态结构：Java 真有异步桥、前端真的 await、台上没有遗留同步调用 ----
  const nativeBridgeSrc = read('android/app/src/main/java/com/dafeiyu/pet/WanwanNative.java');
  for (const m of ['linkDiscoverAsync', 'linkTrustChallengeAsync', 'linkTrustedConnectAsync']) {
    assert.ok(new RegExp('public void ' + m + '\\(').test(nativeBridgeSrc), `WanwanNative 应有异步方法 ${m}`);
  }
  assert.ok(/new Thread\(\(\) ->[\s\S]*?asyncLinkOp|asyncLinkOp/.test(nativeBridgeSrc) &&
    /pushToJs\("window\." \+ cb/.test(nativeBridgeSrc), '异步桥应走后台线程并按回调名回推');
  for (const cb of ['__wanwanDiscoverResult', '__wanwanTrustChallengeResult', '__wanwanTrustedConnectResult']) {
    assert.ok(nativeBridgeSrc.includes(cb), `Java 应回推 ${cb}`);
  }
  const mainSrc = read('wanwan-pet/src/main.js');
  // 发现流程：手机开热点时广播不可用，已改为「等 announce → 回退 /24 扫描」，
  // 两者都必须走原生异步桥（不能退回同步调用卡住 WebView 主线程）。
  assert.ok(/await link\.phoneDiscoverWideAsync\(\)/.test(mainSrc), '发现流程必须 await 异步桥');
  assert.ok(/await link\.phoneScanAsync\(\)/.test(mainSrc), '扫描兜底必须 await 异步桥');
  assert.ok(/await link\.phoneTrustChallengeAsync\(/.test(mainSrc) &&
    /await link\.phoneTrustedConnectAsync\(/.test(mainSrc), '免码连接流程必须 await 异步桥');
  assert.ok(!/const r = link\.phoneDiscover\(\)/.test(mainSrc), '不应再保留同步发现的调用');

  console.log('async-link: 8 组断言通过（Promise/requestId 匹配/并发隔离/字符串回推/旧桥回退/异常回退/超时/静态结构）');
}

main().then(() => console.log('ok')).catch(e => { console.error(e); process.exit(1); });
