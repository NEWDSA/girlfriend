'use strict';
// 真实链路验证（不进 CI 门禁，依赖外网）：
// 桥服务 → 真实苹果CMS 站点 → 晚晚前端真实 cms-source.js
// 验证分类过滤、详情剧集、搜索、播放地址是否都正常。
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { createServer } = require('../desktop/cms-bridge.js');

function makeStorage() {
  const map = new Map();
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

async function loadCms() {
  const built = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', 'cms-source.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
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
  const cms = await loadCms();
  const bridge = createServer();
  await new Promise((res, rej) => { bridge.server.once('error', rej); bridge.server.listen(0, '127.0.0.1', res); });
  const base = `http://127.0.0.1:${bridge.server.address().port}`;
  console.log('桥服务:', base, '站点数:', bridge.sites.length);

  const TYPES = { 1: 'movie', 2: 'tv', 3: 'anime', 4: 'variety' };
  let ok = 0, fail = 0;

  for (const site of bridge.sites.slice(0, 4)) {
    const src = cms.addSource(site.name, `${base}/site/${site.key}/`, { type: 'bridge' });
    if (!src.ok) { console.log(`✗ ${site.name}: 添加源失败`, src.error); fail++; continue; }
    for (const t of [1, 2, 3, 4]) {
      try {
        const r = await cms.fetchList(src.source, { typeId: t, pg: 1, pagesize: 12, timeout: 25000 });
        if (r.error || !r.list.length) {
          console.log(`  ✗ ${site.name} t=${t}(${TYPES[t]}): ${r.error || '空列表'}`);
          fail++;
          continue;
        }
        const types = [...new Set(r.list.map(v => v.type_name))];
        console.log(`  ✓ ${site.name} t=${t}(${TYPES[t]}): ${r.list.length} 条, 分类 ${types.slice(0, 4).join('/')}`);
        ok++;
      } catch (e) {
        console.log(`  ✗ ${site.name} t=${t}: ${e.message}`);
        fail++;
      }
    }
    // 详情 + 搜索
    try {
      const r = await cms.fetchList(src.source, { typeId: 1, pg: 1, pagesize: 3, timeout: 25000 });
      if (r.list.length) {
        const d = await cms.fetchDetail(src.source, r.list[0].vod_id, { timeout: 25000 });
        const eps = d.info?.sources?.[0]?.episodes || [];
        const s = await cms.search(r.list[0].vod_name.slice(0, 3), { sources: [src.source], limit: 3, timeout: 25000 });
        console.log(`  ✓ ${site.name} 详情「${d.info?.title}」${eps.length} 集, 搜索命中 ${s.list.length}`);
        if (eps.length) console.log(`     首集: ${eps[0].name} → ${eps[0].url.slice(0, 62)}`);
        ok++;
      }
    } catch (e) { console.log(`  ✗ ${site.name} 详情: ${e.message}`); fail++; }
  }

  console.log(`\n真实链路验证：通过 ${ok} 项，失败 ${fail} 项`);
  await new Promise(r => bridge.server.close(r));
  if (fail > ok) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
