'use strict';
// 端到端验证：启动桥服务 → 用晚晚前端真实的 cms-source.js（type='bridge' 分支）消费它。
// 验证的是「前端零改动」这个核心结论。
//
// 用例自带一个本地假 CMS 站（苹果CMS V10 协议），不依赖外网：
//   外网站点会变（分类表不同、条目会下架、偶发空响应），进门禁的测试必须自给自足。
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');
const { createServer } = require('../desktop/cms-bridge.js');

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

/** 起一个假的苹果CMS 采集站，行为对齐真实站点：class 分类表 + list/detail/search。 */
function startFakeCms() {
  const items = [
    { vod_id: '101', vod_name: '测试电影一', type_id: 1, type_name: '电影', vod_pic: 'https://img/1.jpg', vod_remarks: 'HD', vod_year: '2026', vod_area: '大陆', vod_content: '简介一', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/1.m3u8#第2集$https://cdn.test/2.m3u8' },
    { vod_id: '102', vod_name: '测试剧集二', type_id: 2, type_name: '连续剧', vod_pic: 'https://img/2.jpg', vod_remarks: '更新至8集', vod_year: '2025', vod_area: '香港', vod_content: '简介二', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/3.m3u8' },
    { vod_id: '103', vod_name: '测试综艺三', type_id: 3, type_name: '综艺', vod_pic: 'https://img/3.jpg', vod_remarks: '更新至3期', vod_year: '2026', vod_area: '大陆', vod_content: '简介三', vod_play_from: 'lineA', vod_play_url: '第1期$https://cdn.test/4.m3u8' },
  ];
  const classes = [
    { type_id: 1, type_name: '电影' },
    { type_id: 2, type_name: '连续剧' },
    { type_id: 3, type_name: '综艺' },
    { type_id: 4, type_name: '动漫' },
    { type_id: 6, type_name: '动作片' },
    { type_id: 7, type_name: '喜剧片' },
    { type_id: 13, type_name: '国产剧' },
    { type_id: 25, type_name: '大陆综艺' },
    { type_id: 29, type_name: '国产动漫' },
  ];
  // 苹果CMS 的 class 表是「一级 + 二级混排」扁平表；条目 type_id 指向二级分类。
  // 站点按 t=<二级分类id> 返回该分类内容。
  const byTypeId = {
    1: [{ vod_id: '101', vod_name: '测试电影一', type_id: 1, type_name: '电影', vod_pic: 'https://img/1.jpg', vod_remarks: 'HD', vod_year: '2026', vod_area: '大陆', vod_content: '简介一', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/1.m3u8#第2集$https://cdn.test/2.m3u8' }],
    6: [{ vod_id: '201', vod_name: '测试动作片', type_id: 6, type_name: '动作片', vod_pic: '', vod_remarks: '', vod_year: '2026', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/5.m3u8' }],
    7: [{ vod_id: '202', vod_name: '测试喜剧片', type_id: 7, type_name: '喜剧片', vod_pic: '', vod_remarks: '', vod_year: '2026', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/6.m3u8' }],
    2: [{ vod_id: '102', vod_name: '测试剧集二', type_id: 2, type_name: '连续剧', vod_pic: 'https://img/2.jpg', vod_remarks: '更新至8集', vod_year: '2025', vod_area: '香港', vod_content: '简介二', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/3.m3u8' }],
    13: [{ vod_id: '203', vod_name: '测试国产剧', type_id: 13, type_name: '国产剧', vod_pic: '', vod_remarks: '', vod_year: '2025', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/7.m3u8' }],
    3: [{ vod_id: '103', vod_name: '测试综艺三', type_id: 3, type_name: '综艺', vod_pic: 'https://img/3.jpg', vod_remarks: '更新至3期', vod_year: '2026', vod_area: '大陆', vod_content: '简介三', vod_play_from: 'lineA', vod_play_url: '第1期$https://cdn.test/4.m3u8' }],
    25: [{ vod_id: '204', vod_name: '测试大陆综艺', type_id: 25, type_name: '大陆综艺', vod_pic: '', vod_remarks: '', vod_year: '2026', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1期$https://cdn.test/8.m3u8' }],
    4: [{ vod_id: '104', vod_name: '测试动漫四', type_id: 4, type_name: '动漫', vod_pic: '', vod_remarks: '', vod_year: '2026', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/9.m3u8' }],
    29: [{ vod_id: '205', vod_name: '测试国产动漫', type_id: 29, type_name: '国产动漫', vod_pic: '', vod_remarks: '', vod_year: '2026', vod_area: '', vod_content: '', vod_play_from: 'lineA', vod_play_url: '第1集$https://cdn.test/10.m3u8' }],
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ac = url.searchParams.get('ac') || 'list';
    const t = url.searchParams.get('t');
    let payload;
    if (ac === 'list') {
      // 带 t 时只返回该二级分类的内容；不带 t 返回全量
      const rows = t != null && t !== '' ? (byTypeId[String(t)] || []) : Object.values(byTypeId).flat();
      payload = { code: 1, total: rows.length, class: classes, list: rows };
    } else if (ac === 'detail') {
      const ids = String(url.searchParams.get('ids') || '').split(',');
      payload = { code: 1, list: Object.values(byTypeId).flat().filter(v => ids.includes(String(v.vod_id))) };
    } else if (ac === 'videolist') {
      const wd = String(url.searchParams.get('wd') || '');
      payload = { code: 1, total: items.length, list: Object.values(byTypeId).flat().filter(v => v.vod_name.includes(wd)) };
    } else {
      payload = { code: 1, list: [] };
    }
    const body = JSON.stringify(payload);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        api: `http://127.0.0.1:${server.address().port}/api.php/provide/vod/`,
        stop: () => new Promise(r => server.close(r)),
      });
    });
  });
}

async function main() {
  const cms = await loadCms();
  const fake = await startFakeCms();
  console.log('假 CMS 站已启动:', fake.api);

  // 起桥服务，端口用 0 让系统分配，避免和真实服务撞端口
  const bridge = createServer();
  // 用假站替换站点表（桥服务的站点表来自 cms-bridge-sites.json，这里只测协议）
  bridge.sites.length = 0;
  const added = bridge.addSite({ key: 'fake', name: '假站', kind: 'cms', api: fake.api });
  assert.equal(added.ok, true, 'addSite 应成功: ' + added.error);
  await new Promise((resolve, reject) => {
    bridge.server.once('error', reject);
    bridge.server.listen(0, '127.0.0.1', resolve);
  });
  const port = bridge.server.address().port;
  const base = `http://127.0.0.1:${port}`;
  console.log('桥服务已启动:', base, '站点数:', bridge.sites.length);

  try {
    // ---- 1. 健康检查 ----
    const health = await (await fetch(base + '/v1/health')).json();
    assert.equal(health.ok, true, '健康检查应返回 ok');
    assert.ok(Array.isArray(health.sites) && health.sites.length > 0, '健康检查应列出站点');
    console.log('✓ /v1/health 站点数 =', health.sites.length);

    // ---- 2. 前端 addSource：把桥地址加成 bridge 型源 ----
    const src = cms.addSource('桥接测试源', `${base}/site/fake/`, { type: 'bridge' });
    assert.equal(src.ok, true, '添加 bridge 源应成功: ' + src.error);
    assert.equal(src.source.type, 'bridge');
    assert.equal(src.source.api, `${base}/site/fake/`, 'bridge 地址应保持路径形式');
    console.log('✓ addSource 成功, api =', src.source.api);

    // ---- 3. 前端 fetchList（type='bridge' 分支）----
    const r = await cms.fetchList(src.source, { typeId: 1, pg: 1, pagesize: 10, timeout: 20000 });
    assert.ok(!r.error, '列表不应报错: ' + r.error);
    assert.ok(r.list.length > 0, '列表应有数据');
    console.log('✓ fetchList 拿到', r.list.length, '条; 首条:', r.list[0].vod_name);

    // ---- 3b. 分类归组：一级+二级混排的 class 表应被正确归到四个通用分类 ----
    // 前端约定 movie=1 / tv=2 / anime=3 / variety=4（cms-source.js 的 DEFAULT_TYPES）
    // movie → 电影系（动作片/喜剧片…）；tv → 剧集系（国产剧…）
    // anime → 动漫系（国产动漫…）；variety → 综艺系（大陆综艺…）
    const expect = {
      1: ['测试电影一', '测试动作片', '测试喜剧片'],
      2: ['测试剧集二', '测试国产剧'],
      3: ['测试动漫四', '测试国产动漫'],
      4: ['测试综艺三', '测试大陆综艺'],
    };
    for (const [t, wanted] of Object.entries(expect)) {
      const r2 = await cms.fetchList(src.source, { typeId: Number(t), pg: 1, pagesize: 20, timeout: 20000 });
      assert.ok(!r2.error, '分类 ' + t + ' 不应报错: ' + r2.error);
      const got = r2.list.map(v => v.vod_name);
      for (const w of wanted) {
        assert.ok(got.includes(w), `分类 t=${t} 应包含「${w}」，实际: ${got.join(',')}`);
      }
      // 不应混入别的分类
      const foreign = Object.entries(expect)
        .filter(([k]) => k !== t)
        .flatMap(([, v]) => v);
      const leaked = got.filter(g => foreign.includes(g));
      assert.equal(leaked.length, 0, `分类 t=${t} 不应混入其它分类，实际混入: ${leaked.join(',')}`);
      console.log(`✓ 分类过滤生效 (t=${t}): ${got.join(', ')}`);
    }

    // ---- 4. 前端 parseListItem → 卡片结构 ----
    const item = cms.parseListItem(r.list[0], src.source);
    assert.ok(item, '应能解析成卡片');
    assert.ok(item.id, '卡片应有 id');
    assert.ok(item.title, '卡片应有标题');
    assert.equal(item.sourceId, src.source.id);
    assert.ok(item.playUrl.startsWith('cms://'), '卡片应带 cms:// 伪协议');
    console.log('✓ parseListItem:', item.title, '| meta:', item.meta);

    // ---- 5. 前端 fetchDetail（type='bridge' 分支）----
    const d = await cms.fetchDetail(src.source, r.list[0].vod_id, { timeout: 20000 });
    assert.ok(!d.error, '详情不应报错: ' + d.error);
    assert.ok(d.info, '详情应有内容');
    console.log('✓ fetchDetail:', d.info.title, '| 线路数:', d.info.sources.length);

    // ---- 6. 前端 parseDetail 已把 vod_play_from/url 拆成结构化剧集 ----
    const plays = d.info.sources;
    assert.ok(plays.length > 0, '应能拆出播放源');
    assert.ok(plays[0].episodes.length > 0, '应有剧集');
    console.log('✓ parseDetail.sources: 源', plays.length, '个, 首源剧集', plays[0].episodes.length, '集');
    console.log('   首集:', plays[0].episodes[0].name, '→', plays[0].episodes[0].url.slice(0, 70));

    // 播放地址必须是可播的直链或播放页
    const ep = plays[0].episodes[0];
    assert.ok(/^https?:\/\//.test(ep.url), '剧集地址应是 http(s) 链接');
    console.log('✓ 剧集地址格式正确:', /m3u8|mp4/i.test(ep.url) ? '直链(m3u8/mp4)' : '网页播放地址');

    // ---- 7. 前端 search（type='bridge' 分支）----
    const s = await cms.search('测试', { sources: [src.source], limit: 5, timeout: 20000 });
    assert.ok(s.list.length > 0, '搜索应有结果');
    console.log('✓ search 命中', s.list.length, '条; 首条:', s.list[0].title);

    // ---- 8. 未知站点应 404 ----
    const bad = await fetch(`${base}/site/nope/?action=list`);
    assert.equal(bad.status, 404, '未知站点应 404');
    console.log('✓ 未知站点返回 404');

    // ---- 9. CORS 头（纯 Web 端需要）----
    const cors = bad.headers.get('access-control-allow-origin');
    assert.equal(cors, '*', '应有 CORS 头');
    console.log('✓ CORS 头:', cors);

    // ---- 10. 无 action 参数时默认 list ----
    const dflt = await (await fetch(`${base}/site/fake/`)).json();
    assert.ok(Array.isArray(dflt.list) && dflt.list.length > 0, '默认应返回列表');
    console.log('✓ 默认 action=list 可用');

    console.log('\ncms-bridge 端到端验证全部通过');
  } finally {
    await new Promise(r => bridge.server.close(r));
    await fake.stop();
  }
}

main().catch(err => { console.error('FAILED:', err && err.stack || err); process.exit(1); });
