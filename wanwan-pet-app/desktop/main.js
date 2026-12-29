const { app, BrowserWindow, WebContentsView, Tray, Menu, Notification, ipcMain, screen, shell, clipboard, desktopCapturer, nativeImage, session, net, dialog, powerSaveBlocker } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { exec } = require('child_process');
const TelegramBot = require('./telegram');
const { DeviceLinkServer } = require('./link-server');
const { WindowsPcInput, WindowsScreenCapture } = require('./pc-control');
const { RtcPcHost } = require('./rtc-host');
const { CodeProjectStore, CodeError, isBlockedCodeCommand } = require('./code-projects');
const { runCodeCommand, detectIdes, findIde, launchIde } = require('./code-runtime');
const { McpManager } = require('./mcp-client');
const { DesktopBackgroundVoice } = require('./background-voice');
const cmsBridge = require('./cms-bridge-manager');
let mcp = null;

const PAGE = path.join(__dirname, '..', 'wanwan-pet', 'index.html');
const ICON = path.join(__dirname, '..', 'wanwan-pet', 'assets', 'icon.png');
const PRELOAD = path.join(__dirname, 'preload.js');
// 仅自动化/隔离验收使用：避免测试实例读写用户真实配对和聊天数据。
if (process.env.WW_USER_DATA) {
  try { app.setPath('userData', path.resolve(process.env.WW_USER_DATA)); } catch {}
}

const DEFAULT_REMINDERS = [
  { key: 'morning', t: '08:30', title: '早安' },
  { key: 'lunch', t: '12:20', title: '午饭' },
  { key: 'offwork', t: '18:35', title: '下班' },
  { key: 'bath', t: '22:40', title: '洗漱' },
  { key: 'sleep', t: '23:30', title: '睡觉' },
  { key: 'late', t: '00:40', title: '夜深了' },
];

// 提醒列表由渲染层推送（增删改后），主进程持久化，窗口没开也能到点触发
let remState = { on: true, list: DEFAULT_REMINDERS };
const remFile = () => path.join(app.getPath('userData'), 'reminders.json');
function loadReminders() {
  try {
    const s = JSON.parse(fs.readFileSync(remFile(), 'utf8'));
    if (s && Array.isArray(s.list) && s.list.length) {
      remState = { on: s.on !== false, list: s.list, ones: Array.isArray(s.ones) ? s.ones : [] };
    }
  } catch {}
}
function saveRemindersFile() {
  try { fs.writeFileSync(remFile(), JSON.stringify(remState)); } catch {}
}

let mainWin = null, petWin = null, tray = null, quitting = false;
let webWin = null, webView = null, webInitialUrl = '', webInitialTitle = '';
let petOpacity = 1, petLocked = false;
let codeStore = null;
let codeIdeChoice = 'auto';

// 便携版每次运行会解压到新的临时目录，不能直接把 process.execPath 写进登录项；
// 必须记录用户实际启动的 exe。安装版没有 PORTABLE_EXECUTABLE_FILE，仍用 Electron 路径。
function loginItemOptions(openAtLogin = false) {
  const options = { args: ['--ww-autostart'] };
  const portableExe = String(process.env.PORTABLE_EXECUTABLE_FILE || '').trim();
  if (portableExe && fs.existsSync(portableExe)) options.path = portableExe;
  options.openAtLogin = !!openAtLogin;
  return options;
}

function loginItemState() {
  try {
    const current = loginItemOptions();
    const st = app.getLoginItemSettings(current);
    const launchItems = Array.isArray(st.launchItems) ? st.launchItems : [];
    const expectedPath = path.resolve(current.path || process.execPath).toLowerCase();
    const item = launchItems.find(x => {
      const itemPath = String(x.path || '').toLowerCase();
      const args = Array.isArray(x.args) ? x.args.join(' ') : String(x.args || '');
      return itemPath === expectedPath && args.includes('--ww-autostart');
    });
    // openAtLogin 只表示注册表 Run 项；enabled=false 可能是用户在任务管理器里禁用了。
    return {
      ok: true,
      supported: process.platform === 'win32' || process.platform === 'darwin',
      openAtLogin: !!(item ? item.enabled !== false && st.openAtLogin : st.openAtLogin),
      registered: !!st.openAtLogin || !!item,
      startupApproved: item ? item.enabled !== false : st.enabled !== false,
      portable: !!process.env.PORTABLE_EXECUTABLE_FILE,
    };
  } catch (err) {
    return { ok: false, supported: false, openAtLogin: false, error: String(err && err.message || err) };
  }
}

function setLoginItem(enabled) {
  const options = loginItemOptions(!!enabled);
  app.setLoginItemSettings(options);
  return loginItemState();
}

const startedByLoginItem = process.argv.includes('--ww-autostart');

function codeStateFile() {
  return path.join(app.getPath('userData'), 'code-workspace.json');
}

function initCodeStore() {
  if (codeStore) return codeStore;
  const stateFile = codeStateFile();
  codeStore = new CodeProjectStore({
    configFile: path.join(app.getPath('userData'), 'code-projects.json'),
    backupRoot: path.join(app.getPath('userData'), 'code-backups'),
  });
  try {
    const prefs = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    if (prefs && typeof prefs.ide === 'string') codeIdeChoice = prefs.ide;
  } catch {}
  return codeStore;
}

function saveCodePrefs() {
  try {
    fs.writeFileSync(codeStateFile(), JSON.stringify({ ide: codeIdeChoice }, null, 2));
  } catch {}
}

function codeResult(fn) {
  try {
    return { ok: true, ...(fn() || {}) };
  } catch (err) {
    if (err instanceof CodeError || (err && err.code)) {
      return { ok: false, code: err.code, error: err.message, ...(err.details || {}) };
    }
    return { ok: false, code: 'code-ipc-failed', error: String(err && err.message || err) };
  }
}

function assertMainCodeSender(event) {
  const w = BrowserWindow.fromWebContents(event.sender);
  if (!w || w === petWin || (mainWin && w !== mainWin)) {
    throw new CodeError('forbidden', '只有大肥鱼主窗口可以使用代码工作区');
  }
  const current = w.webContents.getURL();
  if (!current.startsWith('file:') || !current.includes('wanwan-pet')) {
    throw new CodeError('forbidden', '不可信的页面不能调用代码工作区');
  }
}

function broadcastCodeState(payload) {
  if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('ww-code-update', payload);
}

async function runConfirmedCodeCommand(project, args) {
  const command = String(args.command || '').trim();
  if (!command) return { ok: false, code: 'empty-command', error: '命令不能为空' };
  if (isBlockedCodeCommand(command)) return { ok: false, code: 'blocked-command', error: '这条命令可能破坏系统或项目，已拦截' };
  const timeoutMs = Math.max(1000, Math.min(300000, Number(args.timeoutMs) || 120000));
  const parent = mainWin && !mainWin.isDestroyed() ? mainWin : null;
  const choice = await dialog.showMessageBox(parent || undefined, {
    type: 'warning',
    title: '大肥鱼想运行项目命令',
    message: '允许大肥鱼在已授权项目中执行这条命令吗？',
    detail: `项目：${project.name}\n目录：${project.path}\n\n${command}\n\n超时：${Math.round(timeoutMs / 1000)} 秒。\n命令不是安全沙箱，批准后它可能访问项目目录之外的文件。`,
    buttons: ['拒绝', '允许执行'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (choice.response !== 1) return { ok: false, code: 'user-denied', error: '用户拒绝了命令', denied: true };
  broadcastCodeState({ type: 'command-start', projectId: project.id, command, at: Date.now() });
  const result = await runCodeCommand(command, { cwd: project.path, timeoutMs });
  broadcastCodeState({ type: 'command', projectId: project.id, command, result, at: Date.now() });
  return result;
}

// 桌面模式是常驻状态：去主窗口配置时只把桌宠藏起来，回来时她还在桌面上
// 后台运行模式是独立开关：没有可见窗口时也保留一个隐藏渲染层，让主动引擎/提醒/陪伴继续运行。
let desktopMode = false;
let backgroundMode = false;
// 当前 mainWin 是否只是后台模式拉起的隐藏渲染层（用户从未打开过主窗口）
let mainBackgroundOnly = false;
let bgBlockerId = null;
const stateFile = () => path.join(app.getPath('userData'), 'desktop-mode.json');
function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {};
    desktopMode = !!s.desktop;
    backgroundMode = !!s.background;
  } catch { desktopMode = false; backgroundMode = false; }
}
function saveState() {
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ desktop: desktopMode, background: backgroundMode }));
  } catch {}
}
function trayTooltip() {
  const parts = ['大肥鱼 · 主人桌上的宠物'];
  if (backgroundMode) parts.push('后台运行中');
  try { if (bgVoice.status().running) parts.push('后台语音陪伴中'); } catch {}
  return parts.join(' · ');
}
function updateTrayMenu() {
  if (!tray) return;
  try {
    tray.setToolTip(trayTooltip());
    tray.setContextMenu(buildTrayMenu());
  } catch {}
}
function syncBackgroundBlocker() {
  try {
    if (backgroundMode && !quitting) {
      if (bgBlockerId == null || !powerSaveBlocker.isStarted(bgBlockerId)) {
        bgBlockerId = powerSaveBlocker.start('prevent-app-suspension');
      }
    } else if (bgBlockerId != null) {
      if (powerSaveBlocker.isStarted(bgBlockerId)) powerSaveBlocker.stop(bgBlockerId);
      bgBlockerId = null;
    }
  } catch { bgBlockerId = null; }
}
function pushState() {
  const s = {
    desktop: desktopMode,
    background: backgroundMode,
    pet: !!petWin && !petWin.isDestroyed() && petWin.isVisible(),
    main: !!mainWin && !mainWin.isDestroyed() && mainWin.isVisible(),
  };
  for (const w of [mainWin, petWin]) if (w && !w.isDestroyed()) w.webContents.send('ww-pet-state', s);
  updateTrayMenu();
}

function createMain(opts = {}) {
  if (mainWin && !mainWin.isDestroyed()) return mainWin;
  const hidden = !!opts.hidden;
  mainWin = new BrowserWindow({
    width: 1120, height: 740, minWidth: 760, minHeight: 560,
    title: '大肥鱼', icon: ICON, autoHideMenuBar: true,
    show: !hidden,
    backgroundColor: '#f1e3d3',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#f1e3d3', symbolColor: '#7a5a48', height: 44 },
    // 主窗口隐藏到托盘后不能被 Chromium 节流：后台语音陪伴要在这里继续跑 AI + TTS。
    webPreferences: { preload: PRELOAD, backgroundThrottling: false },
  });
  mainWin.loadFile(PAGE);
  mainWin.on('closed', () => { mainWin = null; mainBackgroundOnly = false; pushState(); });
  mainWin.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    // 桌面模式常驻：关掉主窗口只是回到桌宠
    if (desktopMode) showPet(); else mainWin.hide();
    pushState();
  });
  mainWin.on('show', pushState);
  mainWin.on('hide', pushState);
  return mainWin;
}

function hasLiveRenderer() {
  return (mainWin && !mainWin.isDestroyed()) || (petWin && !petWin.isDestroyed());
}

/** 后台模式开启时，如果没有任何渲染层存活，就创建一个隐藏主窗口承载渲染层任务。 */
function ensureBackgroundRenderer() {
  if (!backgroundMode || quitting) return null;
  if (hasLiveRenderer()) return mainWin && !mainWin.isDestroyed() ? mainWin : petWin;
  mainBackgroundOnly = true;
  return createMain({ hidden: true });
}

function createPet() {
  if (petWin && !petWin.isDestroyed()) return petWin;
  const wa = screen.getPrimaryDisplay().workArea;
  petWin = new BrowserWindow({
    width: 320, height: 480,
    x: wa.x + wa.width - 336, y: wa.y + wa.height - 496,
    frame: false, transparent: process.env.WW_OPAQUE !== '1', resizable: false, movable: true,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false,
    backgroundColor: process.env.WW_OPAQUE === '1' ? '#f1e3d3' : undefined,
    webPreferences: { preload: PRELOAD, backgroundThrottling: false },
  });
  petWin.setAlwaysOnTop(true, 'screen-saver');
  petWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  petWin.setOpacity(petOpacity);
  petWin.setMovable(!petLocked);
  petWin.loadFile(PAGE, { query: { mode: 'pet' } });
  petWin.webContents.on('did-finish-load', () => { pushState(); setTimeout(pushState, 1200); });
  petWin.on('closed', () => { petWin = null; pushState(); });
  petWin.on('show', pushState);
  petWin.on('hide', pushState);
  return petWin;
}

function showMain() {
  mainBackgroundOnly = false;
  createMain();
  if (petWin && !petWin.isDestroyed()) petWin.hide();
  mainWin.show();
  mainWin.focus();
  pushState();
}

function showPet() {
  createPet();
  if (mainWin && !mainWin.isDestroyed()) mainWin.hide();
  petWin.showInactive();
  pushState();
}

// ---------- Telegram 后台轮询（窗口隐藏/关闭到托盘时不停止） ----------
function broadcastTelegram(snapshot) {
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-telegram-update', snapshot); } catch {}
    }
  }
}

function notifyTelegramReply(text) {
  const mainUsable = mainWin && !mainWin.isDestroyed();
  const inVisibleChat = mainUsable && mainWin.isVisible() && mainWin.isFocused() && telegram.chatOpen;
  if (inVisibleChat || !Notification.isSupported()) return;
  const notification = new Notification({ title: '大肥鱼', body: telegram.redact(text).slice(0, 500) });
  notification.on('click', () => showMain());
  notification.show();
}

const telegram = new TelegramBot({
  app,
  net,
  session,
  onUpdate: broadcastTelegram,
  notifyReply: notifyTelegramReply,
});

const pcInputScript = path.join(app.getPath('userData'), 'pc-input.ps1');
try {
  // 每次启动更新助手，避免覆盖安装后仍执行旧脚本。UTF-8 BOM 供 Windows PowerShell 5 正确读取。
  fs.writeFileSync(pcInputScript, '﻿' + fs.readFileSync(path.join(__dirname, 'pc-input.ps1'), 'utf8'), 'utf8');
} catch {}
const pcInput = new WindowsPcInput({ scriptFile: pcInputScript });
const pcCaptureScript = path.join(app.getPath('userData'), 'pc-capture.ps1');
try {
  fs.writeFileSync(pcCaptureScript, '﻿' + fs.readFileSync(path.join(__dirname, 'pc-capture.ps1'), 'utf8'), 'utf8');
} catch {}
const pcNativeCapture = new WindowsScreenCapture({ scriptFile: pcCaptureScript });
// 先初始化 McpManager，再传给 DeviceLinkServer（让 HTTP endpoint 和 WebSocket task 都能用）
try { mcp = new McpManager(app); } catch (e) { console.error('[MCP] init fail:', e.message); mcp = null; }
const deviceLink = new DeviceLinkServer({
  app, shell, Notification, showMain, pcInput, mcp,
  captureScreen: async ({ maxWidth, quality }) => {
    if (process.platform === 'win32') {
      try {
        return await pcNativeCapture.capture({ maxWidth, quality });
      } catch (err) {
        // 原生助手异常只降级本帧；其内部有 15 秒退避，避免每帧重复启动 PowerShell。
      }
    }
    const display = screen.getPrimaryDisplay();
    const scale = Math.max(1, display.scaleFactor || 1);
    const sourceWidth = Math.max(1, Math.round(display.size.width * scale));
    const sourceHeight = Math.max(1, Math.round(display.size.height * scale));
    const captureWidth = Math.min(maxWidth, sourceWidth);
    const captureHeight = Math.max(1, Math.round(sourceHeight * captureWidth / sourceWidth));
    const sources = await desktopCapturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: captureWidth, height: captureHeight },
      fetchWindowIcons: false,
    });
    const source = sources.find(s => String(s.display_id || '') === String(display.id)) || sources[0];
    if (!source || source.thumbnail.isEmpty()) throw new Error('没有可采集的电脑屏幕');
    const image = source.thumbnail;
    const size = image.getSize();
    return { buffer: image.toJPEG(quality), width: size.width, height: size.height };
  },
});
const rtcPcHost = new RtcPcHost({
  onSignal: (deviceId, envelope) => {
    if (!deviceLink.receiveDesktopRtcSignal(deviceId, envelope).ok) return;
    for (const w of [mainWin, petWin]) {
      if (w && !w.isDestroyed()) w.webContents.send('ww-rtc-signal', { deviceId, ...envelope });
    }
  },
  onState: (deviceId, state) => {
    for (const w of [mainWin, petWin]) {
      if (w && !w.isDestroyed()) w.webContents.send('ww-rtc-host-state', { deviceId, ...state });
    }
    if (state.type === 'ready') deviceLink.pc.setRtcState(deviceId, 'ready');
    if (state.type === 'connection') {
      if (state.state === 'connected') deviceLink.pc.setRtcState(deviceId, 'connected');
      if (state.state === 'failed' || state.state === 'closed') deviceLink.pc.setRtcState(deviceId, 'failed');
    }
    if (state.type === 'closed') deviceLink.pc.setRtcState(deviceId, 'closed');
    if (state.type === 'error') {
      deviceLink.pc.setRtcState(deviceId, 'failed');
      deviceLink.sendEvent(deviceId, 'rtc-signal', {
        type: 'rtc-signal', sessionId: state.sessionId, direction: 'pc-screen',
        signal: { type: 'error', message: '电脑屏幕采集或 RTC 连接失败' },
      });
    }
  },
});
deviceLink.rtc.on('signal', event => {
  if (event.direction === 'phone-screen' && event.origin !== 'desktop') {
    for (const w of [mainWin, petWin]) {
      if (w && !w.isDestroyed()) {
        try { w.webContents.send('ww-rtc-signal', event); } catch {}
      }
    }
  }
  if (event.direction === 'pc-screen' && event.origin === 'phone') {
    if (event.signal?.type === 'offer') deviceLink.pc.setRtcState(event.deviceId, 'connecting');
    const pcSession = deviceLink.pc.get(event.deviceId);
    rtcPcHost.handleSignal(event.deviceId, {
      ...event,
      options: pcSession ? { fps: pcSession.fps, maxWidth: pcSession.maxWidth } : {},
    });
  }
});
deviceLink.rtc.on('close', event => {
  if (event.direction === 'pc-screen') rtcPcHost.stop(event.deviceId, event.reason);
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-rtc-close', event); } catch {}
    }
  }
});

const pickedLinkPaths = new Set();
deviceLink.allowFilePath = p => {
  const resolved = path.resolve(String(p || ''));
  return !!resolved && (resolved.startsWith(path.resolve(deviceLink.files.root) + path.sep) || pickedLinkPaths.has(resolved));
};
deviceLink.mediaController = async (action, args) => {
  if (!PS_MEDIA_WATCH) return { ok: false, error: 'media-unavailable' };
  const pos = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(Number(args.position) || 0)));
  const script = `param($a,$p)\n& ${JSON.stringify(path.join(__dirname, 'media-watch.ps1'))} -Action $a -PositionMs $p`;
  const r = await runPs(script, 10000);
  const state = r.ok ? parseMediaStdout(r.stdout) : null;
  return { ok: !!(state && state.active), state: state && state.active ? state.media : null, error: state && !state.active ? 'no-active-session' : '' };
};
deviceLink.on('relay', event => {
  for (const w of [mainWin, petWin]) if (w && !w.isDestroyed()) w.webContents.send('ww-link-relay', event);
});
deviceLink.on('file-uploaded', file => {
  for (const w of [mainWin, petWin]) if (w && !w.isDestroyed()) w.webContents.send('ww-link-file-uploaded', file);
});
deviceLink.on('file-offer', offer => {
  if (Notification.isSupported()) {
    const n = new Notification({ title: '手机发来文件', body: `${offer.name} · 请在大肥鱼的设备互联页确认接收` });
    n.on('click', () => showMain());
    n.show();
  }
  for (const w of [mainWin, petWin]) if (w && !w.isDestroyed()) w.webContents.send('ww-link-file-offer', offer);
});
deviceLink.on('update', snapshot => {
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-link-update', snapshot); } catch {}
    }
  }
});
deviceLink.on('mirror-update', session => {
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-link-mirror', session); } catch {}
    }
  }
});
deviceLink.on('pc-update', session => {
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-link-pc-screen', session); } catch {}
    }
  }
});

ipcMain.handle('ww-link-media', async (event, op, args = {}) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  try {
    if (op === 'pick-files') {
      const result = await dialog.showOpenDialog(mainWin && !mainWin.isDestroyed() ? mainWin : undefined, {
        title: '选择要接续或发送的内容',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: '媒体、PDF 与 PPT', extensions: ['mp4', 'webm', 'mov', 'mkv', 'mp3', 'm4a', 'aac', 'wav', 'ogg', 'flac', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'pdf', 'ppt', 'pptx', 'txt', 'md'] },
          { name: '所有文件', extensions: ['*'] },
        ],
      });
      if (result.canceled) return { ok: true, files: [] };
      for (const p of result.filePaths) pickedLinkPaths.add(path.resolve(p));
      return {
        ok: true,
        files: result.filePaths.slice(0, 8).map(p => ({ path: p, name: path.basename(p), size: fs.statSync(p).size })),
      };
    }
    if (op === 'convert-ppt') {
      const input = path.resolve(String(args.input || ''));
      if (!/\.(pptx?|ppsx?)$/i.test(input) || !fs.existsSync(input)) return { ok: false, error: 'bad-ppt' };
      const out = path.join(deviceLink.files.converted, `slides-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.pdf`);
      pickedLinkPaths.add(input);
      const scriptFile = path.join(__dirname, 'powerpoint-export.ps1').replace(/'/g, "''");
      const ps = `& '${scriptFile}' -InputPath '${input.replace(/'/g, "''")}' -OutputPath '${out.replace(/'/g, "''")}'`;
      const r = await runPs(ps, 120000);
      if (!fs.existsSync(out) || fs.statSync(out).size < 1000) {
        return { ok: false, error: 'convert-failed', detail: clip(r.stdout || r.stderr, 500) };
      }
      return { ok: true, path: out, name: path.basename(input).replace(/\.(pptx?|ppsx?)$/i, '') + '.pdf', size: fs.statSync(out).size };
    }
    if (op === 'prepare-view') {
      if (!deviceLink.server) {
        const started = await deviceLink.start();
        if (!started.ok) return { ok: false, error: 'link-start-failed' };
      }
      const input = path.resolve(String(args.path || (args.fileId ? deviceLink.files.openPath(String(args.fileId)) : '') || ''));
      const allowed = input.startsWith(path.resolve(deviceLink.files.root) + path.sep)
        || (pickedLinkPaths.has(input) && /\.(pdf|mp4|webm|mov|mkv|mp3|m4a|aac|wav|ogg|flac|jpg|jpeg|png|webp|gif)$/i.test(input));
      if (!allowed || !fs.existsSync(input)) return { ok: false, error: 'file-not-allowed' };
      const file = deviceLink.files.createDownload('local-viewer', input, args);
      return { ok: true, file: { ...file, url: `http://127.0.0.1:${deviceLink.state.port}${file.url}` } };
    }
    if (op === 'open-local') {
      const p = path.resolve(String(args.path || ''));
      const roots = [deviceLink.files.root, app.getPath('downloads'), app.getPath('desktop')];
      if (!roots.some(root => p.startsWith(path.resolve(root) + path.sep)) && !pickedLinkPaths.has(p)) {
        return { ok: false, error: 'path-not-allowed' };
      }
      const err = await shell.openPath(p);
      return err ? { ok: false, error: err } : { ok: true };
    }
    if (op === 'reveal-file') {
      const p = path.resolve(String(args.path || ''));
      if (p.startsWith(path.resolve(deviceLink.files.root) + path.sep)) shell.showItemInFolder(p);
      return { ok: true };
    }
    return { ok: false, error: 'unknown-op' };
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('ww-link', async (event, op, args = {}) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  try {
    switch (String(op || 'status')) {
      case 'status': return deviceLink.status();
      case 'start': return await deviceLink.setEnabled(true);
      case 'stop': return await deviceLink.setEnabled(false);
      case 'pair-code': return await deviceLink.newPairCode();
      case 'send': return await deviceLink.sendTask(String(args.deviceId || ''), String(args.action || ''), args.args || {});
      case 'control': return await deviceLink.sendControl(String(args.deviceId || ''), String(args.action || ''), args.args || {});
      case 'pc-control': return await deviceLink.pc.perform(String(args.deviceId || ''), String(args.action || ''), args.args || {});
      case 'rtc-signal': return deviceLink.receiveDesktopRtcSignal(String(args.deviceId || ''), args.msg || {});
      case 'rtc-stats': {
        const deviceId = String(args.deviceId || '');
        for (const w of [mainWin, petWin]) {
          if (w && !w.isDestroyed()) w.webContents.send('ww-rtc-host-state', { deviceId, type: 'stats', ...(args.stats || {}) });
        }
        return { ok: true };
      }
      case 'pc-stop': return { ok: deviceLink.pc.stop(String(args.deviceId || ''), 'desktop-stop-requested') };
      case 'remove': return deviceLink.removeDevice(String(args.deviceId || ''));
      case 'trust-options': return deviceLink.setTrustOptions(args.options || args);
      case 'clear-history': return deviceLink.clearHistory();
      case 'media-command': return await deviceLink.mediaController?.(String(args.action || 'status'), args.args || {});
      case 'accept-file': return await deviceLink.acceptIncomingFile(String(args.offerId || ''), args.accepted !== false);
      case 'offer-file': return await deviceLink.offerFile(String(args.deviceId || ''), args.file || {});
      case 'send-relay': return deviceLink.sendEvent(String(args.deviceId || ''), 'relay', { kind: String(args.kind || ''), payload: args.payload || {} });
      // 发 media-command 到指定设备（电脑端 → 手机端控制通路）。手机端已在 DeviceLinkService 加了 media-command 分支。
      case 'send-media-command': {
        const deviceId = String(args.deviceId || '');
        if (!deviceId) return { ok: false, error: 'need-device-id' };
        const allowed = ['status', 'play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
        const action = String(args.action || 'status');
        if (!allowed.includes(action)) return { ok: false, error: 'bad-action' };
        // sendEvent 是 fire-and-forget；真实结果靠手机端回 media-result / media-state（会通过 linkMedia.onLinkMedia 进来）。
        return deviceLink.sendEvent(deviceId, 'media-command', { action, args: args.args || {} });
      }
      default: return { ok: false, error: 'unknown-op' };
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

ipcMain.handle('ww-telegram', async (event, op, args = {}) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  return await telegram.handle(String(op || 'snapshot'), args || {});
});

// ---------- 聊天链接：应用内浏览器（独立窗口 + 隔离的网页会话） ----------
const BROWSER_CHROME_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
*{box-sizing:border-box}html,body{margin:0;height:100%;overflow:hidden;background:#fdf8f1;color:#5a3f32;font-family:"Microsoft YaHei",sans-serif;-webkit-user-select:none}
.bar{height:52px;display:flex;align-items:center;gap:3px;padding:6px 142px 6px 10px;-webkit-app-region:drag;border-bottom:1px solid rgba(126,94,75,.13)}
button{-webkit-app-region:no-drag;width:36px;height:36px;border:0;border-radius:10px;background:transparent;color:#7a5240;font-size:20px;line-height:1;cursor:pointer}
button:hover{background:rgba(201,138,114,.13)}button:disabled{opacity:.32;cursor:default}
#reload{font-size:17px}#external{font-size:16px}#close{font-size:23px}
.meta{flex:1;min-width:0;padding:0 8px;display:flex;flex-direction:column;justify-content:center;gap:2px}
#title{font-size:12.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#url{font-size:10.5px;color:#a58b7b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style></head><body><div class="bar">
<button id="back" title="后退">‹</button><button id="forward" title="前进">›</button><button id="reload" title="刷新">↻</button>
<div class="meta"><div id="title">网页</div><div id="url"></div></div>
<button id="external" title="用系统浏览器打开">↗</button><button id="close" title="关闭">×</button>
</div><script>
const api=window.wanwanDesktop;
const $=id=>document.getElementById(id);
for (const id of ['back','forward','reload','external','close']) $(id).onclick=()=>api.browserNav(id);
function render(s){if(!s)return;$('back').disabled=!s.canBack;$('forward').disabled=!s.canForward;$('title').textContent=s.title||s.url||'网页';$('url').textContent=s.url||'';document.title=s.title||'网页';}
api.browserInit().then(render).catch(()=>{});api.onBrowserState(render);
<\/script></body></html>`;

function browserState() {
  const wc = webView && !webView.webContents.isDestroyed() ? webView.webContents : null;
  const url = wc ? wc.getURL() : webInitialUrl;
  let title = wc ? wc.getTitle() : webInitialTitle;
  if (!title) title = webInitialTitle || url;
  return {
    url, title,
    canBack: !!wc && wc.navigationHistory.canGoBack(),
    canForward: !!wc && wc.navigationHistory.canGoForward(),
    loading: !!wc && wc.isLoading(),
  };
}

function pushBrowserState() {
  if (!webWin || webWin.isDestroyed()) return;
  const payload = browserState();
  try { webWin.webContents.send('ww-browser-state', payload); } catch {}
  // 主界面（AI 对话所在）也要知道内部浏览器当前看啥，好注入陪伴上下文
  if (mainWin && !mainWin.isDestroyed()) try { mainWin.webContents.send('ww-browser-state', payload); } catch {}
}

function layoutBrowserView() {
  if (!webWin || webWin.isDestroyed() || !webView) return;
  const [w, h] = webWin.getContentSize();
  webView.setBounds({ x: 0, y: 52, width: Math.max(1, w), height: Math.max(1, h - 52) });
}

function navigateBrowser(url) {
  if (!webView || webView.webContents.isDestroyed()) return;
  if (webView.webContents.getURL() !== url) webView.webContents.loadURL(url).catch(() => {});
  else pushBrowserState();
}

function openWebPageWindow(url, title = '') {
  if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'bad-url' };
  webInitialUrl = url;
  webInitialTitle = title || '';
  if (webWin && !webWin.isDestroyed()) {
    if (webWin.isMinimized()) webWin.restore();
    webWin.show();
    webWin.focus();
    navigateBrowser(url);
    return { ok: true };
  }
  webWin = new BrowserWindow({
    width: 1040, height: 760, minWidth: 520, minHeight: 420,
    title: title || '大肥鱼 · 网页', icon: ICON, autoHideMenuBar: true,
    backgroundColor: '#fdf8f1', titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#fdf8f1', symbolColor: '#7a5a48', height: 44 },
    webPreferences: { preload: PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  webWin.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(BROWSER_CHROME_HTML)).catch(() => {});
  const webSession = session.fromPartition('persist:wanwan-web');
  webSession.setPermissionRequestHandler((wc, permission, callback) => callback(false));
  webSession.setPermissionCheckHandler(() => false);
  webView = new WebContentsView({
    webPreferences: {
      session: webSession, contextIsolation: true, nodeIntegration: false, sandbox: true,
      webviewTag: false, allowRunningInsecureContent: false,
    },
  });
  webWin.contentView.addChildView(webView);
  layoutBrowserView();
  webWin.on('resize', layoutBrowserView);
  webWin.on('maximize', layoutBrowserView);
  webWin.on('unmaximize', layoutBrowserView);
  const wc = webView.webContents;
  wc.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:\/\//i.test(target)) navigateBrowser(target);
    else if (/^(mailto|tel):/i.test(target)) shell.openExternal(target).catch(() => {});
    return { action: 'deny' };
  });
  wc.on('will-navigate', (event, target) => {
    if (/^https?:\/\//i.test(target) || /^about:/i.test(target)) return;
    event.preventDefault();
    if (/^(mailto|tel):/i.test(target)) shell.openExternal(target).catch(() => {});
  });
  wc.on('did-start-loading', pushBrowserState);
  wc.on('did-stop-loading', pushBrowserState);
  wc.on('did-navigate', pushBrowserState);
  wc.on('did-navigate-in-page', pushBrowserState);
  wc.on('page-title-updated', pushBrowserState);
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5') { wc.reload(); event.preventDefault(); }
    else if (input.alt && input.key === 'Left' && wc.navigationHistory.canGoBack()) { wc.navigationHistory.goBack(); event.preventDefault(); }
    else if (input.alt && input.key === 'Right' && wc.navigationHistory.canGoForward()) { wc.navigationHistory.goForward(); event.preventDefault(); }
  });
  webWin.on('close', () => {
    // WebContentsView 不会总随外壳窗口一起销毁；关闭前显式释放，避免网页声音/后台任务残留。
    try {
      if (webView) {
        const wc = webView.webContents;
        if (wc && !wc.isDestroyed()) {
          wc.stop();
          wc.close({ waitForBeforeUnload: false });
        }
        if (!webWin.isDestroyed()) webWin.contentView.removeChildView(webView);
      }
    } catch {}
  });
  webWin.on('closed', () => {
    webView = null;
    webWin = null;
    // 告诉主界面浏览器关了
    if (mainWin && !mainWin.isDestroyed()) try { mainWin.webContents.send('ww-browser-state', null); } catch {}
  });
  wc.loadURL(url).catch(() => {});
  return { ok: true };
}

ipcMain.handle('ww-open-webpage', (event, url, title) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  // 只有大肥鱼主界面/桌宠的预加载脚本可以打开网页，外部网页没有这个 IPC 通道。
  if (w !== mainWin && w !== petWin) return { ok: false, error: 'denied' };
  try { return openWebPageWindow(String(url || ''), String(title || '')); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
ipcMain.handle('ww-browser-init', event => {
  // mainWin（AI 主界面）/ petWin（桌宠）都可以查当前浏览器状态
  const w = BrowserWindow.fromWebContents(event.sender);
  if (w && w !== mainWin && w !== petWin && w !== webWin) return null;
  return browserState();
});
ipcMain.on('ww-browser-nav', (event, op) => {
  if (!webWin || event.sender !== webWin.webContents || !webView) return;
  const wc = webView.webContents;
  if (op === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (op === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (op === 'reload') wc.reload();
  else if (op === 'external' && /^https?:\/\//i.test(wc.getURL())) shell.openExternal(wc.getURL()).catch(() => {});
  else if (op === 'close') webWin.close();
});

function closePet() {
  // 关闭悬浮层只收起桌宠并退出桌面模式；不弹出主窗口，留在托盘/后台继续运行
  desktopMode = false;
  saveState();
  if (petWin && !petWin.isDestroyed()) {
    const w = petWin;
    petWin = null;
    try { w.destroy(); } catch {}
  }
  if (backgroundMode) ensureBackgroundRenderer();
  pushState();
}

function setDesktopMode(on) {
  desktopMode = !!on;
  saveState();
  if (desktopMode) {
    showPet();
  } else {
    if (petWin && !petWin.isDestroyed()) { petWin.destroy(); petWin = null; }
    showMain();
  }
  pushState();
}

function setBackgroundMode(on) {
  backgroundMode = !!on;
  saveState();
  if (backgroundMode) {
    ensureBackgroundRenderer();
  } else if (mainBackgroundOnly && mainWin && !mainWin.isDestroyed() && !mainWin.isVisible()) {
    // 仅由后台模式拉起的隐藏渲染层：关掉后台模式后释放，恢复原来的托盘驻留行为
    const w = mainWin;
    mainWin = null;
    mainBackgroundOnly = false;
    try { w.destroy(); } catch {}
  }
  syncBackgroundBlocker();
  pushState();
  return { ok: true, background: backgroundMode };
}

function wake() {
  // 后台运行模式：提醒/主动互动只推事件和系统通知，不弹窗也不抢焦点
  if (backgroundMode) return;
  if (petWin && !petWin.isDestroyed()) petWin.showInactive();
  else if (mainWin && !mainWin.isDestroyed()) mainWin.show();
  else if (desktopMode) showPet();
  else showMain();
}

function showReminderNotification(rem) {
  if (!Notification.isSupported()) return;
  const isOne = rem && String(rem.key || '').startsWith('one-');
  const title = isOne ? '大肥鱼的提醒' : '大肥鱼 · ' + ((rem && rem.title) || '提醒');
  const body = (rem && (rem.line || rem.body || rem.title)) || '时间到啦';
  try {
    const n = new Notification({ title, body, icon: ICON });
    n.on('click', () => showMain());
    n.show();
  } catch {}
}

/** 把提醒事件推给已加载完成的渲染层；返回是否有渲染层接收。 */
function sendReminderToRenderers(rem) {
  const targets = [petWin, mainWin].filter(w =>
    w && !w.isDestroyed() && !w.webContents.isLoading());
  for (const w of targets) {
    try { w.webContents.send('ww-reminder', rem); } catch {}
  }
  return targets.length > 0;
}

function dispatchReminder(rem, opts = {}) {
  if (backgroundMode) {
    ensureBackgroundRenderer();
    // 后台模式不弹窗不抢焦点：事件交给隐藏渲染层执行（由前端发通知/播报），
    // 只有当渲染层尚未就绪或明确要求时才补原生系统通知兜底。
    const delivered = sendReminderToRenderers(rem);
    if (!delivered || opts.forceNotify) showReminderNotification(rem);
    return delivered;
  }
  wake();
  for (const w of [petWin, mainWin]) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('ww-reminder', rem); } catch {}
    }
  }
  return true;
}

function fireTest() {
  const r = remState.list.find(x => x.key === 'offwork') || remState.list[0];
  // 后台模式下测试也保持静默：只发系统通知并让隐藏渲染层执行。
  dispatchReminder(r, { forceNotify: backgroundMode });
}

const firedAt = {};
function scheduler() {
  if (!remState.on) return;
  const d = new Date();
  const now = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = d.toDateString();
  for (const r of remState.list) {
    if (r.on === false) continue;
    if (r.t !== now) continue;
    const k = day + ':' + r.key;
    if (firedAt[k]) continue;
    firedAt[k] = true;
    dispatchReminder(r);
  }
  // 一次性提醒：到点回推给窗口让大肥鱼开口，触发即销账
  if (Array.isArray(remState.ones) && remState.ones.length) {
    const nowMs = Date.now();
    const due = remState.ones.filter(o => o && Number.isFinite(o.at) && o.at <= nowMs);
    if (due.length) {
      remState.ones = remState.ones.filter(o => !due.includes(o));
      saveRemindersFile();
      for (const o of due) dispatchReminder({ key: 'one-' + o.id, body: o.msg });
    }
  }
}

ipcMain.on('ww-notify', (e, title, body) => {
  if (!Notification.isSupported()) return;
  try {
    const n = new Notification({ title, body, icon: ICON, silent: false });
    n.on('click', () => showMain());
    n.show();
  } catch {}
});
// ---------- 桌面端后台语音陪伴 ----------
// Windows 本地语音识别在主进程常驻，识别文本推给界面，AI 回复与语音播报仍由渲染层负责。
function broadcastBgVoiceText(payload) {
  // 只能有一个窗口消费听写结果，否则主窗口 + 桌宠窗口会各回一句、叠音。
  // 主窗口优先；桌面模式开机自启时可能只有桌宠窗口，用它兜底。
  const w = mainWin && !mainWin.isDestroyed() ? mainWin : (petWin && !petWin.isDestroyed() ? petWin : null);
  if (w) w.webContents.send('ww-bg-voice-text', payload);
}
function broadcastBgVoiceState() {
  const s = bgVoice.status();
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('ww-bg-voice-state', s);
  }
  updateTrayMenu();
}
function bgVoiceErrorText(code) {
  const c = String(code || '');
  if (c === 'script-missing') return '语音识别组件缺失，请重新安装大肥鱼';
  if (c.startsWith('no-zh-recognizer')) return '系统没有中文语音识别引擎，请在 Windows 设置 → 时间和语言 → 语言 里安装中文语音包';
  if (c === 'no-microphone') return '没有检测到麦克风，请检查设备后重试';
  if (c === 'start-timeout') return '语音识别启动超时，请检查麦克风后重试';
  if (c === 'spawn-failed') return '无法启动系统语音识别';
  if (c.startsWith('process-error') || c === 'recognizer-exited') return '语音识别进程意外退出，可重新打开开关';
  return '启动失败：' + c;
}
const bgVoice = new DesktopBackgroundVoice({
  userDataPath: app.getPath('userData'),
  onText: broadcastBgVoiceText,
  onState: broadcastBgVoiceState,
});

ipcMain.handle('ww-bg-voice', async (event, op, args = {}) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  switch (String(op || 'status')) {
    case 'status': return bgVoice.status();
    case 'start': return await bgVoice.start();
    case 'stop': return bgVoice.stop();
    case 'pause': return bgVoice.pause();
    case 'resume': return bgVoice.resume();
    default: return { ok: false, error: 'unknown-op' };
  }
});

ipcMain.on('ww-wake', () => wake());
ipcMain.on('ww-set-reminders', (e, p) => {
  if (p && Array.isArray(p.list)) {
    remState = { on: p.on !== false, list: p.list, ones: Array.isArray(p.ones) ? p.ones : [] };
    saveRemindersFile();
  }
});
// 旧通道：on = 进入桌面模式；off = 只把主窗口叫出来，桌面模式本身保持不变
ipcMain.on('ww-pet-mode', (e, on) => { if (on) setDesktopMode(true); else showMain(); });
ipcMain.on('ww-set-desktop-mode', (e, on) => setDesktopMode(on));
ipcMain.on('ww-close-pet', e => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (w && w !== petWin) return;
  closePet();
});
ipcMain.on('ww-show-main', () => showMain());
ipcMain.handle('ww-get-desktop-mode', () => desktopMode);
ipcMain.handle('ww-get-background-mode', event => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  return allowed ? backgroundMode : false;
});
ipcMain.handle('ww-set-background-mode', (event, on) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  return setBackgroundMode(!!on);
});
ipcMain.handle('ww-login-item', (event, op) => {
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  if (op === 'get') return loginItemState();
  if (op === 'set') return setLoginItem(true);
  if (op === 'clear') return setLoginItem(false);
  return { ok: false, error: 'unknown-op' };
});
ipcMain.on('ww-win', (e, op) => {
  const w = BrowserWindow.fromWebContents(e.sender);
  if (!w) return;
  if (op === 'minimize') w.minimize();
  else if (op === 'maximize') { if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
  else if (op === 'close') w.close();
});
ipcMain.on('ww-pet-opacity', (e, v) => {
  petOpacity = Math.max(0.3, Math.min(1, Number(v) || 1));
  if (petWin && !petWin.isDestroyed()) petWin.setOpacity(petOpacity);
});
ipcMain.on('ww-pet-locked', (e, on) => {
  petLocked = !!on;
  if (!petWin || petWin.isDestroyed()) return;
  petWin.setMovable(!petLocked);
  // 桌宠窗口页面自己那份 dockLock 变量不会跟主窗口同步，回推一次否则页面内拖拽/捏合不受锁控制
  try { petWin.webContents.executeJavaScript('window.__wanwanLock && window.__wanwanLock(' + !!on + ')'); } catch {}
});

// ---------- 系统操作（AI 工具调用，危险操作由渲染层先弹确认） ----------
const BLOCKED_CMD = /\b(format\s+[a-z]:|diskpart|cipher\s+\/w|vssadmin\s+delete|wbadmin\s+delete|bcdedit|reg\s+delete\s+hklm|rm\s+-rf\s+\/(\s|$))/i;
const clip = (s, n = 4000) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '\n…(截断)' : s; };

function runCmd(command, timeout = 20000) {
  return new Promise(resolve => {
    exec(command, { timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error ? (error.code ?? 1) : 0, stdout: clip(stdout), stderr: clip(stderr) });
    });
  });
}

function runPs(script, timeout = 20000) {
  const psFile = path.join(os.tmpdir(), `wanwan-ps-${Date.now()}-${Math.random().toString(36).slice(2)}.ps1`);
  // PowerShell 5.1 对无 BOM 的 UTF-8 脚本会按系统 ANSI 读取，中文路径可能乱码。
  fs.writeFileSync(psFile, '﻿' + script, 'utf8');
  return runCmd(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`, timeout).then(r => {
    try { fs.unlinkSync(psFile); } catch {}
    return r;
  });
}

function parseJsonOut(s) {
  try { const v = JSON.parse((s || '').trim()); return Array.isArray(v) ? v : (v ? [v] : []); } catch { return []; }
}

// Google/YouTube 在部分网络下只有 Chromium 网络栈会跟随系统/VPN 代理；
// Node 的 https 直连可能失败。只让这些域名走 net.request，其他下载保持原路径。
function useChromiumNet(url) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return /(^|\.)(google\.com|googleusercontent\.com|ggpht\.com|gstatic\.com|youtube\.com|ytimg\.com)$/.test(host);
  } catch { return false; }
}
function netFetchChromium(url, referrer = '', timeoutMs = 25000, extraHeaders = null) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    try {
      const req = net.request({ url, session: session.defaultSession, redirect: 'follow' });
      req.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36');
      req.setHeader('Accept-Language', 'en-US,en;q=0.9,zh-CN;q=0.8');
      for (const [k, v] of Object.entries(extraHeaders || {})) {
        try { req.setHeader(k, v); } catch {}
      }
      if (referrer) req.setHeader('Referer', referrer);
      timer = setTimeout(() => {
        try { req.abort(); } catch {}
        finish(reject, new Error('timeout'));
      }, timeoutMs);
      req.on('response', res => {
        if (res.statusCode !== 200) {
          res.resume();
          return finish(reject, new Error('http-' + res.statusCode));
        }
        const chunks = [];
        let len = 0;
        res.on('data', c => {
          len += c.length;
          if (len > 8 * 1024 * 1024) {
            try { req.abort(); } catch {}
            finish(reject, new Error('too-large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => finish(resolve, {
          contentType: String(res.headers['content-type'] || '').split(';')[0],
          base64: Buffer.concat(chunks).toString('base64'),
        }));
        res.on('error', err => finish(reject, err));
      });
      req.on('error', err => finish(reject, err));
      req.end();
    } catch (err) { finish(reject, err); }
  });
}

// 替渲染进程抓任意 URL（绕开 CORS），返回 base64 字节
// extraHeaders：渲染层带来的自定义请求头（per-host 专用 UA 等）。会覆盖默认 UA。
const FETCH_DENY_HEADERS = new Set(['host', 'content-length', 'connection', 'transfer-encoding']);

function sanitizeRequestHeaders(h) {
  const out = {};
  if (!h || typeof h !== 'object') return out;
  for (const [k, v] of Object.entries(h)) {
    const key = String(k || '').trim();
    if (!key || FETCH_DENY_HEADERS.has(key.toLowerCase())) continue;
    if (v == null) continue;
    const val = String(v).trim();
    if (!val || val.length > 500) continue;
    out[key] = val;
  }
  return out;
}

function netFetch(url, depth = 0, referrer = '', timeoutMs = 20000, extraHeaders = null) {
  if (app.isReady() && useChromiumNet(url)) return netFetchChromium(url, referrer, timeoutMs, extraHeaders);
  return new Promise((resolve, reject) => {
    if (depth > 5) return reject(new Error('too-many-redirects'));
    const mod = url.startsWith('https:') ? https : http;
    let referer = '';
    try {
      if (referrer && /^https?:\/\//i.test(referrer)) referer = new URL(referrer).origin + '/';
      else if (depth > 0) referer = new URL(url).origin + '/';
    } catch {}
    const req = mod.get(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
        'Accept': '*/*', 'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        ...(referer ? { Referer: referer } : {}),
        ...(extraHeaders || {}),
      },
      timeout: timeoutMs,
    }, res => {
      if (res.statusCode >= 301 && res.statusCode <= 308 && res.headers.location) {
        res.resume();
        return resolve(netFetch(new URL(res.headers.location, url).href, depth + 1, referrer, timeoutMs, extraHeaders));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error('http-' + res.statusCode)); }
      const chunks = [];
      let len = 0;
      res.on('data', c => {
        len += c.length;
        if (len > 6 * 1024 * 1024) { req.destroy(); reject(new Error('too-large')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({
        contentType: String(res.headers['content-type'] || '').split(';')[0],
        base64: Buffer.concat(chunks).toString('base64'),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
  });
}

// ---------- 媒体监听陪伴（SMTC 轮询，感知网易云/爱优腾/浏览器等当前播放） ----------
let PS_MEDIA_WATCH = '';
try { PS_MEDIA_WATCH = fs.readFileSync(path.join(__dirname, 'media-watch.ps1'), 'utf8'); } catch {}
let mediaWatchOn = false, mediaTimer = null, mediaPolling = false, mediaLastKey = '';

function parseMediaStdout(stdout) {
  const lines = String(stdout || '').trim().split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (!lines.length) return null;
  return JSON.parse(lines[lines.length - 1]);
}

function broadcastMedia(state) {
  for (const w of [mainWin, petWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('ww-media', state);
  }
  // 媒体监听开启 + 设备互联就绪时，把本机媒体状态通过 relay 广播给所有已连接的手机。
  // 手机端 mediaWatch.js 会订阅 ww-link-relay，挑出 kind='media-sync' 融合到远端媒体上下文。
  if (deviceLink.state.enabled && state && typeof state === 'object') {
    try {
      for (const d of deviceLink.state.devices || []) {
        if (!d || !d.id) continue;
        deviceLink.sendEvent(d.id, 'relay', { kind: 'media-sync', payload: state }).catch(() => {});
      }
    } catch {}
  }
}

async function pollMedia() {
  if (mediaPolling || !PS_MEDIA_WATCH) return;
  mediaPolling = true;
  try {
    const r = await runPs(PS_MEDIA_WATCH, 8000);
    if (!r.ok) return;
    const state = parseMediaStdout(r.stdout);
    if (!state) return;
    const key = state.active ? [state.media.appPkg, state.media.title, state.media.state].join('|') : '__none__';
    if (key === mediaLastKey) return;
    mediaLastKey = key;
    broadcastMedia(state);
  } catch {} finally {
    mediaPolling = false;
  }
}

function setMediaWatch(on) {
  mediaWatchOn = !!on;
  if (mediaTimer) { clearInterval(mediaTimer); mediaTimer = null; }
  if (mediaWatchOn) {
    pollMedia();
    mediaTimer = setInterval(pollMedia, 3000);
  }
}

ipcMain.handle('ww-sys', async (e, op, args = {}) => {
  try {
    switch (op) {
      case 'info': {
        return {
          ok: true, device: 'windows-pc',
          os: `${os.type()} ${os.release()} (${os.arch()})`,
          hostname: os.hostname(),
          cpu: os.cpus()[0] ? os.cpus()[0].model : '',
          cores: os.cpus().length,
          memTotalGB: +(os.totalmem() / 1073741824).toFixed(1),
          memFreeGB: +(os.freemem() / 1073741824).toFixed(1),
          uptimeHours: +(os.uptime() / 3600).toFixed(1),
          home: os.homedir(),
        };
      }
      case 'run': {
        const command = String(args.command || '').trim();
        if (!command) return { ok: false, error: 'empty-command' };
        if (BLOCKED_CMD.test(command)) return { ok: false, error: 'blocked-dangerous-command' };
        return await runCmd(command);
      }
      case 'open': {
        const target = String(args.target || '').trim();
        if (!target) return { ok: false, error: 'empty-target' };
        if (/^https?:\/\//i.test(target)) { await shell.openExternal(target); return { ok: true }; }
        const err = await shell.openPath(target);
        return err ? { ok: false, error: err } : { ok: true };
      }
      case 'fetch': {
        const url = String(args.url || '').trim();
        if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'bad-url' };
        // 渲染层可指定超时（如片源「全部测连通」用 10s）；未指定时沿用原来的 25s 默认值
        const timeoutMs = Math.max(1000, Math.min(120000, Number(args.timeoutMs) || 25000));
        // 渲染层可带自定义请求头（如从 TVBox 配置导入的 per-host 专用 UA）
        const extraHeaders = sanitizeRequestHeaders(args.headers);
        try { return { ok: true, ...(await netFetch(url, 0, String(args.referrer || ''), timeoutMs, extraHeaders)) }; }
        catch (err) { return { ok: false, error: String(err && err.message || err) }; }
      }
      case 'clipboard-read':
        return { ok: true, text: clip(clipboard.readText(), 4000) };
      case 'clipboard-write':
        clipboard.writeText(String(args.text || ''));
        return { ok: true };
      case 'volume': {
        const key = { up: 175, down: 174, mute: 173 }[args.action];
        if (!key) return { ok: false, error: 'bad-action' };
        return await runCmd(`powershell -NoProfile -Command "(New-Object -ComObject WScript.Shell).SendKeys([char]${key})"`);
      }
      case 'screenshot': {
        const d = screen.getPrimaryDisplay().size;
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: d });
        if (!sources.length) return { ok: false, error: 'no-screen' };
        const file = path.join(os.tmpdir(), `wanwan-shot-${Date.now()}.png`);
        fs.writeFileSync(file, sources[0].thumbnail.toPNG());
        return { ok: true, path: file };
      }
      case 'list-dir': {
        const dir = String(args.path || os.homedir());
        const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 200);
        return { ok: true, path: dir, entries: entries.map(x => ({ name: x.name, dir: x.isDirectory() })) };
      }
      case 'read-file': {
        const file = String(args.path || '');
        const st = fs.statSync(file);
        if (st.size > 2 * 1024 * 1024) return { ok: false, error: 'file-too-large' };
        return { ok: true, path: file, text: clip(fs.readFileSync(file, 'utf8'), 8000) };
      }
      case 'active-window': {
        const ps = [
          'Add-Type @"',
          'using System;',
          'using System.Runtime.InteropServices;',
          'public class W {',
          '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
          '  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, System.Text.StringBuilder s, int n);',
          '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint p);',
          '}',
          '"@',
          '$h=[W]::GetForegroundWindow()',
          '$sb=New-Object System.Text.StringBuilder 512',
          '[W]::GetWindowText($h,$sb,512)|Out-Null',
          '$procId=0',
          '[W]::GetWindowThreadProcessId($h,[ref]$procId)|Out-Null',
          '$proc=(Get-Process -Id $procId -ErrorAction SilentlyContinue).ProcessName',
          'Write-Output ($sb.ToString() + "|" + $proc)',
        ].join('\r\n');
        const psFile = path.join(os.tmpdir(), `wanwan-aw-${Date.now()}.ps1`);
        fs.writeFileSync(psFile, ps, 'utf8');
        const r = await runCmd(`powershell -NoProfile -ExecutionPolicy Bypass -File "${psFile}"`);
        try { fs.unlinkSync(psFile); } catch {}
        if (!r.ok) return r;
        const line = (r.stdout || '').trim().split('\n')[0] || '';
        const idx = line.lastIndexOf('|');
        return { ok: true, title: idx >= 0 ? line.slice(0, idx) : line, process: idx >= 0 ? line.slice(idx + 1) : '' };
      }
      case 'save-audio': {
        const data = String(args.data || '');
        if (!data) return { ok: false, error: 'empty-audio' };
        const name = String(args.name || `wanwan-rec-${Date.now()}.webm`).replace(/[^\w.\-]/g, '_');
        const file = path.join(os.tmpdir(), name);
        fs.writeFileSync(file, Buffer.from(data, 'base64'));
        return { ok: true, path: file };
      }
      case 'lock':
        return await runCmd('rundll32.exe user32.dll,LockWorkStation');
      case 'shutdown':
        return await runCmd('shutdown /s /t 10');
      case 'restart':
        return await runCmd('shutdown /r /t 10');
      case 'cancel-shutdown':
        return await runCmd('shutdown /a');
      case 'apps': {
        const ps = [
          "$keys='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
          "Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -and $_.SystemComponent -ne 1 } | Select-Object DisplayName,DisplayVersion,UninstallString,QuietUninstallString | ConvertTo-Json -Compress",
        ].join('\r\n');
        const r = await runPs(ps);
        if (!r.ok) return r;
        const apps = parseJsonOut(r.stdout).slice(0, 250).map(x => ({
          name: x.DisplayName, version: x.DisplayVersion || '',
          uninstall: x.UninstallString || '', quiet: x.QuietUninstallString || '',
        })).filter(x => x.name);
        return { ok: true, apps };
      }
      case 'uninstall': {
        let cmd = String(args.uninstall || args.command || '').trim();
        if (!cmd && args.name) {
          const ps = [
            "$keys='HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*'",
            `$n='${String(args.name).replace(/'/g, "''")}'`,
            "(Get-ItemProperty $keys -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq $n } | Select-Object -First 1).UninstallString",
          ].join('\r\n');
          const r = await runPs(ps);
          cmd = (r.stdout || '').trim();
        }
        if (!cmd) return { ok: false, error: 'no-uninstall-command' };
        if (/msiexec/i.test(cmd) && !/\/(q|passive|quiet)/i.test(cmd)) cmd += ' /passive /norestart';
        return await runCmd(cmd, 180000);
      }
      case 'install': {
        const id = String(args.id || '').trim();
        const cmd = id
          ? `winget install --id "${id.replace(/"/g, '')}" -e --accept-package-agreements --accept-source-agreements`
          : String(args.command || '').trim();
        if (!cmd) return { ok: false, error: 'empty-install' };
        return await runCmd(cmd, 300000);
      }
      case 'processes': {
        const ps = "Get-Process | Select-Object ProcessName,Id,@{N='MemMB';E={[math]::Round($_.WorkingSet64/1MB,1)}} | Sort-Object MemMB -Descending | Select-Object -First 150 | ConvertTo-Json -Compress";
        const r = await runPs(ps);
        if (!r.ok) return r;
        return { ok: true, processes: parseJsonOut(r.stdout).map(x => ({ name: x.ProcessName, pid: x.Id, memMB: x.MemMB })) };
      }
      case 'kill': {
        const pid = parseInt(args.pid, 10);
        const name = String(args.name || '').trim();
        const ps = pid > 0
          ? `Stop-Process -Id ${pid} -Force -ErrorAction Stop`
          : (name ? `Stop-Process -Name '${name.replace(/'/g, "''")}' -Force -ErrorAction Stop` : '');
        if (!ps) return { ok: false, error: 'bad-target' };
        return await runPs(ps);
      }
      case 'run-elevated': {
        const command = String(args.command || '').trim();
        if (!command) return { ok: false, error: 'empty-command' };
        if (BLOCKED_CMD.test(command)) return { ok: false, error: 'blocked-dangerous-command' };
        const enc = Buffer.from(command, 'utf16le').toString('base64');
        const ps = `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-EncodedCommand','${enc}'`;
        const r = await runPs(ps);
        return r.ok ? { ok: true, note: '已请求管理员权限执行（UAC 弹窗由用户确认），输出不回传' } : r;
      }
      case 'media-watch':
        setMediaWatch(!!args.on);
        return { ok: true, on: mediaWatchOn };
      case 'media-now': {
        if (!PS_MEDIA_WATCH) return { ok: false, active: false, error: 'script-missing' };
        try {
          const r = await runPs(PS_MEDIA_WATCH, 8000);
          if (!r.ok) return { ok: false, active: false, error: 'smtc-failed' };
          const state = parseMediaStdout(r.stdout);
          return state || { ok: false, active: false };
        } catch (err) {
          return { ok: false, active: false, error: String(err && err.message || err) };
        }
      }
      // 本机媒体控制：桌面端 WebView 直接调时走这个 op（走 media-watch.ps1 -Action）；
      // 手机端原生桥也有对应 API。设备互联场景下，对端发来的 media-command 会由
      // deviceLink.mediaController 统一处理（它也走 media-watch.ps1）。
      case 'media-control': {
        const allowed = ['status', 'play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
        const action = String(args.action || 'status');
        if (!allowed.includes(action)) return { ok: false, error: 'bad-action', allowed };
        if (!PS_MEDIA_WATCH) return { ok: false, error: 'script-missing' };
        const positionMs = Math.max(0, Math.min(24 * 3600 * 1000, Math.round(Number(args.position) || 0)));
        const script = `param($a,$p)\n& ${JSON.stringify(path.join(__dirname, 'media-watch.ps1'))} -Action $a -PositionMs $p`;
        try {
          const r = await runPs(script, 12000);
          if (!r.ok) return { ok: false, error: 'ps-failed', detail: clip(r.stderr || r.stdout, 500) };
          const state = parseMediaStdout(r.stdout);
          return state || { ok: false, active: false };
        } catch (err) {
          return { ok: false, active: false, error: String(err && err.message || err) };
        }
      }
      case 'cms-bridge-start':
        return cmsBridge.start(Number(args.port) || undefined);
      case 'cms-bridge-stop':
        return cmsBridge.stop();
      case 'cms-bridge-status':
        return cmsBridge.status();
      default:
        return { ok: false, error: 'unknown-op:' + op };
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

// ---------- 代码工作区：所有文件操作都经 CodeProjectStore 的授权根校验 ----------
ipcMain.handle('ww-code', async (event, op, args = {}) => {
  try {
    assertMainCodeSender(event);
    const store = initCodeStore();
    args = args && typeof args === 'object' ? args : {};
    switch (op) {
      case 'state':
        return codeResult(() => ({ ...store.listProjects(), ides: detectIdes(), ideChoice: codeIdeChoice, batches: store.listBatches().slice(0, 10) }));
      case 'pick-directory': {
        const parent = mainWin && !mainWin.isDestroyed() ? mainWin : BrowserWindow.fromWebContents(event.sender);
        const result = await dialog.showOpenDialog(parent || undefined, {
          title: '选择大肥鱼可以访问的代码项目',
          buttonLabel: '授权这个项目',
          properties: ['openDirectory'],
          defaultPath: args.defaultPath || path.join(__dirname, '..'),
        });
        if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true, ...store.listProjects() };
        return codeResult(() => ({ project: store.addProject(result.filePaths[0]), ...store.listProjects() }));
      }
      case 'add-project':
        return codeResult(() => ({ project: store.addProject(String(args.path || '')), ...store.listProjects() }));
      case 'remove-project':
        return codeResult(() => store.removeProject(String(args.projectId || '')));
      case 'set-active':
        return codeResult(() => store.setActive(String(args.projectId || '')));
      case 'tree':
        return codeResult(() => store.listDir(args.projectId, args.path));
      case 'read':
        return codeResult(() => store.readFile(args.projectId, args.path));
      case 'write':
        return codeResult(() => store.writeFile(args.projectId, args.path, String(args.content == null ? '' : args.content), args.expectedHash));
      case 'search':
        return codeResult(() => store.search(args.projectId, String(args.query || ''), { regex: !!args.regex, maxResults: args.maxResults }));
      case 'propose':
        return codeResult(() => ({ proposal: store.createProposal(args.projectId, Array.isArray(args.changes) ? args.changes : [], String(args.summary || '')) }));
      case 'proposal':
        return codeResult(() => ({ proposal: store.getProposal(String(args.id || '')) }));
      case 'proposals':
        return codeResult(() => ({ proposals: store.listProposals().slice(0, 30) }));
      case 'reject-proposal':
        return codeResult(() => ({ proposal: store.rejectProposal(String(args.id || '')) }));
      case 'apply-proposal': {
        const result = codeResult(() => store.applyProposal(String(args.id || '')));
        if (result.ok) {
          broadcastCodeState({ type: 'proposal-applied', id: args.id, result, at: Date.now() });
          result.batches = store.listBatches().slice(0, 10);
        }
        return result;
      }
      case 'undo': {
        const result = codeResult(() => store.undoBatch(String(args.batchId || '')));
        if (result.ok) broadcastCodeState({ type: 'undo', batchId: args.batchId, at: Date.now() });
        return result;
      }
      case 'batches':
        return codeResult(() => ({ batches: store.listBatches().slice(0, 20) }));
      case 'run-command': {
        let project;
        try {
          project = store._requireProject(args.projectId);
          // 命令会启动 shell，确认前再解析一次真实根目录，避免授权后目录被替换成链接。
          const root = store._projectRoot(project);
          project = { ...project, path: root };
        } catch (err) { return { ok: false, code: err.code || 'project-not-found', error: err.message }; }
        return await runConfirmedCodeCommand(project, args);
      }
      case 'open-ide': {
        const project = store._requireProject(args.projectId);
        if (args.ide && args.ide !== 'auto') codeIdeChoice = String(args.ide);
        saveCodePrefs();
        const ide = findIde(args.ide || codeIdeChoice);
        if (!ide) return { ok: false, code: 'ide-not-found', error: '没有找到已安装的 IDE' };
        let filePath = '';
        let safeRel = '';
        if (args.filePath) {
          const file = store.readFile(project.id, args.filePath);
          safeRel = file.path;
          filePath = path.join(project.path, ...file.path.split('/'));
        }
        if (ide.id === 'system') {
          // 文件不交给 Windows 默认关联执行：.bat/.cmd/.exe 等可能被直接运行。
          // 对文件只在资源管理器中选中；项目目录本身仍可安全打开。
          if (filePath) shell.showItemInFolder(filePath);
          else {
            const error = await shell.openPath(project.path);
            if (error) return { ok: false, code: 'open-failed', error };
          }
          return { ok: true, requested: true, ide: ide.name, path: safeRel, revealed: !!filePath };
        }
        return await launchIde(ide, project.path, filePath, args.line);
      }
      case 'open-folder': {
        const project = store._requireProject(args.projectId);
        let target = project.path;
        if (args.filePath) {
          const file = store.readFile(project.id, args.filePath);
          target = path.dirname(path.join(project.path, ...file.path.split('/')));
        }
        const error = await shell.openPath(target);
        return error ? { ok: false, code: 'open-failed', error } : { ok: true };
      }
      case 'ide-choice':
        codeIdeChoice = String(args.ide || 'auto');
        saveCodePrefs();
        return { ok: true, ideChoice: codeIdeChoice };
      default:
        return { ok: false, code: 'unknown-op', error: `未知代码工作区操作：${op}` };
    }
  } catch (err) {
    if (err instanceof CodeError || (err && err.code)) {
      return { ok: false, code: err.code, error: err.message, ...(err.details || {}) };
    }
    return { ok: false, code: 'code-ipc-failed', error: String(err && err.message || err) };
  }
});

// ---------- MCP Client（大肥鱼里调外部工具） ----------
function initMcp() {
  if (mcp) return;
  try { mcp = new McpManager(app); } catch (e) { console.error('[MCP] init fail:', e.message); }
}

ipcMain.handle('ww-mcp', async (event, op, args = {}) => {
  initMcp();
  const allowed = [mainWin, petWin].some(w => w && !w.isDestroyed() && event.sender === w.webContents);
  if (!allowed) return { ok: false, error: 'denied' };
  if (!mcp) return { ok: false, error: 'mcp-init-failed' };
  try {
    switch (String(op || 'list')) {
      case 'list': return { ok: true, servers: mcp.listConfigs() };
      case 'add': return { ok: true, server: mcp.addServer(args) };
      case 'update': return { ok: true, server: mcp.updateServer(String(args.id || ''), args) };
      case 'delete': return { ok: true, deleted: mcp.deleteServer(String(args.id || '')) };
      case 'set-enabled': return { ok: true, server: mcp.setEnabled(String(args.id || ''), !!args.enabled) };
      case 'start': return await mcp.startServer(String(args.id || ''));
      case 'stop': return mcp.stopServer(String(args.id || ''));
      case 'list-tools': return await mcp.listAllTools();
      case 'call': return await mcp.callTool(String(args.serverId || ''), String(args.toolName || ''), args.arguments || {});
      default: return { ok: false, error: 'unknown-op' };
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开大肥鱼', click: () => showMain() },
    { label: '桌面模式', type: 'checkbox', checked: desktopMode, click: item => setDesktopMode(item.checked) },
    {
      label: '后台运行模式', type: 'checkbox', checked: backgroundMode,
      click: item => {
        setBackgroundMode(item.checked);
        if (Notification.isSupported()) {
          new Notification({
            title: '大肥鱼',
            body: backgroundMode ? '后台运行模式已开启：隐藏窗口也会继续提醒和陪伴' : '后台运行模式已关闭',
            icon: ICON,
          }).show();
        }
      },
    },
    {
      label: '后台语音陪伴', type: 'checkbox', checked: bgVoice.status().on,
      click: item => {
        Promise.resolve(item.checked ? bgVoice.start() : bgVoice.stop()).then(r => {
          if (r && r.ok === false && Notification.isSupported()) {
            new Notification({ title: '后台语音陪伴', body: bgVoiceErrorText(r.error), icon: ICON }).show();
          }
        }).catch(() => {});
      },
    },
    { type: 'separator' },
    {
      label: '片源解析桥',
      click: async () => {
        // cms-bridge-manager.status() 是同步函数（返回普通对象，不是 Promise），
        // 旧写法直接对返回值调 then，点击瞬间抛 TypeError 弹错误框。
        // 用 await 兼容同步/异步返回，并统一兜底异常，避免未捕获错误弹窗。
        try {
          const st = await cmsBridge.status();
          if (st && st.running) {
            await cmsBridge.stop();
            if (Notification.isSupported()) new Notification({ title: '片源解析桥', body: '已停止，手机端将无法取源', icon: ICON }).show();
            return;
          }
          const r = await cmsBridge.start();
          if (!r || !r.ok) {
            if (Notification.isSupported()) new Notification({ title: '片源解析桥', body: '启动失败：' + ((r && r.error) || '未知原因'), icon: ICON }).show();
            return;
          }
          const url = (r.urls && r.urls[0]) || ('http://127.0.0.1:' + r.port);
          if (Notification.isSupported()) {
            new Notification({
              title: '片源解析桥已启动',
              body: '手机端片源地址填：' + url + '/site/<站点key>/\n共 ' + r.siteCount + ' 个站点',
              icon: ICON,
            }).show();
          }
        } catch (err) {
          if (Notification.isSupported()) {
            new Notification({ title: '片源解析桥', body: '操作失败：' + String(err && err.message || err), icon: ICON }).show();
          }
        }
      },
    },
    { type: 'separator' },
    { label: '试一条提醒', click: fireTest },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
}

// 同一份 userData 只允许一个主实例，避免多个便携版同时漂移端口、覆盖设备配对配置。
const singleInstanceLock = app.requestSingleInstanceLock();
if (!singleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (event, argv) => {
    // 已经在运行时，登录项再次触发不应把用户的窗口抢到前台。
    if (Array.isArray(argv) && argv.includes('--ww-autostart')) return;
    if (mainWin && !mainWin.isDestroyed()) {
      mainBackgroundOnly = false;
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
      pushState();
    } else {
      showMain();
    }
  });
}

app.whenReady().then(() => {
  if (!singleInstanceLock) return;
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(permission === 'media' || permission === 'mediaKeySystem' || permission === 'notifications');
  });
  telegram.init();
  if (deviceLink.state.enabled) deviceLink.start().catch(() => {});
  loadState();
  loadReminders();
  if (process.env.WW_PET === '1') desktopMode = true;
  if (startedByLoginItem) {
    // 开机不抢焦点：桌面模式用户保留桌宠；后台模式创建隐藏渲染层；其余只驻留托盘。
    if (desktopMode) showPet();
    else if (backgroundMode) ensureBackgroundRenderer();
  } else if (desktopMode) showPet(); else showMain();
  tray = new Tray(ICON);
  tray.on('click', () => showMain());
  bgVoice.restore().catch(() => {});
  syncBackgroundBlocker();
  updateTrayMenu();
  setInterval(scheduler, 15000);
  if (process.env.WW_TEST_REMIND === '1') setTimeout(fireTest, 6000);
});

app.on('window-all-closed', e => { /* tray keeps her alive */ });
app.on('before-quit', () => {
  quitting = true;
  if (bgBlockerId != null) {
    try { if (powerSaveBlocker.isStarted(bgBlockerId)) powerSaveBlocker.stop(bgBlockerId); } catch {}
    bgBlockerId = null;
  }
  try { bgVoice.dispose(); } catch {}
  try { pcInput.stop(); } catch {}
  try { pcNativeCapture.stop(); } catch {}
  try { rtcPcHost.closeAll(); } catch {}
  try { mcp && mcp.stopAll(); } catch {}
});