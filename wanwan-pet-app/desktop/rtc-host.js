'use strict';

const path = require('path');
const { BrowserWindow, desktopCapturer, session } = require('electron');

/**
 * 隐藏的电脑屏幕发布端。信令由主进程校验后送入，窗口不加载任何远程网页。
 * 每个设备最多一个宿主；新会话替换旧会话。
 */
class RtcPcHost {
  constructor({ onSignal = () => {}, onState = () => {} } = {}) {
    this.onSignal = onSignal;
    this.onState = onState;
    this.windows = new Map();
    this.queues = new Map();
  }

  ensure(deviceId, sessionId, options = {}) {
    const current = this.windows.get(deviceId);
    if (current && current.sessionId === sessionId) return current;
    if (current) this.stop(deviceId, 'replaced');
    // 先注册，避免 loadFile 完成前到达的 ICE/Offer 创建第二个窗口。
    const placeholder = { sessionId, ready: false, closed: false };
    this.windows.set(deviceId, placeholder);
    this.queues.set(deviceId, []);
    const partition = 'wanwan-rtc-host';
    const ses = session.fromPartition(partition);
    if (!ses.__wwDisplayHandler) {
      ses.__wwDisplayHandler = true;
      ses.setDisplayMediaRequestHandler(async (_request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 16, height: 16 } });
          if (!sources.length) throw new Error('no-screen-source');
          callback({ video: sources[0], audio: false });
        } catch {
          callback({});
        }
      }, { useSystemPicker: false });
    }
    if (process.env.WW_RTC_DEBUG) console.log('[rtc-host] creating window', deviceId, sessionId);
    const win = new BrowserWindow({
      show: false,
      width: 640,
      height: 360,
      frame: false,
      skipTaskbar: true,
      webPreferences: {
        partition,
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
      },
    });
    const entry = {
      ...placeholder,
      win,
      options: { fps: 30, maxWidth: 1920, ...options },
    };
    this.windows.set(deviceId, entry);
    this.queues.set(deviceId, []);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', event => event.preventDefault());
    if (process.env.WW_RTC_DEBUG) {
      win.webContents.on('did-finish-load', () => console.log('[rtc-host] loaded', deviceId));
      win.webContents.on('did-fail-load', (_e, code, desc) => console.log('[rtc-host] load failed', code, desc));
      win.webContents.on('console-message', (_e, level, message) => console.log('[rtc-host] console', level, message.slice(0, 500)));
      win.webContents.on('render-process-gone', (_e, details) => console.log('[rtc-host] renderer gone', details));
    }
    const ipcOn = (channel, handler) => {
      const listener = (event, payload) => {
        if (event.sender !== win.webContents || entry.closed) return;
        handler(payload || {});
      };
      const { ipcMain } = require('electron');
      ipcMain.on(channel, listener);
      entry.removeListeners = entry.removeListeners || [];
      entry.removeListeners.push(() => ipcMain.removeListener(channel, listener));
    };
    ipcOn('ww-rtc-host-ready', payload => {
      if (payload.sessionId !== entry.sessionId) return;
      if (process.env.WW_RTC_DEBUG) console.log('[rtc-host] ready', deviceId, payload.sessionId);
      entry.ready = true;
      this.onState(deviceId, { type: 'ready', ...payload });
      const queued = this.queues.get(deviceId) || [];
      this.queues.set(deviceId, []);
      for (const envelope of queued) this.sendToWindow(entry, 'ww-rtc-host-offer', envelope);
    });
    ipcOn('ww-rtc-host-signal', payload => {
      if (payload.sessionId !== entry.sessionId) return;
      this.onSignal(deviceId, {
        type: 'rtc-signal', sessionId, direction: 'pc-screen',
        signal: payload.signal,
      });
    });
    ipcOn('ww-rtc-host-stats', payload => {
      if (payload.sessionId === entry.sessionId) this.onState(deviceId, { type: 'stats', ...payload });
    });
    ipcOn('ww-rtc-host-state', payload => {
      if (payload.sessionId === entry.sessionId) this.onState(deviceId, { type: 'connection', ...payload });
    });
    ipcOn('ww-rtc-host-error', payload => {
      if (payload.sessionId === entry.sessionId) this.onState(deviceId, { type: 'error', ...payload });
    });
    ipcOn('ww-rtc-host-closed', payload => {
      if (payload.sessionId !== entry.sessionId) return;
      this.onState(deviceId, { type: 'closed', ...payload });
      this.cleanup(deviceId);
    });
    win.on('closed', () => {
      if (this.windows.get(deviceId) === entry) this.windows.delete(deviceId);
      this.queues.delete(deviceId);
    });
    win.loadFile(path.join(__dirname, 'rtc-host.html')).then(() => {
      if (!entry.closed && !win.isDestroyed()) {
        if (process.env.WW_RTC_DEBUG) console.log('[rtc-host] send start', deviceId, sessionId);
        win.webContents.send('ww-rtc-host-start', { sessionId: entry.sessionId, ...entry.options });
      }
    }).catch(err => {
      if (process.env.WW_RTC_DEBUG) console.log('[rtc-host] loadFile rejected', err && err.message);
      this.cleanup(deviceId);
    });
    return entry;
  }

  handleSignal(deviceId, envelope) {
    if (process.env.WW_RTC_DEBUG) console.log('[rtc-host] signal', deviceId, envelope.sessionId, envelope.signal?.type, this.windows.has(deviceId));
    const direction = envelope.direction;
    const signal = envelope.signal || {};
    if (direction !== 'pc-screen') return;
    let entry = this.windows.get(deviceId);
    if (!entry && signal.type === 'offer') {
      entry = this.ensure(deviceId, envelope.sessionId, envelope.options || {});
    }
    if (!entry || entry.sessionId !== envelope.sessionId) return;
    if (entry.ready) this.sendToWindow(entry, 'ww-rtc-host-offer', envelope);
    else {
      const queue = this.queues.get(deviceId) || [];
      if (queue.length < 100) queue.push(envelope);
      this.queues.set(deviceId, queue);
    }
  }

  sendToWindow(entry, channel, payload) {
    if (entry.closed || entry.win.isDestroyed()) return;
    try { entry.win.webContents.send(channel, payload); } catch {}
  }

  stop(deviceId, reason = 'stopped') {
    const entry = this.windows.get(deviceId);
    if (!entry) return false;
    this.sendToWindow(entry, 'ww-rtc-host-stop', { reason });
    this.onState(deviceId, { type: 'closed', sessionId: entry.sessionId, reason });
    this.cleanup(deviceId);
    return true;
  }

  cleanup(deviceId) {
    const entry = this.windows.get(deviceId);
    if (!entry) return;
    entry.closed = true;
    for (const remove of entry.removeListeners || []) { try { remove(); } catch {} }
    entry.removeListeners = [];
    this.windows.delete(deviceId);
    this.queues.delete(deviceId);
    if (!entry.win.isDestroyed()) {
      try { entry.win.destroy(); } catch {}
    }
  }

  closeAll() {
    for (const id of [...this.windows.keys()]) this.stop(id, 'shutdown');
  }
}

module.exports = { RtcPcHost };
