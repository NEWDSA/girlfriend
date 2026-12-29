// per-host 自定义请求头规则
//
// 用途：TVBox / 猫饭一类的配置里常有 headers 段，给某些域名指定专用 UA 或 Referer：
//   "headers": [{ "host": "hlsztemgsplive.miguvideo.com",
//                 "header": { "User-Agent": "bingcha/1.1 (mianfeifenxiang) " } }]
// 大肥鱼默认用固定 Chrome UA，遇到这类站点会被拒或拿到错误页面。
//
// 设计约束：
//   - 规则由使用者从自己的配置里导入，程序不内置任何域名；
//   - 只做「按 host 匹配 → 合并请求头」这一件事，不解析内容、不判断站点；
//   - 存 localStorage，与片源配置同级别，可导出/清空。
//
// 匹配规则：
//   host 精确匹配（忽略大小写）；
//   host 以 '.' 开头视为「该域名及其子域」（如 ".example.com" 匹配 a.example.com）；
//   host 含 '*' 视为简单通配（只支持单段 * ，如 "*.example.com"）。

const STORE_KEY = 'wwp-http-headers';

/** 读取已保存的规则数组 [{host, header}] */
export function loadHeaderRules() {
  try {
    const arr = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
    if (!Array.isArray(arr)) return [];
    return arr
      .filter(r => r && typeof r === 'object' && r.host && r.header && typeof r.header === 'object')
      .map(r => ({
        host: String(r.host).trim().toLowerCase(),
        header: sanitizeHeader(r.header),
      }))
      .filter(r => r.host && Object.keys(r.header).length);
  } catch { return []; }
}

/** 保存规则数组（覆盖式） */
export function saveHeaderRules(list) {
  try {
    const arr = (Array.isArray(list) ? list : [])
      .filter(r => r && typeof r === 'object' && r.host && r.header && typeof r.header === 'object')
      .map(r => ({ host: String(r.host).trim().toLowerCase(), header: sanitizeHeader(r.header) }))
      .filter(r => r.host && Object.keys(r.header).length)
      .slice(0, 200);
    localStorage.setItem(STORE_KEY, JSON.stringify(arr));
    return { ok: true, count: arr.length };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

/** 清空全部规则 */
export function clearHeaderRules() {
  try { localStorage.removeItem(STORE_KEY); return { ok: true }; } catch { return { ok: false }; }
}

/** 过滤掉不允许透传的头（浏览器/原生层会拒绝或无意义的） */
const DENY_HEADERS = new Set([
  'host', 'content-length', 'connection', 'origin', 'cookie2', 'transfer-encoding',
]);

export function sanitizeHeader(h) {
  const out = {};
  for (const [k, v] of Object.entries(h || {})) {
    const key = String(k).trim();
    if (!key) continue;
    if (DENY_HEADERS.has(key.toLowerCase())) continue;
    if (v == null) continue;
    const val = String(v).trim();
    if (!val) continue;
    if (val.length > 500) continue;
    out[key] = val;
  }
  return out;
}

/** 单个 host 是否命中规则 */
export function hostMatches(ruleHost, targetHost) {
  const r = String(ruleHost || '').toLowerCase().trim();
  const h = String(targetHost || '').toLowerCase().trim();
  if (!r || !h) return false;
  if (r.includes('*')) {
    // 单段通配："*.example.com" → 正则
    const re = new RegExp('^' + r.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^.]*') + '$');
    return re.test(h);
  }
  if (r.startsWith('.')) return h === r.slice(1) || h.endsWith(r);
  return h === r;
}

/** 取某个 URL 命中的所有请求头（合并后者覆盖前者） */
export function headersForUrl(url, rules) {
  let host = '';
  try { host = new URL(String(url || '')).hostname.toLowerCase(); } catch { return {}; }
  if (!host) return {};
  const list = Array.isArray(rules) ? rules : loadHeaderRules();
  const merged = {};
  for (const r of list) {
    if (!r || !r.host) continue;
    if (!hostMatches(r.host, host)) continue;
    Object.assign(merged, r.header || {});
  }
  return merged;
}

/** 从 TVBox 配置的 headers 段提取规则（[{host, header}]） */
export function extractHeaderRules(tvboxHeaders) {
  const out = [];
  const arr = Array.isArray(tvboxHeaders) ? tvboxHeaders : [];
  for (const h of arr) {
    if (!h || typeof h !== 'object') continue;
    const host = String(h.host || '').trim();
    const header = h.header && typeof h.header === 'object' ? h.header : null;
    if (!host || !header) continue;
    const clean = sanitizeHeader(header);
    if (!Object.keys(clean).length) continue;
    out.push({ host: host.toLowerCase(), header: clean });
  }
  return out;
}
