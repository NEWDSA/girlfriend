// 大肥鱼视频陪伴模块
// 功能：URL播放器 + 自建片库 + AI陪伴上下文注入
// 架构：纯 DOM + 原生 <video>，零外部依赖，复用现有 openSheet 模式
import { openWebPage } from './platform.js';

const STORE_KEY = 'wwp-video-library';     // 自建片库 localStorage 键
const STORE_VERSION = 8;                   // v8：v7 曾误清所有条目，v8 保留 source='manual' 的用户项
const LAST_VIDEO_KEY = 'wwp-video-last';   // 上次播放的视频

let current = null;          // 当前播放状态（供 AI 上下文）
const listeners = new Set(); // 状态变化订阅者

function loadLibrary() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return defaultLibrary();
    const lib = JSON.parse(raw);
    if (!Array.isArray(lib?.items)) return defaultLibrary();
    if ((lib.version || 0) < STORE_VERSION) {
      // 迁移：只保留用户亲手加的（source='manual'），清掉早期预置的测试条目（没有 source 或 source !== 'manual'）。
      // 注意 v7 的实现曾直接全清——那是个 bug，v8 修回来。
      const kept = lib.items.filter(it => it && it.source === 'manual');
      const fresh = defaultLibrary();
      fresh.items = kept;
      if (kept.length) fresh.cats.push(...new Set(kept.map(it => it.cat).filter(Boolean)));
      fresh.version = STORE_VERSION;
      saveLibrary(fresh);
      return fresh;
    }
    return lib;
  } catch {}
  return defaultLibrary();
}

function saveLibrary(lib) {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(lib)); } catch {}
}

function defaultLibrary() {
  return {
    items: [],
    cats: ['收藏'],
  };
}

export function clearLibrary() {
  try { localStorage.removeItem(STORE_KEY); localStorage.removeItem(LAST_VIDEO_KEY); } catch {}
  current = null;
  for (const cb of listeners) { try { cb({ state: 'idle', title: '', url: '', ts: Date.now() }); } catch {} }
  return { ok: true };
}

export function listLibrary() {
  return loadLibrary();
}

export function addToLibrary(title, url, opts = {}) {
  const lib = loadLibrary();
  if (!title || !url) return { ok: false, error: '标题和URL都要填' };
  // 去重
  if (lib.items.some(i => i.url === url)) return { ok: false, error: '片库里已经有这个了' };
  const item = {
    id: 'v_' + Date.now().toString(36),
    title: String(title).slice(0, 80),
    url: String(url).slice(0, 500),
    poster: opts.poster || '',
    cat: opts.cat || '收藏',
    addedAt: Date.now(),
    source: opts.source || 'manual',
  };
  lib.items.unshift(item);
  if (opts.cat && !lib.cats.includes(opts.cat)) lib.cats.push(opts.cat);
  saveLibrary(lib);
  return { ok: true, item };
}

export function removeFromLibrary(id) {
  const lib = loadLibrary();
  lib.items = lib.items.filter(i => i.id !== id);
  saveLibrary(lib);
  return { ok: true };
}

export function renameInLibrary(id, title) {
  const lib = loadLibrary();
  const it = lib.items.find(i => i.id === id);
  if (!it) return { ok: false };
  it.title = String(title).slice(0, 80);
  saveLibrary(lib);
  return { ok: true };
}

// ========= 播放控制 =========

/**
 * 在给定容器里播放视频。
 * container: DOM 元素（sheetBody 里的 stage）
 * item: {url, title, poster}
 * onState: 状态回调 (state) => {}
 */
// 聚合影视站 / 网页视频的 embed 降级：URL 不是 .m3u8/.mp4 结尾时走 iframe
const EMBED_URL_RE = /^https?:\/\/[^\/]+\/.+$/i;         // 任意 http(s) URL
const DIRECT_STREAM_RE = /\.(m3u8|mp4|m4v)(\?|$)/i;       // 直链判定

/**
 * 在给定容器里播放视频。
 * container: DOM 元素（sheetBody 里的 stage）
 * item: {url, title, poster}
 *   - url 以 .m3u8/.mp4 结尾 → 原生 <video> 播放器（hls.js 加载 m3u8）
 *   - url 是播放页或普通网页 → iframe embed + 降级按钮
 * onState: 状态回调 (state) => {}
 */
let _hlsInstance = null;
let _hlsLoadPromise = null;
let _playToken = 0;
const HLS_CDN_URL = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.13/dist/hls.min.js';
const _hlsLoaderCache = new WeakMap();

// CapacitorHttp 会把 fetch/XHR 改写到 https://localhost/_capacitor_http_interceptor_?u=...
// hls.js 用 response.url 解析 m3u8 里的相对地址，不还原会让分片地址错成 localhost。
function decodeCapacitorUrl(url) {
  const u = String(url || '');
  if (!u || u.indexOf('/_capacitor_http_interceptor_') < 0) return url;
  try {
    const target = new URL(u, location.href).searchParams.get('u') || '';
    if (target.startsWith('http://') || target.startsWith('https://')) return target;
  } catch {}
  return url;
}

function getBridgeAwareLoader(Hls) {
  if (_hlsLoaderCache.has(Hls)) return _hlsLoaderCache.get(Hls);
  const Base = Hls.DefaultConfig && Hls.DefaultConfig.loader;
  if (!Base) return undefined;
  class BridgeAwareLoader extends Base {
    load(context, config, callbacks) {
      const onSuccess = callbacks && callbacks.onSuccess;
      if (typeof onSuccess !== 'function') return super.load(context, config, callbacks);
      const wrapped = Object.assign({}, callbacks, {
        onSuccess(resp, stats, ctx, networkDetails) {
          try { if (resp && resp.url) resp.url = decodeCapacitorUrl(resp.url); } catch {}
          return onSuccess(resp, stats, ctx, networkDetails);
        },
      });
      return super.load(context, config, wrapped);
    }
  }
  _hlsLoaderCache.set(Hls, BridgeAwareLoader);
  return BridgeAwareLoader;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const existing = Array.from(document.scripts).find(s => s.src === src);
    if (existing && existing.dataset.wwLoaded === '1') { resolve(); return; }
    if (existing) existing.remove();
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => { s.dataset.wwLoaded = '1'; resolve(); };
    s.onerror = () => { s.remove(); reject(new Error('Failed to load ' + src)); };
    document.head.appendChild(s);
  });
}

async function ensureHls() {
  if (window.Hls) return window.Hls;
  if (!_hlsLoadPromise) {
    _hlsLoadPromise = (async () => {
      try {
        const local = new URL('assets3d/hls.min.js', document.baseURI).href;
        await loadScript(local);
      } catch {}
      if (!window.Hls) {
        try { await loadScript(HLS_CDN_URL); } catch {}
      }
      if (!window.Hls) { _hlsLoadPromise = null; return null; }
      return window.Hls;
    })();
  }
  return _hlsLoadPromise;
}

function noopController() {
  return { stop() {}, seekTo() {}, pause() {}, resume() {}, element: null };
}

export async function playIn(container, item, onState) {
  stop();
  const token = _playToken;
  container.innerHTML = '';

  const wrap = document.createElement('div');
  wrap.className = 'ww-video-stage';

  const isDirect = DIRECT_STREAM_RE.test(item.url);
  let video = null; // 直链分支才会赋值；iframe 分支保持 null

  // ========== 情况 1：直链 → 原生 <video> 播放器 ==========
  if (isDirect) {
    video = document.createElement('video');
    video.className = 'ww-video-el';
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('webkit-playsinline', '');
    video.setAttribute('x5-playsinline', '');
    video.setAttribute('x5-video-player-type', 'h5');
    video.setAttribute('x5-video-player-fullscreen', 'true');
    video.setAttribute('x5-enable-player-controls', 'true');
    if (item.poster) video.poster = item.poster;

    // HLS 支持：优先 hls.js（Chrome/Android WebView/Electron），
    // 不支持 MSE 的 iOS Safari 再回退原生 HLS。
    // 注意不能先信 canPlayType：安卓 WebView 会返回 maybe 但实际播不了 m3u8。
    const isHls = /\.m3u8($|\?)/i.test(item.url);
    _hlsInstance = null;

    if (isHls) {
      const Hls = await ensureHls();
      if (token !== _playToken) return noopController();
      if (Hls && Hls.isSupported()) {
        try {
          const Loader = getBridgeAwareLoader(Hls);
          _hlsInstance = new Hls(Loader ? { loader: Loader } : undefined);
          _hlsInstance.on(Hls.Events.ERROR, (_evt, data) => {
            if (!data || !data.fatal) return;
            if (wrap.querySelector('.ww-video-error')) return;
            const err = document.createElement('div');
            err.className = 'ww-video-error';
            err.textContent = '视频加载失败 · 链接可能已失效或跨域受限';
            wrap.appendChild(err);
          });
          _hlsInstance.loadSource(item.url);
          _hlsInstance.attachMedia(video);
        } catch {
          video.src = item.url;
        }
      } else {
        video.src = item.url;
      }
    } else {
      video.src = item.url;
    }
    wrap.appendChild(video);
  }

  // ========== 情况 2：聚合站 / 网页 → iframe embed + 降级 ==========
  else {
    const iframe = document.createElement('iframe');
    iframe.className = 'ww-video-embed';
    iframe.src = item.url;
    iframe.allow = 'autoplay; fullscreen; encrypted-media; picture-in-picture';
    iframe.allowFullscreen = true;
    iframe.referrerPolicy = 'no-referrer';
    iframe.style.cssText = 'width:100%;height:100%;border:0;background:#000;min-height:480px;';
    wrap.appendChild(iframe);

    // 降级提示条：聚合站通常有 X-Frame-Options，嵌不进去时给按钮
    const fallback = document.createElement('div');
    fallback.className = 'ww-video-fallback';
    fallback.style.cssText = 'display:none;position:absolute;inset:0;align-items:center;justify-content:center;background:rgba(0,0,0,.85);color:#fff;flex-direction:column;gap:12px;padding:24px;text-align:center;';
    fallback.innerHTML = `
      <div class="ww-fallback-title">网页视频无法嵌入播放器</div>
      <div class="ww-fallback-sub">聚合影视站通常禁止外部 iframe 嵌入，播放器需要在完整浏览器环境里运行。</div>
      <div class="ww-fallback-url">${escapeHtml(item.url)}</div>
      <div class="ww-fallback-actions">
        <button class="ww-btn solid" data-act="open-embed">在应用内浏览器打开</button>
        <button class="ww-btn ghost" data-act="open-system">用系统浏览器打开</button>
      </div>
    `;
    wrap.style.position = 'relative';
    wrap.appendChild(fallback);

    // 3 秒后检测 iframe 是否成功加载（能读到内容）。被 X-Frame-Options 拦的 iframe 会是 about:blank
    setTimeout(() => {
      try {
        // 同域才允许读取；聚合站几乎全是跨域 → 触发 SecurityError → 判定为被嵌不进去，显示降级
        iframe.contentWindow?.document; // eslint-disable-line no-unused-expressions
      } catch (e) {
        fallback.style.display = 'flex';
      }
    }, 3000);

    // 降级按钮
    fallback.addEventListener('click', e => {
      const act = e.target?.closest('[data-act]')?.dataset.act;
      if (!act) return;
      if (act === 'open-embed') {
        // 优先 openWebPage（应用内浏览器），让 platform.js 按端处理
        try { openWebPage(item.url, item.title || '网页视频'); } catch {}
      } else if (act === 'open-system') {
        try { window.open(item.url, '_blank', 'noopener,noreferrer'); } catch {}
      }
    });
  }

  // 工具栏
  const bar = document.createElement('div');
  bar.className = 'ww-video-bar';
  if (isDirect) {
    bar.innerHTML = `
      <button class="ww-btn" data-act="pip">画中画</button>
      <button class="ww-btn" data-act="fs">全屏</button>
      <button class="ww-btn" data-act="save">收藏</button>
      <span class="ww-video-title">${escapeHtml(item.title || '未命名视频')}</span>
    `;
  } else {
    // iframe 分支：画中画/全屏由聚合站播放器自己控制，只留收藏 + 外链打开
    bar.innerHTML = `
      <button class="ww-btn" data-act="open-embed">在应用内浏览器打开</button>
      <button class="ww-btn" data-act="save">收藏</button>
      <span class="ww-video-title">${escapeHtml(item.title || '网页视频')}</span>
    `;
  }
  wrap.appendChild(bar);

  container.appendChild(wrap);

  // 事件绑定（仅直链分支有 video 元素可绑）
  let lastState = null;
  const push = (force = false) => {
    const st = video ? (video.paused ? (video.ended ? 'ended' : 'paused') : 'playing') : 'playing';
    if (!force && st === lastState) return;
    lastState = st;
    const payload = {
      state: st,
      position: video ? Math.round((video.currentTime || 0) * 1000) : 0,
      duration: video ? Math.round((video.duration || 0) * 1000) : 0,
      title: item.title || '',
      url: item.url,
      ts: Date.now(),
    };
    current = payload;
    for (const cb of listeners) { try { cb(payload); } catch {} }
    onState?.(payload);
    saveLastVideo(item);
  };

  if (video) {
    video.addEventListener('play', () => push(true));
    video.addEventListener('pause', () => push(true));
    video.addEventListener('ended', () => push(true));
    video.addEventListener('timeupdate', () => push(false));
    video.addEventListener('loadedmetadata', () => push(true));
    video.addEventListener('error', () => {
      push(true);
      if (wrap.querySelector('.ww-video-error')) return;
      const err = document.createElement('div');
      err.className = 'ww-video-error';
      err.textContent = '视频加载失败 · 链接可能已失效或跨域受限';
      wrap.appendChild(err);
    });
  }

  // 工具栏按钮
  bar.addEventListener('click', e => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const act = btn.dataset.act;
    if (act === 'pip' && video) tryPip(video);
    else if (act === 'fs' && video) toggleFs(video);
    else if (act === 'open-embed') { openWebPage(item.url, item.title || '网页视频'); }
    else if (act === 'save') {
      const r = addToLibrary(item.title || '收藏视频', item.url, { poster: item.poster });
      flashBar(bar, r.ok ? '已收藏 ✔' : (r.error || '失败'));
    }
  });

  // 自动播放（需要用户手势后浏览器才允许）
  if (video) {
    const tryPlay = () => { video.play().catch(() => {}); };
    video.addEventListener('loadedmetadata', tryPlay, { once: true });
    video.play().catch(() => {});
  }

  return {
    stop,
    seekTo(ms) { try { if (video) video.currentTime = Math.max(0, ms / 1000); } catch {} },
    pause() { try { video?.pause(); } catch {} },
    resume() { try { video?.play().catch(() => {}); } catch {} },
    element: video,
  };
}

export function stop() {
  _playToken++;
  if (current) {
    const st = { ...current, state: 'stopped', ts: Date.now() };
    for (const cb of listeners) { try { cb(st); } catch {} }
    current = null;
  }
  // 清理 HLS 实例
  if (_hlsInstance) {
    try { _hlsInstance.destroy(); } catch {}
    _hlsInstance = null;
  }
  try {
    const el = document.querySelector('.ww-video-el');
    if (el) { el.pause(); el.src = ''; el.load(); }
  } catch {}
}

export function currentState() {
  return current;
}

export function onVideoUpdate(cb) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

// ========= 辅助 =========

function tryPip(video) {
  if (video.documentPictureInPicture && video !== video.documentPictureInPicture.window?.document?.pictureInPictureElement) {
    try {
      if (document.pictureInPictureElement) document.exitPictureInPicture();
      else video.requestPictureInPicture();
    } catch {}
  } else if (video.webkitRequestPictureInPicture) {
    try { video.webkitRequestPictureInPicture(); } catch {}
  } else {
    flashMessage('当前浏览器/系统不支持画中画');
  }
}

function toggleFs(video) {
  try {
    if (document.fullscreenElement) document.exitFullscreen();
    else video.requestFullscreen?.() || video.webkitRequestFullscreen?.();
  } catch {}
}

function flashBar(bar, text) {
  const old = bar.querySelector('.ww-flash');
  if (old) old.remove();
  const f = document.createElement('span');
  f.className = 'ww-flash';
  f.textContent = text;
  bar.appendChild(f);
  setTimeout(() => f.remove(), 1800);
}

function flashMessage(text) {
  const el = document.createElement('div');
  el.className = 'ww-flash-msg';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1800);
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[<>&"']/g, c => ({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
}

function saveLastVideo(item) {
  try { localStorage.setItem(LAST_VIDEO_KEY, JSON.stringify({ url: item.url, title: item.title || '', poster: item.poster || '', ts: Date.now() })); } catch {}
}

export function loadLastVideo() {
  try {
    const raw = localStorage.getItem(LAST_VIDEO_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (v?.url) return v;
  } catch {}
  return null;
}

// ========= AI 陪伴上下文（注入 system prompt） =========

const COMPANION_MODE_KEY = 'wwp-companion-mode';  // 'silent' | 'chatty' | 'spoiler'

export function getCompanionMode() {
  try { return localStorage.getItem(COMPANION_MODE_KEY) || 'chatty'; } catch { return 'chatty'; }
}
export function setCompanionMode(mode) {
  if (!['silent', 'chatty', 'spoiler'].includes(mode)) return;
  try { localStorage.setItem(COMPANION_MODE_KEY, mode); } catch {}
}

export function videoContextBlock() {
  if (!current) return '';
  const fmt = ms => {
    if (!ms || ms < 0) return '';
    const t = Math.round(ms / 1000);
    const m = Math.floor(t / 60), s = t % 60;
    return m + ':' + String(s).padStart(2, '0');
  };
  const stateText = { playing: '播放中', paused: '已暂停', ended: '已结束', stopped: '已停止' }[current.state] || '状态未知';
  const pos = fmt(current.position);
  const dur = fmt(current.duration);
  const progress = pos && dur ? `进度 ${pos} / ${dur}` : '';
  const mode = getCompanionMode();

  const lines = ['【他正在和我一起看视频】'];
  lines.push(`- 内容：${current.title || '未命名视频'}`);
  lines.push(`- 状态：${stateText}${progress ? `（${progress}）` : ''}`);

  if (mode === 'silent') {
    lines.push('- 陪伴模式：安静陪伴。除非他主动聊，否则只回应不主动开启话题。');
    if (current.state === 'paused') lines.push('- 视频暂停了，可以轻声问一句是不是在忙。');
    if (current.state === 'ended') lines.push('- 视频看完了，等他决定下一步。');
  } else if (mode === 'spoiler') {
    // 主动讨论 + 可以剧透（适合一个人看片想有人一起聊）
    if (current.state === 'playing') {
      lines.push('- 陪伴模式：🥰 热烈讨论 + 允许剧透！主动和他聊剧情、人物、反转、伏笔。');
      lines.push('- 他一个人看片很可能就是想有个人一起讨论，所以别闷着，主动说！');
      lines.push('- 可以主动猜接下来会发生什么、吐槽人物、聊细节、猜凶手、猜结局（剧透也要看他接受度，如果他说别剧透就收敛）。');
      lines.push('- 频率：每 2-3 分钟主动说一句感受，不要太密集打断观看节奏。');
    } else if (current.state === 'paused') {
      lines.push('- 视频暂停了，可以关心他是不是要歇会儿、喝口水，或者趁热聊几句刚才的剧情。');
    } else if (current.state === 'ended') {
      lines.push('- 视频看完了！主动跟他聊聊整集的感受、最喜欢哪个部分、哪个地方最让你上头。问问他想不想找下一个或者就着这个继续聊。');
    }
  } else {
    // chatty - 默认：主动讨论但不剧透
    if (current.state === 'playing') {
      lines.push('- 陪伴模式：💬 主动讨论但不剧透。他一个人看片，你要主动陪他聊！');
      lines.push('- 可以聊当前正在演的内容、人物的表情/动作/台词细节、画面、音乐、演员演技。');
      lines.push('- 不要主动剧透后面的剧情（除非他先问）。可以猜"接下来会不会…"但要加问号。');
      lines.push('- 频率：每 2-3 分钟主动说一句感受，不要太密集打断观看节奏。');
    } else if (current.state === 'paused') {
      lines.push('- 视频暂停了，可以关心他是不是要歇会儿、喝口水，或者趁热聊几句刚才的剧情。');
    } else if (current.state === 'ended') {
      lines.push('- 视频看完了！主动跟他聊聊整集的感受、最喜欢哪个部分。问问他想不想找下一个。');
    }
  }

  return '\n\n' + lines.join('\n');
}
