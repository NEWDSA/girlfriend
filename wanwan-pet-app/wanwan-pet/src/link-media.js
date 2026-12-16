import { isElectron, nativeBridge } from './platform.js';
import { pickFiles } from './attach.js';

const listeners = new Set();
const waiters = new Map();
let installed = false;
let requestSeq = 0;

function parse(raw, fallback = null) {
  try { return typeof raw === 'string' ? JSON.parse(raw) : (raw || fallback); }
  catch { return fallback; }
}

function emit(event) {
  for (const cb of listeners) { try { cb(event); } catch {} }
}

function install() {
  if (installed) return;
  installed = true;
  window.__wanwanLinkEvent = raw => {
    const msg = parse(raw);
    if (!msg) return;
    if ((msg.type === 'media-result') && msg.requestId) {
      const w = waiters.get(msg.requestId);
      if (w) { clearTimeout(w.timer); waiters.delete(msg.requestId); w.resolve(msg); }
    }
    if (msg.type === 'pc-control-result' && msg.requestId) {
      window.__wanwanPcControlResult?.(msg);
    }
    emit(msg);
  };
  window.__wanwanLinkDownloadProgress = raw => emit({ type: 'download-progress', ...parse(raw, {}) });
  window.__wanwanLinkDownloadDone = raw => emit({ type: 'download-done', ...parse(raw, {}) });
  if (isElectron && window.wanwanDesktop) {
    window.wanwanDesktop.onLinkFileOffer?.(offer => emit({ type: 'file-offer', ...offer }));
    window.wanwanDesktop.onLinkFileUploaded?.(file => emit({ type: 'file-uploaded', ...file }));
    window.wanwanDesktop.onLinkRelay?.(event => emit({ type: 'relay', ...event }));
    window.wanwanDesktop.onRtcSignal?.(event => emit({ type: 'rtc-signal', ...event }));
    window.wanwanDesktop.onRtcClose?.(event => emit({ type: 'rtc-close', ...event }));
    window.wanwanDesktop.onRtcHostState?.(event => emit({ type: 'rtc-host-state', ...event }));
  }
}

export function onLinkMedia(cb) {
  install();
  listeners.add(cb);
  // WebView 尚未启动时收到的邀约由原生暂存；第一个订阅者出现后回放一次。
  if (nativeBridge?.linkTakePendingOffers) {
    const pending = parse(nativeBridge.linkTakePendingOffers(), []);
    if (Array.isArray(pending)) for (const msg of pending) emit(msg);
  }
  return () => listeners.delete(cb);
}

export function rawSend(msg) {
  if (isElectron) return window.wanwanDesktop?.link?.('send-relay', { deviceId: msg.deviceId, kind: msg.kind, payload: msg.payload }) || Promise.resolve(false);
  try { return !!nativeBridge?.linkRaw?.(JSON.stringify(msg)); }
  catch { return false; }
}

export function relay(deviceId, kind, payload) {
  if (isElectron) {
    return window.wanwanDesktop?.link?.('send-relay', { deviceId, kind, payload }) || Promise.resolve(false);
  }
  return rawSend({ type: 'relay', kind, payload });
}

export async function mediaStatus(action = 'status', position = 0) {
  install();
  if (isElectron) {
    return window.wanwanDesktop?.link?.('media-command', { action, args: { position } });
  }
  if (!nativeBridge?.linkMedia) return { ok: false, error: 'unsupported' };
  // 原生方法可能耗时 220ms，桥本身同步返回；调用方不得在输入事件里高频调用。
  return parse(nativeBridge.linkMedia(action, Math.round(position)), { ok: false });
}

export function nextRequestId(prefix = 'lm') {
  requestSeq++;
  return `${prefix}_${Date.now().toString(36)}_${requestSeq}`;
}

export function sendFileOffer(deviceId, file) {
  const offerId = nextRequestId('offer');
  const msg = {
    type: 'file-offer', offerId,
    file: { name: file.name, size: file.size, mime: file.type || '' },
  };
  if (isElectron) {
    return window.wanwanDesktop.link('offer-file', { deviceId, file: { ...file, offerId } });
  }
  return rawSend(msg) ? { ok: true, offerId } : { ok: false, error: 'offline' };
}

export function respondFileOffer(offerId, accepted, upload = false) {
  const msg = { type: accepted ? 'file-accept' : 'file-reject', offerId, upload };
  if (isElectron) return window.wanwanDesktop.link('accept-file', { offerId, accepted });
  return rawSend(msg);
}

export function startDownload(requestId, file) {
  if (isElectron) return Promise.resolve({ ok: false, error: 'desktop-download-not-needed' });
  nativeBridge.linkDownload(requestId, file.url, file.name, Number(file.size) || 0);
  return Promise.resolve({ ok: true });
}

export function openAndroidFile(path, name) {
  if (!nativeBridge?.linkOpenFile) return { ok: false };
  return parse(nativeBridge.linkOpenFile(path, name), { ok: false });
}

export function exportAndroidDownloads(path, name) {
  if (!nativeBridge?.linkExportDownloads) return { ok: false };
  return parse(nativeBridge.linkExportDownloads(path, name), { ok: false });
}

export async function pickLocalFiles(accept = '*/*') {
  if (isElectron) {
    const r = await window.wanwanDesktop.linkMedia('pick-files');
    return r.ok ? r.files : [];
  }
  const files = await pickFiles(accept, true);
  return files.map(file => ({ file, name: file.name, size: file.size, path: '' }));
}

export async function uploadToGrant(file, uploadUrl, onProgress) {
  // 手机端优先走原生流式上传，避免 WebView 把大文件读成 ArrayBuffer。
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total); };
    xhr.onload = () => {
      let result = {};
      try { result = JSON.parse(xhr.responseText || '{}'); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && result.ok) resolve(result);
      else reject(new Error(result.error || `HTTP ${xhr.status}`));
    };
    xhr.onerror = () => reject(new Error('上传中断'));
    xhr.ontimeout = () => reject(new Error('上传超时'));
    xhr.timeout = 30 * 60 * 1000;
    xhr.send(file);
  });
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}

export function kindOf(name = '', mime = '') {
  const n = String(name || '').toLowerCase().split('?')[0].trim();
  const m = String(mime || '').toLowerCase();
  if (/\.(mp4|webm|mov|mkv|m4v)$/.test(n) || m.startsWith('video/')) return 'video';
  if (/\.(mp3|m4a|aac|wav|ogg|flac)$/.test(n) || m.startsWith('audio/')) return 'audio';
  if (/\.(jpe?g|png|webp|gif|bmp)$/.test(n) || m.startsWith('image/')) return 'image';
  if (/\.pdf$/.test(n) || m.includes('application/pdf')) return 'pdf';
  if (/\.(pptx?|ppsx?)$/.test(n) || m.includes('presentation')) return 'ppt';
  return 'file';
}
