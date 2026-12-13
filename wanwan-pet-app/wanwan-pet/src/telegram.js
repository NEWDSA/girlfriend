// Telegram Bot 原生桥：Token 只交给安卓/Electron 主进程，不存进 localStorage。
import { isElectron, isOverlayWeb, nativeBridge } from './platform.js';

/* global Window */
/** @typedef {{ telegram?: (op: string, args?: any) => Promise<any>, onTelegramUpdate?: (cb: (s: any) => void) => (() => void) }} DesktopTelegramBridge */
/** @typedef {Window & { wanwanDesktop?: DesktopTelegramBridge, __wanwanTelegramUpdate?: (raw: any) => void }} TelegramWindow */
const tgWindow = /** @type {TelegramWindow} */ (window);

function parseAndroid(raw) {
  if (!raw) return { ok: false, error: 'empty-response' };
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw); } catch { return { ok: false, error: String(raw) }; }
}

export function telegramSupported() {
  if (isOverlayWeb) return false;
  return !!(isElectron
    ? tgWindow.wanwanDesktop && tgWindow.wanwanDesktop.telegram
    : nativeBridge && nativeBridge.telegramOp);
}

export async function telegramOp(op, args = {}) {
  if (isOverlayWeb) return { ok: false, error: 'overlay-not-supported' };
  if (isElectron) {
    if (!tgWindow.wanwanDesktop || !tgWindow.wanwanDesktop.telegram) {
      return { ok: false, error: 'desktop-bridge-missing' };
    }
    return await tgWindow.wanwanDesktop.telegram(op, args || {});
  }
  if (!nativeBridge || !nativeBridge.telegramOp) {
    return { ok: false, error: 'native-bridge-missing' };
  }
  // @JavascriptInterface 是同步调用；包一层 Promise，让设置页统一 await。
  return parseAndroid(nativeBridge.telegramOp(op, JSON.stringify(args || {})));
}

export function onTelegramUpdate(cb) {
  if (isElectron && tgWindow.wanwanDesktop && tgWindow.wanwanDesktop.onTelegramUpdate) {
    return tgWindow.wanwanDesktop.onTelegramUpdate(cb);
  }
  // 安卓由 MainActivity.pushToJs 调用这个全局函数；只安装一次转发器。
  if (nativeBridge && !isElectron) {
    const previous = tgWindow.__wanwanTelegramUpdate;
    tgWindow.__wanwanTelegramUpdate = raw => {
      try {
        const s = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (s) cb(s);
      } catch {}
      if (typeof previous === 'function') {
        try { previous(raw); } catch {}
      }
    };
    return () => {
      if (tgWindow.__wanwanTelegramUpdate) delete tgWindow.__wanwanTelegramUpdate;
    };
  }
  return () => {};
}

export function redactTelegramError(value) {
  return String(value == null ? '' : value)
    .replace(/\d{5,}:[A-Za-z0-9_-]{20,}/g, '***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/sk-[A-Za-z0-9_-]{8,}/g, '***')
    .slice(0, 240);
}

export function telegramStatusText(s) {
  if (!s || s.ok === false) return s && s.error ? '连接状态：' + redactTelegramError(s.error) : '暂时读不到连接状态';
  if (!s.configured) return '还没保存 Bot Token';
  if (s.status === 'testing') return '正在连接 Telegram…';
  if (s.status === 'conflict') return '另一个设备正在轮询同一个 Bot；请只保留一端开启';
  if (s.status === 'error') return '连接异常：' + (redactTelegramError(s.lastError) || '等待自动重试');
  if (!s.enabled) return s.paired ? '已绑定，本机轮询已停用' : 'Token 已保存；开启本机轮询后才能接收配对消息';
  if (!s.paired) return s.pairCode ? '等待私聊配对：向 Bot 发送 /start ' + s.pairCode : '已保存 Token，生成配对码后私聊 Bot 完成绑定';
  if (s.enabled && s.running) return '运行中 · 已绑定 ' + (s.botUsername ? '@' + s.botUsername : 'Telegram');
  if (s.enabled) return '已开启，正在等待服务启动或网络恢复';
  return '已绑定，本机轮询已停用';
}

// 只用于设置页展示；绝不把 Token 放进返回状态或日志。
export function telegramTokenHint() {
  return 'Token 仅保存在本机，不会显示在状态或通知里。同一个 Bot 同一时间只让一台设备开启同步。';
}
