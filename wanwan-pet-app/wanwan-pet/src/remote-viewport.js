/**
 * 远控画面的纯几何计算与 DOM 视口控制。
 * 所有 pointer 坐标最终都归一化到实际画面的 0..1，黑边和 cover 裁切区返回 null。
 */

const MIN_ZOOM = 0.35;
const MAX_ZOOM = 12;

function finitePositive(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function clampPan(pan, viewSize, contentSize) {
  const centered = (viewSize - contentSize) / 2;
  if (contentSize <= viewSize) return centered;
  // cover/放大但未指定锚点时居中裁切，而不是默认贴左上角。
  if (pan == null || pan === '' || !Number.isFinite(Number(pan))) return centered;
  return clamp(Number(pan), viewSize - contentSize, 0);
}

export function calculateView(options = {}) {
  const viewW = finitePositive(options.viewW);
  const viewH = finitePositive(options.viewH);
  const sourceW = finitePositive(options.sourceW);
  const sourceH = finitePositive(options.sourceH);
  const mode = ['fit', 'fill', 'stretch', 'actual', 'zoom'].includes(options.mode) ? options.mode : 'fit';
  if (!viewW || !viewH || !sourceW || !sourceH) {
    return {
      scale: 0, scaleX: 0, scaleY: 0, x: 0, y: 0, contentW: 0, contentH: 0,
      left: 0, top: 0, right: viewW, bottom: viewH,
      zoom: 1, zoomX: 1, zoomY: 1, mode,
    };
  }
  const fitScale = Math.min(viewW / sourceW, viewH / sourceH);
  const fillScale = Math.max(viewW / sourceW, viewH / sourceH);
  const requestedZoom = clamp(finitePositive(options.zoom, 1), MIN_ZOOM, MAX_ZOOM);
  // stretch 与其他模式不同：横纵缩放比独立，必须分别保存，点击坐标才能还原到远端屏幕。
  const scaleX = mode === 'stretch' ? viewW / sourceW
    : mode === 'fill' ? fillScale
      : mode === 'actual' ? 1
        : mode === 'zoom' ? fitScale * requestedZoom : fitScale;
  const scaleY = mode === 'stretch' ? viewH / sourceH : scaleX;
  const contentW = sourceW * scaleX;
  const contentH = sourceH * scaleY;
  const x = clampPan(options.x, viewW, contentW);
  const y = clampPan(options.y, viewH, contentH);
  return {
    scale: scaleX, scaleX, scaleY, x, y, contentW, contentH,
    left: x, top: y, right: x + contentW, bottom: y + contentH,
    zoom: scaleX / fitScale,
    zoomX: scaleX / fitScale,
    zoomY: scaleY / fitScale,
    mode,
  };
}

export function normalizeClientPoint(clientX, clientY, rect) {
  const left = Number(rect?.left);
  const top = Number(rect?.top);
  const scaleX = Number(rect?.scaleX ?? rect?.scale);
  const scaleY = Number(rect?.scaleY ?? rect?.scale);
  const sourceW = Number(rect?.sourceW);
  const sourceH = Number(rect?.sourceH);
  const x = Number(clientX);
  const y = Number(clientY);
  if (![left, top, scaleX, scaleY, sourceW, sourceH, x, y].every(Number.isFinite) ||
      scaleX <= 0 || scaleY <= 0) return null;
  const nx = (x - left) / (sourceW * scaleX);
  const ny = (y - top) / (sourceH * scaleY);
  // 允许浮点误差落在边缘；超出实际图像（包括黑边）一律拒绝。
  if (nx < -0.00001 || nx > 1.00001 || ny < -0.00001 || ny > 1.00001) return null;
  const round = v => Math.round(clamp(v, 0, 1) * 100000) / 100000;
  return { x: round(nx), y: round(ny) };
}

export class RemoteViewport {
  constructor(stage, media, options = {}) {
    this.stage = stage;
    this.media = media;
    this.onChange = options.onChange || null;
    this.viewW = 0;
    this.viewH = 0;
    this.sourceW = 0;
    this.sourceH = 0;
    this.mode = 'fit';
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.view = null;
    this.destroyed = false;
    this.resizeObserver = null;
    this.stage.classList.add('remote-viewport-stage');
    this.media.classList.add('remote-viewport-media');
    this.media.style.transformOrigin = '0 0';
    this.onWindowResize = () => this.layout();
    this.onVisualResize = () => this.layout();
    this.media.addEventListener('load', this.onMediaLoad = () => {
      this.readNaturalSize();
      this.layout();
    });
    this.media.addEventListener('loadedmetadata', this.onMediaMetadata = () => {
      this.readNaturalSize();
      this.layout();
    });
    this.media.addEventListener('resize', this.onMediaResize = () => {
      this.readNaturalSize();
      this.layout();
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.layout());
      this.resizeObserver.observe(stage);
    }
    window.addEventListener('resize', this.onWindowResize, { passive: true });
    window.visualViewport?.addEventListener('resize', this.onVisualResize, { passive: true });
    this.layout();
  }

  readNaturalSize() {
    const candidates = [this.media, ...(this.extraMedia || [])].filter(Boolean);
    for (const el of candidates) {
      const w = Number(el?.naturalWidth || el?.videoWidth || 0);
      const h = Number(el?.naturalHeight || el?.videoHeight || 0);
      if (w > 0 && h > 0) { this.setSourceSize(w, h); return; }
    }
  }

  setSourceSize(w, h) {
    w = Math.round(Number(w) || 0);
    h = Math.round(Number(h) || 0);
    if (w <= 0 || h <= 0 || (w === this.sourceW && h === this.sourceH)) return;
    const oldFit = this.fitScale();
    this.sourceW = w;
    this.sourceH = h;
    if (oldFit > 0 && this.view && this.view.scale > 0 && this.mode === 'zoom') {
      // 旋转/分辨率变化后仍保持相对适应比例，中心由 clamp 修正。
      this.zoom = clamp(this.view.scale / oldFit, MIN_ZOOM, MAX_ZOOM);
    }
    this.layout();
  }

  setExtraMedia(elements = []) {
    // 清理旧 extraMedia 的监听
    for (const el of this.extraMedia || []) {
      if (el !== this.media) {
        el.removeEventListener('loadedmetadata', this.onExtraMediaResize);
        el.removeEventListener('resize', this.onExtraMediaResize);
        el.removeEventListener('load', this.onExtraMediaResize);
      }
    }
    this.extraMedia = elements.filter(el => el && el !== this.media);
    this.onExtraMediaResize = () => { this.readNaturalSize(); this.layout(); };
    for (const el of this.extraMedia) {
      el.classList.add('remote-viewport-media');
      el.style.transformOrigin = '0 0';
      el.addEventListener('loadedmetadata', this.onExtraMediaResize);
      el.addEventListener('resize', this.onExtraMediaResize);
      el.addEventListener('load', this.onExtraMediaResize);
    }
    this.layout();
  }

  setSessionSize(w, h) {
    if (Number(w) > 0 && Number(h) > 0 && (!this.sourceW || !this.sourceH)) {
      this.sourceW = Math.round(Number(w));
      this.sourceH = Math.round(Number(h));
      this.layout();
    }
  }

  fitScale() {
    if (!this.viewW || !this.viewH || !this.sourceW || !this.sourceH) return 0;
    return Math.min(this.viewW / this.sourceW, this.viewH / this.sourceH);
  }

  layout() {
    if (this.destroyed || !this.stage) return;
    const rect = this.stage.getBoundingClientRect();
    this.viewW = Math.max(1, rect.width || this.stage.clientWidth || 1);
    this.viewH = Math.max(1, rect.height || this.stage.clientHeight || 1);
    const next = calculateView({
      viewW: this.viewW, viewH: this.viewH,
      sourceW: this.sourceW, sourceH: this.sourceH,
      mode: this.mode, zoom: this.zoom, x: this.panX, y: this.panY,
    });
    this.view = next;
    this.panX = next.x;
    this.panY = next.y;
    if (this.media && this.sourceW && this.sourceH) {
      this.media.style.width = `${this.sourceW}px`;
      this.media.style.height = `${this.sourceH}px`;
      this.media.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.scaleX}, ${next.scaleY})`;
    }
    // 双媒体层共用同一几何；RTC 视频显示时也要应用当前平移和缩放。
    for (const extra of this.extraMedia || []) {
      if (!extra || !this.sourceW || !this.sourceH) continue;
      extra.style.width = `${this.sourceW}px`;
      extra.style.height = `${this.sourceH}px`;
      extra.style.transformOrigin = '0 0';
      extra.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.scaleX}, ${next.scaleY})`;
    }
    try { this.onChange?.(this.snapshot()); } catch {}
  }

  snapshot() {
    return {
      mode: this.mode,
      zoom: this.view?.zoom || 1,
      canPan: this.mode !== 'fit' && !!(this.view && (this.view.contentW > this.viewW + 1 || this.view.contentH > this.viewH + 1)),
      sourceW: this.sourceW,
      sourceH: this.sourceH,
      scale: this.view?.scale || 0,
      scaleX: this.view?.scaleX || 0,
      scaleY: this.view?.scaleY || 0,
      contentW: this.view?.contentW || 0,
      contentH: this.view?.contentH || 0,
    };
  }

  setMode(mode) {
    if (!['fit', 'fill', 'stretch', 'actual', 'zoom'].includes(mode)) return;
    this.mode = mode;
    if (mode === 'zoom') this.zoom = Math.max(1, this.zoom || 1);
    // NaN 表示按视口居中；calculateView 会转换成具体数值。
    this.panX = Number.NaN;
    this.panY = Number.NaN;
    this.layout();
  }

  toggleFill() {
    this.setMode(this.mode === 'fill' ? 'fit' : 'fill');
  }

  /** 原比例 1:1：一个采集像素对应一个 CSS 像素，超出视口时可平移查看。 */
  actualSize() {
    this.setMode('actual');
  }

  /** 拉伸到当前画面区域，允许改变宽高比；触摸坐标仍分别按 X/Y 归一化。 */
  stretch() {
    this.setMode('stretch');
  }

  reset() {
    this.mode = 'fit';
    this.zoom = 1;
    this.panX = Number.NaN;
    this.panY = Number.NaN;
    this.layout();
  }

  zoomBy(factor, anchor = null) {
    const fit = this.fitScale();
    if (!fit) return;
    const old = this.view;
    const oldScale = old?.scale || fit;
    const oldZoom = oldScale / fit;
    const newZoom = clamp(oldZoom * Number(factor || 1), MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(newZoom - oldZoom) < 0.0001) return;
    const rect = this.stage.getBoundingClientRect();
    const cx = anchor && Number.isFinite(anchor.clientX) ? anchor.clientX - rect.left : this.viewW / 2;
    const cy = anchor && Number.isFinite(anchor.clientY) ? anchor.clientY - rect.top : this.viewH / 2;
    const oldScaleX = old?.scaleX || oldScale;
    const oldScaleY = old?.scaleY || oldScale;
    const nx = oldScaleX > 0 ? (cx - old.x) / oldScaleX : 0.5;
    const ny = oldScaleY > 0 ? (cy - old.y) / oldScaleY : 0.5;
    this.mode = 'zoom';
    this.zoom = newZoom;
    const newScale = fit * newZoom;
    this.panX = cx - nx * newScale;
    this.panY = cy - ny * newScale;
    this.layout();
  }

  panBy(dx, dy) {
    if (this.mode === 'fit') return false;
    this.panX += Number(dx) || 0;
    this.panY += Number(dy) || 0;
    this.layout();
    return true;
  }

  pointFromClient(clientX, clientY) {
    if (!this.view || !this.sourceW || !this.sourceH) return null;
    const rect = this.stage.getBoundingClientRect();
    return normalizeClientPoint(clientX, clientY, {
      left: rect.left + this.view.x,
      top: rect.top + this.view.y,
      scaleX: this.view.scaleX,
      scaleY: this.view.scaleY,
      sourceW: this.sourceW,
      sourceH: this.sourceH,
    });
  }

  destroy() {
    this.destroyed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    window.removeEventListener('resize', this.onWindowResize);
    window.visualViewport?.removeEventListener('resize', this.onVisualResize);
    this.media?.removeEventListener('load', this.onMediaLoad);
    this.media?.removeEventListener('loadedmetadata', this.onMediaMetadata);
    this.media?.removeEventListener('resize', this.onMediaResize);
    this.stage?.classList.remove('remote-viewport-stage');
    this.media?.classList.remove('remote-viewport-media');
    if (this.media) {
      this.media.style.transform = '';
      this.media.style.transformOrigin = '';
      this.media.style.width = '';
      this.media.style.height = '';
    }
    this.onChange = null;
  }
}

/** 查看器全屏：桌面使用 Fullscreen API，安卓 App 额外隐藏系统栏；均不影响远控会话。 */
export class RemoteFullscreen {
  constructor(element, options = {}) {
    this.element = element;
    this.onChange = options.onChange || null;
    this.landscape = options.landscape === true;
    this.active = false;
    this.destroyed = false;
    this.usedNativeBars = false;
    this.onDocumentFullscreenChange = () => {
      if (!document.fullscreenElement && this.active && !this.usedNativeBars) {
        this.setActive(false);
      }
    };
    document.addEventListener('fullscreenchange', this.onDocumentFullscreenChange);
  }

  nativeBridge() {
    const bridge = window.WanwanNative;
    return bridge && typeof bridge.setRemoteFullscreen === 'function' ? bridge : null;
  }

  setActive(next) {
    next = !!next;
    if (this.active === next) return;
    this.active = next;
    this.element?.classList.toggle('remote-fullscreen', next);
    try { this.onChange?.(next); } catch {}
  }

  async enter() {
    if (this.destroyed || this.active) return;
    const native = this.nativeBridge();
    this.usedNativeBars = !!native;
    this.setActive(true);
    if (native) {
      try { native.setRemoteFullscreen(true, this.landscape); } catch {}
      return;
    }
    try {
      if (document.fullscreenElement !== this.element && this.element?.requestFullscreen) {
        await this.element.requestFullscreen({ navigationUI: 'hide' });
      }
      if (this.landscape && screen.orientation?.lock) {
        try { await screen.orientation.lock('landscape'); } catch {}
      }
    } catch {
      // WebView 不支持系统全屏时仍保留 CSS 沉浸模式。
    }
  }

  async exit() {
    if (this.destroyed || !this.active) return;
    this.setActive(false);
    if (this.usedNativeBars) {
      try { this.nativeBridge()?.setRemoteFullscreen(false, this.landscape); } catch {}
    }
    this.usedNativeBars = false;
    try {
      if (document.fullscreenElement === this.element && document.exitFullscreen) {
        await document.exitFullscreen();
      }
    } catch {}
  }

  toggle() {
    return this.active ? this.exit() : this.enter();
  }

  /** 安卓返回键先退出全屏；返回 true 表示本次按键已消化。 */
  handleBack() {
    if (!this.active) return false;
    void this.exit();
    return true;
  }

  destroy() {
    if (this.destroyed) return;
    if (this.active) {
      if (this.usedNativeBars) {
        try { this.nativeBridge()?.setRemoteFullscreen(false, this.landscape); } catch {}
      }
      try {
        if (document.fullscreenElement === this.element && document.exitFullscreen) {
          void document.exitFullscreen().catch(() => {});
        }
      } catch {}
    }
    this.setActive(false);
    this.destroyed = true;
    document.removeEventListener('fullscreenchange', this.onDocumentFullscreenChange);
    this.onChange = null;
  }
}
