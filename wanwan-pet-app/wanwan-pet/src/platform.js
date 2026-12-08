export const isElectron = !!window.wanwanDesktop;
export const cap = window.Capacitor || null;
export const isCapApp = !!(cap && cap.isNativePlatform && cap.isNativePlatform());
export const nativeBridge = window.WanwanNative || null;
export const isMobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
// Capacitor 的 bridge 是运行时注入的，bundle 顶层执行时 window.Capacitor 可能还没就位。
// 用 index.html 内联脚本提前写好的 __WW_PHONE 兜底，保证 APK 里一定识别为 phone。
export const isPhoneApp = isCapApp || !!window.__WW_PHONE;
// 悬浮层是原生自己创建的 WebView，没有 Capacitor bridge，但有 WanwanNative 桥。
// 主界面靠 isCapApp，浮窗靠 isOverlayWeb，两边都要能操作窗口。
export const isOverlayWeb = new URLSearchParams(location.search).get('mode') === 'pet' && !!window.WanwanNative;
// desktop = Windows 桌面版；phone = 安卓 App；web = 普通浏览器（无底层权限）
export const deviceKind = isElectron ? 'desktop' : (isPhoneApp ? 'phone' : 'web');

export function notify(title, body, tag = 'wanwan') {
  if (nativeBridge && nativeBridge.notify) { nativeBridge.notify(title, body); return; }
  if (isElectron) { window.wanwanDesktop.notify(title, body); return; }
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, icon: 'assets/icon-192.png', tag });
    }
  } catch {}
}

export function wakePet() {
  if (isElectron) window.wanwanDesktop.wake();
}

export function setOverlayFocus(on) {
  if (nativeBridge && nativeBridge.setFocusable) nativeBridge.setFocusable(!!on);
}

export function enterDesktopPet() {
  if (isElectron) { window.wanwanDesktop.setDesktopMode(true); return true; }
  return false;
}

export function setDesktopMode(on) {
  if (isElectron) window.wanwanDesktop.setDesktopMode(!!on);
}

// 桌面模式常驻：叫出主窗口只是把桌宠藏起来，不会退出桌面模式
export function showMainWindow() {
  if (isElectron) window.wanwanDesktop.showMain();
}

export function getDesktopMode() {
  if (!isElectron || !window.wanwanDesktop.getDesktopMode) return Promise.resolve(false);
  return window.wanwanDesktop.getDesktopMode().catch(() => false);
}

export function onPetState(cb) {
  if (isElectron && window.wanwanDesktop.onPetState) window.wanwanDesktop.onPetState(cb);
}

export async function androidOverlay(on) {
  // 浮窗页里 Capacitor.Plugins 是空的，但 WanwanNative 一定在；关停止直接走原生桥
  const nb = window.WanwanNative;
  if (!on && nb && nb.stopOverlay) {
    try { nb.stopOverlay(); return { ok: true }; }
    catch (e) { return { ok: false, reason: String(e) }; }
  }
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (!plugin) return { ok: false, reason: 'no-plugin' };
  if (on) {
    const perm = await plugin.hasPermission();
    if (!perm.granted) {
      await plugin.requestPermission();
      const again = await plugin.hasPermission();
      if (!again.granted) return { ok: false, reason: 'denied' };
    }
    await plugin.start();
    return { ok: true };
  }
  await plugin.stop();
  return { ok: true };
}

export async function androidOverlayState() {
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (!plugin) return { available: false, running: false };
  const s = await plugin.state();
  return { available: true, running: !!s.running, granted: !!s.granted };
}

export async function androidServiceStart() {
  // 只负责启动原生服务；是否需要恢复浮窗由调用方（main.js）根据 store 决定
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (plugin) { try { await plugin.start(); } catch {} }
}