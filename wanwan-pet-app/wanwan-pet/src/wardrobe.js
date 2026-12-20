// 自主换装/换场景的资产层：在线服装包 manifest 拉取、图片下载压缩、文生图 API、IndexedDB 图片存储、多源网上搜图。
import { getText, getBlob } from './net.js';
import { isPhoneApp, isElectron } from './platform.js';
import { stripWatermark } from './watermark.js';

const store = {
  get(k, d) { try { const v = localStorage.getItem('wwp-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wwp-' + k, JSON.stringify(v)); } catch {} },
};

// ---------- 水印过滤：源头拦截 ----------
// 已知水印密集的素材站域名，直接跳过，避免浪费下载/去水印算力
const WATERMARK_DOMAINS = [
  /\bzcool\.com\.cn/i,       // 站酷
  /\b(istockphoto|shutterstock|gettyimages)\.com/i,
  /\b(huaban|banzhaojie|duitang|weibo\.com\/(?:pic|tv|photo))/i,
  /\bpinimg\.com/i,          // Pinterest 大图带水印
  /\baliexpress\.com/i,      // 商品图水印
];
function isWatermarkHeavy(url) {
  try {
    const host = new URL(url).hostname;
    return WATERMARK_DOMAINS.some(re => re.test(host));
  } catch { return false; }
}

// 搜索结果的下载线索：AI 只把原图 url 传回来时，仍能找到缩略图和来源页做防盗链兜底。
const imageHints = new Map();
const searchDiagnostics = {};
export function getSearchDiagnostics() { return { ...searchDiagnostics }; }
function asHttpUrl(v) {
  let s = String(v || '').trim().replace(/&amp;/gi, '&');
  if (s.startsWith('//')) s = 'https:' + s;
  if (!/^https?:\/\//i.test(s)) return '';
  try { return new URL(s).href; } catch { return ''; }
}
function rememberImage(r) {
  const url = asHttpUrl(r.url);
  if (!url) return null;
  const thumb = asHttpUrl(r.thumb);
  const page = asHttpUrl(r.page);
  const item = { ...r, url, ...(thumb ? { thumb } : {}), ...(page ? { page } : {}) };
  if (r.w) item.w = Number(r.w) || r.w;
  if (r.h) item.h = Number(r.h) || r.h;
  imageHints.set(url, { thumb, page, referrer: r.referrer || '' });
  if (imageHints.size > 600) imageHints.delete(imageHints.keys().next().value);
  return item;
}

// ---------- IndexedDB：新图二进制存这里，localStorage 只留元数据 ----------
const DB = 'wwp-wardrobe';
function assetDb() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('images');
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
export async function saveImg(key, dataURL) {
  const d = await assetDb();
  return new Promise((res, rej) => {
    const t = d.transaction('images', 'readwrite');
    t.objectStore('images').put(dataURL, key);
    t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
  });
}
export async function loadImg(key) {
  try {
    const d = await assetDb();
    return await new Promise((res, rej) => {
      const rq = d.transaction('images', 'readonly').objectStore('images').get(key);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror = () => rej(rq.error);
    });
  } catch { return null; }
}
export async function delImg(key) {
  const d = await assetDb();
  return new Promise((res, rej) => {
    const t = d.transaction('images', 'readwrite');
    t.objectStore('images').delete(key);
    t.oncomplete = res; t.onerror = () => rej(t.error);
  });
}

// ---------- 下载与压缩 ----------
async function fetchBlob(url, timeoutMs = 20000, referrer = '') {
  return getBlob(url, timeoutMs, referrer);
}
async function getJson(url, timeoutMs = 15000) {
  return JSON.parse(await (await fetchBlob(url, timeoutMs)).text());
}
function loadImgEl(src) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => rej(new Error('decode-failed'));
    img.src = src;
  });
}
// 下载并压成 dataURL：png/webp 用 webp 保留透明通道，其余 jpeg。
// options.thumb/page 可显式传入；AI 只传回原图 URL 时也会从本次搜索缓存里找兜底线索。
export async function urlToDataURL(url, max = 768, q = 0.8, options = null) {
  const original = asHttpUrl(url);
  if (!original) throw new Error('bad-image-url');
  const hint = imageHints.get(original) || {};
  const candidates = [...new Set([
    original,
    asHttpUrl(options && options.thumb),
    asHttpUrl(hint.thumb),
  ].filter(Boolean))];
  const sourceRef = hint.referrer || '';
  const pageRef = asHttpUrl(options && options.page) || hint.page || '';
  const explicitRef = asHttpUrl(options && options.referrer) || '';
  let blob = null, img = null, objUrl = '', lastErr = null;
  try {
    for (const candidate of candidates) {
      const refs = candidate === original
        ? ['', explicitRef, pageRef, sourceRef]
        : ['', sourceRef || pageRef];
      for (const referrer of [...new Set(refs.filter(Boolean))]) {
        try {
          const got = await fetchBlob(candidate, 20000, referrer);
          // 有些反爬页会返回 200 + HTML，不能把它当图片交给 canvas。
          if (got.type && /^(text\/|application\/(json|html|xml))/i.test(got.type)) throw new Error('not-an-image');
          const trialUrl = URL.createObjectURL(got);
          try {
            img = await loadImgEl(trialUrl);
            blob = got;
            objUrl = trialUrl;
            break;
          } catch (e) {
            URL.revokeObjectURL(trialUrl);
            throw e;
          }
        } catch (e) { lastErr = e; }
        if (blob) break;
      }
      if (blob) break;
    }
    if (!blob || !img) throw lastErr || new Error('image-download-failed');
    const s = Math.min(1, max / Math.max(img.width, img.height));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.width * s));
    cv.height = Math.max(1, Math.round(img.height * s));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    stripWatermark(cv);
    const hasAlpha = /png|webp/.test(blob.type);
    return cv.toDataURL(hasAlpha ? 'image/webp' : 'image/jpeg', q);
  } finally { if (objUrl) URL.revokeObjectURL(objUrl); }
}
// 聊天预览用的小缩略图（进 chatLog 持久化，体积可控）
export async function thumbOf(dataURL, max = 320) {
  const img = await loadImgEl(dataURL);
  const s = Math.min(1, max / Math.max(img.width, img.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.width * s));
  cv.height = Math.max(1, Math.round(img.height * s));
  cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.7);
}
// 背景图主色（写 look.imgTint，和设置面板导入背景图同一算法）
export async function tintOf(dataURL) {
  const img = await loadImgEl(dataURL);
  const s = Math.min(1, 64 / Math.max(img.width, img.height));
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.round(img.width * s));
  cv.height = Math.max(1, Math.round(img.height * s));
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
  let ar = 0, ag = 0, ab = 0, cnt = 0;
  for (let i = 0; i < px.length; i += 40) { ar += px[i]; ag += px[i + 1]; ab += px[i + 2]; cnt++; }
  return '#' + [ar, ag, ab].map(v => Math.max(0, Math.min(255, Math.round(v / (cnt || 1)))).toString(16).padStart(2, '0')).join('');
}

// ---------- 在线服装包 ----------
let packCache = null, packAt = 0, packUrlCached = '';
export async function getPack(force = false) {
  const url = String(store.get('packUrl', '') || '').trim();
  if (!url) return null;
  if (!force && packCache && url === packUrlCached && Date.now() - packAt < 5 * 60000) return packCache;
  const blob = await fetchBlob(url, 15000);
  const j = JSON.parse(await blob.text());
  if (!j || typeof j !== 'object' || !Array.isArray(j.outfits) || !Array.isArray(j.scenes)) throw new Error('bad-manifest');
  j._base = url;
  packCache = j; packAt = Date.now(); packUrlCached = url;
  return j;
}
// 挑候选：排除已入库/被拒的 id，乱序返回，调用方逐个试下载
export function pickCandidates(kind, pack, taken) {
  const list = (kind === 'outfit' ? pack.outfits : pack.scenes) || [];
  return list
    .filter(o => o && o.id && o.url && !taken.has(o.id))
    .map(o => ({ id: o.id, name: o.name || o.id, tag: o.tag || '', desc: o.desc || '', url: new URL(o.url, pack._base).href }))
    .sort(() => Math.random() - 0.5);
}

// ---------- 文生图 API（独立配置，不复用聊天 profiles） ----------
export function imgApiReady() {
  const c = store.get('imgApi', {});
  return !!(c.base && c.model);
}
// 角色人设 + 构图规范：必须与 assets2d/cut/ 默认立绘风格一致
// 默认立绘 8 套全部为：亚洲女性 + 半身像（裁到大腿中上部、不拍脚）+ 写实照片 + 纯净浅色渐变背景
const CHAR = `竖构图半身人像摄影照片：
1. 【人物】一位22岁亚洲女性，黑色及肩长发，淡妆，直视镜头温柔浅笑，身体正对镜头自然站立
2. 【裁切】从头顶到大腿中上部，不拍膝盖、不拍脚、不拍小腿，头顶留适度留白
3. 【姿势】双手放松自然（可插兜、轻握衣摆、持杯或垂在身体两侧）
4. 【服装】布料纹理清晰可见，褶皱自然
5. 【背景】纯净浅米色或浅灰色均匀渐变，无任何图案、道具、场景元素（CSS会做渐隐遮罩，背景必须纯色）
6. 【打光】柔和前侧顺光，几乎无硬阴影，肤色自然
7. 【色调】暖色调，低饱和度，莫兰迪感
8. 【风格】photorealistic，真人照片级真实感，非插画非动漫非卡通
9. 【负面】非男性、非男人、非男青年、非男孩、非男性形象、non-male、no man、male face prohibited，非全身像，非插画动漫卡通`;
const OUTFIT_BASE = CHAR + '\n穿着';
export function genPrompt(kind, hint) {
  if (kind === 'outfit') return `${OUTFIT_BASE}${hint || '一条崭新的时尚连衣裙'}`;
  return `空场景摄影照片，无人物，${hint || '温馨舒适的小房间'}，柔和光线，清新温暖的色调，横构图，高质量`;
}
// 主流文生图 API 都支持 negative_prompt，不支持的会忽略
export function genNegative(kind) {
  if (kind === 'outfit') return '男性,男人,男青年,男孩,male,man,boy,non-female,动漫,插画,卡通,anime,cartoon,illustration,全身像,full body';
  return '';
}
export async function generateImage(kind, hint) {
  const c = store.get('imgApi', {});
  if (!c.base || !c.model) throw new Error('no-image-api');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 60000);
  try {
    const res = await fetch(String(c.base).replace(/\/+$/, '') + '/images/generations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(c.key ? { Authorization: 'Bearer ' + c.key } : {}) },
      body: JSON.stringify({
        model: c.model,
        prompt: genPrompt(kind, hint),
        negative_prompt: genNegative(kind),
        n: 1,
        // 尺寸对齐默认立绘比例 0.7 (900x1286)；768x1152 ≈ 0.667 最接近
        size: kind === 'outfit' ? '768x1152' : '1024x768',
        response_format: 'b64_json',
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('gen-http-' + res.status);
    const j = await res.json();
    const it = (j && j.data && j.data[0]) || {};
    if (it.b64_json) return 'data:image/png;base64,' + it.b64_json;
    if (it.url) return await urlToDataURL(it.url, kind === 'outfit' ? 768 : 1600, kind === 'outfit' ? 0.8 : 0.85);
    throw new Error('gen-empty');
  } finally { clearTimeout(t); }
}

// ---------- 网上搜图（多源并行：百度图片 / 360图片 / Wikimedia / Openverse / 大都会博物馆） ----------
const WEB_Q = {
  outfit: ['woman fashion dress', 'woman casual outfit', 'woman sweater street fashion', 'evening gown woman', 'traditional dress woman', 'woman summer outfit',
    'jk uniform pleated skirt', 'black stockings woman heels', 'red high heels woman', 'woman mini skirt street outfit'],
  scene: ['cozy bedroom interior', 'living room interior warm', 'cafe interior window', 'bookshelf study room', 'seaside window view room', 'minimalist room plants'],
};
// 常见中文描述 → 英文检索词（Commons/Openverse/Met 是英文索引；中文原文会发给百度和 360）
const CN2EN = {
  '红色': 'red', '蓝色': 'blue', '黑色': 'black', '白色': 'white', '粉色': 'pink', '绿色': 'green', '黄色': 'yellow', '紫色': 'purple', '米色': 'beige', '灰色': 'gray',
  '连衣裙': 'dress', '裙子': 'dress', '半身裙': 'skirt', '百褶裙': 'pleated skirt', '长裙': 'long dress', '短裙': 'short skirt',
  '旗袍': 'cheongsam dress', '礼服': 'evening gown', '婚纱': 'wedding dress', '蕾丝': 'lace dress', '缎面': 'satin dress',
  '衬衫': 'shirt', 'T恤': 't-shirt', '卫衣': 'hoodie', '毛衣': 'sweater', '针织': 'knit', '开衫': 'cardigan', '马甲': 'vest',
  '外套': 'jacket', '夹克': 'jacket', '风衣': 'trench coat', '大衣': 'coat', '西装': 'suit', '羽绒服': 'down jacket', '披肩': 'shawl',
  '牛仔': 'denim jeans', '短裤': 'shorts', '背带裤': 'overalls', '校服': 'school uniform', '制服': 'uniform',
  'JK制服': 'jk uniform', 'JK': 'jk uniform', '水手服': 'sailor school uniform', '超短裙': 'mini skirt', '包臀裙': 'pencil skirt', '蓬蓬裙': 'tutu skirt',
  '黑丝': 'black stockings', '白丝': 'white stockings', '肉丝': 'nude beige stockings', '丝袜': 'stockings', '吊带袜': 'garter stockings', '长筒袜': 'thigh-high stockings', '过膝袜': 'thigh-high socks',
  '高跟鞋': 'high heels', '细跟': 'stiletto heels', '玛丽珍鞋': 'mary jane shoes', '乐福鞋': 'loafers',
  '汉服': 'hanfu', '和服': 'kimono', '洛丽塔': 'lolita dress', '运动': 'sportswear', '睡衣': 'pajamas', '泳装': 'swimsuit',
  '格子': 'plaid', '条纹': 'striped', '碎花': 'floral', '露肩': 'off-shoulder', '复古': 'vintage', '简约': 'minimalist', '优雅': 'elegant',
  '卧室': 'bedroom', '客厅': 'living room', '书房': 'study room', '咖啡厅': 'cafe', '咖啡馆': 'cafe', '餐厅': 'dining room', '厨房': 'kitchen',
  '窗边': 'window', '阳台': 'balcony', '壁炉': 'fireplace', '书架': 'bookshelf', '花园': 'garden', '海边': 'seaside', '沙滩': 'beach',
  '山': 'mountain', '森林': 'forest', '雪景': 'snow', '日落': 'sunset', '夜景': 'night view', '温馨': 'cozy', '女孩': 'woman', '女生': 'woman',
};
function enQuery(hint) {
  if (!hint) return '';
  if (/^[a-zA-Z0-9\s.,'-]+$/.test(hint)) return hint; // 已是英文直接用
  const terms = [];
  const keys = Object.keys(CN2EN).sort((a, b) => b.length - a.length); // 长词优先，避免"连衣裙"被"裙"抢走
  let rest = hint;
  for (const k of keys) if (CN2EN[k] && rest.includes(k)) { terms.push(CN2EN[k]); rest = rest.split(k).join(' '); }
  if (!terms.length) return '';
  const kindWord = /dress|gown|shirt|jacket|coat|sweater|hoodie|skirt|jeans|uniform|kimono|hanfu|pajamas|swimsuit|suit|stockings|socks|heels/.test(terms.join(' ')) ? 'woman' : '';
  return [...new Set([...(kindWord ? [kindWord] : []), ...terms])].join(' ');
}

const hid = s => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h.toString(36); };

// Wikimedia Commons：免 key、允许跨域、图片可直接下载
async function srcCommons(q, limit = 30) {
  const u = 'https://commons.wikimedia.org/w/api.php?action=query&format=json&origin=*'
    + '&generator=search&gsrnamespace=6&gsrlimit=' + limit
    + '&gsrsearch=' + encodeURIComponent('filetype:bitmap ' + q)
    + '&prop=imageinfo&iiprop=url%7Cmime%7Csize&iiurlwidth=1200';
  const j = await getJson(u);
  const out = [];
  for (const p of Object.values((j.query && j.query.pages) || {})) {
    const ii = p.imageinfo && p.imageinfo[0];
    if (!ii || !/^image\/(jpeg|png|webp)$/.test(ii.mime || '')) continue;
    out.push({
      id: 'web-' + p.pageid,
      name: String(p.title || '').replace(/^File:/i, '').replace(/\.[a-z]+$/i, '').replace(/[_-]+/g, ' ').slice(0, 40),
      url: ii.thumburl || ii.url, w: ii.width, h: ii.height, source: 'commons',
    });
  }
  return out;
}
function decodeHtmlText(value) {
  return String(value || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&quot;/gi, '"').replace(/&apos;/gi, "'").replace(/&#39;/g, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}
function imageTitle(value, fallback, max = 40) {
  return decodeHtmlText(value).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}
// 百度图片 JSON 搜索：相当于按关键词搜索全网图片，免 key。接口不允许跨域，走统一网络层（桌面/手机端）
async function srcBaidu(q, limit = 30) {
  const u = 'https://image.baidu.com/search/acjson?tn=resultjson_com&ipn=rj&word=' + encodeURIComponent(q) + '&pn=0&rn=30&ie=utf-8';
  let j;
  try { j = JSON.parse((await getText(u, 15000, 'https://image.baidu.com/')).replace(/\\'/g, "'")); } catch { throw new Error('baidu-fail'); }
  const out = [];
  for (const d of j.data || []) {
    if (!d) continue;
    // middleURL/thumbURL 是百度图片缓存，通常比 replaceURL 指向的源站原图更稳定。
    const url = asHttpUrl(String(d.middleURL || d.thumbURL || d.replaceURL || '').replace(/["\\]/g, ''));
    if (!url) continue;
    const item = rememberImage({
      id: 'bd-' + hid(url),
      name: imageTitle(d.fromPageTitleEnc || d.fromPageTitle || d.noun, q),
      url,
      thumb: d.thumbURL || d.middleURL,
      w: Number(d.width) || 0,
      h: Number(d.height) || 0,
      source: 'baidu',
      referrer: 'https://image.baidu.com/',
    });
    if (item) out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
// 360 图片搜索（image.so.com）：另一个无需 API key 的全文图片搜索源，补充百度未收录的商品、场景与照片。
async function src360(q, limit = 30) {
  const u = 'https://image.so.com/j?q=' + encodeURIComponent(q) + '&src=srp&sn=0&pn=30';
  let j;
  try { j = JSON.parse(await getText(u, 15000, 'https://image.so.com/')); } catch { throw new Error('so-fail'); }
  const out = [];
  for (const d of j.list || []) {
    if (!d) continue;
    const url = asHttpUrl(d.img || d.thumb);
    if (!url) continue;
    const item = rememberImage({
      id: 'so-' + (d.id || hid(url)),
      name: imageTitle(d.title || d.litetitle, q),
      url,
      thumb: d.thumb || d._thumb,
      page: d.link || d.dspurl,
      w: Number(d.width) || 0,
      h: Number(d.height) || 0,
      source: 'so360',
      referrer: 'https://image.so.com/',
    });
    if (item) out.push(item);
    if (out.length >= limit) break;
  }
  return out;
}
// Google 图片：免 Key 网页解析。部分地区/代理只返回启用 JS 的跳转壳或验证页，
// 此时明确标记不可用并由百度/360 兜底，不把壳页面当成搜索结果。
function cleanSearchUrl(value) {
  let s = decodeHtmlText(value).replace(/\\u003d/gi, '=').replace(/\\u0026/gi, '&').replace(/\\\//g, '/').replace(/\\"/g, '"');
  if (s.startsWith('/url?') || s.startsWith('/url?q=')) {
    try { s = new URL(s, 'https://www.google.com').searchParams.get('q') || ''; } catch {}
  }
  return asHttpUrl(s);
}
async function srcGoogle(q, limit = 30) {
  const u = 'https://www.google.com/search?tbm=isch&hl=en&gl=us&safe=active&q=' + encodeURIComponent(q);
  const html = await getText(u, 12000, 'https://www.google.com/');
  if (/unusual traffic|automated queries|please enable javascript|httpservice\/retry\/enablejs/i.test(html) && !/class="iusc"|"murl"/.test(html)) {
    throw new Error('google-js-or-captcha');
  }
  const out = [];
  const seen = new Set();
  const add = (raw, title, thumb, page, w, h) => {
    const url = cleanSearchUrl(raw);
    if (!url || seen.has(url) || /google\.com\/(images|search|url)|gstatic\.com\/images|googleusercontent\.com\/(?:image|search)/i.test(url)) return;
    if (/\.(?:svg|gif|ico)(?:[?#]|$)/i.test(url)) return;
    seen.add(url);
    const item = rememberImage({
      id: 'gg-' + hid(url), name: imageTitle(title, q), url,
      thumb: cleanSearchUrl(thumb) || url, page: cleanSearchUrl(page),
      w: Number(w) || 0, h: Number(h) || 0, source: 'google', referrer: 'https://www.google.com/',
    });
    if (item) out.push(item);
  };
  // 经典图片页：<a class="iusc" m="{&quot;murl&quot;:...}">
  for (const m of html.matchAll(/\bm="((?:&quot;|&#34;|")[^"]*?)"/g)) {
    try {
      const j = JSON.parse(decodeHtmlText(m[1]));
      add(j.murl, j.t || q, j.turl, j.purl, j.mw, j.mh);
    } catch {}
    if (out.length >= limit) break;
  }
  // 新版/脚本内嵌结果：提取转义后的 ["https://...jpg",宽,高] 或普通图片直链。
  if (out.length < limit) {
    for (const m of html.matchAll(/(?:\\?"|=)(https?:[^"'<>]{20,1200}?\.(?:jpe?g|png|webp)(?:[?#][^"'<>]{0,500})?)/gi)) {
      add(m[1], q, '', '', 0, 0);
      if (out.length >= limit) break;
    }
  }
  if (!out.length) throw new Error('google-no-parseable-images');
  return out;
}
// Openverse：聚合 Flickr 等开放版权图库，免 key 允许跨域（匿名有限流，失败就跳过）
async function srcOpenverse(q, limit = 15) {
  const u = 'https://api.openverse.org/v1/images/?q=' + encodeURIComponent(q)
    + '&page_size=' + limit + '&fields=id,title,url,width,height,source';
  const j = await getJson(u);
  return (j.results || []).filter(r => r && r.url).map(r => ({
    id: 'ov-' + r.id, name: String(r.title || q).slice(0, 40), url: r.url, w: r.width, h: r.height, source: 'openverse',
  }));
}
// 大都会博物馆开放藏品：免 key 允许跨域，服装史/室内画作素材，英文检索命中率高
async function srcMet(q, limit = 6) {
  const s = await getJson('https://collectionapi.metmuseum.org/public/collection/v1/search?q=' + encodeURIComponent(q) + '&hasImages=true');
  const ids = (s.objectIDs || []).slice(0, limit);
  const objs = await Promise.all(ids.map(id => getJson('https://collectionapi.metmuseum.org/public/collection/v1/objects/' + id, 20000).catch(() => null)));
  return objs.filter(o => o && o.primaryImageSmall).map(o => ({
    id: 'met-' + o.objectID, name: String(o.title || o.objectName || q).slice(0, 40), url: o.primaryImageSmall, source: 'met',
  }));
}

// 多源并行搜图。关键词绝不静默丢弃：翻译表没命中时，中文原文照样发给中文搜索引擎和 Commons。
export async function searchImages(query, kind = 'any') {
  const q = String(query || '').trim();
  if (!q) throw new Error('empty-query');
  const en = enQuery(q);
  const boost = kind === 'outfit' ? ' woman' : kind === 'scene' ? ' interior' : '';
  const enQ = en ? en + (/\b(woman|interior)\b/.test(en) ? '' : boost) : '';
  const webNative = isElectron || isPhoneApp;
  const [google, baidu, so360, commons, commonsZh, openverse, met] = await Promise.all([
    srcGoogle(q).then(list => { searchDiagnostics.google = { ok: true, count: list.length }; return list; })
      .catch(e => { searchDiagnostics.google = { ok: false, error: String(e && e.message || e) }; return []; }),
    webNative ? srcBaidu(q).then(list => { searchDiagnostics.baidu = { ok: true, count: list.length }; return list; })
      .catch(e => { searchDiagnostics.baidu = { ok: false, error: String(e && e.message || e) }; return []; }) : Promise.resolve([]),
    webNative ? src360(q).then(list => { searchDiagnostics.so360 = { ok: true, count: list.length }; return list; })
      .catch(e => { searchDiagnostics.so360 = { ok: false, error: String(e && e.message || e) }; return []; }) : Promise.resolve([]),
    srcCommons(enQ || q).catch(() => []),
    en && en !== q ? srcCommons(q).catch(() => []) : Promise.resolve([]),
    srcOpenverse(enQ || q).catch(() => []),
    en ? srcMet(en).catch(() => []) : Promise.resolve([]),
  ]);
  // 源优先级：开放版权源（Commons/Openverse/Met）先放，水印最少；
  // 百度/360/Google 作为兜底后补。已知水印密集域名一律跳过，避免浪费下载+去水印算力。
  const lists = [commons, commonsZh, openverse, met, interleaveImages(baidu, so360, google)];
  const seen = new Set();
  const out = [];
  for (const arr of lists) for (const r of arr) {
    if (!r.url || seen.has(r.url)) continue;
    seen.add(r.url);
    if (isWatermarkHeavy(r.url)) continue;
    out.push(r);
  }
  if (!out.length) throw new Error('web-no-result');
  if (kind === 'outfit' || kind === 'scene') {
    const shapeScore = r => {
      if (!r.w || !r.h) return 0;
      return kind === 'outfit' ? (r.h > r.w ? 1 : -1) : (r.w > r.h ? 1 : -1);
    };
    // 稳定排序：符合竖图/横图的优先；尺寸未知与不合适的仍保留，下载阶段再试。
    return out.map((r, i) => ({ r, i })).sort((a, b) => shapeScore(b.r) - shapeScore(a.r) || a.i - b.i).map(x => x.r);
  }
  return out;
}

function interleaveImages(...lists) {
  const out = [];
  const n = Math.max(0, ...lists.map(a => a.length));
  for (let i = 0; i < n; i++) for (const list of lists) if (list[i]) out.push(list[i]);
  return out;
}

// ---------- 视频搜索：返回观看页，不把网页地址当成 mp4 直链 ----------
function ytText(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (v.simpleText) return String(v.simpleText);
  if (Array.isArray(v.runs)) return v.runs.map(r => r && r.text || '').join('');
  if (v.accessibility && v.accessibility.accessibilityData) return String(v.accessibility.accessibilityData.label || '');
  return '';
}
function findYtVideoRenderers(root, out = [], seen = new Set(), depth = 0) {
  if (!root || typeof root !== 'object' || depth > 18 || out.length >= 60) return out;
  if (Array.isArray(root)) {
    for (const v of root) findYtVideoRenderers(v, out, seen, depth + 1);
    return out;
  }
  const vr = root.videoRenderer;
  if (vr && vr.videoId && !seen.has(vr.videoId)) {
    seen.add(vr.videoId);
    out.push(vr);
  }
  for (const [k, v] of Object.entries(root)) {
    if (k === 'videoRenderer') continue;
    if (v && typeof v === 'object') findYtVideoRenderers(v, out, seen, depth + 1);
    if (out.length >= 60) break;
  }
  return out;
}
function biliDuration(v) {
  const raw = v.duration;
  if (typeof raw === 'string' && raw.includes(':')) return raw;
  const sec = Number(raw) || 0;
  if (!sec) return '';
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0');
}
function biliResults(rows, q, limit) {
  const results = [];
  for (const v of rows || []) {
    if (!v || !v.bvid) continue;
    const title = imageTitle(v.title, q, 120);
    if (!title) continue;
    const play = Number(v.play != null ? v.play : v.stat && (v.stat.view || v.stat.vv)) || 0;
    const author = v.author || v.uname || (v.owner && v.owner.name);
    results.push({
      id: 'bili-' + v.bvid,
      title,
      name: title,
      url: 'https://www.bilibili.com/video/' + v.bvid,
      page: 'https://www.bilibili.com/video/' + v.bvid,
      source: 'bilibili',
      channel: imageTitle(author, '', 80),
      duration: biliDuration(v),
      views: play > 0 ? String(play) : '',
      ...(asHttpUrl(v.pic) ? { thumb: asHttpUrl(v.pic) } : {}),
      type: 'webpage-video',
      note: '这是 B 站观看页，不是 mp4 直链；只能用 send_link 分享，不能传给 send_image_url/find_new_outfit/find_new_scene。',
    });
    if (results.length >= limit) break;
  }
  return results;
}
async function srcBilibiliVideos(q, limit = 12) {
  // 桌面/部分网络可用 JSON 接口；手机原生网络可能 412，失败后改走正常移动搜索页。
  try {
    const u = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&page=1&keyword=' + encodeURIComponent(q);
    const j = JSON.parse(await getText(u, 8000, 'https://search.bilibili.com/'));
    if (j && j.code === 0 && j.data && Array.isArray(j.data.result)) {
      const results = biliResults(j.data.result, q, limit);
      if (results.length) return results;
    }
  } catch {}
  const html = await getText('https://m.bilibili.com/search?keyword=' + encodeURIComponent(q), 12000, 'https://m.bilibili.com/');
  const marker = html.match(/window\.__INITIAL_STATE__\s*=\s*\{/);
  if (!marker || marker.index == null) throw new Error('bilibili-no-initial-state');
  let text = '', depth = 0, inStr = false, quote = '', escaped = false;
  for (let i = marker.index + marker[0].length - 1; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      text += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; text += ch; continue; }
    if (ch === '{') depth++;
    if (depth > 0) text += ch;
    if (ch === '}') { depth--; if (depth === 0) break; }
  }
  const state = JSON.parse(text);
  const rows = [];
  const seenBvid = new Set();
  (function collect(node, depth = 0) {
    if (!node || typeof node !== 'object' || depth > 12 || rows.length >= limit) return;
    if (Array.isArray(node)) {
      for (const v of node) collect(v, depth + 1);
      return;
    }
    if (node.bvid && node.title && !seenBvid.has(node.bvid)) {
      seenBvid.add(node.bvid);
      rows.push(node);
    }
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') collect(v, depth + 1);
    }
  })(state && state.search);
  const results = biliResults(rows, q, limit);
  if (!results.length) throw new Error('bilibili-no-video-results');
  return results;
}

async function srcYoutubeVideos(q, limit = 12) {
  const u = 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) + '&hl=en&gl=US';
  const html = await getText(u, 12000, 'https://www.youtube.com/');
  try {
    let data = null;
    // 新版：<script id="yt-initial-data" type="application/json">{...}</script>
    const dataEl = html.match(/<script[^>]+id=["']yt-initial-data["'][^>]*>([\s\S]*?)<\/script>/i);
    if (dataEl && dataEl[1].trim()) data = JSON.parse(dataEl[1].trim());
    if (!data) {
      // 旧版：ytInitialData = {...}; 按字符串/括号深度截取，避免标题里的 }; 提前截断。
      const marker = html.match(/ytInitialData\s*=\s*\{/);
      if (!marker || marker.index == null) throw new Error('youtube-no-initial-data');
      let jsonText = '';
      let depth = 0, inStr = false, quote = '', escaped = false;
      for (let i = marker.index + marker[0].length - 1; i < html.length; i++) {
        const ch = html[i];
        if (inStr) {
          jsonText += ch;
          if (escaped) escaped = false;
          else if (ch === '\\') escaped = true;
          else if (ch === quote) inStr = false;
          continue;
        }
        if (ch === '"' || ch === "'") { inStr = true; quote = ch; jsonText += ch; continue; }
        if (ch === '{') depth++;
        if (depth > 0) jsonText += ch;
        if (ch === '}') {
          depth--;
          if (depth === 0) break;
        }
      }
      data = JSON.parse(jsonText.replace(/^'|'$/g, '"'));
    }
    const rows = findYtVideoRenderers(data);
    const results = [];
    for (const v of rows) {
      const id = String(v.videoId);
      const title = imageTitle(ytText(v.title) || ytText(v.headline), q, 120);
      if (!title) continue;
      const channel = ytText(v.ownerText || v.longBylineText || v.shortBylineText);
      const duration = ytText(v.lengthText);
      const views = ytText(v.viewCountText);
      const thumb = v.thumbnail && Array.isArray(v.thumbnail.thumbnails) && v.thumbnail.thumbnails.length
        ? asHttpUrl(v.thumbnail.thumbnails[v.thumbnail.thumbnails.length - 1].url) : '';
      results.push({
        id: 'yt-' + id,
        title,
        name: title,
        url: 'https://www.youtube.com/watch?v=' + id,
        page: 'https://www.youtube.com/watch?v=' + id,
        source: 'youtube',
        channel: imageTitle(channel, '', 80),
        duration,
        views,
        ...(thumb ? { thumb } : {}),
        type: 'webpage-video',
        note: '这是 YouTube 观看页，不是 mp4 直链；只能用 send_link 分享，不能传给 send_image_url/find_new_outfit/find_new_scene。',
      });
      if (results.length >= limit) break;
    }
    if (!results.length) throw new Error('youtube-no-video-results');
    return results;
  } catch (e) {
    if (String(e && e.message).startsWith('youtube-')) throw e;
    throw new Error('youtube-parse-failed');
  }
}

export async function searchVideos(query, limit = 12) {
  const q = String(query || '').trim();
  if (!q) throw new Error('empty-query');
  const jobs = [
    ['bilibili', srcBilibiliVideos(q, limit)],
    ['youtube', srcYoutubeVideos(q, limit)],
  ];
  const lists = await Promise.all(jobs.map(async ([source, job]) => {
    try {
      const list = await job;
      searchDiagnostics[source] = { ok: true, count: list.length };
      return list;
    } catch (e) {
      searchDiagnostics[source] = { ok: false, error: String(e && e.message || e) };
      return [];
    }
  }));
  const out = interleaveImages(...lists);
  if (!out.length) throw new Error('video-no-result');
  return out.slice(0, limit);
}

// 换装流程用：返回候选 [{id,name,url}]。衣服偏竖图、场景偏横图，尺寸已知的先过滤，全被滤掉就不挑形状。
export async function searchWeb(kind, hint) {
  const h = String(hint || '').trim();
  const randQ = () => WEB_Q[kind][Math.floor(Math.random() * WEB_Q[kind].length)];
  let pool, err = '';
  try {
    pool = await searchImages(h || randQ(), kind);
  } catch (e) {
    err = String(e && e.message) === 'web-no-result' ? 'web-no-result' : 'web-unavailable';
    if (!h) throw new Error(err);
    try { pool = await searchImages(randQ(), kind); } catch { throw new Error(err); }
  }
  const fit = pool.filter(r => {
    if (!r.w || !r.h) return true;
    if (kind === 'outfit') return r.h > r.w;
    if (kind === 'scene') return r.w > r.h;
    return true;
  });
  return (fit.length ? fit : pool).map(r => ({ id: r.id, name: r.name, url: r.url })).sort(() => Math.random() - 0.5);
}
