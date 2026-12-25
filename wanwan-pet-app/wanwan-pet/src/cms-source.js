// 通用片源模块：多种片源格式适配 + 数据映射 + 配置管理 + 健康探测。
// 本模块只做「协议解析 + 数据映射 + 配置管理 + 健康探测」这些通用能力，
// 不包含任何具体站点地址——地址由使用者自行填入并判断是否合规。
// 不内置爬虫引擎、不下载执行第三方 jar/spider 插件；插件类源由使用者自建解析服务承接。
//
// 支持 5 种源格式（source.type）：
//   cms      苹果CMS V10 provide/vod JSON：?ac=list / ?ac=detail / ?ac=videolist
//   cms-xml  苹果CMS 老版 XML 返回（rss/list/video/dl/dd）
//   json     自定义/聚合 JSON：宽松识别 {list|data|result|数组} 与常见字段别名
//   m3u      M3U/M3U8/txt 直链片单（#EXTINF / #EXTGRP / 纯 URL 行）
//   bridge   外部解析桥：?action=list / ?action=detail，由自建服务把 spider 插件转成标准 JSON
//
// TVBox / 猫饭配置格式（一个 JSON 里含 sites / parses / lives / headers / ads / spider）
// 也支持：sites 里的 http 接口按 cms 处理，其余段（headers 请求头规则、ads 广告黑名单、
// lives 直播清单）由 tvbox-config.js 提取后写入本地配置。spider 插件只提示、不执行。
import { getText } from './net.js';
import { parseTvboxConfig, filterAdUrls, isAdHost } from './tvbox-config.js';
import { saveHeaderRules, loadHeaderRules } from './http-headers.js';

const CMS_STORE_KEY = 'wwp-cms-sources';

// 分类 key → 常见苹果CMS type id（可被站点配置的 types 覆盖）
const DEFAULT_TYPES = { movie: 1, tv: 2, anime: 3, variety: 4 };

// 18+ 关键词：出现在 type_name / vod_remarks / title / vod_content 任一字段都视为成人条目
const ADULT_KEYWORDS = [
  '成人', '伦理', '情色', '色情', '色', '三级', 'A片', 'a片', 'av', 'AV', 'H片', 'h片',
  '成人影片', '成人视频', '成人电影', '成人动漫', '成人动画', '成人节目', '成人台',
  '美少女', '女优', 'AV女优', '素人', '同人志', '里番', '成人向', '成年向',
  '乳', '巨乳', '美胸', '裸', '全裸', '半裸', '湿身', '内衣', '泳装',
  '激情', '肉戏', '床戏', '色诱', '偷情', '出轨', '迷奸', '强奸',
  '日韩', '韩日', '欧美', '国产成人', '港台成人',
  'pink', 'hot', 'adult', 'erotic', 'hentai', '18+', '18plus', 'xxx', 'xnxx', 'redtube',
];

/** 判断一个 vod 条目是否可能是 18+ 内容（宽松关键词匹配，宁可多过滤） */
export function isAdultVod(vod) {
  if (!vod) return false;
  const hay = [
    vod.type_name, vod.vod_remarks, vod.vod_name, vod.vod_content,
    vod.vod_area, vod.vod_actor, vod.vod_director,
  ].filter(Boolean).map(s => String(s)).join(' ').toLowerCase();
  for (const kw of ADULT_KEYWORDS) {
    if (hay.includes(String(kw).toLowerCase())) return true;
  }
  return false;
}

/** 判断 source 是否整体标记为成人源 */
export function isAdultSource(source) {
  return !!(source && source.isAdult);
}

/** 对 parseListItem 产出的卡片条目做 18+ 过滤
 *  filterOn=true 时过滤掉 isAdultSource 的源 + 关键词命中的条目
 *  filterOn=false 且 showAdultOnly=true 时只保留成人条目
 *  否则原样返回 */
export function filterAdultItems(items, sources, opts = {}) {
  const filterOn = opts.filterOn !== false;   // 默认开启过滤
  const showAdultOnly = !!opts.showAdultOnly; // 只看 18+（关闭过滤时才用）
  if (!items || !items.length) return items || [];
  const sourceMap = new Map((sources || []).map(s => [s.id, s]));
  return items.filter(it => {
    const src = sourceMap.get(it.sourceId);
    const fromAdultSource = !!src?.isAdult;
    const hitKw = !!it.meta && /成人|伦理|情色|色情|三级|A片|AV|里番|成人向|日韩|欧美|hentai|xxx|18\+/i.test(it.meta);
    const titleHit = !!it.title && /成人|伦理|情色|色情|三级|A片|AV|里番|hentai/i.test(it.title);
    const isAdult = fromAdultSource || hitKw || titleHit;
    if (showAdultOnly) return isAdult;
    if (filterOn) return !isAdult;
    return true;
  });
}

export const SOURCE_TYPES = [
  { key: 'cms', label: '苹果CMS JSON' },
  { key: 'cms-xml', label: '苹果CMS XML' },
  { key: 'json', label: '自定义/聚合 JSON' },
  { key: 'm3u', label: 'M3U / 直链片单' },
  { key: 'bridge', label: '外部解析桥' },
];
const TYPE_KEYS = SOURCE_TYPES.map(t => t.key);
export const DEFAULT_TYPE = 'cms';

export function normalizeType(t) {
  const s = String(t || '').trim().toLowerCase();
  return TYPE_KEYS.includes(s) ? s : DEFAULT_TYPE;
}

/** 按地址形态自动推断格式；用户显式指定的 type 优先。 */
export function guessType(api) {
  const s = String(api || '').trim();
  if (/\.(m3u8?|txt)(\?|$)/i.test(s) || /[?&](?:type|ac)=m3u/i.test(s)) return 'm3u';
  if (/api\.php\/provide\/vod/i.test(s)) return 'cms';
  if (/[?&]ac=list/i.test(s) && /xml/i.test(s)) return 'cms-xml';
  return 'json';
}

/** 详情缓存：json / m3u 型源没有独立详情接口，列表拉到后暂存原始条目供详情使用。 */
const detailCache = new Map();

// ============ 配置管理 ============

export function loadSources() {
  try {
    const raw = localStorage.getItem(CMS_STORE_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

export function saveSources(list) {
  try { localStorage.setItem(CMS_STORE_KEY, JSON.stringify(Array.isArray(list) ? list : [])); return true; }
  catch { return false; }
}

/** 检测结果持久化：按片源 id 存最近一次探测结果，删除片源时只清它自己的那条，
 *  其余片源的结果保留，面板重开后可回显（含检测时间）。 */
const PROBE_STORE_KEY = 'wwp-cms-probe-results';
const HEALTH_BASE_COOLDOWN_MS = 2 * 60 * 1000;
const HEALTH_MAX_COOLDOWN_MS = 30 * 60 * 1000;

// ---- 广告域名黑名单（来自 TVBox 配置的 ads 段） ----
// 作用：详情页里常混进广告直链，播出来是一段广告。命中黑名单的直接链会被剔除。
const ADS_STORE_KEY = 'wwp-cms-ad-domains';

export function loadAdDomains() {
  try {
    const arr = JSON.parse(localStorage.getItem(ADS_STORE_KEY) || '[]');
    return Array.isArray(arr) ? arr.map(String).filter(Boolean) : [];
  } catch { return []; }
}

export function saveAdDomains(list) {
  try {
    const arr = (Array.isArray(list) ? list : []).map(String).map(s => s.trim().toLowerCase()).filter(Boolean).slice(0, 500);
    localStorage.setItem(ADS_STORE_KEY, JSON.stringify(arr));
    return { ok: true, count: arr.length };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

export function clearAdDomains() {
  try { localStorage.removeItem(ADS_STORE_KEY); return { ok: true }; } catch { return { ok: false }; }
}

// 供 main.js 等调用方做广告直链过滤（复用 tvbox-config 的判定逻辑）
export { filterAdUrls };

function clampScore(n) { return Math.max(0, Math.min(100, Math.round(Number(n) || 0))); }

function scoreForSuccess(result) {
  let score = 100;
  const latency = Number(result.latency) || 0;
  if (latency > 1500) score -= Math.min(45, Math.floor((latency - 1500) / 200));
  if (!(Number(result.count) > 0)) score -= 25;
  return clampScore(score);
}

function cooldownForStreak(streak) {
  const ms = HEALTH_BASE_COOLDOWN_MS * Math.pow(2, Math.max(0, streak - 1));
  return Math.min(HEALTH_MAX_COOLDOWN_MS, ms);
}

export function loadProbeResults() {
  try {
    const obj = JSON.parse(localStorage.getItem(PROBE_STORE_KEY) || 'null');
    return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
  } catch { return {}; }
}

/** 写入探测结果并同步维护健康分、连续失败次数与失败冷却。
 *  成功会清零失败与冷却；失败按 2/4/8… 分钟指数冷却，封顶 30 分钟。 */
export function saveProbeResult(result) {
  if (!result || !result.id) return;
  const all = loadProbeResults();
  const prev = all[result.id] || {};
  const ok = !!result.ok;
  const failStreak = ok ? 0 : (Number(prev.failStreak) || 0) + 1;
  const score = ok ? scoreForSuccess(result) : clampScore(100 - failStreak * 35);
  all[result.id] = {
    ok,
    count: Number(result.count) || 0,
    latency: Number(result.latency) || 0,
    error: String(result.error || ''),
    time: Date.now(),
    score,
    failStreak,
    cooldownUntil: ok ? 0 : Date.now() + cooldownForStreak(failStreak),
  };
  try { localStorage.setItem(PROBE_STORE_KEY, JSON.stringify(all)); } catch {}
}

/** 聚合/搜索时记录一次真实使用结果，避免只有手动“测连通”才更新健康分。 */
export function recordSourceOutcome(id, outcome) {
  saveProbeResult({ id, ...(outcome || {}) });
}

export function getSourceHealth(id) {
  const r = loadProbeResults()[id];
  if (!r) return { score: 100, failStreak: 0, cooldownUntil: 0, cooling: false, lastProbe: 0 };
  const cooldownUntil = Number(r.cooldownUntil) || 0;
  const cooling = cooldownUntil > Date.now();
  let state = 'healthy';
  if (cooling) state = 'cooldown';
  else if (r.ok === false || (Number(r.score) || 0) < 60) state = 'degraded';
  return {
    score: clampScore(r.score != null ? r.score : (r.ok === false ? 0 : 100)),
    failStreak: Number(r.failStreak) || 0,
    cooldownUntil,
    cooling,
    state,
    lastProbe: Number(r.time) || 0,
  };
}

export function isSourceCoolingDown(id) {
  return getSourceHealth(id).cooling;
}

/** 重置健康状态（同时清掉探测回显），用于用户手动恢复一个被冷却的源。 */
export function resetSourceHealth(id) { clearProbeResult(id); }

/** 按健康分排序；默认跳过冷却中的源。若全部在冷却，则退回全部源，避免内容区直接空掉。 */
export function selectHealthySources(sources, opts = {}) {
  const arr = Array.isArray(sources) ? sources.slice() : [];
  const ready = opts.includeCooldown ? arr : arr.filter(s => !isSourceCoolingDown(s.id));
  const use = ready.length ? ready : arr;
  return use.sort((a, b) => getSourceHealth(b.id).score - getSourceHealth(a.id).score);
}

export function clearProbeResult(id) {
  const all = loadProbeResults();
  if (!(id in all)) return;
  delete all[id];
  try { localStorage.setItem(PROBE_STORE_KEY, JSON.stringify(all)); } catch {}
}

/** 规范化地址：去空白、补 https、确保以 / 结尾、去掉已有 query。
 *  只做格式处理，不校验站点内容，也不访问网络。 */
export function normalizeApiBase(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    u.search = ''; u.hash = '';
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    return u.toString();
  } catch { return ''; }
}

/** 按格式规范化地址：接口型（cms/cms-xml/bridge）清 query 并补尾 / 便于拼参数；
 *  文件/端点型（m3u/json）保留原始 query 与文件名，否则会被改坏。 */
export function normalizeSourceUrl(input, type) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    u.hash = '';
    if (type === 'cms' || type === 'cms-xml' || type === 'bridge') {
      u.search = '';
      if (!u.pathname.endsWith('/')) u.pathname += '/';
    }
    return u.toString();
  } catch { return ''; }
}

/** 去重用的稳定键：忽略末尾斜杠与协议参数差异，避免同一地址因格式推断不同被重复添加。 */
function sourceKey(input, type) {
  const s = normalizeSourceUrl(input, type);
  try {
    const u = new URL(s);
    u.hash = '';
    if (type === 'cms' || type === 'cms-xml' || type === 'bridge') u.search = '';
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString().toLowerCase();
  } catch { return String(input || '').trim().toLowerCase(); }
}

/** 只接受 http(s) 链接或能直接补协议的域名形式。
 *  TVBox 配置里 csp_XXX / jar 插件标识不是采集接口地址，本程序没有爬虫引擎，加进来也是死源。 */
function isApiUrl(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  if (/^https?:\/\//i.test(s)) return true;
  return /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(:\d+)?(\/|$|\?)/i.test(s);
}

/** 判断是不是爬虫插件标识（csp_XXX / jar:xxx）。
 *  这类条目本程序无法直接消费，只能交给自建的外部解析桥（type='bridge'）去承接。 */
function isPluginApi(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  return /^(csp_|jar:)/i.test(s);
}

/** 从支持的清单结构里统一抽出 [{name, api, type, enabled, types}]。
 *  兼容：纯数组 / 单接口对象 / 任意数组分组的清单（media、adult、failed、sites、sources…）/ TVBox {urls} 配置。
 *  只做提取与地址规范化、去重，不按组名筛内容、不访问网络、不判断站点内容；
 *  加哪些、启不启用由使用者自己决定。
 *  返回数组上挂 .unsupported = 非 URL 型条目数（如 csp_* 爬虫插件），供导入提示展示。 */
function extractEntries(data) {
  const out = [];
  out.unsupported = 0;   // 非 URL 型条目数（如 csp_* 爬虫插件），提前 return 时也能带出
  out.plugins = [];       // 爬虫插件条目 [{key,name,api}]：本程序无法直接消费，可挂到外部解析桥
  const seen = new Set();
  // 成人分组名（小写匹配）：来自这些分组的源默认 isAdult=true
  const ADULT_GROUPS = new Set(['adult', '成人', '18plus', '18+', 'adult-only', 'h']);
  let currentGroupIsAdult = false;
  const push = (raw, name, api) => {
    // 爬虫插件标识（csp_XXX / jar:xxx）：不是采集接口地址，本程序没有爬虫引擎。
    // 但它背后通常是一个真实站点，可由自建的外部解析桥承接，所以单独收集起来，不当死源丢弃。
    if (isPluginApi(api)) {
      out.unsupported++;
      const pkey = String((raw && (raw.key || raw.id)) || '').trim();
      const pname = String(name || (raw && (raw.name || raw.key)) || pkey).trim().slice(0, 30);
      out.plugins.push({
        key: pkey || pname || String(api).trim(),
        name: pname || pkey || '插件源',
        api: String(api).trim(),
      });
      return;
    }
    if (!isApiUrl(api)) {
      if (api) out.unsupported++;   // 只有明确写了 api 但不是链接的，才算「不支持的插件源」
      return;
    }
    const type = raw && raw.type ? normalizeType(raw.type) : guessType(api);
    const base = normalizeSourceUrl(api, type);
    const key = sourceKey(api, type);
    if (!base || seen.has(key)) return;
    seen.add(key);
    // isAdult 优先级：raw 显式标记 > 所在分组是成人组 > 默认 false
    const isAdult = raw && raw.isAdult != null ? !!raw.isAdult : currentGroupIsAdult;
    out.push({
      name: String(name || (raw && (raw.name || raw.key || raw.title)) || '导入源').trim().slice(0, 30) || '导入源',
      api: base,
      type,
      enabled: raw && raw.enabled !== false,
      types: raw && raw.types && typeof raw.types === 'object' ? raw.types : {},
      isAdult,
    });
  };

  if (Array.isArray(data)) {
    for (const m of data) {
      if (!m || typeof m !== 'object') continue;
      push(m, m.name || m.title, m.api_json || m.api || m.url);
    }
    return out;
  }
  if (!data || typeof data !== 'object') return out;

  // 单个接口对象
  if (data.api || data.api_json) { push(data, data.name, data.api_json || data.api); return out; }

  // 清单里的数组分组一视同仁地提取，不因组名（adult / failed 等）跳过。
  // 但来自 adult/成人 分组的源默认标 isAdult=true，方便后续过滤。
  for (const [key, arr] of Object.entries(data)) {
    if (!Array.isArray(arr)) continue;
    currentGroupIsAdult = ADULT_GROUPS.has(String(key).toLowerCase());
    const allowPlainUrl = key === 'urls';   // TVBox 配置的地址字段就叫 url
    for (const m of arr) {
      if (!m || typeof m !== 'object') continue;
      const api = m.api_json || m.api || (allowPlainUrl || m.api_source ? m.url : null);
      push(m, m.name || m.key || m.title, api);
    }
  }
  return out;
}

/** 新增一个源，返回 {ok, source|error} */
/** 生成片源 id：毫秒时间戳 + 去重后缀。
 *  同一毫秒内添加多个源时必须保证 id 不重复，否则健康状态会互相覆盖。 */
function uniqueSourceId(existing) {
  const used = new Set((existing || []).map(s => s && s.id).filter(Boolean));
  const base = 'cms_' + Date.now().toString(36);
  if (!used.has(base)) return base;
  let i = 1;
  while (used.has(base + '_' + i)) i++;
  return base + '_' + i;
}

export function addSource(name, api, opts = {}) {
  // 爬虫插件标识（csp_XXX / jar:xxx）不是采集接口地址：补协议后看起来像链接，
  // 实际必然连不通。直接拒绝，避免用户加了一个永远失败的死源还不知道原因。
  if (isPluginApi(api)) {
    return { ok: false, error: '这是爬虫插件标识（csp_/jar:），不是采集接口地址；本程序不执行插件，请改用「解析桥」接入' };
  }
  const type = opts.type && opts.type !== 'auto' ? normalizeType(opts.type) : guessType(api);
  const base = normalizeSourceUrl(api, type);
  if (!base) return { ok: false, error: '地址格式不对，需要 http(s) 链接' };
  const list = loadSources();
  const id = opts.id || uniqueSourceId(list);
  const item = {
    id,
    name: String(name || '').trim().slice(0, 30) || '未命名源',
    api: base,
    type,
    enabled: opts.enabled !== false,
    types: opts.types && typeof opts.types === 'object' ? opts.types : {},
    isAdult: !!opts.isAdult,
    addedAt: Date.now(),
  };
  if (list.some(s => sourceKey(s.api, s.type) === sourceKey(base, type))) return { ok: false, error: '这个地址已经加过了' };
  list.unshift(item);
  saveSources(list);
  return { ok: true, source: item };
}

/** 切换源的 isAdult 标记 */
export function setSourceAdult(id, isAdult) {
  const list = loadSources();
  const it = list.find(s => s.id === id);
  if (!it) return { ok: false };
  it.isAdult = !!isAdult;
  saveSources(list);
  return { ok: true };
}

export function removeSource(id) {
  saveSources(loadSources().filter(s => s.id !== id));
  return { ok: true };
}

export function setSourceEnabled(id, enabled) {
  const list = loadSources();
  const it = list.find(s => s.id === id);
  if (!it) return { ok: false };
  it.enabled = !!enabled;
  saveSources(list);
  return { ok: true };
}

export function updateSource(id, patch) {
  const list = loadSources();
  const it = list.find(s => s.id === id);
  if (!it) return { ok: false };
  if (patch.name != null) it.name = String(patch.name).trim().slice(0, 30) || it.name;
  if (patch.type != null) it.type = normalizeType(patch.type);
  if (patch.api != null) {
    const base = normalizeSourceUrl(patch.api, it.type || DEFAULT_TYPE);
    if (!base) return { ok: false, error: '地址格式不对' };
    it.api = base;
  }
  if (patch.types && typeof patch.types === 'object') it.types = patch.types;
  if (patch.isAdult != null) it.isAdult = !!patch.isAdult;
  saveSources(list);
  return { ok: true, source: it };
}

/** 导出为 JSON 文本（用户自行保管） */
export function exportSources() {
  return JSON.stringify(loadSources(), null, 2);
}

/** 从 JSON 文本导入，返回 {ok, count|error}。
 *  支持纯数组、单接口对象、任意数组分组的清单和 TVBox 配置（urls）。 */
export function importSources(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { ok: false, error: '不是合法的 JSON' }; }
  const found = extractEntries(data);
  if (!found.length) return { ok: false, error: '没找到有效的地址' };
  const stamp = Date.now();
  const existing = loadSources();
  const seen = new Set(existing.map(s => sourceKey(s.api, s.type)));
  const fresh = found.filter(f => {
    const key = sourceKey(f.api, f.type);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const usedIds = new Set(existing.map(s => s && s.id).filter(Boolean));
  const clean = fresh.map((f, i) => {
    let id = 'cms_' + stamp.toString(36) + '_' + i;
    if (usedIds.has(id)) {
      let n = 1;
      while (usedIds.has(id + 'x' + n)) n++;
      id = id + 'x' + n;
    }
    usedIds.add(id);
    return {
      id,
      name: f.name,
      api: f.api,
      type: normalizeType(f.type),
      enabled: f.enabled,
      types: f.types,
      isAdult: !!f.isAdult,
      addedAt: stamp,
    };
  });
  saveSources(existing.concat(clean));
  return {
    ok: true,
    count: clean.length,
    skipped: found.length - clean.length,
    unsupported: found.unsupported || 0,
    plugins: found.plugins || [],
  };
}

// ============ 协议请求 ============

function buildUrl(base, params) {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') u.searchParams.set(k, String(v));
  }
  return u.toString();
}

function tryParseJson(text) {
  if (!text) return null;
  const s = String(text).trim();
  const start = s.charAt(0) === '\ufeff' ? 1 : 0;
  const first = s.charAt(start);
  if (first !== '{' && first !== '[') return null; // jina 代理返回 markdown，直接判失败
  try { return JSON.parse(s.slice(start)); } catch { return null; }
}

// ============ 多格式解析适配器 ============
// 所有格式最终都产出标准 vod 对象（vod_id / vod_name / vod_pic / vod_play_from / vod_play_url…），
// 后面的 parseListItem / parseDetail / parsePlaySources 完全复用，主界面无需感知格式差异。

/** 宽松 JSON 条目 → 标准 vod 对象（字段别名映射） */
function mapLooseVod(obj, idx) {
  if (!obj || typeof obj !== 'object') return null;
  const pick = (...keys) => {
    for (const k of keys) { const v = obj[k]; if (v != null && v !== '') return v; }
    return '';
  };
  const id = pick('vod_id', 'id', 'vodId', 'video_id', 'vid');
  const title = pick('vod_name', 'name', 'title', 'vod_title', 'text', 'label');
  if (!title && !id) return null;
  let playFrom = pick('vod_play_from', 'play_from', 'from');
  let playUrl = pick('vod_play_url', 'play_url', 'playUrl');
  if (!playUrl) {
    const direct = pick('url', 'link', 'playurl', 'm3u8', 'mp4');
    if (direct && /^https?:\/\//i.test(String(direct))) playUrl = '正片$' + direct;
  }
  const eps = Array.isArray(obj.episodes) ? obj.episodes
    : Array.isArray(obj.list) ? obj.list
    : Array.isArray(obj.vod_play_list) ? obj.vod_play_list : null;
  if (!playUrl && eps && eps.length) {
    const segs = eps.map((e, i) => {
      const u = typeof e === 'string' ? e : (e && (e.url || e.link || e.playUrl || e.src));
      if (!u || !/^https?:\/\//i.test(String(u))) return null;
      const n = (e && typeof e === 'object' && (e.name || e.title)) || ('第' + (i + 1) + '集');
      return n + '$' + u;
    }).filter(Boolean);
    if (segs.length) playUrl = segs.join('#');
  }
  return {
    vod_id: String(id || title || ('loose_' + idx)),
    vod_name: String(title || '未命名'),
    vod_pic: String(pick('vod_pic', 'pic', 'cover', 'poster', 'img', 'image', 'thumb') || ''),
    vod_remarks: String(pick('vod_remarks', 'remarks', 'note', 'subtitle', 'update') || ''),
    vod_year: String(pick('vod_year', 'year') || ''),
    vod_area: String(pick('vod_area', 'area') || ''),
    type_name: String(pick('type_name', 'type', 'category', 'tag') || ''),
    vod_content: String(pick('vod_content', 'content', 'desc', 'description', 'intro') || ''),
    vod_director: String(pick('vod_director', 'director') || ''),
    vod_actor: String(pick('vod_actor', 'actor', 'actors') || ''),
    vod_play_from: String(playFrom || '播放源'),
    vod_play_url: String(playUrl || ''),
  };
}

/** 从任意 JSON 结构里找出条目数组（list / data / result / 直接数组 …） */
function looseArray(data) {
  if (Array.isArray(data)) return data;
  if (!data || typeof data !== 'object') return null;
  for (const k of ['list', 'data', 'result', 'results', 'items', 'videos', 'vod_list', 'rows', 'dataList']) {
    const v = data[k];
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      for (const k2 of ['list', 'items', 'rows', 'data', 'videos']) {
        if (Array.isArray(v[k2])) return v[k2];
      }
    }
  }
  return null;
}

function parseJsonList(text) {
  const data = tryParseJson(text);
  if (!data) return null;
  const arr = looseArray(data);
  if (!arr) return null;
  return arr.map(mapLooseVod).filter(Boolean);
}

/** 老版苹果CMS XML：<rss><list><video>…<dl><dd>…</dd></dl></video></list></rss>。
 *  用纯文本解析，不依赖 DOMParser，桌面/手机/网页端行为一致。 */
function xmlText(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
    .trim();
}
function xmlTag(block, tag) {
  const m = block.match(new RegExp('<' + tag + '\\b[^>]*>([\\s\\S]*?)</' + tag + '>', 'i'));
  return m ? xmlText(m[1]) : '';
}
function parseXmlList(text) {
  const s = String(text || '').trim();
  if (!s || s.charAt(0) !== '<') return null;
  const videos = s.match(/<video\b[^>]*>[\s\S]*?<\/video>/gi) || s.match(/<vod\b[^>]*>[\s\S]*?<\/vod>/gi);
  if (!videos || !videos.length) return null;
  return videos.map((v, i) => {
    const dds = v.match(/<dd\b[^>]*>[\s\S]*?<\/dd>/gi) || [];
    const froms = [], groups = [];
    for (const dd of dds) {
      const attr = dd.match(/flag\s*=\s*["']([^"']*)["']/i);
      const flag = xmlTag(dd, 'flag') || (attr ? xmlText(attr[1]) : ('线路' + (froms.length + 1)));
      froms.push(flag);
      groups.push(xmlText(dd
        .replace(/<flag\b[^>]*>[\s\S]*?<\/flag>/gi, '')
        .replace(/^<dd\b[^>]*>/i, '')
        .replace(/<\/dd>\s*$/i, '')));
    }
    return {
      vod_id: xmlTag(v, 'id') || ('xml_' + i),
      vod_name: xmlTag(v, 'name') || xmlTag(v, 'title') || '未命名',
      vod_pic: xmlTag(v, 'pic') || '',
      vod_remarks: xmlTag(v, 'remarks') || xmlTag(v, 'note') || '',
      vod_year: xmlTag(v, 'year') || '',
      vod_area: xmlTag(v, 'area') || '',
      type_name: xmlTag(v, 'type') || xmlTag(v, 'type_name') || '',
      vod_content: (xmlTag(v, 'des') || xmlTag(v, 'content') || xmlTag(v, 'desc') || '').replace(/<[^>]+>/g, ''),
      vod_play_from: froms.join('$$'),
      vod_play_url: groups.join('$$'),
    };
  });
}

/** M3U/M3U8/txt 直链片单。
 *
 *  支持三种常见写法（TVBox 直播清单用的是第 3 种）：
 *   1) #EXTINF:-1,标题 + 下一行裸 URL（标准 M3U）
 *   2) #EXTINF 带 tvg-logo、#EXTGRP 分组
 *   3) "标题,URL" 单行形式，#genre# 标记分组（直播源常见，如 "📺央视频道,#genre#"）
 */
export function parseM3uList(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const out = [];
  let title = '', group = '', logo = '';
  const push = (name, url, grp, pic) => {
    out.push({
      vod_id: 'm3u_' + out.length,
      vod_name: name || ('直链 ' + (out.length + 1)),
      vod_pic: pic || '',
      vod_remarks: grp || '',
      vod_play_from: '直链',
      vod_play_url: '正片$' + url,
    });
    // 只重置标题与图标；分组要延续到下一个分组标记为止（同组多条不能丢分组）
    title = ''; logo = '';
  };
  for (const line of lines) {
    if (/^#EXTM3U/i.test(line)) continue;
    if (/^#EXTINF/i.test(line)) {
      const m = line.match(/,\s*(.+)$/);
      title = m ? m[1].trim() : '';
      const lg = line.match(/tvg-logo\s*=\s*["']([^"']*)["']/i);
      logo = lg ? lg[1].trim() : '';
      continue;
    }
    if (/^#EXTGRP/i.test(line)) { group = line.replace(/^#EXTGRP\s*:\s*/i, '').trim(); continue; }
    // TVBox 直播清单的分组标记：整行 "#genre#"，或 "分组名,#genre#"（标记在行尾）
    if (/^#genre$/i.test(line)) { group = line.replace(/^#genre$/i, '').trim(); continue; }
    const gm = line.match(/^(.*?),\s*#genre#\s*$/i);
    if (gm) { group = gm[1].trim(); continue; }
    if (line.charAt(0) === '#') continue;
    // "标题,URL" 单行形式
    const comma = line.indexOf(',');
    if (comma > 0) {
      const name = line.slice(0, comma).trim();
      const url = line.slice(comma + 1).trim();
      if (/^https?:\/\//i.test(url)) { push(name, url, group, logo); continue; }
    }
    if (!/^https?:\/\//i.test(line)) continue;
    push(title, line, group, logo);
  }
  return out;
}

/** 按源格式取列表，统一返回标准 vod 对象数组；成功时写入详情缓存。 */
export async function fetchList(source, opts = {}) {
  const type = normalizeType(source.type || DEFAULT_TYPE);
  const keyword = opts.keyword;
  const typeId = opts.typeId;
  let url = source.api;
  if (type === 'cms' || type === 'cms-xml') {
    const params = { ac: keyword ? 'videolist' : (opts.ac || 'list'), pg: opts.pg || 1, pagesize: opts.pagesize || 40 };
    if (typeId != null && !keyword) params.t = typeId;
    if (keyword) params.wd = keyword;
    url = buildUrl(source.api, params);
  } else if (type === 'bridge') {
    const params = { action: keyword ? 'search' : 'list', pg: opts.pg || 1, pagesize: opts.pagesize || 40 };
    if (typeId != null && !keyword) params.t = typeId;
    if (keyword) params.wd = keyword;
    url = buildUrl(source.api, params);
  } else if (type === 'json' && keyword) {
    url = buildUrl(source.api, { wd: keyword });   // 保留端点原有 query，只追加关键词
  }
  try {
    const text = await getText(url, opts.timeout || 15000, '');
    let list = null, error = '';
    if (type === 'cms') {
      const data = tryParseJson(text);
      if (!data || !Array.isArray(data.list)) return { list: [], raw: data, error: '返回格式不是采集接口 JSON' };
      list = data.list;
    } else if (type === 'cms-xml') {
      list = parseXmlList(text);
      if (!list) return { list: [], error: '返回格式不是苹果CMS XML' };
    } else if (type === 'm3u') {
      list = parseM3uList(text);
      if (!list || !list.length) return { list: [], error: '片单里没有可用直链' };
    } else {  // json / bridge
      list = parseJsonList(text);
      if (!list) return { list: [], error: '返回格式不是可识别的 JSON' };
    }
    for (const v of list) {
      const id = v && v.vod_id != null ? String(v.vod_id) : '';
      if (id) detailCache.set(source.id + '/' + id, v);
    }
    return { list };
  } catch (e) {
    return { list: [], error: String(e && e.message || e) };
  }
}

/** 详情失败时按健康分从其他启用源里找备用源，避免单源挂掉就没法看详情。 */
async function tryDetailFallback(source, vodId, opts, reason) {
  if (opts.fallback === false) return { info: null, error: reason };
  const others = loadSources().filter(s => s.enabled !== false && s.id !== source.id);
  const candidates = selectHealthySources(others).slice(0, 3);
  for (const alt of candidates) {
    try {
      const r = await fetchDetail(alt, vodId, { ...opts, fallback: false });
      if (r.info) return { ...r, fallbackFrom: alt.name, note: reason };
    } catch {}
  }
  return { info: null, error: reason };
}

/** 取详情：有详情接口的走接口，其余用列表缓存（缓存丢失时重新拉一次列表）。
 *  源处于失败冷却或详情失败时，自动按健康分切到备用源。 */
export async function fetchDetail(source, vodId, opts = {}) {
  const type = normalizeType(source.type || DEFAULT_TYPE);
  const cacheKey = source.id + '/' + vodId;
  const t0 = Date.now();
  if (opts.fallback !== false && isSourceCoolingDown(source.id)) {
    return tryDetailFallback(source, vodId, opts, '片源处于失败冷却，已尝试备用源');
  }
  if (type === 'cms' || type === 'cms-xml' || type === 'bridge') {
    const params = type === 'bridge' ? { action: 'detail', id: vodId } : { ac: 'detail', ids: vodId };
    try {
      const text = await getText(buildUrl(source.api, params), opts.timeout || 15000, '');
      let vod = null;
      if (type === 'cms-xml') { const l = parseXmlList(text); vod = l && l[0]; }
      else {
        const data = tryParseJson(text);
        if (data && Array.isArray(data.list) && data.list.length) vod = data.list[0];
        else { const l = parseJsonList(text); vod = l && l[0]; }
      }
      if (vod) {
        recordSourceOutcome(source.id, { ok: true, count: 1, latency: Date.now() - t0, error: '' });
        return { info: parseDetail(mapLooseVod(vod, 0) || vod, source) };
      }
      recordSourceOutcome(source.id, { ok: false, count: 0, latency: Date.now() - t0, error: '详情返回为空' });
    } catch (e) {
      recordSourceOutcome(source.id, { ok: false, count: 0, latency: Date.now() - t0, error: String(e && e.message || e) });
    }
  }
  let vod = detailCache.get(cacheKey);
  if (!vod) {
    const r = await fetchList(source, { pagesize: 100, timeout: opts.timeout || 15000 });
    recordSourceOutcome(source.id, r.list && r.list.length
      ? { ok: true, count: r.list.length, latency: Date.now() - t0, error: '' }
      : { ok: false, count: 0, latency: Date.now() - t0, error: r.error || '列表兜底为空' });
    vod = detailCache.get(cacheKey);
  }
  if (!vod) return tryDetailFallback(source, vodId, opts, '详情返回为空或格式不对');
  return { info: parseDetail(vod, source) };
}

// ============ 数据映射 ============

/** 列表项 → 发现页卡片结构。playUrl 用 cms:// 伪协议，详情时由调用方识别。 */
export function parseListItem(vod, source) {
  const id = vod.vod_id != null ? String(vod.vod_id) : '';
  if (!id) return null;
  let poster = String(vod.vod_pic || '').trim();
  if (poster.startsWith('//')) poster = 'https:' + poster;
  const title = String(vod.vod_name || '').trim() || '未命名';
  const meta = [vod.vod_remarks, vod.vod_year, vod.type_name, vod.vod_area]
    .filter(Boolean).map(x => String(x)).slice(0, 3).join(' · ');
  return {
    id,
    title,
    playUrl: `cms://${source.id}/${encodeURIComponent(id)}`,
    poster,
    meta,
    year: String(vod.vod_year || ''),
    area: String(vod.vod_area || ''),
    sourceId: source.id,
    siteLabel: source.name,
    sourceLabel: source.name,
  };
}

/** 把 vod_play_from / vod_play_url 拆成分源的剧集列表。
 *  from: "线路A$$线路B"
 *  url : "第1集$http://...#第2集$http://...$$正片$http://..."
 *  ads : 广告域名黑名单；命中的剧集整条剔除（避免点开是广告片）。
 *         不传则不过滤。 */
export function parsePlaySources(vod, ads) {
  const fromRaw = String(vod.vod_play_from || '');
  const urlRaw = String(vod.vod_play_url || '');
  const froms = fromRaw.split(/\$\$/).map(s => s.trim()).filter(Boolean);
  const groups = urlRaw.split(/\$\$/);
  const adList = ads || loadAdDomains();
  const sources = [];
  groups.forEach((g, i) => {
    const episodes = [];
    for (const seg of g.split(/#/)) {
      const parts = seg.split('$');
      if (parts.length < 2) continue;
      const name = parts[0].trim();
      const url = parts.slice(1).join('$').trim();
      if (!/^https?:\/\//i.test(url)) continue;
      if (adList.length && isAdHost(url, adList)) continue;
      episodes.push({ name: name || `第${episodes.length + 1}集`, url });
    }
    if (episodes.length) {
      sources.push({ name: froms[i] || (froms.length === 1 ? froms[0] : `线路${i + 1}`) || '播放源', episodes });
    }
  });
  return sources;
}

/** 详情项 → 详情页结构（对齐现有 parseDetailPage 的字段） */
export function parseDetail(vod, source) {
  const out = {
    title: String(vod.vod_name || '').trim(),
    year: String(vod.vod_year || ''),
    area: String(vod.vod_area || ''),
    poster: String(vod.vod_pic || '').trim(),
    desc: String(vod.vod_content || '').replace(/<[^>]+>/g, '').slice(0, 500),
    director: String(vod.vod_director || ''),
    actors: String(vod.vod_actor || ''),
    sources: parsePlaySources(vod),
    streams: [],
    iframeUrl: '',
  };
  if (out.poster.startsWith('//')) out.poster = 'https:' + out.poster;
  // 直链型源（m3u8/mp4）单独收集，便于播放器直接播
  const streams = [];
  for (const s of out.sources) {
    for (const ep of s.episodes) {
      if (/\.(m3u8|mp4|m4v)(\?|$)/i.test(ep.url) && !streams.includes(ep.url)) streams.push(ep.url);
    }
  }
  out.streams = streams;
  return out;
}

// ============ 健康探测与聚合 ============

/** 探测单个源：取一页，统计条数并记录延迟。
 *  外层再套一层硬超时兜底：安卓 CapacitorHttp / 桌面主进程 fetch 有可能忽略 AbortSignal，
 *  不能让一个卡住的源把「全部测连通」整批拖死。 */
export async function probeSource(source, opts = {}) {
  const timeout = opts.timeout || 10000;
  const t0 = Date.now();
  let timer = null;
  let r;
  try {
    r = await Promise.race([
      fetchList(source, { pg: 1, pagesize: 5, timeout }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), timeout + 2000); }),
    ]);
  } catch (e) {
    return { id: source.id, ok: false, count: 0, latency: Date.now() - t0, error: String(e && e.message || e) };
  } finally {
    if (timer) clearTimeout(timer);
  }
  const latency = Date.now() - t0;
  const count = r.list.length;
  return {
    id: source.id,
    ok: count > 0,
    count,
    latency,
    error: r.error || (count ? '' : '返回空列表'),
  };
}

/** 滑动窗口并发探测所有启用的源：始终最多 concurrency 个在飞，完成一个立刻补下一个。
 *  opts.onResult(result, done, total) 每完成一个源回调一次，供 UI 显示逐项进度；
 *  不再一次性 Promise.allSettled 全量并发，避免几十个源同时打满网络/主进程。 */
export async function probeAll(opts = {}) {
  const sources = loadSources().filter(s => s.enabled !== false);
  const size = Math.max(1, Math.min(20, Number(opts.concurrency) || 6));
  const results = new Array(sources.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < sources.length) {
      const i = next++;
      const source = sources[i];
      let value;
      try { value = await probeSource(source, opts); }
      catch (e) {
        value = { id: source.id, ok: false, count: 0, latency: 0, error: String(e && e.message || e) };
      }
      results[i] = value;
      done++;
      if (typeof opts.onResult === 'function') {
        try { opts.onResult(value, done, sources.length); } catch {}
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, sources.length) }, worker));
  return results;
}

// 聚合/搜索的默认并发上限：源多时一次性 Promise.allSettled 会把手机端原生网络层打满，
// 造成看片页首屏长时间卡住。滑动窗口始终只放 CONCURRENCY 个在飞，完成一个立刻补下一个。
// 桌面端/Capacitor 都受益；健康检查 probeAll 早已用同样的模式。
const FETCH_CONCURRENCY = 6;

/** 滑动窗口并发：最多 concurrency 个 worker 同时跑，每个 item 完成后回调 onResult。
 *  返回与输入顺序无关，但保证所有 item 都被处理；单个 worker 抛错不会中断其它 worker。 */
async function mapWithConcurrency(items, worker, concurrency, onResult) {
  const size = Math.max(1, Math.min(20, Number(concurrency) || FETCH_CONCURRENCY));
  let next = 0;
  const runner = async () => {
    while (next < items.length) {
      const i = next++;
      let value;
      try { value = await worker(items[i], i); }
      catch (e) { value = { __error: e }; }
      if (typeof onResult === 'function') {
        try { onResult(value, items[i], i); } catch {}
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, runner));
}

/** 聚合拉取某分类下所有启用源，返回 {list, failed}。
 *  typeKey: movie/tv/anime/variety，映射到各源配置的 typeId。
 *  默认跳过冷却中的源并按健康分排序，失败会写回健康状态。
 *  opts.concurrency 限制在飞请求数（默认 6）；opts.onBatch(items, failedNames) 每完成一个源回调一次，
 *  供 UI 渐进渲染，避免 57 个源全回来才出卡片。返回结构与旧版完全一致。 */
export async function fetchCategory(typeKey, opts = {}) {
  const rawSources = Array.isArray(opts.sources) ? opts.sources : loadSources().filter(s => s.enabled !== false);
  const sources = selectHealthySources(rawSources, opts);
  const limit = opts.limit || 40;
  const per = Math.max(5, Math.ceil(limit / Math.max(1, sources.length)));
  const list = [];
  const failed = [];
  // items 已按健康分排好序，窗口从高分行开始，优先展示质量好的源
  await mapWithConcurrency(sources, async source => {
    const t0 = Date.now();
    const typeId = (source.types && source.types[typeKey]) || DEFAULT_TYPES[typeKey];
    try {
      const r = await fetchList(source, { typeId, pg: 1, pagesize: per, timeout: opts.timeout || 15000 });
      recordSourceOutcome(source.id, r.list && r.list.length
        ? { ok: true, count: r.list.length, latency: Date.now() - t0, error: '' }
        : { ok: false, count: 0, latency: Date.now() - t0, error: r.error || '返回空列表' });
      return { ok: true, r, source };
    } catch (e) {
      recordSourceOutcome(source.id, { ok: false, count: 0, latency: Date.now() - t0, error: String(e && e.message || e) });
      return { ok: false, source };
    }
  }, opts.concurrency, (value, source) => {
    if (value && value.ok && value.r && value.r.list && value.r.list.length) {
      const got = [];
      for (const vod of value.r.list.slice(0, limit)) {
        const item = parseListItem(vod, value.source || source);
        if (item) { list.push(item); got.push(item); }
      }
      if (typeof opts.onBatch === 'function') {
        try { opts.onBatch(got, failed.slice()); } catch {}
      }
    } else {
      failed.push(source.name);
      if (typeof opts.onBatch === 'function') {
        try { opts.onBatch([], failed.slice()); } catch {}
      }
    }
  });
  return { list, failed };
}

/** 按关键词跨源搜索；opts.sources 可限定到选中的单个/多个源。
 *  与分类聚合一样跳过冷却源、按健康分排序，并记录真实使用结果。
 *  opts.concurrency / opts.onBatch 语义同 fetchCategory。 */
export async function search(keyword, opts = {}) {
  const rawSources = Array.isArray(opts.sources)
    ? opts.sources
    : loadSources().filter(s => s.enabled !== false);
  const sources = selectHealthySources(rawSources, opts);
  const list = [];
  const failed = [];
  await mapWithConcurrency(sources, async source => {
    const t0 = Date.now();
    try {
      const r = await fetchList(source, { keyword, pagesize: opts.limit || 20, timeout: opts.timeout || 15000 });
      recordSourceOutcome(source.id, r.list && r.list.length
        ? { ok: true, count: r.list.length, latency: Date.now() - t0, error: '' }
        : { ok: false, count: 0, latency: Date.now() - t0, error: r.error || '返回空列表' });
      return { ok: true, r };
    } catch (e) {
      recordSourceOutcome(source.id, { ok: false, count: 0, latency: Date.now() - t0, error: String(e && e.message || e) });
      return { ok: false };
    }
  }, opts.concurrency, (value, source) => {
    if (value && value.ok && value.r && value.r.list && value.r.list.length) {
      const got = [];
      for (const vod of value.r.list) {
        const item = parseListItem(vod, source);
        if (item) { list.push(item); got.push(item); }
      }
      if (typeof opts.onBatch === 'function') {
        try { opts.onBatch(got, failed.slice()); } catch {}
      }
    } else {
      failed.push(source.name);
      if (typeof opts.onBatch === 'function') {
        try { opts.onBatch([], failed.slice()); } catch {}
      }
    }
  });
  return { list, failed };
}

// ============ 从清单 URL 导入 ============

/** 从一份清单 JSON 文本里提取采集接口。
 *  支持四种形态：
 *   1) {media:[...], adult:[...], failed:[...], ...}          —— 任意数组分组的站清单（全部提取）
 *   2) [{name,api}...]                                       —— 纯数组
 *   3) {api:"..."} / {api_json:"..."}                        —— 单个接口对象
 *   4) {urls:[{key/name,api}...]}                            —— TVBox 配置
 *  返回 [{name, api, type, enabled, types}]，按格式规范化地址、自动推断 type、去重。
 *  只做数据提取，不访问网络、不判断内容。 */
export function extractApisFromManifest(text) {
  let data;
  try {
    const s = String(text || '').trim().replace(/^\ufeff/, '');
    data = JSON.parse(s);
  } catch { return []; }
  return extractEntries(data);
}

/** 拉取清单 URL → 提取接口 → 合并进本地配置。
 *  返回 {ok, total|error, added, skipped, failed}。
 *
 *  TVBox / 猫饭配置格式（顶层含 sites / parses / lives / headers / ads / spider）
 *  会被额外识别：
 *   - headers → 写入 per-host 请求头规则，立即对后续所有请求生效；
 *   - ads     → 写入广告域名黑名单，详情页里的广告直链会被剔除；
 *   - lives   → 直播清单（M3U），回传给调用方决定是否加成片单源；
 *   - spider  → 只提示；本程序不执行第三方插件。
 */
export async function fetchSubscription(url, opts = {}) {
  try {
    const text = await getText(String(url || '').trim(), opts.timeout || 20000, '');
    const found = extractApisFromManifest(text);

    // ---- TVBox 配置识别：把 headers / ads / lives / spider 段吃掉 ----
    let tvbox = null;
    try {
      const parsed = parseTvboxConfig(text);
      if (parsed.ok && (parsed.sites.length || parsed.plugins.length || parsed.headers.length
        || parsed.lives.length || parsed.ads.length || parsed.spider)) tvbox = parsed;
    } catch {}
    if (tvbox) {
      if (tvbox.headers.length) {
        // 合并进已有规则（同 host 后者覆盖），不清空用户已有的
        const merged = new Map(loadHeaderRules().map(r => [r.host, r]));
        for (const r of tvbox.headers) merged.set(r.host, r);
        saveHeaderRules(Array.from(merged.values()));
      }
      if (tvbox.ads.length) {
        const merged = new Set(loadAdDomains());
        for (const a of tvbox.ads) merged.add(a);
        saveAdDomains(Array.from(merged));
      }
    }

    if (!found.length) {
      const extra = found.unsupported ? `（其中 ${found.unsupported} 个是爬虫插件源；如需接入请在「＋片源」里选「外部解析桥」填自建解析服务地址）` : '';
      return {
        ok: false,
        error: '清单里没找到可用的采集接口（需要 api_json/api/url 字段）' + extra,
        tvbox: tvbox || null,
      };
    }
    const existing = loadSources();
    const seen = new Set(existing.map(s => sourceKey(s.api, s.type)));
    let added = 0, skipped = 0;
    const stamp = Date.now();
    for (const f of found) {
      const key = sourceKey(f.api, f.type);
      if (seen.has(key)) { skipped++; continue; }
      seen.add(key);
      existing.push({
        id: 'cms_' + stamp.toString(36) + '_' + added,
        name: f.name,
        api: f.api,
        type: normalizeType(f.type),
        enabled: true,
        types: {},
        isAdult: !!f.isAdult,
        addedAt: stamp,
      });
      added++;
    }
    saveSources(existing);
    return {
      ok: true, total: found.length, added, skipped,
      unsupported: found.unsupported || 0,
      plugins: found.plugins || [],
      tvbox: tvbox || null,
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

/** 从 cms:// 伪协议里解出 {sourceId, vodId} */
export function parseCmsUrl(playUrl) {
  const m = String(playUrl || '').match(/^cms:\/\/([^/]+)\/(.+)$/);
  if (!m) return null;
  return { sourceId: m[1], vodId: decodeURIComponent(m[2]) };
}
