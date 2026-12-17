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
// 双通路：Android 原生桥（Sherpa-ONNX）优先；不可用时 fallback 到 Chromium Web Speech API（桌面 Electron 同款 TRAE 用的通道）。
const SR = (() => {
  try { return window.SpeechRecognition || window.webkitSpeechRecognition || null; } catch { return null; }
})();
function hasWebSpeechInput() { return !!SR; }
function hasNativeVoiceInput() { return has('startVoiceInput'); }
export function voiceInputAvailable() { return hasNativeVoiceInput() || hasWebSpeechInput(); }

let voiceInputCb = null; // 只保留最新注册的一个（防止 initChatPage + openChat 双注册导致一条 result 发两次）
export function onVoiceInputEvent(cb) { voiceInputCb = cb; }
window.__wanwanVoicePartial = t => { if (voiceInputCb) { try { voiceInputCb('partial', t); } catch {} } };
window.__wanwanVoiceResult = t => { if (voiceInputCb) { try { voiceInputCb('result', t); } catch {} } };

/** 预热 ASR 模型到 page cache。安卓原生桥有专门的 warmup；Web Speech API 首次 start 自己会加载，这里空操作。 */
export function warmupAsr() {
  if (has('warmupAsr')) { try { nativeBridge.warmupAsr(); } catch {} }
}

// ---- Web Speech API fallback ----
let _srInstance = null;
let _srRunning = false;
let _srUserIntentional = false; // 用户是否还在"按住说话"（防止 Chrome 5 秒静默自动断时丢结果）
let _srLastPartial = '';

function _startWebSpeechInput() {
  if (!SR) return { ok: false, error: 'no-speech-api' };
  try {
    const rec = new SR();
    rec.lang = 'zh-CN';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    _srInstance = rec;
    _srRunning = true;
    _srUserIntentional = true;
    _srLastPartial = '';

    rec.onstart = () => { /* 麦克风已激活 */ };
    rec.onerror = ev => {
      const code = ev && ev.error || 'unknown';
      if (code === 'no-speech') return; // 短暂静默不算错，continuous 模式自动续
      _srRunning = false; _srInstance = null; _srUserIntentional = false;
      const mapped = {
        'not-allowed': 'need-record-audio-permission',
        'service-not-allowed': 'need-record-audio-permission',
        'audio-capture': 'no-microphone',
        'aborted': 'aborted',
      }[code] || code;
      if (voiceInputCb) { try { voiceInputCb('error', mapped); } catch {} }
    };
    rec.onend = () => {
      _srRunning = false;
      if (_srUserIntentional && _srInstance === rec) {
        // 用户还按着但 Chrome 5 秒静默断了 → 自动重开续听
        try { rec.start(); _srRunning = true; } catch { _srInstance = null; _srUserIntentional = false; }
      } else {
        _srInstance = null; _srUserIntentional = false;
      }
    };
    rec.onresult = ev => {
      let partial = '', final = '';
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const r = ev.results[i];
        const txt = r[0] && r[0].transcript || '';
        if (r.isFinal) final += txt; else partial += txt;
      }
      if (partial !== _srLastPartial) {
        _srLastPartial = partial;
        if (voiceInputCb && partial) { try { voiceInputCb('partial', partial); } catch {} }
      }
      if (final && voiceInputCb) { try { voiceInputCb('result', final); } catch {} }
    };
    rec.start();
    return { ok: true };
  } catch (e) {
    _srUserIntentional = false;
    return { ok: false, error: String(e && e.message || e) };
  }
}

export function startVoiceInput() {
  if (hasNativeVoiceInput()) {
    const r = parse(nativeBridge.startVoiceInput());
    if (!r.ok && r.error === 'model-not-ready') {
      // 原生离线模型没就绪 → 降级到 Web Speech 云识别，让用户至少能先用起来
      if (hasWebSpeechInput()) return _startWebSpeechInput();
    }
    return r;
  }
  if (hasWebSpeechInput()) return _startWebSpeechInput();
  return { ok: false, error: 'no-speech-input-path' };
}

export function stopVoiceInput() {
  if (hasNativeVoiceInput()) { try { nativeBridge.stopVoiceInput(); } catch {} return; }
  _srUserIntentional = false;
  if (_srInstance && _srRunning) {
    // finalize：触发一次 result，recognition 自己会调 onend 清状态
    try { _srInstance.stop(); } catch {}
  }
}

export function cancelVoiceInput() {
  if (hasNativeVoiceInput()) { try { nativeBridge.cancelVoiceInput(); } catch {} return; }
  _srUserIntentional = false;
  if (_srInstance && _srRunning) {
    _srInstance.onresult = null; // 丢弃这一轮结果
    try { _srInstance.abort(); } catch {}
    _srRunning = false; _srInstance = null;
  }
}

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

// ---------- 通话录音与完整文字记录 ----------
const CALL_RECORD_UNAVAILABLE = 'call-record-unavailable';

function callRecordUnavailable() {
  return { ok: false, error: CALL_RECORD_UNAVAILABLE };
}

export function callRecordPref() {
  if (!nativeVoiceAvailable() || !has('callRecordPref')) return callRecordUnavailable();
  try { return parse(nativeBridge.callRecordPref()); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

export function setCallRecordPref(on) {
  if (!nativeVoiceAvailable() || !has('setCallRecordPref')) return callRecordUnavailable();
  try { return parse(nativeBridge.setCallRecordPref(!!on)); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

/** op：list/get/delete/shareText/shareAudio/play/stop；share 的 arg 不需要。 */
export function callRecordOp(op, id = '', arg = '') {
  if (!nativeVoiceAvailable() || !has('callRecordOp')) return callRecordUnavailable();
  try { return parse(nativeBridge.callRecordOp(String(op || ''), String(id || ''), String(arg == null ? '' : arg))); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

// ---------- 系统电话 / SIM 实验性代接 ----------
export function phoneSystemStatus() {
  if (!nativeVoiceAvailable() || !has('phoneSystemStatus')) {
    return { ok: false, error: 'phone-system-unavailable', telecomSupported: false };
  }
  try { return parse(nativeBridge.phoneSystemStatus()); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

export function requestPhonePermissions() {
  if (!has('requestPhonePermissions')) return false;
  try { nativeBridge.requestPhonePermissions(); return true; } catch { return false; }
}

export function setSimAutoAnswer(on) {
  if (!has('setSimAutoAnswer')) return { ok: false, error: 'unsupported' };
  try { return parse(nativeBridge.setSimAutoAnswer(!!on)); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
}

export function setTelecomIntegration(on) {
  if (!has('setTelecomIntegration')) return { ok: false, error: 'unsupported' };
  try { return parse(nativeBridge.setTelecomIntegration(!!on)); }
  catch (e) { return { ok: false, error: String(e && e.message || e) }; }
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
