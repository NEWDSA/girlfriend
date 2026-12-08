const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('wanwanDesktop', {
  notify: (title, body) => ipcRenderer.send('ww-notify', title, body),
  wake: () => ipcRenderer.send('ww-wake'),
  setPetMode: on => ipcRenderer.send('ww-pet-mode', !!on),
  setDesktopMode: on => ipcRenderer.send('ww-set-desktop-mode', !!on),
  showMain: () => ipcRenderer.send('ww-show-main'),
  getDesktopMode: () => ipcRenderer.invoke('ww-get-desktop-mode'),
  onPetState: cb => ipcRenderer.on('ww-pet-state', (e, s) => cb(s)),
  win: op => ipcRenderer.send('ww-win', op),
  setPetOpacity: v => ipcRenderer.send('ww-pet-opacity', v),
  setPetLocked: on => ipcRenderer.send('ww-pet-locked', !!on),
  onReminder: cb => ipcRenderer.on('ww-reminder', (e, r) => cb(r)),
  setReminders: p => ipcRenderer.send('ww-set-reminders', p),
  sys: (op, args) => ipcRenderer.invoke('ww-sys', op, args),
  onMediaUpdate: cb => ipcRenderer.on('ww-media', (e, s) => cb(s)),
  setMediaWatch: on => ipcRenderer.invoke('ww-sys', 'media-watch', { on: !!on }),
  mediaNow: () => ipcRenderer.invoke('ww-sys', 'media-now', {}),
});
