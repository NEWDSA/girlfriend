// 安卓原生离线语音桥：模型下载、Kokoro TTS 合成、wav 播放、双向通话、通知、心跳。
// 桌面/网页版没有 WanwanNative 桥，所有导出函数都做了可用性保护。
import { nativeBridge } from './platform.js';

const has = fn => !!(nativeBridge && typeof nativeBridge[fn] === 'function');
export function nativeVoiceAvailable() { return has('nativeVoiceStatus'); }

function parse(s) { try { return JSON.parse(s); } catch { return { ok: false, error: String(s) }; } }

// ---------- 状态与下载 ----------
export function voiceStatus() {
  if (!nativeVoiceAvailable()) return { ok: false, error: 'no-native-bridge' };
  return parse(nativeBridge.nativeVoiceStatus());
}

export function startDownload(group, mirror) {
  if (!has('startModelDownload')) return { ok: false };
  return parse(nativeBridge.startModelDownload(group || '', mirror || ''));
}

export function cancelDownload() {
  if (!has('cancelModelDownload')) return;
  try { nativeBridge.cancelModelDownload(); } catch {}
}

export function setSid(sid) {
  if (!has('setTtsSid')) return { ok: false };
  return parse(nativeBridge.setTtsSid(sid | 0));
}

const modelListeners = [];
export function onModelEvent(cb) { modelListeners.push(cb); }
window.__wanwanModelEvent = o => { for (const cb of modelListeners) { try { cb(o); } catch {} } };

// ---------- 合成与播放 ----------
const synthWaiters = new Map();
let synthSeq = 0;
window.__wanwanTtsDone = o => {
  const w = synthWaiters.get(o.id);
  if (!w) return;
  synthWaiters.delete(o.id);
  if (o.ok) w.res(o); else w.rej(new Error(o.error || 'synthesize-failed'));
};

/** 离线合成一条语音，返回 {id, path, durationMs}。 */
export function synthesize(text) {
  return new Promise((res, rej) => {
    if (!has('synthesize')) return rej(new Error('no-native-bridge'));
    const id = 's' + (++synthSeq) + '_' + Date.now();
    synthWaiters.set(id, { res, rej });
    let r;
    try { r = parse(nativeBridge.synthesize(id, text)); } catch (e) { r = { ok: false, error: String(e) }; }
    if (!r.ok) {
      synthWaiters.delete(id);
      rej(new Error(r.error || 'synthesize-rejected'));
    }
    // 兜底超时：30s 没回音按失败处理（低端机首次加载模型可能较久）
    setTimeout(() => {
      if (synthWaiters.has(id)) { synthWaiters.delete(id); rej(new Error('synthesize-timeout')); }
    }, 30000);
  });
}

const wavListeners = [];
export function onWavDone(cb) { wavListeners.push(cb); }
window.__wanwanWavDone = (id, finished) => { for (const cb of wavListeners) { try { cb(id, finished); } catch {} } };

export function playWav(id, path) {
  if (!has('playWav')) return false;
  try { nativeBridge.playWav(id, path); return true; } catch { return false; }
}

export function stopWav() {
  if (!has('stopWav')) return;
  try { nativeBridge.stopWav(); } catch {}
}

// ---------- 按住说话（聊天语音输入） ----------
export function voiceInputAvailable() { return has('startVoiceInput'); }

/** 预热 ASR 模型到 page cache，后台异步，不阻塞 UI。进入聊天页时调用。 */
export function warmupAsr() {
  if (!has('warmupAsr')) return;
  try { nativeBridge.warmupAsr(); } catch {}
}

export function startVoiceInput() {
  if (!has('startVoiceInput')) return { ok: false, error: 'no-native-bridge' };
  return parse(nativeBridge.startVoiceInput());
}

export function stopVoiceInput() {
  if (!has('stopVoiceInput')) return;
  try { nativeBridge.stopVoiceInput(); } catch {}
}

export function cancelVoiceInput() {
  if (!has('cancelVoiceInput')) return;
  try { nativeBridge.cancelVoiceInput(); } catch {}
}

let voiceInputCb = null; // 只保留最新注册的一个（防止 initChatPage + openChat 双注册导致一条 result 发两次）
export function onVoiceInputEvent(cb) { voiceInputCb = cb; }
window.__wanwanVoicePartial = t => { if (voiceInputCb) { try { voiceInputCb('partial', t); } catch {} } };
window.__wanwanVoiceResult = t => { if (voiceInputCb) { try { voiceInputCb('result', t); } catch {} } };

// ---------- 通话 ----------
export function startCall(cfg) {  if (!has('startCall')) return { ok: false, error: 'no-native-bridge' };
  return parse(nativeBridge.startCall(JSON.stringify(cfg || {})));
}

export function incomingCall(cfg) {
  if (!has('incomingCall')) return { ok: false, error: 'no-native-bridge' };
  return parse(nativeBridge.incomingCall(JSON.stringify(cfg || {})));
}

export function callStatus() {
  if (!has('callStatus')) return { ok: false };
  return parse(nativeBridge.callStatus());
}

/** 通话界面是否在前台（桌面/网页版恒为 false） */
export function inCall() {
  if (!has('callStatus')) return false;
  try { return !!callStatus().inCall; } catch { return false; }
}

// ---------- 通话时保持安静开关 ----------
export function getQuietInCall() {
  if (!has('getQuietInCall')) return true;
  try { return !!parse(nativeBridge.getQuietInCall()).on; } catch { return true; }
}

export function setQuietInCall(on) {
  if (!has('setQuietInCall')) return { ok: false };
  return parse(nativeBridge.setQuietInCall(!!on));
}

// ---------- 通知与照片 ----------
export function notifyPicture(title, body, path) {
  if (!has('notifyPicture')) return { ok: false };
  return parse(nativeBridge.notifyPicture(title, body, path));
}

export function notifyVoice(title, body, path, durationMs) {
  if (!has('notifyVoice')) return { ok: false };
  return parse(nativeBridge.notifyVoice(title, body, path, durationMs | 0));
}

export function savePhoto(dataUrl) {
  if (!has('savePhoto')) return { ok: false };
  return parse(nativeBridge.savePhoto(dataUrl));
}

// ---------- 心跳 ----------
export function setHeartbeat(on) {
  if (!has('setHeartbeat')) return { ok: false };
  return parse(nativeBridge.setHeartbeat(!!on));
}
