// 媒体监听陪伴：双端统一封装。
// 安卓走 WanwanNative 桥 + window.__wanwanMediaUpdate 回推（NotificationListener + MediaSession）；
// 桌面走 window.wanwanDesktop（Electron 主进程 SMTC 轮询推送）；网页版无底层能力，全部安全降级。
// 只消费系统公开的媒体元数据，不读取任何 App 的私有文件。
import { isElectron, isCapApp, nativeBridge } from './platform.js';

const PREF_KEY = 'wwp-media-watch';

function loadPref() {
  try { return localStorage.getItem(PREF_KEY) === '1'; } catch { return false; }
}
function savePref(on) {
  try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch {}
}

let watchOn = loadPref();
let current = null; // {active, media, recvTs}
const listeners = new Set();

export function watchSupported() {
  return isElectron || (isCapApp && !!nativeBridge && !!nativeBridge.mediaWatchStatus);
}
export function watchEnabled() { return watchOn; }
export function currentMediaState() { return current; }

function normalize(m) {
  m = m || {};
  return {
    appPkg: String(m.appPkg || ''),
    appName: String(m.appName || m.appPkg || '未知应用'),
    kind: m.kind === 'video' ? 'video' : 'music',
    title: String(m.title || '未知曲目'),
    artist: String(m.artist || ''),
    album: String(m.album || ''),
    state: ['playing', 'paused', 'stopped', 'unknown'].includes(m.state) ? m.state : 'unknown',
    position: Number.isFinite(m.position) ? m.position : -1,
    duration: Number.isFinite(m.duration) ? m.duration : -1,
    art: String(m.art || ''),
  };
}

// 原生/主进程状态统一入口：{active:false} 或 {active:true, media:{...}}
function applyState(state) {
  state = state || {};
  current = {
    active: !!state.active,
    media: state.active && state.media ? normalize(state.media) : null,
    recvTs: Date.now(),
  };
  for (const cb of listeners) { try { cb(current); } catch {} }
}

// 安卓原生回推（MediaWatchService.pushToJs）
window.__wanwanMediaUpdate = state => applyState(state);

// 桌面主进程推送（ww-media）
if (isElectron && window.wanwanDesktop && typeof window.wanwanDesktop.onMediaUpdate === 'function') {
  try { window.wanwanDesktop.onMediaUpdate(s => applyState(s)); } catch {}
}

export function onUpdate(cb) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

/** 主动查一次快照并刷新状态；返回授权/活跃信息 */
export async function watchStatus() {
  try {
    if (isElectron && window.wanwanDesktop && window.wanwanDesktop.mediaNow) {
      const s = await window.wanwanDesktop.mediaNow();
      if (s && typeof s === 'object') applyState(s);
      return { ok: true, granted: true, active: !!(s && s.active), desktop: true };
    }
    if (isCapApp && nativeBridge && nativeBridge.mediaWatchStatus) {
      const s = JSON.parse(nativeBridge.mediaWatchStatus());
      if (s && typeof s === 'object') applyState(s);
      return { ok: true, granted: !!s.granted, active: !!s.active, connected: !!s.connected };
    }
  } catch (e) {
    return { ok: false, granted: false, active: false, error: String(e && e.message || e) };
  }
  return { ok: false, granted: false, active: false, unsupported: true };
}

/** 安卓：跳系统"通知使用权"设置页；桌面无需授权 */
export function openAuth() {
  if (isCapApp && nativeBridge && nativeBridge.openMediaAuthSettings) {
    try { nativeBridge.openMediaAuthSettings(); return true; } catch { return false; }
  }
  return false;
}

export async function setWatch(on) {
  watchOn = !!on;
  savePref(watchOn);
  // 安卓：同步开关到 SharedPreferences，让 MediaWatchService 后台能读到并发通知
  if (isCapApp && nativeBridge && nativeBridge.setMediaWatchEnabled) {
    try { nativeBridge.setMediaWatchEnabled(watchOn); } catch {}
  }
  if (isElectron && window.wanwanDesktop && window.wanwanDesktop.setMediaWatch) {
    try { await window.wanwanDesktop.setMediaWatch(watchOn); } catch {}
  }
  // 安卓服务由系统绑定，授权后自动推送；打开开关时主动拉一次快照校正
  if (watchOn) watchStatus();
  return watchOn;
}

export function startWatch() { return setWatch(true); }
export function stopWatch() { return setWatch(false); }

/** 估算当前播放进度（毫秒），playing 时按接收时间线性外推 */
export function livePosition() {
  if (!current || !current.media) return -1;
  const m = current.media;
  if (m.position < 0) return -1;
  let est = m.position;
  if (m.state === 'playing') est += Date.now() - current.recvTs;
  if (m.duration > 0) est = Math.min(est, m.duration);
  return Math.max(0, est);
}

function fmtTime(ms) {
  if (!ms || ms < 0) return '';
  const total = Math.round(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m + ':' + String(s).padStart(2, '0');
}

const STATE_TEXT = { playing: '播放中', paused: '已暂停', stopped: '已停止', unknown: '状态未知' };

/** 注入 LLM 系统提示词的实时媒体块；开关关闭或无播放时返回空串 */
export function mediaContextBlock() {
  if (!watchOn || !current || !current.active || !current.media) return '';
  const m = current.media;
  const isVideo = m.kind === 'video';
  const lines = [isVideo ? '【他正在看的视频】' : '【他正在听的音乐】'];
  const what = isVideo
    ? `${m.title}（${m.appName}）`
    : `《${m.title}》` + (m.artist ? ` - ${m.artist}` : '') + `（${m.appName}）`;
  lines.push('- 内容：' + what);
  if (!isVideo && m.album) lines.push('- 专辑：' + m.album);
  const pos = fmtTime(livePosition());
  const dur = fmtTime(m.duration);
  const progress = pos && dur ? `（${pos}/${dur}）` : '';
  lines.push('- 状态：' + (STATE_TEXT[m.state] || '状态未知') + progress);
  if (isVideo) {
    lines.push('- 陪他看剧时不要剧透，顺着当前剧情和氛围自然聊天；他问在看什么、看到哪儿了时，依据上面的信息直接回答。');
  } else {
    lines.push('- 可以自然聊这首歌或歌手、轻声陪他听；他问在听什么歌时，依据上面的信息直接回答，没给出的信息不要编造。');
  }
  if (m.state === 'paused' || m.state === 'stopped') {
    lines.push(`- 当前${isVideo ? '视频' : '音乐'}${m.state === 'paused' ? '正暂停' : '已停止'}，可以自然关心一下他是不是忙别的去了。`);
  }
  return '\n\n' + lines.join('\n');
}
