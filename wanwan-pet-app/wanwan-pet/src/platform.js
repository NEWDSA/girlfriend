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

/** 在应用内打开 http(s) 网页；旧版原生桥/普通浏览器再退到外部打开。 */
export function openWebPage(url, title = '') {
  let href = '';
  try {
    const u = new URL(String(url || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    href = u.href;
  } catch { return false; }
  if (nativeBridge && nativeBridge.openWebPage) {
    try {
      const r = JSON.parse(nativeBridge.openWebPage(href, String(title || '')) || '{}');
      if (r.ok) return true;
    } catch {}
  }
  if (isElectron && window.wanwanDesktop && window.wanwanDesktop.openWebPage) {
    try {
      Promise.resolve(window.wanwanDesktop.openWebPage(href, String(title || ''))).catch(() => {});
      return true;
    } catch {}
  }
  if (nativeBridge && nativeBridge.openUrl && (isCapApp || isOverlayWeb)) {
    try { nativeBridge.openUrl(href); return true; } catch {}
  }
  try { window.open(href, '_blank', 'noopener,noreferrer'); } catch {}
  return true;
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

// 关闭悬浮层：仅收起桌宠，不打开主窗口，留在托盘/后台继续运行
export function closePetWindow() {
  if (isElectron && window.wanwanDesktop.closePet) window.wanwanDesktop.closePet();
}

export function getDesktopMode() {
  if (!isElectron || !window.wanwanDesktop.getDesktopMode) return Promise.resolve(false);
  return window.wanwanDesktop.getDesktopMode().catch(() => false);
}

export function onPetState(cb) {
  if (isElectron && window.wanwanDesktop.onPetState) window.wanwanDesktop.onPetState(cb);
}

// ---------- 后台运行模式（桌面端 Electron 主进程 / 安卓原生前台服务） ----------
export function backgroundModeSupported() {
  if (isElectron) {
    return !!(window.wanwanDesktop && window.wanwanDesktop.getBackgroundMode && window.wanwanDesktop.setBackgroundMode);
  }
  return !!(isCapApp && nativeBridge && nativeBridge.getBackgroundMode && nativeBridge.setBackgroundMode);
}

export function getBackgroundMode() {
  if (isElectron && window.wanwanDesktop && window.wanwanDesktop.getBackgroundMode) {
    try {
      return Promise.resolve(window.wanwanDesktop.getBackgroundMode()).then(v => !!v).catch(() => false);
    } catch { return Promise.resolve(false); }
  }
  if (nativeBridge && nativeBridge.getBackgroundMode) {
    try { return Promise.resolve(!!nativeBridge.getBackgroundMode()); } catch { return Promise.resolve(false); }
  }
  return Promise.resolve(false);
}

export function setBackgroundMode(on) {
  if (isElectron && window.wanwanDesktop && window.wanwanDesktop.setBackgroundMode) {
    try {
      return Promise.resolve(window.wanwanDesktop.setBackgroundMode(!!on))
        .catch(e => ({ ok: false, error: String(e) }));
    } catch (e) { return Promise.resolve({ ok: false, error: String(e) }); }
  }
  if (nativeBridge && nativeBridge.setBackgroundMode) {
    try {
      const raw = nativeBridge.setBackgroundMode(!!on);
      if (raw === true || raw === false) return Promise.resolve({ ok: true, background: raw });
      let o = null;
      try { o = JSON.parse(String(raw || '')); } catch {}
      if (o && typeof o === 'object') {
        if (o.ok === false) return Promise.resolve(o);
        return Promise.resolve({ ...o, ok: true, background: o.enabled != null ? !!o.enabled : !!on });
      }
      return Promise.resolve({ ok: true, background: !!on });
    } catch (e) { return Promise.resolve({ ok: false, error: String(e) }); }
  }
  return Promise.resolve({ ok: false, error: 'unsupported' });
}

export function backgroundModeStatus() {
  if (nativeBridge && nativeBridge.backgroundModeStatus) {
    try {
      const o = JSON.parse(String(nativeBridge.backgroundModeStatus() || '{}'));
      return (o && typeof o === 'object') ? o : {};
    } catch { return {}; }
  }
  return {};
}

export function openBatteryOptimizationSettings() {
  if (nativeBridge && nativeBridge.openBatteryOptimizationSettings) {
    try { return !!nativeBridge.openBatteryOptimizationSettings(); } catch {}
  }
  if (nativeBridge && nativeBridge.openSettings) {
    try { nativeBridge.openSettings('battery-optimization'); return true; } catch {}
  }
  return false;
}

export function desktopLoginItem(op) {
  if (!isElectron || !window.wanwanDesktop.loginItem) {
    return Promise.resolve({ ok: false, supported: false, error: 'unsupported' });
  }
  return window.wanwanDesktop.loginItem(op);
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
    await plugin.start({ enabled: true });
    return { ok: true };
  }
  await plugin.stop();
  return { ok: true };
}

export async function androidOverlayState() {
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (!plugin) return { available: false, running: false, enabled: false, visible: false, migrated: true };
  const s = await plugin.state();
  return {
    available: true,
    // running 仅表示后台 Service；按钮和恢复逻辑必须看 enabled / visible。
    running: !!s.running,
    enabled: s.enabled == null ? !!s.running : !!s.enabled,
    visible: !!s.visible,
    migrated: s.migrated !== false,
    granted: !!s.granted,
  };
}

// 旧版本把开关存在主 WebView 的 localStorage，升级后一次性交给原生保存。
export async function migrateAndroidOverlayState(enabled) {
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (!plugin || !plugin.migrateState) return;
  try { await plugin.migrateState({ enabled: !!enabled }); } catch {}
}

export async function androidServiceStart() {
  // 只负责启动原生服务；是否需要恢复浮窗由调用方（main.js）根据 store 决定
  const plugin = cap && cap.Plugins && cap.Plugins.WanwanOverlay;
  if (plugin) { try { await plugin.start(); } catch {} }
}