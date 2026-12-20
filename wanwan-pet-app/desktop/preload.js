const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wanwanDesktop', {
  notify: (title, body) => ipcRenderer.send('ww-notify', title, body),
  wake: () => ipcRenderer.send('ww-wake'),
  setPetMode: on => ipcRenderer.send('ww-pet-mode', !!on),
  setDesktopMode: on => ipcRenderer.send('ww-set-desktop-mode', !!on),
  closePet: () => ipcRenderer.send('ww-close-pet'),
  showMain: () => ipcRenderer.send('ww-show-main'),
  openWebPage: (url, title) => ipcRenderer.invoke('ww-open-webpage', url, title),
  browserInit: () => ipcRenderer.invoke('ww-browser-init'),
  browserNav: op => ipcRenderer.send('ww-browser-nav', op),
  onBrowserState: cb => ipcRenderer.on('ww-browser-state', (e, s) => cb(s)),
  getDesktopMode: () => ipcRenderer.invoke('ww-get-desktop-mode'),
  getBackgroundMode: () => ipcRenderer.invoke('ww-get-background-mode'),
  setBackgroundMode: on => ipcRenderer.invoke('ww-set-background-mode', !!on),
  loginItem: op => ipcRenderer.invoke('ww-login-item', op),
  onPetState: cb => ipcRenderer.on('ww-pet-state', (e, s) => cb(s)),
  win: op => ipcRenderer.send('ww-win', op),
  setPetOpacity: v => ipcRenderer.send('ww-pet-opacity', v),
  setPetLocked: on => ipcRenderer.send('ww-pet-locked', !!on),
  onReminder: cb => ipcRenderer.on('ww-reminder', (e, r) => cb(r)),
  setReminders: p => ipcRenderer.send('ww-set-reminders', p),
  sys: (op, args) => ipcRenderer.invoke('ww-sys', op, args),
  cmsBridge: {
    start: (port) => ipcRenderer.invoke('ww-sys', 'cms-bridge-start', { port }),
    stop: () => ipcRenderer.invoke('ww-sys', 'cms-bridge-stop', {}),
    status: () => ipcRenderer.invoke('ww-sys', 'cms-bridge-status', {}),
  },
  telegram: (op, args) => ipcRenderer.invoke('ww-telegram', op, args || {}),
  link: (op, args) => ipcRenderer.invoke('ww-link', op, args || {}),
  linkMedia: (op, args) => ipcRenderer.invoke('ww-link-media', op, args || {}),
  onLinkFileOffer: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-file-offer', fn);
    return () => ipcRenderer.removeListener('ww-link-file-offer', fn);
  },
  onLinkRelay: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-relay', fn);
    return () => ipcRenderer.removeListener('ww-link-relay', fn);
  },
  onLinkFileUploaded: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-file-uploaded', fn);
    return () => ipcRenderer.removeListener('ww-link-file-uploaded', fn);
  },
  onLinkUpdate: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-update', fn);
    return () => ipcRenderer.removeListener('ww-link-update', fn);
  },
  onLinkMirror: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-mirror', fn);
    return () => ipcRenderer.removeListener('ww-link-mirror', fn);
  },
  onLinkPcScreen: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-link-pc-screen', fn);
    return () => ipcRenderer.removeListener('ww-link-pc-screen', fn);
  },
  onRtcSignal: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-rtc-signal', fn);
    return () => ipcRenderer.removeListener('ww-rtc-signal', fn);
  },
  onRtcClose: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-rtc-close', fn);
    return () => ipcRenderer.removeListener('ww-rtc-close', fn);
  },
  onRtcHostState: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-rtc-host-state', fn);
    return () => ipcRenderer.removeListener('ww-rtc-host-state', fn);
  },
  onTelegramUpdate: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-telegram-update', fn);
    return () => ipcRenderer.removeListener('ww-telegram-update', fn);
  },
  onMediaUpdate: cb => ipcRenderer.on('ww-media', (e, s) => cb(s)),
  bgVoice: (op, args) => ipcRenderer.invoke('ww-bg-voice', op, args || {}),
  onBgVoiceText: cb => ipcRenderer.on('ww-bg-voice-text', (e, s) => cb(s)),
  onBgVoiceState: cb => ipcRenderer.on('ww-bg-voice-state', (e, s) => cb(s)),
  setMediaWatch: on => ipcRenderer.invoke('ww-sys', 'media-watch', { on: !!on }),
  mediaNow: () => ipcRenderer.invoke('ww-sys', 'media-now', {}),
  mediaControl: (action, position) => ipcRenderer.invoke('ww-sys', 'media-control', { action: String(action || 'status'), position: Number(position) || 0 }),
  code: (op, args) => ipcRenderer.invoke('ww-code', op, args || {}),
  onCodeUpdate: cb => {
    const fn = (e, s) => cb(s);
    ipcRenderer.on('ww-code-update', fn);
    return () => ipcRenderer.removeListener('ww-code-update', fn);
  },
  mcp: (op, args) => ipcRenderer.invoke('ww-mcp', op, args || {}),
  // 当前环境是否为 Electron 桌面端（Android/Web 端没有 MCP）
  isDesktop: true,
});
