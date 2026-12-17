import { isElectron, isPhoneApp, nativeBridge } from './platform.js';

/** 只开放明确的任务白名单；触控坐标走独立的 control 通道。 */
export const LINK_ACTIONS = {
  desktop: ['desktop.openUrl', 'desktop.openBrowser', 'desktop.notify', 'desktop.pcControlStart', 'desktop.pcControlStop'],
  phone: ['phone.openUrl', 'phone.notify', 'phone.speak', 'phone.forwardToWanwan', 'phone.mirrorStart', 'phone.mirrorStop', 'phone.openControlSettings'],
};

function parse(raw, fallback) {
  try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}

export const linkSupported = isElectron || !!(isPhoneApp && nativeBridge && nativeBridge.linkStatus);

export async function desktopLink(op = 'status', args = {}) {
  if (!isElectron || !window.wanwanDesktop?.link) return { ok: false, error: 'unsupported' };
  try { return await window.wanwanDesktop.link(op, args); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

export function phoneStatus() {
  if (!nativeBridge?.linkStatus) return { ok: false, supported: false };
  return parse(nativeBridge.linkStatus(), { ok: false });
}

export function phonePair(host, port, code) {
  if (!nativeBridge?.linkPair) return { ok: false, error: 'unsupported' };
  return parse(nativeBridge.linkPair(host, Number(port) || 47820, code), { ok: false, error: 'pair-failed' });
}

export function phoneSetEnabled(on) {
  if (!nativeBridge?.linkSetEnabled) return { ok: false, error: 'unsupported' };
  return parse(nativeBridge.linkSetEnabled(!!on), { ok: false });
}

export function phoneUnpair() {
  if (!nativeBridge?.linkUnpair) return { ok: false, error: 'unsupported' };
  return parse(nativeBridge.linkUnpair(), { ok: false });
}

export function phoneMirrorActive() {
  if (!nativeBridge?.linkMirrorActive) return false;
  const r = parse(nativeBridge.linkMirrorActive(), { ok: false, active: false });
  return !!r.active;
}

export function phoneMirrorStop() {
  try { nativeBridge?.linkMirrorStop?.(); } catch {}
}

/** 手机高频操控电脑：原生桥直接发送，不等任务历史和 25 秒任务超时。 */
export function sendPcControl(requestId, action, args = {}) {
  if (isElectron) return desktopLink('pc-control', { deviceId: args.deviceId || '', action, args });
  try {
    if (!nativeBridge?.linkSendPcControl) return false;
    return !!nativeBridge.linkSendPcControl(requestId, action, JSON.stringify(args || {}));
  } catch { return false; }
}

export function sendDesktopRtcSignal(deviceId, msg) {
  if (!isElectron) return Promise.resolve({ ok: false, error: 'unsupported' });
  return desktopLink('rtc-signal', { deviceId, msg });
}

export function sendPhoneRtcSignal(msg) {
  if (isElectron) return sendDesktopRtcSignal(msg?.deviceId || '', msg);
  try {
    if (!nativeBridge?.linkSendRtcSignal) return false;
    return !!nativeBridge.linkSendRtcSignal(JSON.stringify(msg));
  } catch { return false; }
}

export function phonePcFrameUrl(deviceId, streamUrl) {
  const bridge = window.WanwanNative || nativeBridge;
  if (!bridge?.linkPcFrameUrl || !streamUrl) return '';
  try {
    const u = new URL(streamUrl);
    const grant = u.searchParams.get('grant') || '';
    return bridge.linkPcFrameUrl(String(deviceId || ''), grant);
  } catch { return ''; }
}

export function phoneControlStatus() {
  if (!nativeBridge?.linkControlStatus) return { ok: false, enabled: false, connected: false };
  return parse(nativeBridge.linkControlStatus(), { ok: false, enabled: false, connected: false });
}

export function phoneOpenAccessibilitySettings() {
  try { return !!nativeBridge?.linkOpenAccessibilitySettings?.(); }
  catch { return false; }
}

export async function desktopControl(deviceId, action, args = {}) {
  if (!isElectron) return { ok: false, error: 'unsupported' };
  return desktopLink('control', { deviceId, action, args });
}

const waiters = new Map();
let resultInstalled = false;

function installResultHook() {
  if (resultInstalled) return;
  resultInstalled = true;
  window.__wanwanLinkResult = raw => {
    let r = raw;
    if (typeof raw === 'string') r = parse(raw, null);
    if (!r || !r.requestId) return;
    const waiter = waiters.get(r.requestId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    waiters.delete(r.requestId);
    waiter.resolve({ ok: !!r.ok, message: r.message || '' });
  };
}

export function sendPhoneTask(action, args = {}) {
  if (!nativeBridge?.linkSend) return Promise.resolve({ ok: false, message: '当前版本不支持设备任务' });
  installResultHook();
  const id = 'web_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      waiters.delete(id);
      resolve({ ok: false, message: '电脑超过 25 秒未响应' });
    }, 25000);
    waiters.set(id, { resolve, timer });
    let sent = false;
    try { sent = !!nativeBridge.linkSend(id, action, JSON.stringify(args || {})); }
    catch { sent = false; }
    if (!sent) {
      clearTimeout(timer);
      waiters.delete(id);
      resolve({ ok: false, message: '手机尚未与电脑连接' });
    }
  });
}

export function onDesktopUpdate(cb) {
  if (!isElectron || !window.wanwanDesktop?.onLinkUpdate) return () => {};
  return window.wanwanDesktop.onLinkUpdate(cb);
}

export function onDesktopMirror(cb) {
  if (!isElectron || !window.wanwanDesktop?.onLinkMirror) return () => {};
  return window.wanwanDesktop.onLinkMirror(cb);
}

export function onDesktopPcScreen(cb) {
  if (!isElectron || !window.wanwanDesktop?.onLinkPcScreen) return () => {};
  return window.wanwanDesktop.onLinkPcScreen(cb);
}

export function onPhoneUpdate(cb) {
  window.__wanwanLinkState = raw => {
    let state = raw;
    if (typeof raw === 'string') state = parse(raw, null);
    if (state) cb(state);
  };
  return () => { window.__wanwanLinkState = null; };
}

export function takePendingPrompt() {
  if (!nativeBridge?.linkTakePendingPrompt) return null;
  const p = parse(nativeBridge.linkTakePendingPrompt(), null);
  return p && p.text ? p : null;
}

export function clearPendingPrompt(id) {
  try { nativeBridge?.linkClearPrompt?.(String(id || '')); } catch {}
}

export function pairErrorText(error) {
  switch (error) {
    case 'bad-or-expired-code': return '配对码不正确或已过期，请在电脑上重新生成';
    case 'too-many-attempts': return '尝试次数过多，请十分钟后再试';
    case 'cannot-connect': return '连不上电脑。请检查地址、端口、同一 Wi-Fi/Tailscale 和 Windows 防火墙';
    case 'bad-host': return '电脑地址格式不正确';
    case 'bad-code': return '请输入 6 位配对码';
    default: return error || '配对失败';
  }
}
