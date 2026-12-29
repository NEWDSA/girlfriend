'use strict';
// 大肥鱼 · 自建片源解析桥
//
// 作用：把「爬虫插件型」片源（TVBox 配置里的 csp_XXX）转成大肥鱼已支持的
// bridge 协议，对外只暴露标准 vod JSON，大肥鱼前端无需任何改动即可消费。
//
// 协议（与 wanwan-pet/src/cms-source.js 的 type='bridge' 分支严格对齐）：
//   GET /site/<key>/?action=list&t=<分类>&pg=1&pagesize=40
//   GET /site/<key>/?action=detail&id=<vodId>
//   GET /site/<key>/?action=search&wd=<关键词>
//   返回 { list: [ { vod_id, vod_name, vod_pic, vod_remarks, vod_year,
//                     vod_area, type_name, vod_content,
//                     vod_play_from, vod_play_url } ] }
//
// 设计约束：
//   - 站点标识放在路径（/site/<key>/）而不是 query —— 前端 normalizeSourceUrl
//     对 bridge 类型会清空 query 并补尾 '/'，放 query 会被改坏。
//   - 不内置任何站点地址。地址表由使用者填入自己的配置文件；
//     程序只做通用协议解析与转发，不判断内容。
//   - 不执行任何第三方插件 / jar / 脚本，只做普通 HTTP 采集。
const http = require('http');
const https = require('https');
const { URL } = require('url');
const path = require('path');

const DEFAULT_PORT = 8899;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const REQUEST_TIMEOUT_MS = 15000;
const MAX_BODY = 12 * 1024 * 1024;

// 分类 id → 前端 DEFAULT_TYPES 的约定（movie/tv/anime/variety）
const TYPE_MOVIE = 1, TYPE_TV = 2, TYPE_ANIME = 3, TYPE_VARIETY = 4;

// ---------- 站点表 ----------
// 由使用者填写。kind 目前支持 'cms'（苹果CMS V10 provide/vod）。
// 配置来源：同目录下的 sites.json（若存在），否则用空表。
const SITES_FILE = path.join(__dirname, 'cms-bridge-sites.json');

function loadSites() {
  const fs = require('fs');
  try {
    const raw = fs.readFileSync(SITES_FILE, 'utf8').replace(/^\ufeff/, '');
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.filter(s => s && s.key && s.api).map(s => ({
      key: String(s.key),
      name: String(s.name || s.key).slice(0, 40),
      kind: s.kind === 'json' ? 'json' : 'cms',
      api: String(s.api),
      typeId: s.typeId && typeof s.typeId === 'object' ? s.typeId : null,
      isAdult: !!s.isAdult,
    }));
  } catch { return []; }
}

// ---------- HTTP 抓取 ----------
function httpGet(url, timeoutMs = REQUEST_TIMEOUT_MS, depth = 0) {
  return new Promise((resolve, reject) => {
    if (depth > 3) return reject(new Error('too-many-redirects'));
    let u;
    try { u = new URL(url); } catch (e) { return reject(new Error('bad-url')); }
    const mod = u.protocol === 'http:' ? http : https;
    const started = Date.now();
    const req = mod.request({
      method: 'GET',
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + (u.search || ''),
      headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,*/*' },
      timeout: timeoutMs,
      rejectUnauthorized: false,
    }, res => {
      // 跟随重定向（最多 3 跳）
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        let next;
        try { next = new URL(res.headers.location, url).href; } catch { return reject(new Error('bad-redirect')); }
        return httpGet(next, timeoutMs, depth + 1).then(resolve, reject);
      }
      let body = '';
      res.setEncoding('utf8');
      res.on('data', d => {
        body += d;
        if (body.length > MAX_BODY) { req.destroy(new Error('body-too-large')); }
      });
      res.on('end', () => resolve({ body, status: res.statusCode, ms: Date.now() - started }));
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', e => reject(new Error(e.code || e.message || 'net-error')));
    req.end();
  });
}

function buildUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params || {})) {
    if (v != null && v !== '') u.searchParams.set(k, String(v));
  }
  return u.toString();
}

// ---------- 苹果CMS 适配器 ----------
// list:   ?ac=list&pg=N&pagesize=M
// detail: ?ac=detail&ids=<id>
// search: ?ac=videolist&wd=<词>
//
// 分类过滤的坑（实测）：
//   苹果CMS 的 class 表是「一级 + 二级混排」的扁平表（实测 63 项，如 1:电影 2:连续剧
//   3:综艺 4:动漫 6:动作片 25:大陆综艺 29:国产动漫 …），条目 type_id 指向二级分类
//   （如 25:大陆综艺、54:女频恋爱），与一级 id 不对应，不能拿一级 id 直接过滤条目。
//   而且实测 wujinapi 带 t=1..4 与不带 t 返回同一批全量数据 —— 站点侧的分类过滤并不可靠。
//   所以这里不依赖站点过滤：先拉一次 class 表 → 按名字把二级分类归到四个通用分类
//   → 再用归组出的二级 id 逐个向站点请求该分类的内容，本地合并去重。
const CLASS_CACHE_MS = 10 * 60 * 1000;
const classCache = new Map();   // site.key|api → { classes, ts }
// 各二级分类的内容缓存：site.api|tid → { list, ts }
// 分类请求要打站点多次（每个二级分类一次），站点对高频请求敏感，
// 缓存一下能显著减少请求数，也避免并发打满被限流。
const LIST_CACHE_MS = 3 * 60 * 1000;
const listCache = new Map();

async function fetchClasses(site) {
  const ck = site.key + '|' + site.api;
  const hit = classCache.get(ck);
  if (hit && Date.now() - hit.ts < CLASS_CACHE_MS) return hit.classes;
  const r = await httpGet(buildUrl(site.api, { ac: 'list', pg: 1, pagesize: 1 }));
  const data = JSON.parse(r.body);
  const classes = Array.isArray(data.class) ? data.class : [];
  classCache.set(ck, { classes, ts: Date.now() });
  return classes;
}

async function cmsList(site, { typeId, pg, pagesize }) {
  const typeKey = keyOfType(typeId);
  const classes = await fetchClasses(site);
  const wanted = pickTypeIds(site, typeKey, classes);

  // 站点表显式配置了分类映射，或 class 表没给出可用分组 → 退回全量列表
  if (!wanted || !wanted.length) {
    const r = await httpGet(buildUrl(site.api, { ac: 'list', pg: pg || 1, pagesize: pagesize || 40 }));
    const data = JSON.parse(r.body);
    if (!data || !Array.isArray(data.list)) throw new Error('返回格式不是采集接口 JSON');
    return { list: data.list, total: Number(data.total || 0), classes };
  }

  // 用归组出的二级分类 id 请求该分类内容，合并去重后取够 pagesize 条。
  // 并发要克制：实测并发 8 打同一站点会被限流（大量 fetch failed），
  // 所以限制并发为 3，失败时退避重试一次。
  const seen = new Set();
  const merged = [];
  const limit = Math.max(1, Math.min(3, wanted.length));
  let cursor = 0;
  const fetchTypeRows = async (tid) => {
    const ck = site.key + '|' + site.api + '|' + tid + '|' + (pg || 1) + '|' + (pagesize || 40);
    const hit = listCache.get(ck);
    if (hit && Date.now() - hit.ts < LIST_CACHE_MS) return hit.list;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const r = await httpGet(buildUrl(site.api, { ac: 'list', pg: pg || 1, pagesize: pagesize || 40, t: tid }), 20000);
        const data = JSON.parse(r.body);
        const rows = Array.isArray(data.list) ? data.list : [];
        listCache.set(ck, { list: rows, ts: Date.now() });
        return rows;
      } catch (e) {
        if (attempt === 0) await new Promise(r => setTimeout(r, 400));  // 退避后重试
      }
    }
    return [];
  };
  const worker = async () => {
    while (cursor < wanted.length && merged.length < pagesize) {
      const tid = wanted[cursor++];
      const rows = await fetchTypeRows(tid);
      for (const v of rows) {
        const key = String((v && v.vod_id) || '');
        if (!key || seen.has(key)) continue;
        seen.add(key);
        merged.push(v);
        if (merged.length >= pagesize) break;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, wanted.length) }, worker));
  // 一个二级分类都没取到 → 退回全量，不要给用户空页面
  if (!merged.length) {
    const r = await httpGet(buildUrl(site.api, { ac: 'list', pg: pg || 1, pagesize: pagesize || 40 }));
    const data = JSON.parse(r.body);
    if (!data || !Array.isArray(data.list)) throw new Error('返回格式不是采集接口 JSON');
    return { list: data.list, total: Number(data.total || 0), classes };
  }
  return { list: merged, total: merged.length, classes };
}

async function cmsDetail(site, id) {
  const r = await httpGet(buildUrl(site.api, { ac: 'detail', ids: id }));
  const data = JSON.parse(r.body);
  if (!data || !Array.isArray(data.list) || !data.list.length) throw new Error('详情为空');
  return data.list[0];
}

async function cmsSearch(site, wd) {
  const r = await httpGet(buildUrl(site.api, { ac: 'videolist', wd }));
  const data = JSON.parse(r.body);
  if (!data || !Array.isArray(data.list)) throw new Error('搜索返回格式不对');
  return data.list;
}

// 前端传入的通用分类 id → 通用分类 key
function keyOfType(typeId) {
  if (typeId === TYPE_TV) return 'tv';
  if (typeId === TYPE_ANIME) return 'anime';
  if (typeId === TYPE_VARIETY) return 'variety';
  return 'movie';
}

// 通用分类 → 该站的真实 type_id 列表。
// 优先用站点表里显式配置的映射；否则按 class 表的分类名做关键词匹配。
const TYPE_KEYWORDS = {
  movie: ['电影', '影视', 'movie'],
  tv: ['连续剧', '电视剧', '剧集', '电视', 'tv'],
  anime: ['动漫', '动画', 'anime', '番剧'],
  variety: ['综艺', '娱乐', 'variety', '真人秀'],
};

// 二级分类名 → 一级归属关键词。
const SUBTYPE_PARENT = [
  { words: ['电影', '片'], parent: 'movie' },
  { words: ['剧', 'tv'], parent: 'tv' },
  { words: ['动漫', '动画', '番剧'], parent: 'anime' },
  { words: ['综艺', '娱乐', '真人秀'], parent: 'variety' },
];

// 这些词表示「解说/花絮/预告」等非正片内容，不应算进正片分类
const EXCLUDE_WORDS = ['解说', '花絮', '预告', '资讯', '公告', '头条', '赛事', '篮球', '足球', '演唱会', '写真', '课堂', '三级', '伦理'];

function pickTypeIds(site, typeKey, classes) {
  if (site.typeId && typeof site.typeId === 'object') {
    const v = site.typeId[typeKey];
    if (v != null && v !== '') return Array.isArray(v) ? v : [v];
  }
  if (!Array.isArray(classes) || !classes.length) return null;
  const groups = groupTypeIds(classes);
  const hit = groups[typeKey] || [];
  return hit.length ? hit : null;
}

/** 把 class 表的扁平分类按名字归到四个通用分类。
 *  苹果CMS 的 class 表是「一级 + 二级混排」的扁平表（实测 63 项，如 1:电影 2:连续剧
 *  3:综艺 4:动漫 6:动作片 7:喜剧片 13:国产剧 25:大陆综艺 29:国产动漫 …），
 *  而条目的 type_id 指向二级分类（如 25:大陆综艺、54:女频恋爱），两者 id 不对应，
 *  不能拿一级 id 直接过滤条目。
 *  做法：先用关键词找出一级分类名，再把二级分类按名字归属到该一级，
 *  收集二级 id 全集后用 t 参数向站点请求该分类的内容。 */
function groupTypeIds(classes) {
  const groups = { movie: [], tv: [], anime: [], variety: [] };
  const names = [];
  for (const c of classes || []) {
    const id = c && (c.type_id != null ? c.type_id : c.id);
    const name = String((c && (c.type_name || c.name)) || '').trim();
    if (id == null || id === '' || !name) continue;
    // 解说/花絮/预告等非正片分类直接排除
    if (EXCLUDE_WORDS.some(w => name.includes(w))) continue;
    names.push({ id: String(id), name });
  }
  // 一级分类：名字里直接含通用关键词
  for (const n of names) {
    for (const [key, words] of Object.entries(TYPE_KEYWORDS)) {
      if (words.some(w => n.name.includes(w))) {
        if (!groups[key].includes(n.id)) groups[key].push(n.id);
        break;
      }
    }
  }
  // 二级分类：名字含父级特征词（「动作片」→电影、「国产剧」→剧集、
  // 「国产动漫」→动漫、「大陆综艺」→综艺）
  for (const n of names) {
    if (Object.values(groups).some(g => g.includes(n.id))) continue;
    for (const rule of SUBTYPE_PARENT) {
      if (rule.words.some(w => n.name.includes(w))) {
        if (!groups[rule.parent].includes(n.id)) groups[rule.parent].push(n.id);
        break;
      }
    }
  }
  return groups;
}

// ---------- 输出归一化 ----------
// 目标：产出与大肥鱼 parseListItem / parseDetail 完全兼容的 vod 对象。
function toVod(v, i) {
  if (!v || typeof v !== 'object') return null;
  const pick = (...keys) => {
    for (const k of keys) { const x = v[k]; if (x != null && x !== '') return x; }
    return '';
  };
  const id = pick('vod_id', 'id', 'vodId');
  const title = pick('vod_name', 'name', 'title');
  if (!id && !title) return null;
  return {
    vod_id: String(id || title || ('v_' + i)),
    vod_name: String(title || '未命名'),
    vod_pic: String(pick('vod_pic', 'pic', 'poster', 'cover')),
    vod_remarks: String(pick('vod_remarks', 'remarks', 'note')),
    vod_year: String(pick('vod_year', 'year')),
    vod_area: String(pick('vod_area', 'area')),
    type_name: String(pick('type_name', 'type')),
    vod_content: String(pick('vod_content', 'content', 'desc')),
    vod_director: String(pick('vod_director', 'director')),
    vod_actor: String(pick('vod_actor', 'actor')),
    vod_play_from: String(pick('vod_play_from', 'play_from') || '播放源'),
    vod_play_url: String(pick('vod_play_url', 'play_url')),
  };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    // 大肥鱼的纯 Web 端会被 CORS 拦；桌面端走主进程、安卓走原生，均不受限。
    // 这里放开是为了让三端行为一致。
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

// ---------- 请求处理 ----------
async function handleSite(site, url, res) {
  const action = url.searchParams.get('action') || 'list';
  try {
    if (action === 'list') {
      const typeId = Number(url.searchParams.get('t') || TYPE_MOVIE);
      const pg = Number(url.searchParams.get('pg') || 1);
      const pagesize = Number(url.searchParams.get('pagesize') || 40);
      const r = await cmsList(site, { typeId, pg, pagesize });
      const list = r.list.map(toVod).filter(Boolean);
      sendJson(res, 200, { list, total: r.total, page: pg, site: site.name });
      return;
    }
    if (action === 'detail') {
      const id = url.searchParams.get('id') || '';
      if (!id) { sendJson(res, 400, { list: [], error: 'need-id' }); return; }
      const v = await cmsDetail(site, id);
      const vod = toVod(v, 0);
      sendJson(res, 200, { list: vod ? [vod] : [] });
      return;
    }
    if (action === 'search') {
      const wd = url.searchParams.get('wd') || '';
      if (!wd) { sendJson(res, 400, { list: [], error: 'need-wd' }); return; }
      const arr = await cmsSearch(site, wd);
      sendJson(res, 200, { list: arr.map(toVod).filter(Boolean) });
      return;
    }
    sendJson(res, 400, { list: [], error: 'bad-action' });
  } catch (e) {
    sendJson(res, 200, { list: [], error: String(e && e.message || e) });
  }
}

function createServer(opts = {}) {
  const sites = loadSites();
  // 站点表支持运行时增删：每次请求都实时查表，不缓存映射。
  // （早期版本在建表时缓存 Map，运行期新增的站点查不到，会误报 unknown-site。）

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'OPTIONS') { sendJson(res, 204, {}); return; }

      // 健康检查 / 站点清单
      if (url.pathname === '/v1/health' || url.pathname === '/') {
        sendJson(res, 200, {
          ok: true, app: 'wanwan-cms-bridge', protocol: 1,
          sites: sites.map(s => ({ key: s.key, name: s.name, kind: s.kind, api: s.api })),
        });
        return;
      }
      // /site/<key>/?action=...
      const m = /^\/site\/([^/]+)\/?$/.exec(url.pathname);
      if (m) {
        const key = decodeURIComponent(m[1]);
        const site = sites.find(s => s.key === key);
        if (!site) { sendJson(res, 404, { list: [], error: 'unknown-site' }); return; }
        await handleSite(site, url, res);
        return;
      }
      sendJson(res, 404, { list: [], error: 'not-found' });
    } catch (e) {
      try { sendJson(res, 500, { list: [], error: String(e && e.message || e) }); } catch {}
    }
  });

  return {
    server,
    sites,
    /** 运行期新增一个站点（不落盘，仅本次进程有效）。 */
    addSite(site) {
      if (!site || !site.key || !site.api) return { ok: false, error: 'need-key-and-api' };
      const exist = sites.findIndex(s => s.key === site.key);
      const item = {
        key: String(site.key),
        name: String(site.name || site.key).slice(0, 40),
        kind: site.kind === 'json' ? 'json' : 'cms',
        api: String(site.api),
        typeId: site.typeId && typeof site.typeId === 'object' ? site.typeId : null,
        isAdult: !!site.isAdult,
      };
      if (exist >= 0) sites[exist] = item; else sites.push(item);
      return { ok: true, site: item };
    },
    /** 运行期移除一个站点。 */
    removeSite(key) {
      const i = sites.findIndex(s => s.key === key);
      if (i < 0) return { ok: false, error: 'not-found' };
      sites.splice(i, 1);
      return { ok: true };
    },
    start(port = DEFAULT_PORT, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve({ ok: true, port, host, sites: sites.length }));
      });
    },
    stop() {
      return new Promise(resolve => { server.close(() => resolve({ ok: true })); });
    },
  };
}

module.exports = { createServer, loadSites, DEFAULT_PORT };

// 直接运行：node desktop/cms-bridge.js [port]
if (require.main === module) {
  const port = Number(process.argv[2]) || DEFAULT_PORT;
  const h = createServer();
  h.start(port, '0.0.0.0').then(r => {
    console.log(`[wanwan-cms-bridge] 已启动 http://0.0.0.0:${port}  站点数=${r.sites}`);
    console.log(`[wanwan-cms-bridge] 手机填 http://<电脑IP>:${port}/site/<站点key>/`);
  }).catch(e => {
    console.error('[wanwan-cms-bridge] 启动失败:', e && e.message || e);
    process.exit(1);
  });
}
