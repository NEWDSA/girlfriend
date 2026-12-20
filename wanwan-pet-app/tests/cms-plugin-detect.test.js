'use strict';
// 单元测试：清单里的爬虫插件源（csp_XXX / jar:xxx）识别与回传。
// 重点：
//   1) 插件源不能被当成普通采集接口直接加入（那样是死源）；
//   2) 但也不能被静默丢弃，要收集出来供「挂到解析桥」用；
//   3) http(s) 接口的识别与导入不受影响。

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

async function main() {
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
  const cms = mod.exports;

  // ---- 1. 从真实 TVBox 配置结构里提取：插件源被收集，http 接口正常提取 ----
  const manifest = {
    spider: 'http://example.com/spider.jpg;md5;abc',
    sites: [
      { key: 'WexAiGuaZi', name: '瓜子', type: 3, api: 'csp_WexAiGuaZiGuard', searchable: 1 },
      { key: 'AiNewHuaJuan', name: '花卷', type: 3, api: 'csp_AiNewHuaJuanGuard', searchable: 1 },
      { key: 'gszy', name: '光速', type: 1, api: 'https://api.guangsuapi.com/api.php/provide/vod/', searchable: 1 },
      { key: 'hnzy', name: '红牛', type: 1, api: 'https://www.hongniuzy2.com/api.php/provide/vod/' },
    ],
    parses: [
      { name: '王', type: 1, url: 'http://1.2.3.4:7777/api/?key=xxx&url=' },
    ],
  };

  const found = cms.extractApisFromManifest(JSON.stringify(manifest));
  assert.equal(found.length, 2, '只有 2 个 http 接口应被当作普通片源提取');
  assert.ok(found.every(s => /^https?:/.test(s.api)), '提取出的都应是 http(s) 地址');
  assert.ok(found.some(s => s.api.includes('guangsuapi')), '光速接口应被提取');
  assert.ok(found.some(s => s.api.includes('hongniuzy2')), '红牛接口应被提取');

  // ---- 2. 插件源被收集到 plugins，不当死源丢弃 ----
  const plugins = found.plugins || [];
  assert.equal(plugins.length, 2, '两个 csp_ 插件源应被收集');
  assert.ok(plugins.every(p => /^csp_/.test(p.api)), '收集到的应是插件标识');
  assert.ok(plugins.some(p => p.key === 'WexAiGuaZi'), '插件应带上清单里的 key');
  assert.ok(plugins.some(p => p.name === '花卷'), '插件应带上清单里的名字');
  assert.equal(found.unsupported, 2, '插件源计入 unsupported（它们确实不是采集接口）');

  // ---- 3. jar: 形式也识别为插件 ----
  const jarFound = cms.extractApisFromManifest(JSON.stringify([
    { name: 'jar源', api: 'jar:https://example.com/a.jar' },
  ]));
  assert.equal((jarFound.plugins || []).length, 1, 'jar: 形式应识别为插件');
  assert.equal(jarFound.length, 0, 'jar: 源不应被当作普通片源');

  // ---- 4. importSources 不把插件当片源加入，但回传插件列表 ----
  const before = cms.loadSources().length;
  const imp = cms.importSources(JSON.stringify(manifest));
  assert.equal(imp.ok, true, '导入应成功: ' + imp.error);
  assert.equal(imp.count, 2, '只应导入 2 个 http 接口');
  assert.equal(cms.loadSources().length, before + 2, '本地源数量只应增加 2');
  assert.equal((imp.plugins || []).length, 2, '导入结果应回传插件列表');

  // ---- 5. 插件源不会被 addSource 当成合法地址 ----
  const bad = cms.addSource('插件源', 'csp_WexAiGuaZiGuard', { type: 'cms' });
  assert.equal(bad.ok, false, 'csp_ 标识不是合法采集接口地址，应添加失败');

  console.log('cms-plugin-detect: 12 assertions passed');
}

main().catch(err => { console.error(err); process.exit(1); });
