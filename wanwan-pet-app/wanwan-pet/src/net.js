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
