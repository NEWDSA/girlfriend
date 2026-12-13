const { app, BrowserWindow, WebContentsView, Tray, Menu, Notification, ipcMain, screen, shell, clipboard, desktopCapturer, nativeImage, session, net } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const https = require('https');
const http = require('http');
const { exec } = require('child_process');
const TelegramBot = require('./telegram');

const PAGE = path.join(__dirname, '..', 'wanwan-pet', 'index.html');
const ICON = path.join(__dirname, '..', 'wanwan-pet', 'assets', 'icon.png');
const PRELOAD = path.join(__dirname, 'preload.js');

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

// 桌面模式是常驻状态：去主窗口配置时只把桌宠藏起来，回来时她还在桌面上
let desktopMode = false;
const stateFile = () => path.join(app.getPath('userData'), 'desktop-mode.json');
function loadState() {
  try { desktopMode = !!JSON.parse(fs.readFileSync(stateFile(), 'utf8')).desktop; } catch { desktopMode = false; }
}
function saveState() {
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
    fs.writeFileSync(stateFile(), JSON.stringify({ desktop: desktopMode }));
  } catch {}
}
function pushState() {
  const s = {
    desktop: desktopMode,
    pet: !!petWin && !petWin.isDestroyed() && petWin.isVisible(),
    main: !!mainWin && !mainWin.isDestroyed() && mainWin.isVisible(),
  };
  for (const w of [mainWin, petWin]) if (w && !w.isDestroyed()) w.webContents.send('ww-pet-state', s);
  if (tray) tray.setContextMenu(buildTrayMenu());
}

function createMain() {
  if (mainWin && !mainWin.isDestroyed()) return mainWin;
  mainWin = new BrowserWindow({
    width: 1120, height: 740, minWidth: 760, minHeight: 560,
    title: '晚晚', icon: ICON, autoHideMenuBar: true,
    backgroundColor: '#f1e3d3',
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#f1e3d3', symbolColor: '#7a5a48', height: 44 },
    webPreferences: { preload: PRELOAD },
  });
  mainWin.loadFile(PAGE);
  mainWin.on('closed', () => { mainWin = null; pushState(); });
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
  const notification = new Notification({ title: '晚晚', body: telegram.redact(text).slice(0, 500) });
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
  try { webWin.webContents.send('ww-browser-state', browserState()); } catch {}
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
    title: title || '晚晚 · 网页', icon: ICON, autoHideMenuBar: true,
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
  });
  wc.loadURL(url).catch(() => {});
  return { ok: true };
}

ipcMain.handle('ww-open-webpage', (event, url, title) => {
  const w = BrowserWindow.fromWebContents(event.sender);
  // 只有晚晚主界面/桌宠的预加载脚本可以打开网页，外部网页没有这个 IPC 通道。
  if (w !== mainWin && w !== petWin) return { ok: false, error: 'denied' };
  try { return openWebPageWindow(String(url || ''), String(title || '')); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
});
ipcMain.handle('ww-browser-init', event => {
  if (!webWin || event.sender !== webWin.webContents) return null;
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

function wake() {
  if (petWin && !petWin.isDestroyed()) petWin.showInactive();
  else if (mainWin && !mainWin.isDestroyed()) mainWin.show();
  else if (desktopMode) showPet();
  else showMain();
}

function fireTest() {
  wake();
  const r = remState.list.find(x => x.key === 'offwork') || remState.list[0];
  for (const w of [petWin, mainWin]) {
    if (w && !w.isDestroyed()) w.webContents.send('ww-reminder', r);
  }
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
    wake();
    for (const w of [petWin, mainWin]) {
      if (w && !w.isDestroyed()) w.webContents.send('ww-reminder', r);
    }
  }
  // 一次性提醒：到点回推给窗口让晚晚开口，触发即销账
  if (Array.isArray(remState.ones) && remState.ones.length) {
    const nowMs = Date.now();
    const due = remState.ones.filter(o => o && Number.isFinite(o.at) && o.at <= nowMs);
    if (due.length) {
      remState.ones = remState.ones.filter(o => !due.includes(o));
      saveRemindersFile();
      wake();
      for (const o of due) {
        for (const w of [petWin, mainWin]) {
          if (w && !w.isDestroyed()) w.webContents.send('ww-reminder', { key: 'one-' + o.id, body: o.msg });
        }
      }
    }
  }
}

ipcMain.on('ww-notify', (e, title, body) => {
  if (Notification.isSupported()) new Notification({ title, body, icon: ICON, silent: false }).show();
});
ipcMain.on('ww-wake', wake);
ipcMain.on('ww-set-reminders', (e, p) => {
  if (p && Array.isArray(p.list)) {
    remState = { on: p.on !== false, list: p.list, ones: Array.isArray(p.ones) ? p.ones : [] };
    saveRemindersFile();
  }
});
// 旧通道：on = 进入桌面模式；off = 只把主窗口叫出来，桌面模式本身保持不变
ipcMain.on('ww-pet-mode', (e, on) => { if (on) setDesktopMode(true); else showMain(); });
ipcMain.on('ww-set-desktop-mode', (e, on) => setDesktopMode(on));
ipcMain.on('ww-show-main', () => showMain());
ipcMain.handle('ww-get-desktop-mode', () => desktopMode);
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
  fs.writeFileSync(psFile, script, 'utf8');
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
function netFetchChromium(url, referrer = '') {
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
      if (referrer) req.setHeader('Referer', referrer);
      timer = setTimeout(() => {
        try { req.abort(); } catch {}
        finish(reject, new Error('timeout'));
      }, 25000);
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
function netFetch(url, depth = 0, referrer = '') {
  if (app.isReady() && useChromiumNet(url)) return netFetchChromium(url, referrer);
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
      },
      timeout: 20000,
    }, res => {
      if (res.statusCode >= 301 && res.statusCode <= 308 && res.headers.location) {
        res.resume();
        return resolve(netFetch(new URL(res.headers.location, url).href, depth + 1, referrer));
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
        try { return { ok: true, ...(await netFetch(url, 0, String(args.referrer || ''))) }; }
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
      default:
        return { ok: false, error: 'unknown-op:' + op };
    }
  } catch (err) {
    return { ok: false, error: String(err && err.message || err) };
  }
});

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    { label: '打开晚晚', click: () => showMain() },
    { label: '桌面模式', type: 'checkbox', checked: desktopMode, click: item => setDesktopMode(item.checked) },
    { type: 'separator' },
    { label: '试一条提醒', click: fireTest },
    { type: 'separator' },
    { label: '退出', click: () => { quitting = true; app.quit(); } },
  ]);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(permission === 'media' || permission === 'mediaKeySystem' || permission === 'notifications');
  });
  telegram.init();
  loadState();
  loadReminders();
  if (process.env.WW_PET === '1') desktopMode = true;
  if (desktopMode) showPet(); else showMain();
  tray = new Tray(ICON);
  tray.setToolTip('晚晚 · 住在桌面上的女朋友');
  tray.setContextMenu(buildTrayMenu());
  tray.on('click', () => showMain());
  setInterval(scheduler, 15000);
  if (process.env.WW_TEST_REMIND === '1') setTimeout(fireTest, 6000);
});

app.on('window-all-closed', e => { /* tray keeps her alive */ });
app.on('before-quit', () => { quitting = true; });