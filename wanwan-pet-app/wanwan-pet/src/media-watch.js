// 媒体监听陪伴：双端统一封装 + 跨端状态融合。
// 安卓走 WanwanNative 桥 + window.__wanwanMediaUpdate 回推（NotificationListener + MediaSession）；
// 桌面走 window.wanwanDesktop（Electron 主进程 SMTC 轮询推送）；网页版无底层能力，全部安全降级。
// 只消费系统公开的媒体元数据，不读取任何 App 的私有文件。
//
// 跨端融合：两端都连上网关后，本机状态会通过 relay(kind='media-sync') 广播给对方，
// 同时也会收到对方发来的 media-sync，融合到 remote 状态。AI 对话和 UI 会同时展示
// 本机 + 对方当前在看/听的内容，回答"我电脑上在看啥"这种跨端问题也能答上来。
import { isElectron, isCapApp, nativeBridge } from './platform.js';
import { onLinkMedia, relay as sendRelay, mediaStatus } from './link-media.js';

const PREF_KEY = 'wwp-media-watch';

function loadPref() {
  try { return localStorage.getItem(PREF_KEY) === '1'; } catch { return false; }
}
function savePref(on) {
  try { localStorage.setItem(PREF_KEY, on ? '1' : '0'); } catch {}
}

let watchOn = loadPref();
let current = null;       // 本机：{active, media, recvTs}
let remote = null;        // 远端（对方设备）：{active, media, recvTs, deviceLabel, fromDesktop}
const listeners = new Set();
const remoteListeners = new Set();

export function watchSupported() {
  return isElectron || (isCapApp && !!nativeBridge && !!nativeBridge.mediaWatchStatus);
}
export function watchEnabled() { return watchOn; }
export function currentMediaState() { return current; }
export function remoteMediaState() { return remote; }

/** 同时拿到本机 + 远端两份状态；至少有一端 active 时返回 { local, remote } */
export function allMediaState() {
  return { local: current, remote };
}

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
  // 本机状态变化后，通过设备互联 relay 广播给已连接的对方设备。
  // watchOn 关闭时不广播——陪伴模式关了就没必要让对方知道了。
  tryRelayLocal();
}

let lastRelayKey = '';
async function tryRelayLocal() {
  if (!watchOn) return;
  // 网页版连不上设备互联；桌面端的广播已由 main.js broadcastMedia 主动做了，
  // 这里只处理手机端→电脑端的兜底发送（MediaWatchService.evaluate() 已经在做，属于双保险）。
  if (!isCapApp) return;
  try {
    const key = current && current.active && current.media
      ? '1|' + current.media.appPkg + '|' + current.media.title + '|' + current.media.state
      : '0';
    if (key === lastRelayKey) return;  // 避免高频状态抖动时反复发
    lastRelayKey = key;
    const payload = current && current.active
      ? { active: true, media: current.media }
      : { active: false };
    // 手机端：relay(deviceId, kind, payload) → 内部走 rawSend 发 WebSocket；deviceId 传空串，
    // DeviceLinkService 不按 deviceId 过滤，直接广播给电脑端。
    await sendRelay('', 'media-sync', payload);
  } catch {}
}

// 安卓原生回推（MediaWatchService.pushToJs）
window.__wanwanMediaUpdate = state => applyState(state);

// 桌面主进程推送（ww-media）
if (isElectron && window.wanwanDesktop && typeof window.wanwanDesktop.onMediaUpdate === 'function') {
  try { window.wanwanDesktop.onMediaUpdate(s => applyState(s)); } catch {}
}

// ============ 跨端：订阅对方发来的 media-sync relay ============
try {
  onLinkMedia(msg => {
    if (!msg) return;
    // 旧版协议：relay({kind:'media-sync', payload})；新版：顶层 media-result/media-state
    let kind = msg.kind || (msg.type === 'relay' && msg.payload ? msg.kind : '');
    let payload = null;
    if (msg.type === 'relay' && msg.kind === 'media-sync') payload = msg.payload;
    else if (msg.type === 'media-state') payload = msg.state || { active: false };
    if (!payload) return;
    applyRemoteState(payload, msg);
  });
} catch {}

function applyRemoteState(payload, msg) {
  payload = payload || {};
  const prevKey = remote ? (remote.active ? '1|' + (remote.media?.appPkg || '') + '|' + (remote.media?.title || '') + '|' + (remote.media?.state || '') : '0') : '__absent__';
  const newKey = payload.active && payload.media
    ? '1|' + (payload.media.appPkg || '') + '|' + (payload.media.title || '') + '|' + (payload.media.state || '')
    : '0';
  if (prevKey === newKey) return;  // 同样的状态不重复广播
  const state = {
    active: !!payload.active,
    media: payload.active && payload.media ? normalize(payload.media) : null,
    recvTs: Date.now(),
    fromDesktop: !!msg?.fromDesktop,
    deviceLabel: msg?.deviceLabel || '',
  };
  remote = state;
  for (const cb of remoteListeners) { try { cb(state); } catch {} }
}

// 主动请求一次远端状态快照（走 media-command 通路拿到对方当前媒体会话）。
// 设备互联刚建立时可能还没收到对方的主动广播，调一下这个能立刻有状态。
export async function refreshRemote() {
  if (!isElectron && !isCapApp) return remote;
  try {
    const r = await mediaStatus('status', 0);
    if (r && r.ok && r.state) applyRemoteState({ active: true, media: r.state }, {});
    else if (r && r.ok && !r.active) applyRemoteState({ active: false }, {});
    return remote;
  } catch { return remote; }
}

export function onUpdate(cb) {
  listeners.add(cb);
  return () => { listeners.delete(cb); };
}

export function onRemoteUpdate(cb) {
  remoteListeners.add(cb);
  return () => { remoteListeners.delete(cb); };
}

/** 主动查一次快照并刷新本机状态；返回授权/活跃信息 */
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

/** 本机媒体控制（play-pause/play/pause/next/previous/seek）。
 * 桌面端走 ww-sys media-control → media-watch.ps1 -Action；
 * 安卓走 nativeBridge.linkMedia → MediaWatchService.control（带 deviceLink 回传最新快照）。
 * 成功时会自动 applyState 刷新本机状态。 */
export async function mediaControl(action, positionMs = 0) {
  const ALLOWED = ['status', 'play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
  if (!ALLOWED.includes(action)) return { ok: false, error: 'bad-action', allowed: ALLOWED };
  try {
    if (isElectron && window.wanwanDesktop?.mediaControl) {
      const r = await window.wanwanDesktop.mediaControl(action, positionMs);
      if (r && typeof r === 'object') applyState(r);
      return r;
    }
    if (isCapApp && nativeBridge?.linkMedia) {
      // 手机端本机控制和远端控制走同一个 MediaWatchService.control
      const raw = nativeBridge.linkMedia(action, Math.round(positionMs));
      const r = (typeof raw === 'string' ? JSON.parse(raw) : raw) || { ok: false };
      // mediaStatus('play-pause') 会返回 { ok, error }，不含 state；control('play-pause') 会返回 { ok, state: {...} }
      if (r.state) applyState({ active: true, media: r.state });
      return r;
    }
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  return { ok: false, error: 'unsupported' };
}

/** 通过设备互联控制对方设备的媒体。
 * 桌面端：发 media-command 到在线手机（走 send-media-command op → DeviceLinkServer.sendEvent 到手机 WebSocket → 手机 DeviceLinkService 已加 media-command 分支）。
 * 手机端：本机控制（电脑控手机的通路已打通，手机控电脑需要 DeviceLinkService 暴露发 media-command 的桥方法）。
 * 真实执行结果靠对端回 media-state 或 media-sync relay 异步更新 remote 状态。 */
export async function remoteMediaControl(action, positionMs = 0) {
  const ALLOWED = ['status', 'play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
  if (!ALLOWED.includes(action)) return { ok: false, error: 'bad-action' };
  try {
    if (isElectron && window.wanwanDesktop?.link) {
      // 取第一个在线手机设备（DeviceLinkServer.state.devices）
      const status = await window.wanwanDesktop.link('status');
      const dev = (status?.devices || []).find(d => d && d.id && d.online);
      if (!dev) return { ok: false, error: 'no-online-device', note: '电脑端没有连接的手机' };
      // fire-and-forget，结果靠 media-state / media-sync relay 异步更新
      return await window.wanwanDesktop.link('send-media-command', {
        deviceId: dev.id, action, args: { position: positionMs },
      });
    }
    // 手机端：暂时 fallback 为本机控制
    if (isCapApp) return mediaControl(action, positionMs);
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
  return { ok: false, error: 'unsupported' };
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

function _buildLines(prefix, m, pos, dur, isVideo, advice = true) {
  const lines = [prefix];
  const what = isVideo
    ? `${m.title}（${m.appName}）`
    : `《${m.title}》` + (m.artist ? ` - ${m.artist}` : '') + `（${m.appName}）`;
  lines.push('- 内容：' + what);
  if (!isVideo && m.album) lines.push('- 专辑：' + m.album);
  const progress = pos && dur ? `（${pos}/${dur}）` : '';
  lines.push('- 状态：' + (STATE_TEXT[m.state] || '状态未知') + progress);
  if (advice) {
    if (isVideo) {
      lines.push('- 陪他看剧时不要剧透，顺着当前剧情和氛围自然聊天；他问在看什么、看到哪儿了时，依据上面的信息直接回答。');
    } else {
      lines.push('- 可以自然聊这首歌或歌手、轻声陪他听；他问在听什么歌时，依据上面的信息直接回答，没给出的信息不要编造。');
    }
    if (m.state === 'paused' || m.state === 'stopped') {
      lines.push(`- 当前${isVideo ? '视频' : '音乐'}${m.state === 'paused' ? '正暂停' : '已停止'}，可以自然关心一下他是不是忙别的去了。`);
    }
  }
  return lines;
}

/** 注入 LLM 系统提示词的实时媒体块；开关关闭或两端都没播放时返回空串
 *  —— 同时融合本机 + 远端（对方设备）的媒体状态 */
export function mediaContextBlock() {
  if (!watchOn) return '';
  const blocks = [];

  // 本机
  if (current && current.active && current.media) {
    const m = current.media;
    const isVideo = m.kind === 'video';
    const pos = fmtTime(livePosition());
    const dur = fmtTime(m.duration);
    const lines = _buildLines(
      (isVideo ? '【他正在看的视频 — 本机】' : '【他正在听的音乐 — 本机】'),
      m, pos, dur, isVideo, true
    );
    blocks.push(lines.join('\n'));
  }

  // 远端（对方设备）
  if (remote && remote.active && remote.media) {
    const m = remote.media;
    const isVideo = m.kind === 'video';
    const pos = fmtTime(m.position);  // 远端没实时估算，直接用快照里的
    const dur = fmtTime(m.duration);
    const deviceHint = isElectron ? '手机上' : '电脑上';
    const lines = _buildLines(
      (isVideo ? `【他正在${deviceHint}看的视频】` : `【他正在${deviceHint}听的音乐】`),
      m, pos, dur, isVideo, true
    );
    lines.unshift(`- 来源：${deviceHint}（跟本机不同步时以本机为准）`);
    blocks.push(lines.join('\n'));
  }

  if (!blocks.length) return '';
  return '\n\n' + blocks.join('\n\n');
}
