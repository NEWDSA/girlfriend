// 统一网络层：按平台绕开 WebView 的 CORS 限制，抓网页文本和图片二进制。
// desktop → Electron 主进程 IPC 'fetch'；phone → CapacitorHttp 已把 fetch 换成原生实现；
// web → 直接 fetch，文本类失败时退到 r.jina.ai 代理。
import { isElectron, isPhoneApp } from './platform.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type: mime || 'application/octet-stream' });
}

// 拿任意 URL 的原始字节（Blob）。桌面走桥，其余走（可能已被原生化的）fetch。
export async function getBlob(url, timeoutMs = 20000, referrer = '') {
  if (isElectron) {
    const r = await window.wanwanDesktop.sys('fetch', { url, ...(referrer ? { referrer } : {}) });
    if (!r || !r.ok) throw new Error('net-' + ((r && r.error) || 'bridge-failed'));
    return b64ToBlob(r.base64 || '', r.contentType || '');
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Referer 在普通浏览器里属于受限请求头，会被忽略；安卓原生网络层会保留它，用于绕过部分防盗链。
    const headers = { 'User-Agent': UA };
    if (referrer && (isElectron || isPhoneApp)) headers.Referer = referrer;
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) throw new Error('http-' + res.status);
    return await res.blob();
  } finally { clearTimeout(t); }
}

// 拿网页原始文本（HTML/JSON）。web 端直连失败时退到 r.jina.ai（返回 markdown 正文）。
export async function getText(url, timeoutMs = 20000, referrer = '') {
  try {
    const b = await getBlob(url, timeoutMs, referrer);
    const t = await b.text();
    if (t && t.trim()) return t;
    throw new Error('empty-body');
  } catch (e) {
    if (isElectron || isPhoneApp) throw e;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch('https://r.jina.ai/' + url, { signal: ctrl.signal });
      if (!res.ok) throw e;
      return await res.text();
    } finally { clearTimeout(t); }
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
function decodeEntities(s) {
  return s
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return (code > 0 && code < 0x10FFFF) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] != null ? ENTITIES[e.toLowerCase()] : m;
    });
}

// HTML → 纯文本（去 script/style/标签，压空白，截断）
export function htmlToText(html, max = 8000) {
  let s = String(html || '');
  if (/^\s*[{[]/.test(s)) return s.slice(0, max); // JSON 接口原样返回
  s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  s = decodeEntities(s).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
  return s.slice(0, max);
}

export function pageTitle(html) {
  const m = String(html || '').match(/<title[^>]*>([^<]{1,120})</i);
  return m ? decodeEntities(m[1]).trim() : '';
}

// ---------- 聚合影视站工具：从页面 HTML 里挖真实播放源 ----------

/**
 * 从任意聚合影视站原始 HTML 里抓 m3u8/mp4 直链。
 * 聚合站通常把播放地址塞进：① __INITIAL_STATE__ / __NEXT_DATA__ 等 JSON 块 ② player 相关的 JS 变量 ③ iframe src。
 * 本函数用一组正则并行扫，命中了就返回完整候选数组（去重、过滤明显的非播放资源）。
 * 桌面/手机端 getText() 能拿到完整 HTML 原文（原生 fetch 不丢 script 标签），所以挖得到；
 * 纯 Web 端 getText() 失败时会走 jina.ai 代理，那只返回 markdown 正文，大概率挖不到直链——这时返回 [] 即可。
 */
export function extractStreamUrls(html) {
  const src = String(html || '');
  if (!src) return [];
  const out = new Set();

  // 命中模式：带引号或不带引号的 URL，必须以 m3u8 / mp4 / m4v 结尾（可带 ? 查询参数）
  const URL_RE = /(?:["'`])?(https?:\/\/[^"'`<>\s)\]]+?\.(m3u8|mp4|m4v)(?:\?[^"'`<>\s)\]]*)?)(?:["'`])?/gi;
  let m;
  while ((m = URL_RE.exec(src)) !== null) {
    const u = m[1];
    if (isLikelyStream(u)) out.add(u);
  }

  // JSON 块兜底：很多站把播放信息塞进 window.__INITIAL_STATE__ / __NEXT_DATA__ / 内嵌 <script>var xxx={...} 里
  // 直接 grep "m3u8"/"mp4" 关键词附近的字符串，避免漏网
  const KEY_RE = /(["'`])(https?:\/\/[^"'`<>\s)\]]+?)(m3u8|mp4)([^"'`<>\s)\]]*)\1/g;
  while ((m = KEY_RE.exec(src)) !== null) {
    const u = m[2] + m[3] + m[4];
    if (u.startsWith('http') && isLikelyStream(u)) out.add(u);
  }

  return Array.from(out);
}

/** 看起来像真的视频源，而不是 logo/封面/缩略图等资源 */
function isLikelyStream(url) {
  const u = String(url || '').toLowerCase();
  if (!u.startsWith('http')) return false;
  // 明显的非播放关键词
  const NON_STREAM = /logo|poster|cover|thumb|avatar|icon|\b1x1\b|\b2x3\b|loading|player.*\.js|\.css(\?|$)|\.svg(\?|$)/;
  if (NON_STREAM.test(u)) return false;
  return true;
}

/**
 * 聚合影视站通用搜索：给一个搜索词，同时查多个站的搜索接口/搜索页，
 * 返回 [{site, title, playUrl}] 候选列表（playUrl 是播放页 URL，不是 mp4 直链）。
 * 注意：聚合站搜索页大多走服务器渲染 + 客户端 JS 动态展示，静态 HTML 里能挖到多少不确定。
 * 本函数尽力而为，返回多少算多少；AI 拿到后可以对每个 playUrl 再抓一次 extractStreamUrls() 挖直链，
 * 挖不到就直接 pc_open / phone_open_url 让用户在应用内浏览器里看。
 */
export async function searchMediaSite(keyword, opts = {}) {
  const sites = opts.sites || DEFAULT_MEDIA_SITES;
  const results = [];
  for (const s of sites) {
    try {
      const list = await _searchOneSite(s, keyword);
      for (const r of list) results.push({ site: s.name, ...r });
    } catch (e) {
      // 单个站失败不影响其他
    }
  }
  return results;
}

export const DEFAULT_MEDIA_SITES = [
  { name: 'fofoyy', label: 'FoFoYY', searchUrl: q => `https://www.fofoyy.com/search?searchKey=${encodeURIComponent(q)}`, host: 'fofoyy.com' },
  { name: 'nnyy', label: '努努影院', searchUrl: q => `https://nnyy.in/search/?searchword=${encodeURIComponent(q)}`, host: 'nnyy.in' },
  { name: 'nbyy', label: 'NBYY', searchUrl: q => `https://www.nbyy.cc/search?searchKey=${encodeURIComponent(q)}`, host: 'nbyy.cc' },
  { name: 'ddys', label: 'DDYS', searchUrl: q => `https://ddys.so/search/${encodeURIComponent(q)}`, host: 'ddys.io' },
];

async function _searchOneSite(site, keyword) {
  const html = await getText(site.searchUrl(keyword), 15000, `https://${site.host}/`);
  const out = [];
  // 命中 <a href="/xxx/yyy"> 里带 title 属性或纯文本的标题
  // 聚合站搜索结果通常是 /dongman/123456 或 /dianying/abc123 这种路径
  const LINK_RE = /<a[^>]+href\s*=\s*(["'`])(\/[^"'`]+)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = LINK_RE.exec(html)) !== null) {
    const path = m[2];
    const text = htmlToText(m[3], 60).trim();
    if (!text || text.length < 2) continue;
    // 过滤非内容链接（分类、分页、导航）
    if (/^(\/search|\/index|\/css|\/js|\/static|\/uploads)/.test(path)) continue;
    if (/page|prev|next|下一页|上一页/.test(text)) continue;
    const playUrl = path.startsWith('http') ? path : `https://${site.host}${path}`;
    // 简单去重
    if (out.some(x => x.playUrl === playUrl)) continue;
    out.push({ title: text, playUrl });
    if (out.length >= 8) break;
  }
  return out;
}
