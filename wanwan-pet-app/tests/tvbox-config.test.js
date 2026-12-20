'use strict';
// 单元测试：TVBox / 猫饭配置格式支持。
// 重点：
//   1) TVBox 配置各段被正确解析（sites / plugins / parses / lives / headers / ads）；
//   2) per-host 请求头规则：匹配、合并、持久化、真正落到请求头上；
//   3) 广告域名过滤：命中黑名单的剧集/直链被剔除，且不影响非广告内容；
//   4) 直播清单（M3U）能被晚晚已有的 m3u 类型消费。
// 不访问外网。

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

// 把 ESM 源码打成 CJS 后加载
function loadModule(relPath, globals = {}) {
  const built = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', relPath)],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const mod = new Module(relPath.replace(/\//g, '_') + '.cjs');
  mod._compile(built.outputFiles[0].text, relPath.replace(/\//g, '_') + '.cjs');
  return mod.exports;
}

// ---- 一份贴近真实的 TVBox 配置（结构与实测样本一致，地址为占位） ----
const SAMPLE = {
  spider: 'http://example.com/spider.jpg;md5;abc123',
  sites: [
    { key: 'gszy', name: '光速', type: 1, api: 'https://api.example.com/api.php/provide/vod/', searchable: 1 },
    { key: 'hnzy', name: '红牛', type: 1, api: 'https://www.example2.com/api.php/provide/vod/' },
    { key: 'WexAiGuaZi', name: '瓜子', type: 3, api: 'csp_WexAiGuaZiGuard', searchable: 1 },
    { key: 'MyPan', name: '我的网盘', type: 3, api: 'csp_MyPanGuard' },
    { key: 'Douban', name: '豆瓣', type: 3, api: 'csp_NewDouBanGuard', ext: 'https://cdn.example.com/x.txt' },
  ],
  parses: [
    { name: '王', type: 1, url: 'http://1.2.3.4:7777/api/?key=abc&url=' },
    { name: '二', type: 1, url: 'http://5.6.7.8:880/api/?key=def&url=' },
  ],
  lives: [
    { name: '直播', type: 0, url: 'https://example.com/live' },
  ],
  headers: [
    { host: 'live.example.com', header: { 'User-Agent': 'bingcha/1.1' } },
    { host: '.ads.example.net', header: { 'User-Agent': 'x', Referer: 'https://example.net/' } },
  ],
  ads: ['mozai.4gtv.tv', 'pv.vipwm.cc', 'static-mozai.4gtv.tv'],
  rules: [
    { name: 'proxy', hosts: ['googlevideo.com', 'raw.githubusercontent.com'] },
    { name: '火山嗅探', hosts: ['huoshan.com'], regex: ['item_id='] },
  ],
};

async function main() {
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
  globalThis.location = { search: '' };
  globalThis.localStorage = makeStorage();

  const tvbox = loadModule('tvbox-config.js');
  const headers = loadModule('http-headers.js');
  const cms = loadModule('cms-source.js');

  // ---- 1. TVBox 配置整体解析 ----
  const parsed = tvbox.parseTvboxConfig(JSON.stringify(SAMPLE));
  assert.equal(parsed.ok, true, '应能解析 TVBox 配置');
  assert.equal(parsed.sites.length, 2, '两个 http 采集接口应进 sites');
  assert.ok(parsed.sites.every(s => s.api.startsWith('https://')), 'sites 里都应是 http(s) 地址');
  assert.ok(parsed.sites.some(s => s.name === '光速'), '应保留站点名');
  assert.equal(parsed.plugins.length, 3, '三个 csp_ 插件应进 plugins');
  assert.ok(parsed.plugins.every(p => p.api.startsWith('csp_')), 'plugins 里应是插件标识');
  assert.ok(parsed.plugins.some(p => p.key === 'MyPan'), '插件应带 key');
  assert.equal(parsed.parses.length, 2, '两个解析接口应被识别');
  assert.equal(parsed.lives.length, 1, '一个直播清单应被识别');
  assert.equal(parsed.lives[0].url, 'https://example.com/live', '直播地址应原样保留');
  assert.equal(parsed.headers.length, 2, '两条请求头规则应被识别');
  assert.equal(parsed.ads.length, 3, '三个广告域名应被识别');
  assert.equal(parsed.rules.length, 2, '两条嗅探规则应被记录');
  assert.ok(parsed.spider.includes('spider.jpg'), 'spider 地址应被记录但不执行');

  // ---- 2. 非法输入不崩 ----
  assert.equal(tvbox.parseTvboxConfig('not json').ok, false, '非法 JSON 应返回 ok=false');
  assert.equal(tvbox.parseTvboxConfig('[]').ok, false, '顶层数组应返回 ok=false');
  assert.equal(tvbox.parseTvboxConfig('').ok, false, '空输入应返回 ok=false');

  // ---- 3. 插件标识不会被误当成普通源 ----
  assert.equal(tvbox.isPluginApi('csp_WexAiGuaZiGuard'), true, 'csp_ 前缀识别为插件');
  assert.equal(tvbox.isPluginApi('jar:https://x/a.jar'), true, 'jar: 前缀识别为插件');
  assert.equal(tvbox.isPluginApi('https://x/api.php'), false, 'http 地址不是插件');
  assert.equal(tvbox.usableSites(parsed).length, 2, 'usableSites 只应给出 http 型站点');

  // ---- 4. per-host 请求头规则：匹配与合并 ----
  assert.equal(headers.hostMatches('a.com', 'a.com'), true, '精确匹配');
  assert.equal(headers.hostMatches('a.com', 'b.com'), false, '不匹配');
  assert.equal(headers.hostMatches('.example.com', 'cdn.example.com'), true, '点开头匹配子域');
  assert.equal(headers.hostMatches('.example.com', 'example.com'), true, '点开头也匹配根域');
  assert.equal(headers.hostMatches('*.example.com', 'a.example.com'), true, '通配匹配子域');
  assert.equal(headers.hostMatches('*.example.com', 'a.b.example.com'), false, '通配不跨段');

  // 合并：同 host 后者覆盖
  const merged = headers.extractHeaderRules([
    { host: 'X.com', header: { 'User-Agent': 'A' } },
    { host: 'x.com', header: { 'User-Agent': 'B' } },
  ]);
  assert.equal(merged.length, 2, '两条都应保留（host 归一化为小写）');
  const h1 = headers.headersForUrl('https://x.com/a', merged);
  assert.equal(h1['User-Agent'], 'B', '同 host 后者覆盖前者');

  // 不同 host 各自命中
  const rules2 = headers.extractHeaderRules(SAMPLE.headers);
  const hh = headers.headersForUrl('https://live.example.com/x', rules2);
  assert.equal(hh['User-Agent'], 'bingcha/1.1', '专用 UA 应命中');
  assert.equal(hh.Referer, undefined, 'Referer 不该串到别的 host');

  // ---- 5. 请求头规则持久化 ----
  headers.saveHeaderRules(rules2);
  const loaded = headers.loadHeaderRules();
  assert.equal(loaded.length, 2, '规则应持久化');
  assert.equal(headers.headersForUrl('https://live.example.com/x')['User-Agent'], 'bingcha/1.1',
    '不传 rules 时应能从存储里读到');
  headers.clearHeaderRules();
  assert.equal(headers.loadHeaderRules().length, 0, '清空后应为空');

  // ---- 6. 危险请求头被拒 ----
  const dirty = headers.extractHeaderRules([
    { host: 'x.com', header: { Host: 'evil.com', 'Content-Length': '10', 'User-Agent': 'ok', Referer: '' } },
  ]);
  assert.equal(dirty.length, 1, 'host 本身有效，规则保留');
  assert.equal(dirty[0].header.Host, undefined, 'Host 头应被拒');
  assert.equal(dirty[0].header['Content-Length'], undefined, 'Content-Length 应被拒');
  assert.equal(dirty[0].header.Referer, undefined, '空值头应被拒');
  assert.equal(dirty[0].header['User-Agent'], 'ok', '正常头应保留');

  // ---- 7. 广告域名过滤 ----
  assert.equal(tvbox.isAdHost('https://pv.vipwm.cc/x.m3u8', SAMPLE.ads), true, '精确命中广告域名');
  assert.equal(tvbox.isAdHost('https://a.pv.vipwm.cc/x.m3u8', SAMPLE.ads), true, '广告域名子域也应命中');
  assert.equal(tvbox.isAdHost('https://good.com/x.m3u8', SAMPLE.ads), false, '正常域名不命中');
  const filtered = tvbox.filterAdUrls(
    ['https://good.com/a.m3u8', 'https://pv.vipwm.cc/b.m3u8', 'https://good2.com/c.mp4'],
    SAMPLE.ads);
  assert.equal(filtered.length, 2, '广告直链应被剔除');
  assert.ok(filtered.every(u => !u.includes('vipwm')), '剩下的都不该是广告');
  assert.equal(tvbox.filterAdUrls(['https://good.com/a.m3u8'], []).length, 1, '无黑名单时不过滤');

  // ---- 8. 广告域名持久化 + 详情剧集过滤 ----
  cms.saveAdDomains(SAMPLE.ads);
  assert.equal(cms.loadAdDomains().length, 3, '广告域名应持久化');
  const vod = {
    vod_play_from: '线路A$$线路B',
    vod_play_url: '第1集$https://good.com/a.m3u8#第2集$https://pv.vipwm.cc/ad.m3u8$$正片$https://good2.com/p.mp4',
  };
  const srcs = cms.parsePlaySources(vod);
  const eps = srcs.flatMap(s => s.episodes);
  assert.equal(eps.length, 2, '广告那一集应被剔除（3 → 2）');
  assert.ok(eps.every(e => !e.url.includes('vipwm')), '剩下的都不该是广告链接');
  assert.equal(srcs.length, 2, '两条线路都还有内容，都应保留');
  cms.clearAdDomains();
  assert.equal(cms.parsePlaySources(vod).flatMap(s => s.episodes).length, 3, '清空黑名单后应不过滤');

  // ---- 9. 直播清单能被已有的 m3u 类型消费 ----
  const m3u = [
    '#EXTM3U',
    '#EXTINF:-1,央视频道',
    '#EXTGRP:央视频道',
    'CCTV-1,http://183.129.255.66:8480/hls/1/index.m3u8',
    'CCTV-1,http://112.123.243.37:50085/tsfile/live/0001_1.m3u8?key=txiptv',
  ].join('\n');
  // 晚晚的 m3u 解析器：三种写法都要能解析
  const parsedStandard = cms.parseM3uList([
    '#EXTM3U',
    '#EXTINF:-1,标准标题',
    '#EXTGRP:分组A',
    'http://a.com/1.m3u8',
  ].join('\n'));
  assert.equal(parsedStandard.length, 1, '标准 M3U 应解析出 1 条');
  assert.equal(parsedStandard[0].vod_name, '标准标题', '标准 M3U 标题应取自 #EXTINF');
  assert.equal(parsedStandard[0].vod_remarks, '分组A', '标准 M3U 分组应取自 #EXTGRP');
  assert.ok(parsedStandard[0].vod_play_url.includes('a.com/1.m3u8'), '标准 M3U 播放地址应保留');

  // TVBox 直播清单写法："标题,URL" + #genre#
  const parsedLive = cms.parseM3uList(m3u);
  assert.equal(parsedLive.length, 2, '"标题,URL" 写法应解析出 2 条');
  assert.equal(parsedLive[0].vod_name, 'CCTV-1', '直播条目名称应取逗号前');
  assert.ok(parsedLive[0].vod_play_url.includes('183.129.255.66'), '直播条目地址应取逗号后');
  assert.ok(parsedLive[1].vod_play_url.includes('key=txiptv'), '带 query 的地址应完整保留');
  assert.equal(parsedLive[0].vod_remarks, '央视频道', '#genre# 应作为分组');

  // "#genre#" 出现在行尾（"分组名,#genre#"）是 TVBox 直播清单的真实写法
  const parsedLive2 = cms.parseM3uList([
    '📺央视频道,#genre#',
    'CCTV-1,http://a.com/1.m3u8',
    'CCTV-2,http://a.com/2.m3u8',
    '🎬卫视,#genre#',
    '湖南卫视,http://a.com/3.m3u8',
  ].join('\n'));
  assert.equal(parsedLive2.length, 3, '三行都应解析出条目');
  assert.equal(parsedLive2[0].vod_remarks, '📺央视频道', '行尾 #genre# 应识别为分组名');
  assert.equal(parsedLive2[1].vod_remarks, '📺央视频道', '同组后续条目应延续分组');
  assert.equal(parsedLive2[2].vod_remarks, '🎬卫视', '换组后分组应更新');

  // 逗号在 URL 里（query 参数）不应被误切
  const parsedQuery = cms.parseM3uList('频道A,http://a.com/x.m3u8?a=1,2&b=3');
  assert.equal(parsedQuery.length, 1, '带逗号 query 的行仍应解析');
  assert.ok(parsedQuery[0].vod_play_url.includes('a=1,2&b=3'), 'URL 里的逗号应保留');

  const addRes = cms.addSource('直播', parsed.lives[0].url, { type: 'm3u' });
  assert.equal(addRes.ok, true, '直播地址应能作为 m3u 片单源加入');
  assert.equal(addRes.source.type, 'm3u', '类型应为 m3u');

  // ---- 10. 插件源依然被 addSource 拒绝 ----
  const bad = cms.addSource('插件源', 'csp_WexAiGuaZiGuard', { type: 'cms' });
  assert.equal(bad.ok, false, 'csp_ 标识不是合法采集接口地址，应添加失败');

  console.log('tvbox-config: 52 assertions passed');
}

main().catch(err => { console.error(err); process.exit(1); });
