import { loadDocReaders } from './attach.js';
import { kindOf } from './link-media.js';
import { RemoteViewport, RemoteFullscreen } from './remote-viewport.js';
import { androidWheelToSwipe, androidKeyEvent } from './phone-control-panel.js';
import { PcKeyboardState, wheelDelta, TouchpadGesture, movePointerPoint, normalizePointerSensitivity } from './remote-input.js';
import { RtcVideoViewer } from './link-rtc.js';
import { sendDesktopRtcSignal, sendPhoneRtcSignal } from './link.js';
import { onLinkMedia } from './link-media.js';
import { isElectron } from './platform.js';

let root = null;
let cleanup = null;
let pdfDoc = null;
let pageNum = 1;
let follow = true;
let isLeader = false;
let onPageChange = null;
let onCloseHook = null;
let remoteBackHandler = null;
let rootKeyHandler = null;

function ensureRoot() {
  if (root) return root;
  root = document.createElement('div');
  root.className = 'link-viewer-mask';
  root.innerHTML = `
    <div class="link-viewer-bar">
      <button type="button" class="link-viewer-close" aria-label="关闭">×</button>
      <div class="link-viewer-title"><b></b><span></span></div>
      <button type="button" class="link-viewer-follow" hidden>跟随主讲</button>
      <button type="button" class="link-viewer-original" hidden>打开原文件</button>
    </div>
    <div class="link-viewer-stage"></div>
    <div class="remote-fullscreen-bar" data-remote-fullscreen-bar hidden>
      <button type="button" data-remote-fullscreen-mode="fit">原比例</button>
      <button type="button" data-remote-fullscreen-mode="actual">1:1</button>
      <button type="button" data-remote-fullscreen-mode="stretch">拉伸</button>
      <button type="button" data-remote-fullscreen-mode="fill">裁切</button>
      <button type="button" class="remote-fullscreen-exit" data-remote-fullscreen-exit>退出全屏</button>
    </div>
    <div class="link-viewer-pager" hidden>
      <button type="button" class="lv-prev">上一页</button>
      <span class="lv-page">1 / 1</span>
      <button type="button" class="lv-next">下一页</button>
    </div>`;
  document.body.appendChild(root);
  root.querySelector('.link-viewer-close').onclick = closeLinkViewer;
  // 兜底：任何查看器（媒体/PDF/远控）在没有单独绑定 Esc 或仍在加载时都能用 Esc 关闭。
  // 远控全屏的 Esc 由 capture 阶段的处理器先截获并退出全屏，不会走到这里。
  rootKeyHandler = e => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    // 镜像 / 远控查看器自带 Esc 状态机（退出全屏、转发按键、物理键按住保护），不抢它们的处理
    if (root && (root.classList.contains('link-mirror-viewer') || root.classList.contains('link-pc-viewer'))) return;
    closeLinkViewer();
  };
  document.addEventListener('keydown', rootKeyHandler);
  return root;
}

export function closeLinkViewer() {
  remoteBackHandler = null;
  if (rootKeyHandler) {
    document.removeEventListener('keydown', rootKeyHandler);
    rootKeyHandler = null;
  }
  if (cleanup) { try { cleanup(); } catch {} }
  cleanup = null;
  if (pdfDoc) { try { pdfDoc.destroy(); } catch {} pdfDoc = null; }
  if (root) {
    root.remove();
    root = null;
  }
  onPageChange = null;
  const hook = onCloseHook;
  onCloseHook = null;
  if (hook) { try { hook(); } catch {} }
}

export function linkViewerOpen() { return !!root; }

/** 安卓返回键：全屏时先退出全屏；未全屏时返回 false，由原有逻辑关闭查看器。 */
export function handleLinkViewerBack() {
  try { return remoteBackHandler?.() === true; } catch { return false; }
}

function setupRemoteFullscreen(el, viewport, onChange = null, options = {}) {
  const bar = el.querySelector('[data-remote-fullscreen-bar]');
  const exitBtn = el.querySelector('[data-remote-fullscreen-exit]');
  const modeButtons = [...el.querySelectorAll('[data-remote-fullscreen-mode]')];
  const modeActions = {
    fit: () => viewport.reset(),
    actual: () => viewport.actualSize(),
    stretch: () => viewport.stretch(),
    fill: () => viewport.setMode('fill'),
  };
  const syncModeButtons = mode => {
    for (const btn of modeButtons) {
      const on = btn.dataset.remoteFullscreenMode === mode;
      btn.classList.toggle('on', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  };
  for (const btn of modeButtons) {
    btn.onclick = () => modeActions[btn.dataset.remoteFullscreenMode]?.();
  }
  const previousViewportChange = viewport.onChange;
  viewport.onChange = state => {
    syncModeButtons(state.mode);
    try { previousViewportChange?.(state); } catch {}
  };
  syncModeButtons(viewport.mode);
  const fullscreen = new RemoteFullscreen(el, {
    ...options,
    onChange(active) {
      if (bar) bar.hidden = !active;
      if (exitBtn) exitBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
      // 等系统栏/浏览器完成尺寸变化后重新计算画面；ResizeObserver 也会再触发一次。
      requestAnimationFrame(() => {
        viewport.layout();
        requestAnimationFrame(() => viewport.layout());
      });
      onChange?.(active);
    },
  });
  if (exitBtn) exitBtn.onclick = () => { void fullscreen.exit(); };
  return fullscreen;
}

function base(title, subtitle) {
  const el = ensureRoot();
  el.querySelector('.link-viewer-title b').textContent = title || '跨设备内容';
  el.querySelector('.link-viewer-title span').textContent = subtitle || '';
  const stage = el.querySelector('.link-viewer-stage');
  // 重置上一轮查看器留在 stage 上的状态类（audio-mode / 远控视口几何类）
  stage.className = 'link-viewer-stage';
  stage.innerHTML = '';
  el.querySelector('.link-viewer-pager').hidden = true;
  el.querySelector('.link-viewer-follow').hidden = true;
  el.querySelector('.link-viewer-original').hidden = true;
  const fullscreenBar = el.querySelector('[data-remote-fullscreen-bar]');
  if (fullscreenBar) fullscreenBar.hidden = true;
  el.classList.remove('remote-fullscreen');
  return { el, stage };
}

export function openMediaViewer(file, options = {}) {
  closeLinkViewer();
  const kind = options.kind || kindOf(file.name, file.mime);
  const { el, stage } = base(file.name, options.subtitle || '来自已配对设备');
  const url = file.url || options.url;
  if (!url) return el;
  let media = null;
  if (kind === 'image') {
    const img = document.createElement('img');
    img.className = 'link-viewer-image';
    img.src = url;
    img.alt = file.name || '图片';
    img.draggable = false;
    stage.appendChild(img);
  } else if (kind === 'video' || kind === 'audio') {
    media = document.createElement(kind);
    media.className = kind === 'video' ? 'link-viewer-video' : 'link-viewer-audio';
    media.src = url;
    media.controls = true;
    media.playsInline = true;
    media.preload = 'metadata';
    if (kind === 'audio') stage.classList.add('audio-mode');
    stage.appendChild(media);
    const start = Math.max(0, Number(options.position) || 0);
    const seek = () => {
      if (start > 0 && Number.isFinite(media.duration) && start < media.duration - 2) {
        try { media.currentTime = start / 1000; } catch {}
      }
      media.removeEventListener('loadedmetadata', seek);
      if (options.autoplay) media.play().catch(() => {});
    };
    media.addEventListener('loadedmetadata', seek);
    if (options.onMediaState) {
      let last = 0;
      const push = force => {
        const now = Date.now();
        if (!force && now - last < 4000) return;
        last = now;
        options.onMediaState({
          position: Math.round((media.currentTime || 0) * 1000),
          duration: Math.round((media.duration || 0) * 1000),
          state: media.paused ? 'paused' : 'playing',
          name: file.name,
        });
      };
      media.addEventListener('timeupdate', () => push(false));
      media.addEventListener('pause', () => push(true));
      media.addEventListener('seeked', () => push(true));
      media.addEventListener('play', () => push(true));
    }
  }
  // 桌面端拖拽区/手机状态栏之外再留两条关闭路径：点舞台空白处、按 Esc。
  const onStageClick = e => {
    if (e.target === stage) closeLinkViewer();
  };
  stage.addEventListener('click', onStageClick);
  cleanup = () => {
    stage.removeEventListener('click', onStageClick);
    if (media) { try { media.pause(); } catch {} }
  };
  return el;
}

async function renderPdfPage(num) {
  if (!pdfDoc || !root) return;
  const page = await pdfDoc.getPage(num);
  const stage = root.querySelector('.link-viewer-stage');
  const availW = Math.max(280, stage.clientWidth - 24);
  const availH = Math.max(280, stage.clientHeight - 24);
  const viewport0 = page.getViewport({ scale: 1 });
  const scale = Math.min(availW / viewport0.width, availH / viewport0.height, 2.4);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(viewport.width * dpr);
  canvas.height = Math.round(viewport.height * dpr);
  canvas.style.width = `${Math.round(viewport.width)}px`;
  canvas.style.height = `${Math.round(viewport.height)}px`;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.scale(dpr, dpr);
  stage.innerHTML = '';
  stage.appendChild(canvas);
  await page.render({ canvasContext: ctx, viewport }).promise;
  if (root) root.querySelector('.lv-page').textContent = `${pageNum} / ${pdfDoc.numPages}`;
}

/** 实时查看并远程操作手机。坐标使用 0..1，桌面端不依赖具体分辨率。 */
export function openMirrorViewer(session, options = {}) {
  closeLinkViewer();
  const { el, stage } = base('手机实时画面', '局域网投屏 · 画面仅在电脑端显示');
  el.classList.add('link-mirror-viewer');
  onCloseHook = options.onClose || null;
  const bar = el.querySelector('.link-viewer-bar');
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'link-viewer-stop';
  stopBtn.textContent = '停止投屏';
  bar.appendChild(stopBtn);

  const hint = document.createElement('p');
  hint.className = 'link-mirror-hint';
  hint.textContent = '等待手机授权并上传画面…';
  const mediaWrap = document.createElement('div');
  mediaWrap.className = 'link-remote-media';
  const video = document.createElement('video');
  video.className = 'link-viewer-mirror link-rtc-video';
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.hidden = true;
  video.setAttribute('aria-label', '手机 RTC 实时画面');
  const img = document.createElement('img');
  img.className = 'link-viewer-mirror link-jpeg-media';
  img.alt = '手机实时画面';
  img.draggable = false;
  img.referrerPolicy = 'no-referrer';
  img.hidden = true;
  if (session?.streamUrl) { img.src = session.streamUrl; img.hidden = false; }
  mediaWrap.appendChild(video);
  mediaWrap.appendChild(img);
  stage.innerHTML = '';
  stage.appendChild(mediaWrap);
  stage.appendChild(hint);
  let nav = null;
  let syncDisplayControls = () => {};
  let rtc = null;
  let rtcStats = null;
  let rtcFailed = false;
  let rtcActive = false;
  let rtcSignalUnsubscribe = null;
  const viewport = new RemoteViewport(stage, img, {
    onChange: state => {
      const zoomBtn = nav?.querySelector('[data-mzoom]');
      if (zoomBtn) zoomBtn.textContent = state.mode === 'zoom' ? `${Math.round(state.zoom * 100)}%` : '原比例';
      syncDisplayControls(state.mode);
    },
  });
  viewport.setExtraMedia([video]);
  const fullscreen = setupRemoteFullscreen(el, viewport, active => {
    const btn = nav.querySelector('[data-mfullscreen]');
    if (btn) btn.textContent = active ? '退出全屏' : '全屏';
  });
  remoteBackHandler = () => fullscreen.handleBack();

  nav = document.createElement('div');
  nav.className = 'link-mirror-nav';
  nav.innerHTML = `
    <div class="link-mirror-keys">
      <button type="button" data-ckey="back">返回</button>
      <button type="button" data-ckey="home">桌面</button>
      <button type="button" data-ckey="recents">多任务</button>
      <button type="button" data-ckey="notifications">通知栏</button>
      <button type="button" data-mzoom>原比例</button>
      <button type="button" data-mzoom-in aria-label="放大">＋</button>
      <button type="button" data-mzoom-out aria-label="缩小">－</button>
      <button type="button" data-mactual>1:1 原始大小</button>
      <button type="button" data-mstretch>拉伸铺满</button>
      <button type="button" data-mfill>等比裁切</button>
      <button type="button" data-mfullscreen>全屏</button>
      <button type="button" class="link-control-status" data-csettings>触控状态</button>
      <button type="button" data-ctoggle-hide>收起</button>
    </div>
    <form class="link-mirror-text">
      <input type="text" maxlength="4000" placeholder="追加到手机当前输入框末尾" aria-label="发送文字到手机">
      <button type="submit">追加</button>
      <button type="button" data-creplace>替换</button>
      <button type="button" data-csubmit>追加并回车</button>
    </form>
    <p class="link-mirror-tip">单击 / 长按 / 拖动可直接操控手机；关闭画面即停止投屏。</p>`;
  stage.after(nav);

  let control = { enabled: true, connected: !!options.control?.connected };
  let mirrorReady = session?.state === 'streaming';
  let gesture = null;
  let requestSeq = 0;
  let streamUrl = '';
  let retryTimer = null;
  let retryAttempt = 0;
  let manuallyClosed = false;

  const clearRetry = () => {
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
  };
  const updateMirrorTitle = next => {
    const title = el.querySelector('.link-viewer-title span');
    if (!title) return;
    const size = next?.width && next?.height ? `${next.width}×${next.height} · ` : '';
    const fps = rtcStats?.fps || (next?.actualFps > 0 ? next.actualFps : 0);
    const transport = rtcActive ? 'RTC' : 'JPEG';
    const extra = rtcActive && rtcStats ? ` · ${Math.round(rtcStats.bitrateKbps || 0)}kbps · ${rtcStats.rttMs || '—'}ms` : '';
    title.textContent = `${size}${fps ? `${fps}fps · ` : ''}${transport}${extra} · ${next?.state === 'streaming' ? '实时传输中' : next?.error || '等待画面'}`;
  };
  const fallbackJpeg = () => {
    if (rtcFailed || manuallyClosed) return;
    rtcFailed = true;
    rtcActive = false;
    try { rtc?.stop(false); } catch {}
    rtc = null;
    video.hidden = true;
    img.hidden = false;
    hint.hidden = false;
    hint.textContent = '实时视频不可用，正在使用兼容画面…';
    if (streamUrl) {
      const url = streamUrl;
      streamUrl = '';
      attachStream(url);
    }
    updateControlUi();
  };
  const startRtc = () => {
    if (rtc || rtcFailed || manuallyClosed || !options.deviceId || !RtcVideoViewer.supported()) return;
    try {
      rtc = new RtcVideoViewer({
        direction: 'phone-screen',
        deviceId: options.deviceId,
        video,
        sendSignal: msg => { void sendDesktopRtcSignal(options.deviceId, msg); },
        onState: state => {
          if (!root || manuallyClosed) return;
          if (state === 'connected' || state === 'track') {
            rtcActive = true;
            rtcFailed = false;
            video.hidden = false;
            img.hidden = true;
            mirrorReady = true;
            hint.hidden = true;
            hint.textContent = '';
            retryAttempt = 0;
            viewport.readNaturalSize();
            updateControlUi();
            updateMirrorTitle(session);
          } else if (state === 'waiting') {
            hint.hidden = false;
            hint.textContent = '实时画面连接中断，正在恢复…';
          } else if (state === 'error') {
            fallbackJpeg();
          }
        },
        onStats: stats => {
          rtcStats = stats;
          if (stats.width && stats.height) viewport.setSessionSize(stats.width, stats.height);
          updateMirrorTitle(session);
        },
      });
      rtcSignalUnsubscribe = onLinkMedia(event => {
        if (event.type === 'rtc-signal' && (!event.deviceId || event.deviceId === options.deviceId)) {
          void rtc?.handle(event);
        }
      });
      void rtc.start();
    } catch {
      fallbackJpeg();
    }
  };
  const attachStream = url => {
    if (!root || manuallyClosed || !url || url === streamUrl) return;
    clearRetry();
    streamUrl = url;
    retryAttempt = 0;
    hint.hidden = false;
    hint.textContent = '正在连接手机画面…';
    img.src = url;
  };
  const scheduleRetry = () => {
    if (manuallyClosed || !streamUrl || retryTimer || !root) return;
    const delay = Math.min(10000, 1500 * Math.max(1, retryAttempt++));
    hint.hidden = false;
    hint.textContent = `画面连接中断，${Math.round(delay / 1000)} 秒后自动重连…`;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!root || manuallyClosed || !streamUrl) return;
      // 重新赋同一 URL 才会建立新的 multipart 请求；grant 不变时可继续取帧。
      const url = streamUrl;
      streamUrl = '';
      attachStream(url);
    }, delay);
  };

  const statusBtn = nav.querySelector('[data-csettings]');
  const tip = nav.querySelector('.link-mirror-tip');
  const setTip = (message, isError = false) => {
    tip.textContent = message;
    tip.classList.toggle('error', isError);
  };
  const updateControlUi = () => {
    const ready = control.connected && control.enabled && mirrorReady;
    el.classList.toggle('control-on', ready);
    statusBtn.textContent = !control.connected ? '触控未开启 · 点此设置' : (control.enabled ? '远程触控：开' : '远程触控：关');
    statusBtn.classList.toggle('needs-setup', !control.connected);
    img.classList.toggle('controllable', ready);
    video.classList.toggle('controllable', ready);
  };
  updateControlUi();

  async function run(action, args, quiet = false) {
    const seq = ++requestSeq;
    try {
      const r = await options.onControl?.(action, args);
      if (seq !== requestSeq) return r;
      if (!r) return { ok: false };
      if (r.ok === false) {
        setTip(r.message || '手机未执行该操作', true);
        if (r.error === 'accessibility-disabled') updateControlUi();
      } else if (!quiet) {
        setTip(action === 'swipe' ? '已滑动' : action === 'tap' ? '已点击' : action === 'longPress' ? '已长按' : '操作已发送');
      }
      return r;
    } catch (e) {
      setTip('远程指令发送失败', true);
      return { ok: false };
    }
  }

  const canControl = () => control.connected && control.enabled && mirrorReady;
  const pointOf = e => viewport.pointFromClient(e.clientX, e.clientY);
  const zoomButtons = {
    reset: nav.querySelector('[data-mzoom]'),
    in: nav.querySelector('[data-mzoom-in]'),
    out: nav.querySelector('[data-mzoom-out]'),
    fill: nav.querySelector('[data-mfill]'),
    actual: nav.querySelector('[data-mactual]'),
    stretch: nav.querySelector('[data-mstretch]'),
    fullscreen: nav.querySelector('[data-mfullscreen]'),
  };
  const displayModeButtons = [
    ['fit', zoomButtons.reset], ['actual', zoomButtons.actual],
    ['stretch', zoomButtons.stretch], ['fill', zoomButtons.fill],
  ];
  syncDisplayControls = mode => {
    for (const [name, btn] of displayModeButtons) btn?.classList.toggle('on', mode === name);
  };
  zoomButtons.reset.onclick = () => viewport.reset();
  zoomButtons.in.onclick = () => viewport.zoomBy(1.25);
  zoomButtons.out.onclick = () => viewport.zoomBy(0.8);
  zoomButtons.actual.onclick = () => viewport.actualSize();
  zoomButtons.stretch.onclick = () => viewport.stretch();
  zoomButtons.fill.onclick = () => viewport.toggleFill();
  zoomButtons.fullscreen.onclick = () => { void fullscreen.toggle(); };
  syncDisplayControls(viewport.mode);
  let navCollapsed = false;
  nav.querySelector('[data-ctoggle-hide]').onclick = () => {
    navCollapsed = !navCollapsed;
    nav.classList.toggle('controls-collapsed', navCollapsed);
    nav.querySelector('[data-ctoggle-hide]').textContent = navCollapsed ? '展开' : '收起';
    requestAnimationFrame(() => viewport.layout());
  };
  el.querySelector('.link-viewer-bar').ondblclick = () => viewport.reset();

  for (const surface of [img, video]) surface.addEventListener('contextmenu', e => { if (canControl()) e.preventDefault(); });
  let lastAndroidWheelAt = 0;
  video.addEventListener('wheel', e => {
    if (!canControl()) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastAndroidWheelAt < 260) return;
    lastAndroidWheelAt = now;
    const dy = e.deltaMode === 1 ? e.deltaY * 2 : e.deltaY / 100;
    const swipe = androidWheelToSwipe(-dy);
    if (swipe) run('swipe', swipe, true);
  }, { passive: false });
  video.addEventListener('pointerdown', e => {
    if (!canControl() || e.button !== 0) return;
    const p = pointOf(e);
    if (!p) return;
    e.preventDefault();
    try { video.setPointerCapture(e.pointerId); } catch {}
    gesture = { pointerId: e.pointerId, start: p, last: p, at: Date.now(), moved: false };
  });
  video.addEventListener('pointermove', e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const p = pointOf(e);
    if (!p) return;
    const dx = (p.x - gesture.start.x) * video.clientWidth;
    const dy = (p.y - gesture.start.y) * video.clientHeight;
    if (Math.hypot(dx, dy) > 10) gesture.moved = true;
    gesture.last = p;
    if (gesture.moved) e.preventDefault();
  });
  video.addEventListener('pointerup', e => endGesture(e));
  video.addEventListener('pointercancel', e => endGesture(e, true));
  img.addEventListener('wheel', e => {
    if (!canControl()) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastAndroidWheelAt < 260) return;
    lastAndroidWheelAt = now;
    const dy = e.deltaMode === 1 ? e.deltaY * 2 : e.deltaY / 100;
    const swipe = androidWheelToSwipe(-dy);
    if (swipe) run('swipe', swipe, true);
  }, { passive: false });
  img.addEventListener('pointerdown', e => {
    if (!canControl()) return;
    if (e.button === 2) {
      e.preventDefault();
      run('key', { key: 'back' });
      return;
    }
    if (e.button !== 0) return;
    const p = pointOf(e);
    if (!p) return;
    e.preventDefault();
    try { img.setPointerCapture(e.pointerId); } catch {}
    gesture = { pointerId: e.pointerId, start: p, last: p, at: Date.now(), moved: false };
  });
  img.addEventListener('pointermove', e => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const p = pointOf(e);
    if (!p) return;
    const dx = (p.x - gesture.start.x) * img.clientWidth;
    const dy = (p.y - gesture.start.y) * img.clientHeight;
    if (Math.hypot(dx, dy) > 10) gesture.moved = true;
    gesture.last = p;
    if (gesture.moved) e.preventDefault();
  });
  const endGesture = (e, cancelled = false) => {
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const g = gesture;
    gesture = null;
    if (cancelled) return;
    const duration = Date.now() - g.at;
    if (g.moved) {
      run('swipe', {
        x1: g.start.x, y1: g.start.y, x2: g.last.x, y2: g.last.y,
        duration: Math.max(120, Math.min(1200, duration)),
      });
    } else if (duration >= 550) {
      run('longPress', { x: g.start.x, y: g.start.y, duration: Math.min(2500, duration) });
    } else {
      run('tap', { x: g.last.x, y: g.last.y });
    }
  };
  img.addEventListener('pointerup', e => endGesture(e));
  img.addEventListener('pointercancel', e => endGesture(e, true));

  nav.querySelectorAll('[data-ckey]').forEach(btn => {
    btn.onclick = () => run('key', { key: btn.dataset.ckey });
  });
  statusBtn.onclick = () => {
    if (!control.connected) options.onEnableControl?.();
    else {
      control.enabled = !control.enabled;
      updateControlUi();
      setTip(control.enabled ? '已恢复画面触控' : '已暂停画面触控；导航键仍可使用');
    }
  };
  const textInput = nav.querySelector('input');
  const sendText = (submit, mode = 'append') => {
    const value = textInput.value;
    if (!value && mode !== 'replace') { textInput.focus(); return; }
    run('text', { text: value, mode, submit }).then(r => {
      if (r?.ok) textInput.value = '';
    });
  };
  nav.querySelector('.link-mirror-text').addEventListener('submit', e => {
    e.preventDefault();
    sendText(false);
  });
  nav.querySelector('[data-csubmit]').onclick = () => sendText(true);
  nav.querySelector('[data-creplace]').onclick = () => sendText(false, 'replace');

  const onPhysicalKey = e => {
    if (!root || root !== document.querySelector('.link-mirror-viewer')) return;
    if (e.key === 'Escape' && fullscreen.active) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void fullscreen.exit();
      return;
    }
    const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName || '');
    if (typing || !canControl()) return;
    const mapped = androidKeyEvent(e);
    if (!mapped.supported) {
      if (e.key === 'Escape') return; // 保留退出查看器的备用路径，不拦截普通 Esc。
      return;
    }
    e.preventDefault();
    // Esc 已作为“返回”发给安卓，不能再落到下面的关闭查看器快捷键。
    e.stopImmediatePropagation();
    if (mapped.action === 'enter' || mapped.action === 'backspace') {
      // 回车/退格由安卓焦点输入框执行；不支持时原生返回明确失败。
      run('key', { key: mapped.action });
    } else if (mapped.action === 'nav') {
      run('key', { key: mapped.key });
    } else {
      run('key', { key: mapped.key });
    }
  };
  document.addEventListener('keydown', onPhysicalKey, true);

  img.addEventListener('load', () => {
    retryAttempt = 0;
    img.hidden = false;
    hint.hidden = true;
    viewport.readNaturalSize();
    viewport.layout();
  });
  img.addEventListener('error', scheduleRetry);
  stopBtn.onclick = () => closeLinkViewer();
  const onKey = e => {
    if (e.key !== 'Escape') return;
    if (fullscreen.handleBack()) { e.preventDefault(); return; }
    closeLinkViewer();
  };
  document.addEventListener('keydown', onKey);
  cleanup = () => {
    manuallyClosed = true;
    clearRetry();
    streamUrl = '';
    try { rtcSignalUnsubscribe?.(); } catch {}
    rtcSignalUnsubscribe = null;
    try { rtc?.stop(true); } catch {}
    rtc = null;
    fullscreen.destroy();
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onPhysicalKey, true);
    viewport.destroy();
    try { img.removeAttribute('src'); } catch {}
    try { nav.remove(); } catch {}
  };
  attachStream(session?.streamUrl || '');
  startRtc();
  return {
    update(next) {
      if (!root) return;
      if (next?.streamUrl && next.streamUrl !== streamUrl) attachStream(next.streamUrl);
      if (next?.width && next?.height) viewport.setSessionSize(next.width, next.height);
      const wasReady = mirrorReady;
      mirrorReady = rtcActive || next?.state === 'streaming';
      if (mirrorReady && !wasReady) setTip('画面已连接，可以直接点击、长按或拖动');
      if (next?.state === 'error' || next?.state === 'stopped') mirrorReady = false;
      updateControlUi();
      if (next?.state === 'streaming' && !rtcActive && img.naturalWidth > 0) { img.hidden = false; hint.hidden = true; }
      updateMirrorTitle(next);
      if (next?.state === 'error' || next?.state === 'stopped') {
        hint.hidden = false;
        hint.textContent = next.error || '投屏已结束';
      }
    },
    updateControl(next) {
      if (!next) return;
      control = { ...control, connected: next.connected === true };
      updateControlUi();
    },
    close: closeLinkViewer,
  };
}

/** 手机查看并操控电脑。坐标按 0..1 归一化，电脑端再映射到主屏幕。 */
export function openPcDesktopViewer(session, options = {}) {
  const snapshotMode = !!(options.deviceId && window.WanwanNative?.linkPcFrameUrl);
  closeLinkViewer();
  const { el, stage } = base('电脑实时画面', '局域网远程桌面 · 仅传输主屏幕');
  el.classList.add('link-pc-viewer');
  onCloseHook = options.onClose || null;
  const bar = el.querySelector('.link-viewer-bar');
  const stopBtn = document.createElement('button');
  stopBtn.type = 'button';
  stopBtn.className = 'link-viewer-stop';
  stopBtn.textContent = '断开控制';
  bar.appendChild(stopBtn);

  const hint = document.createElement('p');
  hint.className = 'link-mirror-hint';
  hint.textContent = '正在连接电脑画面…';
  const mediaWrap = document.createElement('div');
  mediaWrap.className = 'link-remote-media';
  const video = document.createElement('video');
  video.className = 'link-viewer-pc link-rtc-video';
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.hidden = true;
  const img = document.createElement('img');
  img.className = 'link-viewer-pc link-jpeg-media';
  img.alt = '电脑实时画面';
  img.draggable = false;
  img.referrerPolicy = 'no-referrer';
  img.hidden = true;
  if (session?.streamUrl && !snapshotMode) { img.src = session.streamUrl; img.hidden = false; }
  mediaWrap.appendChild(video);
  mediaWrap.appendChild(img);
  const pointerCursor = document.createElement('div');
  pointerCursor.className = 'remote-pointer';
  pointerCursor.setAttribute('aria-hidden', 'true');
  pointerCursor.innerHTML = '<svg viewBox="0 0 24 32"><path d="M3 2.5 20 18l-7.4 1.2L9 27z"/></svg>';
  stage.innerHTML = '';
  stage.appendChild(mediaWrap);
  stage.appendChild(hint);
  stage.appendChild(pointerCursor);
  let nav = null;
  let syncDisplayControls = () => {};
  let lastPoint = { x: 0.5, y: 0.5 };
  let pointerMode = 'touch';
  let cursorKnown = false;
  let viewport = null;
  let rtc = null;
  let rtcStats = null;
  let rtcFailed = false;
  let rtcActive = false;
  let rtcSignalUnsubscribe = null;
  let latestSession = session;
  viewport = new RemoteViewport(stage, img, {
    onChange: state => {
      syncDisplayControls(state.mode);
      updatePointerCursor();
    },
  });
  viewport.setExtraMedia([video]);
  const fullscreen = setupRemoteFullscreen(el, viewport, active => {
    const btn = nav?.querySelector('[data-uu="fullscreen"]');
    if (btn) {
      btn.textContent = active ? '退出全屏' : '全屏';
      btn.classList.toggle('active', active);
    }
  }, { landscape: true });
  remoteBackHandler = () => fullscreen.handleBack();

  nav = document.createElement('div');
  nav.className = 'link-pc-nav uu-console';
  nav.innerHTML = `
    <div class="uu-mainbar">
      <button type="button" data-uu="keyboard" class="uu-primary">键盘</button>
      <button type="button" data-uu="mode" data-mode="touch">屏幕触控</button>
      <button type="button" data-uu="right">右键</button>
      <button type="button" data-uu="middle">中键</button>
      <button type="button" data-uu="scroll-up">滚轮↑</button>
      <button type="button" data-uu="scroll-down">滚轮↓</button>
      <button type="button" data-uu="shortcuts">快捷键</button>
      <button type="button" data-uu="fullkeys">完整键盘</button>
      <button type="button" data-uu="display">显示</button>
      <button type="button" data-uu="fullscreen">全屏</button>
      <button type="button" data-uu="hide">收起</button>
    </div>
    <div class="uu-panel" data-panel="keyboard" hidden>
      <div class="link-pc-keys">
        <button type="button" data-pc-mod="ControlLeft">Ctrl</button>
        <button type="button" data-pc-mod="AltLeft">Alt</button>
        <button type="button" data-pc-mod="ShiftLeft">Shift</button>
        <button type="button" data-pc-mod="MetaLeft">Win</button>
        <button type="button" data-pc-key="escape">Esc</button>
        <button type="button" data-pc-key="tab">Tab</button>
        <button type="button" data-pc-key="enter">回车</button>
        <button type="button" data-pc-key="backspace">退格</button>
        <button type="button" data-pc-key="delete">Delete</button>
        <button type="button" data-pc-key="up">↑</button>
        <button type="button" data-pc-key="down">↓</button>
        <button type="button" data-pc-key="left">←</button>
        <button type="button" data-pc-key="right">→</button>
        <button type="button" data-pc-key="home">Home</button>
        <button type="button" data-pc-key="end">End</button>
        <button type="button" data-pc-key="pageup">PgUp</button>
        <button type="button" data-pc-key="pagedown">PgDn</button>
      </div>
      <div class="link-pc-keys">${Array.from({ length: 12 }, (_, i) => `<button type="button" data-pc-key="f${i + 1}">F${i + 1}</button>`).join('')}</div>
      <form class="link-pc-text">
        <input type="text" maxlength="4000" placeholder="中文/文字：组词完成后发送" aria-label="发送文字到电脑" autocomplete="off">
        <button type="submit">发送文字</button>
        <button type="button" data-pc-enter>并回车</button>
      </form>
    </div>
    <div class="uu-panel uu-fullkeys" data-panel="fullkeys" hidden>
      <div class="link-pc-keys">${['1234567890', 'QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'].map(row =>
        [...row].map(k => `<button type="button" data-pc-key="Key${k}">${k}</button>`).join('')
      ).join('</div><div class="link-pc-keys">')}</div>
      <div class="link-pc-keys">
        <button type="button" data-pc-key="space">空格</button>
        <button type="button" data-pc-key="minus">-</button>
        <button type="button" data-pc-key="equal">=</button>
        <button type="button" data-pc-key="comma">,</button>
        <button type="button" data-pc-key="period">.</button>
        <button type="button" data-pc-key="slash">/</button>
        <button type="button" data-pc-key="backquote">&#96;</button>
      </div>
    </div>
    <div class="uu-panel" data-panel="shortcuts" hidden>
      <div class="link-pc-keys link-pc-shortcuts">
        <button type="button" data-pc-combo="ctrl+c">复制</button>
        <button type="button" data-pc-combo="ctrl+v">粘贴</button>
        <button type="button" data-pc-combo="ctrl+x">剪切</button>
        <button type="button" data-pc-combo="ctrl+a">全选</button>
        <button type="button" data-pc-combo="ctrl+z">撤销</button>
        <button type="button" data-pc-combo="ctrl+s">保存</button>
        <button type="button" data-pc-combo="ctrl+f">查找</button>
        <button type="button" data-pc-combo="alt+tab">切换窗口</button>
        <button type="button" data-pc-combo="alt+f4">关闭窗口</button>
        <button type="button" data-pc-combo="win+d">显示桌面</button>
        <button type="button" data-pc-combo="win+r">运行</button>
        <button type="button" data-pc-combo="ctrl+shift+esc">任务管理器</button>
      </div>
    </div>
    <div class="uu-panel uu-display" data-panel="display" hidden>
      <div class="link-pc-keys">
        <button type="button" data-uu="fit">原比例</button>
        <button type="button" data-uu="actual">1:1 原始大小</button>
        <button type="button" data-uu="stretch">拉伸铺满</button>
        <button type="button" data-uu="fill">等比裁切</button>
        <button type="button" data-uu="zoom-in">放大</button>
        <button type="button" data-uu="zoom-out">缩小</button>
      </div>
      <div class="link-pc-keys">
        <button type="button" data-quality="smooth">流畅</button>
        <button type="button" data-quality="balanced" class="on">均衡</button>
        <button type="button" data-quality="hd">高清</button>
      </div>
      <label class="uu-sensitivity">指针速度
        <input type="range" min="0.6" max="2" step="0.1" value="1.25" data-pointer-sensitivity aria-label="鼠标指针速度">
        <output data-pointer-speed-value>1.25×</output>
      </label>
      <p class="uu-stats">等待实际帧统计…</p>
    </div>
    <div class="uu-touchpad" hidden aria-label="鼠标指针触控板">
      <span>滑动移动指针 · 轻点左键 · 长按右键 · 双击后按住拖拽</span>
    </div>
    <p class="link-pc-tip">屏幕触控：点按=左键 · 连续两次点按=双击 · 长按=右键 · 拖动=拖拽 · 双指缩放/平移画面</p>`;
  stage.after(nav);
  const tip = nav.querySelector('.link-pc-tip');
  const setTip = (message, isError = false) => {
    tip.textContent = message;
    tip.classList.toggle('error', isError);
  };

  let streamUrl = '';
  let retryTimer = null;
  let retryAttempt = 0;
  let manuallyClosed = false;
  let snapshotBusy = false;
  let snapshotFailures = 0;
  let snapshotSeq = 0;
  let lastSnapshotAt = 0;
  let snapshotObjectUrl = '';
  const snapshotObjectUrls = new Set();
  let snapshotAbort = null;
  let localFrameStartedAt = 0;
  let localFrameCount = 0;
  let localFps = 0;
  let localFrameBytes = 0;
  let lastSnapshotMs = 0;
  let ready = !snapshotMode && session?.state === 'streaming';
  let gesture = null;
  let pointerSensitivity = normalizePointerSensitivity(
    globalThis.localStorage?.getItem('wwp-pc-pointer-sensitivity'), 1.25);
  let moveSeq = Date.now();
  let lastMoveAt = 0;
  let lastRtt = 0;
  let closed = false;
  let seq = 0;
  const pending = new Map();

  const clearRetry = () => { if (retryTimer) clearTimeout(retryTimer); retryTimer = null; };
  const scheduleSnapshot = (delay = 120) => {
    if (!snapshotMode || manuallyClosed || !root || rtcActive) return;
    clearRetry();
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void pullSnapshot();
    }, Math.max(60, delay));
  };
  const attachStream = url => {
    if (!root || manuallyClosed || closed || !url) return;
    clearRetry();
    streamUrl = url;
    retryAttempt = 0;
    hint.hidden = false;
    hint.textContent = '正在连接电脑画面…';
    if (snapshotMode) scheduleSnapshot(30);
    else img.src = url;
  };
  function releaseSnapshotObjectUrl(url, delay = 0) {
    if (!url || !snapshotObjectUrls.has(url)) return;
    snapshotObjectUrls.delete(url);
    const revoke = () => { try { URL.revokeObjectURL(url); } catch {} };
    if (delay) setTimeout(revoke, delay);
    else revoke();
  }
  async function pullSnapshot() {
    if (!snapshotMode || snapshotBusy || manuallyClosed || !root || !streamUrl || rtcActive) return;
    snapshotBusy = true;
    const started = Date.now();
    let objectUrl = '';
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    snapshotAbort = controller;
    try {
      const source = new URL(streamUrl);
      const grant = source.searchParams.get('grant') || '';
      const baseUrl = window.WanwanNative.linkPcFrameUrl(options.deviceId, grant);
      if (!baseUrl) throw new Error('frame-url-unavailable');
      const url = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}_frame=${++snapshotSeq}`;
      if (manuallyClosed || !root) return;
      let displayUrl = url;
      let bytes = 0;
      // 原生同源代理支持 fetch；只下载一次，再用 Blob 显示，避免 no-store 图片被请求两遍。
      if (typeof fetch === 'function' && typeof URL.createObjectURL === 'function') {
        const response = await fetch(url, { cache: 'no-store', ...(controller ? { signal: controller.signal } : {}) });
        if (!response.ok) throw new Error(`snapshot HTTP ${response.status}`);
        const blob = await response.blob();
        if (!blob.size) throw new Error('empty snapshot');
        if (manuallyClosed || !root) return;
        bytes = blob.size;
        objectUrl = URL.createObjectURL(blob);
        snapshotObjectUrls.add(objectUrl);
        displayUrl = objectUrl;
      }
      await new Promise((resolve, reject) => {
        const probe = new Image();
        probe.referrerPolicy = 'no-referrer';
        probe.onload = resolve;
        probe.onerror = () => reject(new Error('snapshot failed'));
        probe.src = displayUrl;
      });
      if (manuallyClosed || !root) return;
      // 只有完整图片才替换当前画面，避免坏帧造成闪烁；等 img load 后再释放上一帧 Blob。
      const previousObjectUrl = snapshotObjectUrl;
      if (previousObjectUrl) {
        img.addEventListener('load', () => releaseSnapshotObjectUrl(previousObjectUrl), { once: true });
      }
      img.src = displayUrl;
      snapshotObjectUrl = objectUrl;
      ready = true;
      snapshotFailures = 0;
      lastSnapshotAt = Date.now();
      lastSnapshotMs = Date.now() - started;
      localFrameBytes = bytes;
      localFrameCount++;
      if (!localFrameStartedAt) localFrameStartedAt = Date.now();
      const fpsElapsed = Date.now() - localFrameStartedAt;
      if (fpsElapsed >= 1000) {
        localFps = Math.round(localFrameCount * 10000 / fpsElapsed) / 10;
        localFrameCount = 0;
        localFrameStartedAt = Date.now();
      }
      hint.hidden = true;
      updateStats();
      const elapsed = Date.now() - started;
      scheduleSnapshot(Math.max(10, 66 - elapsed));
    } catch {
      if (objectUrl) releaseSnapshotObjectUrl(objectUrl);
      if (manuallyClosed || !root) return;
      snapshotFailures++;
      ready = false;
      hint.hidden = false;
      const delay = Math.min(5000, 700 * snapshotFailures);
      hint.textContent = snapshotFailures > 2
        ? `正在等待电脑画面恢复，${Math.round(delay / 1000)} 秒后重试…`
        : '正在等待电脑画面…';
      scheduleSnapshot(delay);
    } finally {
      if (snapshotAbort === controller) snapshotAbort = null;
      snapshotBusy = false;
    }
  }
  const updatePcTitle = next => {
    const title = el.querySelector('.link-viewer-title span');
    if (!title) return;
    const size = next?.width && next?.height ? `${next.width}×${next.height} · ` : '';
    const fps = rtcStats?.fps || (snapshotMode ? localFps : next?.actualFps);
    const transport = rtcActive ? 'RTC' : (snapshotMode ? '兼容快照' : 'JPEG');
    const extra = rtcActive && rtcStats ? ` · ${Math.round(rtcStats.bitrateKbps || 0)}kbps · ${rtcStats.rttMs || '—'}ms` : '';
    title.textContent = `${size}${fps ? `${fps}fps · ` : ''}${transport}${extra} · ${next?.state === 'streaming' ? '实时传输中' : next?.error || '等待画面'}`;
  };
  const stopSnapshotPulling = () => {
    clearRetry();
    try { snapshotAbort?.abort(); } catch {}
    snapshotAbort = null;
    snapshotBusy = false;
  };
  const fallbackPcJpeg = () => {
    if (rtcFailed || manuallyClosed) return;
    rtcFailed = true;
    rtcActive = false;
    try { rtc?.stop(false); } catch {}
    rtc = null;
    video.hidden = true;
    img.hidden = false;
    hint.hidden = false;
    hint.textContent = '实时视频不可用，正在使用兼容画面…';
    if (snapshotMode) scheduleSnapshot(80);
    else if (streamUrl) {
      const url = streamUrl;
      streamUrl = '';
      attachStream(url);
    }
    updatePcTitle(latestSession);
  };
  const startPcRtc = () => {
    if (rtc || rtcFailed || manuallyClosed || !options.deviceId || !RtcVideoViewer.supported()) return;
    try {
      rtc = new RtcVideoViewer({
        direction: 'pc-screen',
        deviceId: options.deviceId,
        video,
        sendSignal: msg => {
          if (isElectron) return sendDesktopRtcSignal(options.deviceId, msg);
          return sendPhoneRtcSignal({ ...msg, deviceId: options.deviceId });
        },
        onState: state => {
          if (!root || manuallyClosed) return;
          if (state === 'connected' || state === 'track') {
            rtcActive = true;
            rtcFailed = false;
            video.hidden = false;
            img.hidden = true;
            ready = true;
            hint.hidden = true;
            hint.textContent = '';
            retryAttempt = 0;
            stopSnapshotPulling();
            viewport.readNaturalSize();
            updatePcTitle(latestSession);
          } else if (state === 'waiting') {
            hint.hidden = false;
            hint.textContent = '实时画面连接中断，正在恢复…';
          } else if (state === 'error') fallbackPcJpeg();
        },
        onStats: stats => {
          rtcStats = stats;
          if (stats.width && stats.height) viewport.setSessionSize(stats.width, stats.height);
          updatePcTitle(latestSession);
        },
      });
      rtcSignalUnsubscribe = onLinkMedia(event => {
        if (event.type === 'rtc-signal' && (!event.deviceId || event.deviceId === options.deviceId)) {
          void rtc?.handle(event);
        }
      });
      void rtc.start();
    } catch { fallbackPcJpeg(); }
  };
  const scheduleRetry = () => {
    if (rtcActive) return;
    if (snapshotMode) {
      if (!snapshotBusy) scheduleSnapshot(800);
      return;
    }
    if (manuallyClosed || !streamUrl || retryTimer || !root) return;
    const delay = Math.min(10000, 1500 * Math.max(1, retryAttempt++));
    hint.hidden = false;
    hint.textContent = `画面连接中断，${Math.round(delay / 1000)} 秒后自动重连…`;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!root || manuallyClosed || !streamUrl) return;
      const url = streamUrl;
      streamUrl = '';
      attachStream(url);
    }, delay);
  };

  function finishResult(requestId, result) {
    const p = pending.get(requestId);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(requestId);
    p.resolve(result || { ok: false, message: '电脑未响应' });
  }

  function run(action, args = {}, quiet = false, sendOptions = {}) {
    if (!ready) {
      if (!quiet) setTip('电脑画面尚未就绪，请稍候', true);
      return Promise.resolve({ ok: false });
    }
    const fireAndForget = sendOptions.noAck === true && (action === 'move' || action === 'relativeMove');
    const requestId = fireAndForget ? '' : `pcc_${Date.now().toString(36)}_${++seq}`;
    if (fireAndForget) {
      try { options.onControl?.(`move_${++moveSeq}`, action, { ...args, noAck: true, seq: moveSeq }); } catch {}
      return Promise.resolve({ ok: true, queued: true });
    }
    const startedAt = performance.now();
    const promise = new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!pending.has(requestId)) return;
        pending.delete(requestId);
        resolve({ ok: false, message: '电脑操作超时' });
        if (!quiet) setTip('电脑操作超时，请检查连接', true);
      }, 9000);
      pending.set(requestId, { resolve, timer });
    });
    try {
      const sent = options.onControl?.(requestId, action, args);
      if (sent && typeof sent.then === 'function') {
        sent.then(result => finishResult(requestId, result)).catch(() => finishResult(requestId, { ok: false }));
      } else if (sent === false) {
        finishResult(requestId, { ok: false, message: '指令尚未发送：手机未连接电脑' });
      }
    } catch {
      finishResult(requestId, { ok: false, message: '指令发送失败' });
    }
    return promise.then(result => {
      if (result?.ok) lastRtt = Math.round(performance.now() - startedAt);
      if (!quiet && result?.ok === false) setTip(result.message || '电脑未执行该操作', true);
      updateStats();
      return result;
    });
  }

  function pointOf(e) {
    const p = viewport.pointFromClient(e.clientX, e.clientY);
    if (p) lastPoint = p;
    return p;
  }

  function sendMove(p) {
    const now = performance.now();
    if (now - lastMoveAt < 12) return;
    lastMoveAt = now;
    run('move', p, true, { noAck: true });
  }

  function updatePointerCursor() {
    if (!pointerCursor) return;
    const visible = pointerMode === 'pointer' && cursorKnown && !!viewport?.view && viewport.sourceW > 0;
    pointerCursor.classList.toggle('visible', visible);
    if (!visible) return;
    const v = viewport.view;
    const x = v.x + lastPoint.x * v.contentW;
    const y = v.y + lastPoint.y * v.contentH;
    pointerCursor.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }

  function setVirtualPointerPoint(p, send = false) {
    if (!p) return;
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    lastPoint = {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
    };
    updatePointerCursor();
    if (send) sendMove(lastPoint);
  }

  function updateStats(next = null) {
    const out = nav.querySelector('.uu-stats');
    if (!out) return;
    const fps = Number(next?.actualFps || session?.actualFps || 0);
    const size = next?.width && next?.height ? `${next.width}×${next.height}` : (viewport.sourceW ? `${viewport.sourceW}×${viewport.sourceH}` : '分辨率等待中');
    const frame = Number(next?.lastFrameBytes || 0);
    const shownFps = snapshotMode ? localFps : fps;
    const shownFrame = snapshotMode ? (localFrameBytes || frame) : frame;
    out.textContent = `${size} · ${snapshotMode ? '本机显示' : '电脑采集'} ${shownFps ? shownFps.toFixed(1) : '—'} fps · ${shownFrame ? Math.round(shownFrame / 1024) + ' KB/帧' : '帧大小—'} · 控制往返 ${lastRtt || '—'} ms${snapshotMode ? ` · 取帧 ${lastSnapshotMs || '—'} ms` : ''}`;
  }

  const activePointers = new Map();
  let pinch = null;
  let mouseGesture = null;
  const touchpadEl = nav.querySelector('.uu-touchpad');
  const sensitivityRange = nav.querySelector('[data-pointer-sensitivity]');
  const sensitivityValue = nav.querySelector('[data-pointer-speed-value]');

  const distanceOf = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  const midpointOf = (a, b) => ({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 });
  const clearGestureTimer = g => { if (g?.longTimer) clearTimeout(g.longTimer); };
  const pointerAspect = () => viewport.sourceW > 0 && viewport.sourceH > 0
    ? viewport.sourceW / viewport.sourceH : 16 / 9;

  const touchpadGesture = new TouchpadGesture((type, g) => {
    if (type === 'move') {
      const next = movePointerPoint(lastPoint, g.dx, g.dy, {
        sensitivity: pointerSensitivity,
        aspect: pointerAspect(),
      });
      cursorKnown = true;
      setVirtualPointerPoint(next, true);
    } else if (type === 'tap') {
      cursorKnown = true;
      updatePointerCursor();
      // 每次只发真实单击；连续两次由 Windows 按系统双击时间与位置识别。
      run('click', { ...lastPoint, button: 'left', count: 1 });
    } else if (type === 'rightTap') {
      run('click', { ...lastPoint, button: 'right' });
      if (navigator.vibrate) { try { navigator.vibrate(18); } catch {} }
    } else if (type === 'dragStart') {
      run('mouseDown', { ...lastPoint, button: 'left' }, true);
      if (navigator.vibrate) { try { navigator.vibrate(12); } catch {} }
    } else if (type === 'dragEnd') {
      run('mouseUp', { ...lastPoint, button: 'left' }, true);
    }
  });

  async function syncCursorFromHost() {
    if (pointerMode !== 'pointer' || !ready) return;
    const result = await run('getCursor', {}, true);
    if (pointerMode !== 'pointer' || closed || !result?.ok || !result.cursor) return;
    const x = Number(result.cursor.x);
    const y = Number(result.cursor.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    lastPoint = { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
    cursorKnown = true;
    updatePointerCursor();
  }

  for (const surface of [img, video]) surface.addEventListener('contextmenu', e => e.preventDefault());
  touchpadEl.addEventListener('contextmenu', e => e.preventDefault());
  for (const surface of [img, video]) surface.addEventListener('wheel', e => {
    if (!ready) return;
    e.preventDefault();
    // 与 UU 远程一致：Ctrl/Cmd + 滚轮缩放画面，普通滚轮仍发送到远端。
    if (e.ctrlKey || e.metaKey) {
      viewport.zoomBy(e.deltaY < 0 ? 1.12 : 1 / 1.12, e);
      return;
    }
    const d = wheelDelta(e);
    run('scroll', { ...lastPoint, dx: d.dx, dy: d.dy }, true);
  }, { passive: false });

  for (const surface of [img, video]) surface.addEventListener('pointerdown', e => {
    if (!ready) return;
    e.preventDefault();
    try { img.setPointerCapture(e.pointerId); } catch {}
    if (e.pointerType === 'mouse') {
      const p = pointOf(e);
      if (!p) return;
      cursorKnown = true;
      if (e.button === 2) {
        run('click', { ...p, button: 'right' });
        return;
      }
      if (e.button !== 0 && e.button !== 1) return;
      mouseGesture = { pointerId: e.pointerId, button: e.button === 1 ? 'middle' : 'left', startX: e.clientX, startY: e.clientY, p, moved: false, dragging: false };
      return;
    }
    activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (activePointers.size >= 2) {
      if (gesture?.dragging) run('mouseUp', { button: 'left' }, true);
      clearGestureTimer(gesture);
      gesture = null;
      touchpadGesture.cancel();
      const pts = [...activePointers.values()].slice(-2);
      pinch = { distance: Math.max(1, distanceOf(pts[0], pts[1])), mid: midpointOf(pts[0], pts[1]) };
      return;
    }
    if (pointerMode === 'pointer') {
      touchpadGesture.down(e.pointerId, e.clientX, e.clientY);
      return;
    }
    const p = pointOf(e);
    if (!p) return;
    gesture = { pointerId: e.pointerId, start: p, last: p, at: Date.now(), moved: false, dragging: false, longFired: false, clientX: e.clientX, clientY: e.clientY };
    gesture.longTimer = setTimeout(() => {
      if (!gesture || gesture.longFired || gesture.moved) return;
      gesture.longFired = true;
      run('click', { ...gesture.start, button: 'right' });
      if (navigator.vibrate) { try { navigator.vibrate(20); } catch {} }
    }, 620);
  });

  for (const surface of [img, video]) surface.addEventListener('pointermove', e => {
    if (e.pointerType === 'mouse') {
      const p = pointOf(e);
      if (!p) return;
      cursorKnown = true;
      updatePointerCursor();
      const g = mouseGesture;
      if (g && g.pointerId === e.pointerId && e.buttons) {
        if (Math.hypot(e.clientX - g.startX, e.clientY - g.startY) > 5) g.moved = true;
        if (g.moved && !g.dragging) {
          g.dragging = true;
          run('mouseDown', { ...g.p, button: g.button }, true);
        }
        sendMove(p);
      } else sendMove(p);
      return;
    }
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { clientX: e.clientX, clientY: e.clientY });
    if (activePointers.size >= 2 && pinch) {
      const pts = [...activePointers.values()].slice(-2);
      const dist = Math.max(1, distanceOf(pts[0], pts[1]));
      const mid = midpointOf(pts[0], pts[1]);
      viewport.zoomBy(dist / pinch.distance, mid);
      viewport.panBy(mid.clientX - pinch.mid.clientX, mid.clientY - pinch.mid.clientY);
      pinch.distance = dist;
      pinch.mid = mid;
      return;
    }
    if (pointerMode === 'pointer') {
      touchpadGesture.move(e.pointerId, e.clientX, e.clientY);
      return;
    }
    if (!gesture || e.pointerId !== gesture.pointerId) return;
    const g = gesture;
    const p = pointOf(e);
    if (!p) return;
    g.last = p;
    if (!g.longFired && Math.hypot(e.clientX - g.clientX, e.clientY - g.clientY) > 10) {
      g.moved = true;
      clearGestureTimer(g);
    }
    if (g.moved) {
      if (!g.dragging) {
        g.dragging = true;
        run('mouseDown', { ...g.start, button: 'left' }, true);
      }
      sendMove(p);
    }
  });

  const endPointer = (e, cancelled = false) => {
    if (e.pointerType === 'mouse') {
      const g = mouseGesture;
      mouseGesture = null;
      if (!g || g.pointerId !== e.pointerId || cancelled) return;
      const p = pointOf(e) || g.p;
      if (g.dragging) {
        sendMove(p);
        run('mouseUp', { ...p, button: g.button });
      } else {
        run('click', { ...p, button: g.button, count: 1 });
      }
      return;
    }
    activePointers.delete(e.pointerId);
    if (pinch) {
      if (activePointers.size < 2) pinch = null;
      clearGestureTimer(gesture);
      gesture = null;
      touchpadGesture.cancel();
      return;
    }
    if (pointerMode === 'pointer') {
      touchpadGesture.up(e.pointerId, cancelled);
      return;
    }
    const g = gesture;
    gesture = null;
    if (!g || g.pointerId !== e.pointerId) return;
    clearGestureTimer(g);
    if (cancelled || g.longFired) {
      if (g.dragging) run('mouseUp', { ...g.last, button: 'left' }, true);
      return;
    }
    if (g.moved || g.dragging) {
      if (g.dragging) {
        if (g.moved) sendMove(g.last);
        run('mouseUp', { ...g.last, button: 'left' });
      }
      return;
    }
    if (Date.now() - g.at >= 620) return;
    run('click', { ...g.start, button: 'left', count: 1 });
  };
  for (const surface of [img, video]) {
    surface.addEventListener('pointerup', e => endPointer(e));
    surface.addEventListener('pointercancel', e => endPointer(e, true));
  }

  // 独立触控板固定在底部，手指不会遮挡远端画面；边缘可反复滑动拾取指针。
  touchpadEl.addEventListener('pointerdown', e => {
    if (!ready || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    try { touchpadEl.setPointerCapture(e.pointerId); } catch {}
    touchpadGesture.down(e.pointerId, e.clientX, e.clientY);
  });
  touchpadEl.addEventListener('pointermove', e => {
    if (!touchpadGesture.active || touchpadGesture.gesture?.pointerId !== e.pointerId) return;
    e.preventDefault();
    touchpadGesture.move(e.pointerId, e.clientX, e.clientY);
  });
  touchpadEl.addEventListener('pointerup', e => {
    e.preventDefault();
    touchpadGesture.up(e.pointerId, false);
  });
  touchpadEl.addEventListener('pointercancel', e => touchpadGesture.up(e.pointerId, true));

  const keyboard = new PcKeyboardState((action, args) => {
    if (action === 'releaseAll') return; // 清理在 close/blur 中直接发送，避免等待画面就绪。
    return run(action, args, true);
  });
  const refreshModifiers = () => {
    nav.querySelectorAll('[data-pc-mod]').forEach(btn => {
      const code = btn.dataset.pcMod;
      const raw = code.replace('Left', '').replace('Right', '').toLowerCase();
      const name = raw === 'control' ? 'ctrl' : raw === 'meta' ? 'win' : raw;
      btn.classList.toggle('active', keyboard.isLocked(name));
    });
  };
  nav.querySelectorAll('[data-pc-mod]').forEach(btn => {
    btn.onclick = () => {
      keyboard.toggleModifier(btn.dataset.pcMod);
      refreshModifiers();
    };
  });
  nav.querySelectorAll('[data-pc-key]').forEach(btn => {
    btn.onclick = () => {
      const key = btn.dataset.pcKey;
      if (keyboard.locked.size) {
        keyboard.combo(key);
        refreshModifiers();
      } else run('key', { key });
    };
  });
  nav.querySelectorAll('[data-pc-combo]').forEach(btn => {
    btn.onclick = () => {
      const parts = btn.dataset.pcCombo.split('+');
      const key = parts.pop();
      run('key', { key, modifiers: parts });
    };
  });
  const scrollAt = dy => run('scroll', { ...lastPoint, dy }, true);
  const displayButtons = ['fit', 'actual', 'stretch', 'fill'].map(mode => [
    mode, nav.querySelector(`[data-uu="${mode}"]`),
  ]);
  syncDisplayControls = mode => {
    for (const [name, btn] of displayButtons) {
      btn?.classList.toggle('on', mode === name);
      btn?.setAttribute('aria-pressed', mode === name ? 'true' : 'false');
    }
  };
  syncDisplayControls(viewport.mode);
  if (sensitivityRange) sensitivityRange.value = String(pointerSensitivity);
  if (sensitivityValue) sensitivityValue.textContent = `${pointerSensitivity.toFixed(2).replace(/0$/, '')}×`;
  sensitivityRange?.addEventListener('input', () => {
    pointerSensitivity = normalizePointerSensitivity(sensitivityRange.value, 1.25);
    sensitivityRange.value = String(pointerSensitivity);
    if (sensitivityValue) sensitivityValue.textContent = `${pointerSensitivity.toFixed(2).replace(/0$/, '')}×`;
    try { globalThis.localStorage?.setItem('wwp-pc-pointer-sensitivity', String(pointerSensitivity)); } catch {}
  });
  nav.querySelectorAll('[data-uu]').forEach(btn => {
    btn.onclick = () => {
      const op = btn.dataset.uu;
      if (op === 'right' || op === 'middle') run('click', { ...lastPoint, button: op });
      else if (op === 'scroll-up') scrollAt(3);
      else if (op === 'scroll-down') scrollAt(-3);
      else if (op === 'fit') viewport.reset();
      else if (op === 'fill') viewport.toggleFill();
      else if (op === 'stretch') viewport.stretch();
      else if (op === 'zoom-in') viewport.zoomBy(1.25);
      else if (op === 'zoom-out') viewport.zoomBy(0.8);
      else if (op === 'actual') viewport.actualSize();
      else if (op === 'fullscreen') { void fullscreen.toggle(); }
      else if (op === 'hide') {
        nav.classList.toggle('uu-collapsed');
        btn.textContent = nav.classList.contains('uu-collapsed') ? '展开' : '收起';
        requestAnimationFrame(() => viewport.layout());
      } else if (op === 'mode') {
        pointerMode = pointerMode === 'touch' ? 'pointer' : 'touch';
        const isPointer = pointerMode === 'pointer';
        btn.dataset.mode = pointerMode;
        btn.textContent = isPointer ? '鼠标指针' : '屏幕触控';
        touchpadEl.hidden = !isPointer;
        if (!isPointer) touchpadGesture.cancel();
        updatePointerCursor();
        if (isPointer) {
          void syncCursorFromHost();
          requestAnimationFrame(() => viewport.layout());
        }
        setTip(isPointer
          ? '鼠标指针：在画面或下方触控板滑动；轻点左键，长按右键，双击后按住拖拽'
          : '屏幕触控：点哪里就点哪里；连续两次点按为双击；双指缩放画面');
        requestAnimationFrame(() => viewport.layout());
      } else if (op === 'keyboard' || op === 'shortcuts' || op === 'display' || op === 'fullkeys') {
        const panel = nav.querySelector(`[data-panel="${op}"]`);
        const willOpen = panel.hidden;
        nav.querySelectorAll('.uu-panel').forEach(p => { p.hidden = true; });
        panel.hidden = !willOpen;
        if (willOpen && op === 'display') updateStats();
        requestAnimationFrame(() => viewport.layout());
      }
    };
  });
  nav.querySelectorAll('[data-quality]').forEach(btn => {
    btn.onclick = async () => {
      const presets = {
        smooth: { fps: 20, maxWidth: 1280, quality: 58, transport: 'auto' },
        balanced: { fps: 30, maxWidth: 1920, quality: 70, transport: 'auto' },
        hd: { fps: 30, maxWidth: 2560, quality: 76, transport: 'auto' },
      };
      const quality = btn.dataset.quality;
      nav.querySelectorAll('[data-quality]').forEach(b => b.classList.toggle('on', b === btn));
      setTip(`正在切换到${btn.textContent}…`);
      const result = await options.onQuality?.(presets[quality]);
      if (result?.ok === false) setTip(result.message || '画质设置将在重新连接后生效', true);
      else setTip(`已切换到${btn.textContent}`);
    };
  });

  const textInput = nav.querySelector('.link-pc-text input');
  textInput.addEventListener('compositionstart', () => keyboard.setComposing(true));
  textInput.addEventListener('compositionend', () => keyboard.setComposing(false));
  const sendText = enter => {
    if (keyboard.composing) return;
    const value = textInput.value;
    if (!value) { textInput.focus(); return; }
    run('text', { text: value }).then(result => {
      if (!result?.ok) return;
      if (enter) return run('key', { key: 'enter' });
      return result;
    }).then(result => {
      if (result?.ok) { textInput.value = ''; setTip(enter ? '文字已发送并回车' : '文字已发送'); }
    });
  };
  nav.querySelector('.link-pc-text').addEventListener('submit', e => {
    e.preventDefault();
    sendText(false);
  });
  nav.querySelector('[data-pc-enter]').onclick = () => sendText(true);

  const isTypingTarget = target => /^(INPUT|TEXTAREA|SELECT)$/.test(target?.tagName || '') || target?.isContentEditable;
  const onPhysicalKeyDown = e => {
    if (e.key === 'Escape' && fullscreen.active) {
      e.preventDefault();
      e.stopImmediatePropagation();
      void fullscreen.exit();
      return;
    }
    if (isTypingTarget(e.target) || keyboard.composing || e.isComposing) return;
    if (keyboard.keyDown(e)) e.preventDefault();
  };
  const onPhysicalKeyUp = e => {
    if (keyboard.keyUp(e)) e.preventDefault();
  };
  const releaseInput = () => {
    keyboard.releaseAll();
    try {
      const requestId = `pcc_release_${++seq}`;
      const sent = options.onControl?.(requestId, 'releaseAll', {});
      if (sent && typeof sent.catch === 'function') sent.catch(() => {});
    } catch {}
  };
  const onBlur = () => { if (!closed) releaseInput(); };
  const onVisibility = () => { if (document.hidden && !closed) releaseInput(); };
  document.addEventListener('keydown', onPhysicalKeyDown, true);
  document.addEventListener('keyup', onPhysicalKeyUp, true);
  window.addEventListener('blur', onBlur);
  document.addEventListener('visibilitychange', onVisibility);

  img.addEventListener('load', () => {
    retryAttempt = 0;
    img.hidden = false;
    hint.hidden = true;
    viewport.readNaturalSize();
    viewport.layout();
    updateStats();
  });
  img.addEventListener('error', scheduleRetry);
  stopBtn.onclick = () => closeLinkViewer();
  const onKey = e => {
    if (e.key !== 'Escape' || keyboard.physical.size) return;
    if (fullscreen.handleBack()) { e.preventDefault(); return; }
    closeLinkViewer();
  };
  cleanup = () => {
    // closed 也可能由远端 removed 设置；它只阻止重连，不能跳过 DOM/监听清理。
    closed = true;
    manuallyClosed = true;
    try { rtcSignalUnsubscribe?.(); } catch {}
    rtcSignalUnsubscribe = null;
    try { rtc?.stop(true); } catch {}
    rtc = null;
    touchpadGesture.reset();
    releaseInput();
    fullscreen.destroy();
    clearRetry();
    if (gesture) clearTimeout(gesture.longTimer);
    for (const p of pending.values()) clearTimeout(p.timer);
    pending.clear();
    streamUrl = '';
    snapshotBusy = false;
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('keydown', onPhysicalKeyDown, true);
    document.removeEventListener('keyup', onPhysicalKeyUp, true);
    window.removeEventListener('blur', onBlur);
    document.removeEventListener('visibilitychange', onVisibility);
    viewport.destroy();
    try { snapshotAbort?.abort(); } catch {}
    snapshotAbort = null;
    snapshotObjectUrl = '';
    for (const url of [...snapshotObjectUrls]) releaseSnapshotObjectUrl(url, 1000);
    try { img.removeAttribute('src'); } catch {}
    try { nav.remove(); } catch {}
  };
  attachStream(session?.streamUrl || '');
  startPcRtc();
  return {
    update(next) {
      if (!root || !next) return;
      latestSession = next;
      if (next.streamUrl && next.streamUrl !== streamUrl) attachStream(next.streamUrl);
      if (next.width && next.height) viewport.setSessionSize(next.width, next.height);
      if (!snapshotMode && !rtcActive) ready = next.state === 'streaming';
      if (next.state === 'streaming' && !rtcActive) hint.hidden = img.naturalWidth > 0;
      if (next.state === 'error' || next.removed) {
        ready = false;
        try { rtc?.stop(false); } catch {}
        rtc = null;
        rtcActive = false;
        if (next.removed && !closed) {
          closed = true;
          releaseInput();
        }
        hint.hidden = false;
        hint.textContent = next.removed ? '电脑控制已结束' : (next.error || '电脑画面已停止');
      }
      updatePcTitle(next);
      updateStats(next);
    },
    handleResult(msg) {
      finishResult(msg.requestId, {
        ok: msg.ok === true,
        message: msg.message || '',
        ...(msg.cursor ? { cursor: msg.cursor } : {}),
      });
    },
    close: closeLinkViewer,
  };
}

export async function openPdfPresentation(file, options = {}) {
  closeLinkViewer();
  const { el, stage } = base(file.name, options.subtitle || 'PDF 兼容演示 · 不保留 PPT 动画');
  stage.innerHTML = '<p class="link-viewer-loading">正在载入幻灯片…</p>';
  isLeader = !!options.leader;
  onPageChange = options.onPageChange || null;
  follow = options.follow !== false;
  const { pdfjs } = await loadDocReaders();
  // 加载模块/文档期间用户可能已关闭查看器或打开了别的内容，不能继续写全局状态
  if (!root || root !== el) return;
  const loading = pdfjs.getDocument({
    url: file.url,
    isEvalSupported: false,
    disableFontFace: false,
  });
  try {
    const doc = await loading.promise;
    if (!root || root !== el) { try { doc.destroy(); } catch {} return; }
    pdfDoc = doc;
    pageNum = Math.max(1, Math.min(pdfDoc.numPages, Number(options.page) || 1));
    const pager = el.querySelector('.link-viewer-pager');
    pager.hidden = false;
    const followBtn = el.querySelector('.link-viewer-follow');
    followBtn.hidden = isLeader;
    followBtn.textContent = follow ? '跟随主讲' : '自由浏览';
    const updateFollow = () => {
      followBtn.textContent = follow ? '跟随主讲' : '自由浏览';
      followBtn.classList.toggle('on', follow);
    };
    updateFollow();
    const go = async (n, notify = true) => {
      if (!pdfDoc) return;
      pageNum = Math.max(1, Math.min(pdfDoc.numPages, n));
      await renderPdfPage(pageNum);
      if (notify && isLeader && onPageChange) onPageChange(pageNum, pdfDoc.numPages);
    };
    el.querySelector('.lv-prev').onclick = () => go(pageNum - 1);
    el.querySelector('.lv-next').onclick = () => go(pageNum + 1);
    followBtn.onclick = () => { follow = !follow; updateFollow(); };
    const onKey = e => {
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(pageNum - 1); }
      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') { e.preventDefault(); go(pageNum + 1); }
      if (e.key === 'Escape') closeLinkViewer();
    };
    const onRemotePage = e => {
      if (follow && !isLeader) go(Number(e.detail) || 1, false);
    };
    document.addEventListener('keydown', onKey);
    window.addEventListener('ww-link-page', onRemotePage);
    const onRemoteSeek = e => {
      const p = Number(e.detail?.position);
      if (Number.isFinite(p)) {
        const media = stage.querySelector('video,audio');
        if (media && Number.isFinite(media.duration)) {
          try { media.currentTime = Math.min(media.duration - 0.2, Math.max(0, p / 1000)); } catch {}
          if (e.detail.state === 'paused') media.pause();
          else if (e.detail.state === 'playing') media.play().catch(() => {});
        }
      }
    };
    window.addEventListener('ww-link-media-seek', onRemoteSeek);
    let touchX = 0;
    const touchStart = e => { touchX = e.touches[0].clientX; };
    const touchEnd = e => {
      const dx = e.changedTouches[0].clientX - touchX;
      if (Math.abs(dx) > 55) go(pageNum + (dx < 0 ? 1 : -1));
    };
    stage.addEventListener('touchstart', touchStart, { passive: true });
    stage.addEventListener('touchend', touchEnd, { passive: true });
    cleanup = () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('ww-link-page', onRemotePage);
      window.removeEventListener('ww-link-media-seek', onRemoteSeek);
      stage.removeEventListener('touchstart', touchStart);
      stage.removeEventListener('touchend', touchEnd);
    };
    await go(pageNum, false);
    return {
      setPage(n) {
        if (!isLeader && follow) go(n, false);
      },
      getPage: () => pageNum,
      getPages: () => pdfDoc?.numPages || 0,
      setFollow(on) { follow = !!on; updateFollow(); },
    };
  } catch (err) {
    if (root && root === el) {
      stage.innerHTML = `<p class="link-viewer-loading">PDF 加载失败：${String(err && err.message || err)}</p>`;
    }
    try { await loading.destroy(); } catch {}
    if (!root || root !== el) return;
    throw err;
  }
}
