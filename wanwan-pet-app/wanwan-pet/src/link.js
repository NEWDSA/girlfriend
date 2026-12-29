import { isElectron, isPhoneApp, nativeBridge } from './platform.js';

/** 只开放明确的任务白名单；触控坐标走独立的 control 通道。 */
export const LINK_ACTIONS = {
  desktop: ['desktop.openUrl', 'desktop.openBrowser', 'desktop.notify', 'desktop.pcControlStart', 'desktop.pcControlStop'],
  phone: ['phone.openUrl', 'phone.notify', 'phone.speak', 'phone.forwardToWanwan', 'phone.mirrorStart', 'phone.mirrorStop', 'phone.openControlSettings'],
};

function parse(raw, fallback) {
  try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}

// ---------- 异步桥：阻塞的发现/连接操作在原生后台线程执行，结果按 requestId 回推，避免卡住 WebView 主线程 ----------
const asyncWaiters = new Map();
let asyncHooksInstalled = false;

function installAsyncHooks() {
  if (asyncHooksInstalled) return;
  asyncHooksInstalled = true;
  const settle = raw => {
    let r = raw;
    if (typeof raw === 'string') r = parse(raw, null);
    if (!r || !r.requestId) return;
    const waiter = asyncWaiters.get(r.requestId);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    asyncWaiters.delete(r.requestId);
    waiter.resolve(r.result || { ok: false, error: 'bad-result' });
  };
  window.__wanwanDiscoverResult = settle;
  window.__wanwanDiscoverWideResult = settle;
  window.__wanwanScanResult = settle;
  window.__wanwanTrustChallengeResult = settle;
  window.__wanwanTrustedConnectResult = settle;
}

/**
 * 调用原生异步桥：立刻返回 Promise，不阻塞 JS 线程。
 * 旧 APK 没有异步方法时回退到传入的同步 fallback，保证功能不丢。
 */
function callLinkAsync(method, args, timeoutMs, fallback) {
  if (!nativeBridge || typeof nativeBridge[method] !== 'function') {
    return Promise.resolve(fallback ? fallback() : { ok: false, error: 'unsupported' });
  }
  installAsyncHooks();
  const id = 'la_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      asyncWaiters.delete(id);
      resolve({ ok: false, error: 'link-timeout' });
    }, timeoutMs);
    asyncWaiters.set(id, { resolve, timer });
    let sent = false;
    try { nativeBridge[method](id, ...args); sent = true; } catch { sent = false; }
    if (!sent) {
      clearTimeout(timer);
      asyncWaiters.delete(id);
      resolve(fallback ? fallback() : { ok: false, error: 'unsupported' });
    }
  });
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

/** 免码连接第一步：向电脑取一次性挑战值。 */
export function phoneTrustChallenge(host, port, deviceId) {
  if (!nativeBridge?.linkTrustChallenge) return { ok: false, error: 'unsupported' };
  return parse(nativeBridge.linkTrustChallenge(host, Number(port) || 47820, String(deviceId || '')), { ok: false, error: 'challenge-failed' });
}

/** 异步版取挑战值：不阻塞主线程，旧桥回退同步。 */
export function phoneTrustChallengeAsync(host, port, deviceId) {
  const args = [host, Number(port) || 47820, String(deviceId || '')];
  return callLinkAsync('linkTrustChallengeAsync', args, 22000, () => phoneTrustChallenge(host, port, deviceId));
}

/** 免码连接第二步：原生层用设备私钥签挑战，换回 24 小时短时 token。 */
export function phoneTrustedConnect(host, port, deviceId, nonce) {
  if (!nativeBridge?.linkTrustedConnect) return { ok: false, error: 'unsupported' };
  return parse(nativeBridge.linkTrustedConnect(host, Number(port) || 47820, String(deviceId || ''), String(nonce || '')), { ok: false, error: 'connect-failed' });
}

/** 异步版签名换 token：不阻塞主线程，旧桥回退同步。 */
export function phoneTrustedConnectAsync(host, port, deviceId, nonce) {
  const args = [host, Number(port) || 47820, String(deviceId || ''), String(nonce || '')];
  return callLinkAsync('linkTrustedConnectAsync', args, 25000, () => phoneTrustedConnect(host, port, deviceId, nonce));
}

/** 局域网发现：找出同一网络的电脑。回应里不含 token。 */
export function phoneDiscover() {
  if (!nativeBridge?.linkDiscover) return { ok: false, error: 'unsupported', devices: [] };
  return parse(nativeBridge.linkDiscover(), { ok: false, error: 'discover-failed', devices: [] });
}

/** 异步版局域网发现：不阻塞主线程，旧桥回退同步。 */
export function phoneDiscoverAsync() {
  return callLinkAsync('linkDiscoverAsync', [], 30000, () => phoneDiscover());
}

/**
 * 广域发现：手机开热点时广播不可用，改用「等电脑端 announce + /24 网段扫描兜底」。
 * 旧 APK 没有该桥时回退到普通广播发现，功能不丢。
 */
export function phoneDiscoverWideAsync() {
  return callLinkAsync('linkDiscoverWideAsync', [], 30000, () => phoneDiscover());
}

/** 只扫 /24 网段兜底：结果里每项都带 host/port，devices 为空（未做身份确认）。 */
export function phoneScanAsync() {
  return callLinkAsync('linkScanAsync', [], 30000, () => ({ ok: false, error: 'unsupported', devices: [] }));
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
    case 'trusted-disabled': return '电脑已关闭“可信设备免配对码”，请用 6 位配对码连接';
    case 'not-trusted': return '这台电脑还没有登记本机为可信设备，请先用配对码连接一次';
    case 'unknown-device': return '电脑端找不到这台设备的配对记录，请先重新配对一次';
    case 'bad-or-expired-nonce': return '免码连接超时了，请再试一次';
    case 'bad-signature': return '免码连接校验没通过，请重新配对一次';
    case 'no-trust-key': return '本机缺少设备密钥，请重新安装或重新配对';
    case 'need-device-id': return '缺少设备标识，请重新配对一次';
    case 'need-nonce': return '缺少挑战值，请重新连接';
    case 'discover-failed': return '没找到电脑。可以确认两台设备连在同一个 Wi-Fi，或直接填写电脑 IP 地址';
    case 'link-timeout': return '操作超时了。请确认电脑在线且在同一网络，再试一次';
    case 'bad-result': return '电脑返回的数据异常，请重试或重新配对';
    case 'async-failed': return '操作失败，请重试';
    case 'unsupported': return '当前版本不支持免码连接，请更新大肥鱼 App';
    default: return error || '配对失败';
  }
}
