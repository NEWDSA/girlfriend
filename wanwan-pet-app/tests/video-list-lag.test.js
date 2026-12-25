'use strict';

// 回归测试：看片列表"添加完源后卡顿"的根因——fetchCategory/search 一次性并发所有源，
// 源多时把手机端原生网络层打满、首屏干等十几秒。修复为滑动窗口并发 + 渐进 onBatch。
// 本测试锁死：① 并发上限生效；② 每源完成都回调 onBatch；③ 返回值结构不变；④ 失败源处理正确。

const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

// 网络层 mock 状态：记录同时在飞的 getText 数量与峰值
const NET = { inFlight: 0, peak: 0, delayMs: 8, failHost: null };
function netMockSource() {
  return `
    const NET = globalThis.__NET;
    export async function getText(url, timeoutMs) {
      NET.inFlight++; if (NET.inFlight > NET.peak) NET.peak = NET.inFlight;
      try {
        await new Promise(r => setTimeout(r, NET.delayMs));
        if (NET.failHost && url.includes(NET.failHost)) throw new Error('mock fail');
        const host = new URL(url).host;
        return JSON.stringify({ list: [{ vod_id: host, vod_name: '片-' + host, vod_pic: '', type_name: '电影' }] });
      } finally { NET.inFlight--; }
    }
  `;
}

async function buildCms() {
  const built = await esbuild.build({
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', 'cms-source.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'mock-net',
      setup(build) {
        build.onResolve({ filter: /net\.js$/ }, args => ({ path: args.path, namespace: 'mock-net' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-net' }, () => ({ contents: netMockSource(), loader: 'js' }));
      },
    }],
  });
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
  globalThis.location = { search: '' };
  globalThis.localStorage = makeStorage();
  const mod = new Module('cms-source.cjs');
  mod._compile(built.outputFiles[0].text, 'cms-source.cjs');
  return mod.exports;
}

async function main() {
  globalThis.__NET = NET;
  const cms = await buildCms();

  // 造 20 个源（超过默认并发上限 6）
  const sources = [];
  for (let i = 0; i < 20; i++) {
    const r = cms.addSource('源' + i, `https://s${i}.example.com/api.php/provide/vod/`, { type: 'cms' });
    sources.push(r.source);
  }
  assert.equal(sources.length, 20);

  // ---- 1) 默认并发上限：20 个源，峰值在飞 <= 6 ----
  NET.delayMs = 30; NET.peak = 0; NET.inFlight = 0; NET.failHost = null;
  let batchCalls = 0, batchItems = 0;
  const res = await cms.fetchCategory('movie', {
    limit: 40,
    onBatch: (batch) => { batchCalls++; batchItems += (batch || []).length; },
  });
  assert.ok(NET.peak <= 6, `默认并发应 <=6，实测峰值 ${NET.peak}`);
  assert.ok(NET.peak >= 2, `并发应确实并行（>1），实测峰值 ${NET.peak}`);
  assert.equal(batchCalls, 20, '每个源完成都应回调一次 onBatch（渐进渲染的前提）');
  assert.equal(res.list.length, 20, '20 个源各返回 1 条，应聚合出 20 条');
  assert.equal(res.failed.length, 0, '无失败源');
  assert.equal(batchItems, 20, 'onBatch 累计条目数应等于最终列表数');

  // ---- 2) 显式 concurrency=1：串行，峰值必须=1 ----
  NET.peak = 0; NET.inFlight = 0;
  await cms.fetchCategory('movie', { limit: 40, concurrency: 1 });
  assert.equal(NET.peak, 1, `concurrency=1 时应串行，实测峰值 ${NET.peak}`);

  // ---- 3) 显式 concurrency=12：允许更高并发，峰值 >6 ----
  NET.peak = 0; NET.inFlight = 0;
  await cms.fetchCategory('movie', { limit: 40, concurrency: 12 });
  assert.ok(NET.peak > 6 && NET.peak <= 12, `concurrency=12 峰值应在 (6,12]，实测 ${NET.peak}`);

  // ---- 4) 失败源计入 failed，且不影响其它源 ----
  NET.peak = 0; NET.inFlight = 0; NET.failHost = 's3.example.com';
  const res2 = await cms.fetchCategory('movie', { limit: 40 });
  assert.equal(res2.failed.length, 1, '1 个源失败应计入 failed');
  assert.equal(res2.list.length, 19, '失败源不产出条目，其余 19 源正常');
  NET.failHost = null;

  // ---- 5) search 同样受并发上限约束 + onBatch ----
  // 用 includeCooldown 避免第 4 步失败源处于冷却被跳过（健康机制属预期行为）
  NET.peak = 0; NET.inFlight = 0;
  let sBatch = 0;
  const sr = await cms.search('关键词', { limit: 40, includeCooldown: true, onBatch: () => { sBatch++; } });
  assert.ok(NET.peak <= 6, `search 默认并发应 <=6，实测峰值 ${NET.peak}`);
  assert.equal(sBatch, 20, 'search 每源完成也应回调 onBatch');
  assert.equal(sr.list.length, 20, 'search 聚合条目数正确');

  // ---- 6) 反向验证：把并发上限临时调大到 >=源数时峰值会上升（证明限流确实在起作用） ----
  NET.peak = 0; NET.inFlight = 0; NET.delayMs = 40;
  await cms.fetchCategory('movie', { limit: 40, concurrency: 20 });
  assert.equal(NET.peak, 20, `concurrency=20 时应全部并发，实测 ${NET.peak}`);

  console.log('video-list-lag: 6 组断言通过（并发上限/渐进回调/返回结构/失败隔离/search/反向验证）');
}

main().then(() => console.log('ok')).catch(e => { console.error(e); process.exit(1); });
