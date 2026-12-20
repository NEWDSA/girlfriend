// 统一网络层：按平台绕开 WebView 的 CORS 限制，抓网页文本和图片二进制。
// desktop → Electron 主进程 IPC 'fetch'；phone → CapacitorHttp 已把 fetch 换成原生实现；
// web → 直接 fetch，文本类失败时退到 r.jina.ai 代理。
import { isElectron, isPhoneApp } from './platform.js';
import { headersForUrl } from './http-headers.js';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return new Blob([u8], { type: mime || 'application/octet-stream' });
}

// 拿任意 URL 的原始字节（Blob）。桌面走桥，其余走（可能已被原生化的）fetch。
// extraHeaders：调用方附加请求头。会与 per-host 规则（http-headers.js）合并，
// 后者覆盖前者 —— 站点专用 UA 这类规则优先于调用方的通用头。
export async function getBlob(url, timeoutMs = 20000, referrer = '', extraHeaders = null) {
  const custom = headersForUrl(url);
  const headers = { 'User-Agent': UA, ...(custom || {}), ...(extraHeaders || {}) };
  if (isElectron) {
    // 把调用方的超时一并带给主进程；此前主进程写死 25s，探测类请求的 10s 超时形同虚设
    const r = await window.wanwanDesktop.sys('fetch', {
      url, timeoutMs,
      ...(referrer ? { referrer } : {}),
      ...(Object.keys(headers).length ? { headers } : {}),
    });
    if (!r || !r.ok) throw new Error('net-' + ((r && r.error) || 'bridge-failed'));
    return b64ToBlob(r.base64 || '', r.contentType || '');
  }
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    // Referer 在普通浏览器里属于受限请求头，会被忽略；安卓原生网络层会保留它，用于绕过部分防盗链。
    if (referrer && (isElectron || isPhoneApp)) headers.Referer = referrer;
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) throw new Error('http-' + res.status);
    return await res.blob();
  } finally { clearTimeout(t); }
}

// 拿网页原始文本（HTML/JSON）。web 端直连失败时退到 r.jina.ai（返回 markdown 正文）。
export async function getText(url, timeoutMs = 20000, referrer = '', extraHeaders = null) {
  try {
    const b = await getBlob(url, timeoutMs, referrer, extraHeaders);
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

// 看片发现页的分类定义（通用常量，不含任何站点地址）
// 分类 key: 'movie' 电影 / 'tv' 电视剧 / 'anime' 动漫 / 'variety' 综艺
export const MEDIA_CATEGORIES = [
  { key: 'movie',   label: '🎬 电影' },
  { key: 'tv',      label: '📺 电视剧' },
  { key: 'anime',   label: '🎨 动漫' },
  { key: 'variety', label: '🎤 综艺' },
];

// ---------- 详情页解析：播放源选择器 + 剧集列表 ----------

/**
 * 解析聚合影视站详情页 HTML，返回结构化信息：
 * {
 *   title, year, area, poster, desc, director, actors,
 *   sources: [{ name, episodes: [{ name, url, stream? }] }],  // 播放源（爱奇艺/腾讯/优酷）
 *   streams: [m3u8/mp4 直链],                                  // 直接挖到的直链
 *   iframeUrl: 第一个 iframe 播放器的 src,                     // 降级用
 * }
 */
export function parseDetailPage(html, pageUrl = '') {
  const src = String(html || '');
  if (!src) return null;

  const out = {
    title: '', year: '', area: '', poster: '', desc: '',
    director: '', actors: '',
    sources: [], streams: [], iframeUrl: '',
  };

  // --- 基础信息 ---
  // 标题：<h1>/<h2> 或 title 属性
  const h1 = src.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) out.title = htmlToText(h1[1], 60).trim();
  if (!out.title) {
    const m = src.match(/<title[^>]*>([^<]{1,80})</i);
    if (m) out.title = decodeEntities(m[1].replace(/[-|_].*$/, '').trim());
  }
  // 年份
  const yearM = out.title.match(/\((\d{4})\)/) || src.match(/(\d{4})年/);
  if (yearM) out.year = yearM[1];
  // 海报
  const posterM = src.match(/<img[^>]+(?:poster|cover|thumb)[^>]+src\s*=\s*(["'`])([^"'`]+)\1/i)
    || src.match(/<img[^>]+src\s*=\s*(["'`])([^"'`]+)\1[^>]*(?:poster|cover|thumb)/i);
  if (posterM) {
    let p = posterM[2];
    if (p.startsWith('/')) p = new URL(p, pageUrl || 'https://dummy').href;
    out.poster = p;
  }
  // 简介
  const descM = src.match(/剧情简介[：:]\s*([\s\S]{10,500}?)(?=<\/|<div|<p)/);
  if (descM) out.desc = htmlToText(descM[1], 400).trim();

  // --- 直链 ---
  out.streams = extractStreamUrls(src);

  // --- iframe 播放器（第一个） ---
  const iframeM = src.match(/<iframe[^>]+src\s*=\s*(["'`])([^"'`]+)\1/i);
  if (iframeM) {
    let iu = iframeM[2];
    if (iu.startsWith('//')) iu = 'https:' + iu;
    else if (iu.startsWith('/')) iu = new URL(iu, pageUrl || 'https://dummy').href;
    out.iframeUrl = iu;
  }

  // --- 播放源选择器 + 剧集列表 ---
  // 聚合站详情页的结构：
  //   <div class="source-tabs"> 或 <ul class="tabs">  —— 播放源选择（爱奇艺/腾讯/优酷/正片/备用）
  //     <li data-source="0">正片</li>
  //   <div class="episodes"> —— 剧集列表
  //     <a href=".../play/1-1.html">第01集</a>
  //
  // 解析策略：
  // 1. 找播放源 tab：<a>/<li>/<span> 里包含关键词（正片、备用、爱奇艺、腾讯、优酷、线路、云播等）
  // 2. 每个 tab 对应一组剧集 <a>
  // 3. 同一组剧集 URL 通常有规律：play/{id}-{ep}-{source}.html

  // 先把 HTML 按 tab 分割解析。简单起见：
  // 用"播放线路"或"播放源"附近的区域开始，往后找所有 tab + 对应的剧集链接。
  // 通用正则：匹配 tab 按钮 + 其后面紧跟的一组剧集 <a>

  // 真实站点的剧集按钮常由 JS 驱动，先从内嵌脚本推出每集的数据接口地址。
  const episodeApi = _detectEpisodeApi(src, pageUrl);

  // 方案 A：找所有 tab-like 元素（class 带 tab/source/sort/play）
  const TAB_RE = /<(?:a|li|span|button|div)[^>]*(?:class|id)\s*=\s*(["'`])([^"'`]*(?:tab|source|play|sort|线路|源)[^"'`]*)\1[^>]*>([\s\S]{0,80}?)<\/(?:a|li|span|button|div)>/gi;
  const tabCandidates = [];
  let tm;
  while ((tm = TAB_RE.exec(src)) !== null) {
    const label = htmlToText(tm[3], 30).trim();
    // 剧集按钮（class 里含 play 且文本是"第N集"）不是播放源 tab，排除掉，
    // 否则每集都会被误判成一个源，详情页会变成几十个只有一个按钮的"源"。
    if (/^(?:第\s*\d+\s*[集话]|\d+)$/i.test(label)) continue;
    if (/\b(?:ep_slug|slug)\s*=/.test(tm[0])) continue;
    if (label && label.length <= 15 && /[\u4e00-\u9fa5]|线路|源|正片|备用|爱奇艺|腾讯|优酷/.test(label)) {
      tabCandidates.push({ label, index: tm.index });
    }
  }

  // 如果没找到明确 tab，尝试关键词"播放线路"附近的内容
  if (tabCandidates.length === 0) {
    const playArea = src.match(/播放线路[\s\S]{0,2000}/i) || src.match(/播放源[\s\S]{0,2000}/i) || src.match(/线路[\s\S]{0,1000}/i);
    if (playArea) {
      // 从区域里抓剧集链接
      const epLinks = _extractEpisodeLinks(playArea[0], pageUrl, episodeApi);
      if (epLinks.length) {
        out.sources.push({ name: '播放源', episodes: epLinks });
      }
    }
  } else {
    // 按 tab index 排序，每个 tab 之间的区域就是它的剧集
    tabCandidates.sort((a, b) => a.index - b.index);
    for (let i = 0; i < tabCandidates.length; i++) {
      const tab = tabCandidates[i];
      const startIdx = tab.index;
      const endIdx = i + 1 < tabCandidates.length ? tabCandidates[i + 1].index : startIdx + 3000;
      const chunk = src.slice(startIdx, endIdx);
      const episodes = _extractEpisodeLinks(chunk, pageUrl, episodeApi);
      if (episodes.length) {
        out.sources.push({ name: tab.label || '播放源', episodes });
      }
    }
  }

  // 兜底：整篇抓一次。若比按 tab 分组更全，用它替换，
  // 避免剧集被切碎到多个"源"里，每个源只剩几集。
  const allEps = _extractEpisodeLinks(src, pageUrl, episodeApi);
  const groupedCount = out.sources.reduce((n, s) => n + s.episodes.length, 0);
  if (allEps.length && (!out.sources.length || allEps.length > groupedCount)) {
    out.sources = [{ name: '播放源', episodes: allEps }];
  }

  return out;
}

/** 从详情页内嵌脚本识别剧集数据接口模板（通用写法，不针对具体站点）。
 *  常见形式：var url = '/xxx/{0}/{1}'.replace('{0}', '数字id').replace('{1}', ep_slug)
 *  返回带 {slug} 占位符的绝对 URL，供每集直接请求拿 m3u8。
 */
function _detectEpisodeApi(html, baseUrl) {
  const m = String(html || '').match(
    /var\s+url\s*=\s*(['"])([^'"]+\{0\}[^'"]*\{1\}[^'"]*)\1\s*\.\s*replace\(\s*['"]\{0\}['"]\s*,\s*['"](\d+)['"]\s*\)/i
  );
  if (!m) return '';
  let origin = '';
  try { origin = new URL(baseUrl || 'https://dummy').origin; } catch { return ''; }
  return origin + m[2].replace('{0}', m[3]).replace('{1}', '{slug}');
}

/** 从一段 HTML 里提取剧集链接：常规 <a href="/play/...">第01集</a>，
 *  以及 JS 驱动的剧集按钮 <li ep_slug="ep1"> / <li slug="ep1">第01集</li>。
 */
function _extractEpisodeLinks(html, baseUrl, apiTpl = '') {
  const out = [];
  const seen = new Set();
  // 1) 常规剧集链接：href 含 play / vod / video 关键词
  const EP_RE = /<a[^>]+href\s*=\s*(["'`])([^"'`]+)\1[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = EP_RE.exec(html)) !== null) {
    const path = m[2];
    const label = htmlToText(m[3], 30).trim();
    if (!label || label.length < 1) continue;
    if (!/(play|vod|video|\/\d+[-_\/]\d+)/i.test(path)) continue;
    // 常规剧集链接的文案必须带集数标记，排除 "supports HTML5 video" 之类的说明文字
    if (!/第|集|话|EP|S\d+E\d+/i.test(label)) continue;
    if (/(page|prev|next|换源|切换|播放|全屏)/.test(label)) continue;
    let url = path.startsWith('http') ? path : `https://${new URL(baseUrl || 'https://dummy', baseUrl).host}${path}`;
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ name: label, url });
    if (out.length >= 50) break;
  }

  // 2) JS 驱动的剧集按钮：slug 在 <li> 上，文本在 <a> 里。
  //    这类剧集没有独立页面，用上面识别出的接口模板生成每集 URL。
  if (apiTpl && out.length < 50) {
    const LI_RE = /<li\b([^>]*\b(?:ep_slug|slug)\s*=\s*(["'`])([^"'`]+)\2[^>]*)>([\s\S]*?)<\/li>/gi;
    let lm;
    while ((lm = LI_RE.exec(html)) !== null) {
      const slug = lm[3];
      const label = htmlToText(lm[4], 30).trim();
      if (!label || !/第|集|话|EP|S\d+E\d+/i.test(label)) continue;
      const url = apiTpl.replace('{slug}', encodeURIComponent(slug));
      if (seen.has(url)) continue;
      seen.add(url);
      out.push({ name: label, url });
      if (out.length >= 50) break;
    }
  }
  return out;
}
