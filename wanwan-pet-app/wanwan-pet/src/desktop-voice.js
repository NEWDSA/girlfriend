// 桌面端后台语音陪伴（渲染层）：主进程的 Windows 本地识别器送来文字，
// 这里走与聊天同款的 brain.chat 生成回复，再用现有 TTS 播出来。
// 窗口最小化到托盘后仍然工作，因此不依赖任何面板/气泡是否可见。
import * as brain from './brain.js';
import * as tts from './tts.js';
import { isElectron } from './platform.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const MIN_GAP_MS = 3500;      // 两句之间最短间隔，避免听写把一句话切成好几段连发
const DUP_GAP_MS = 8000;
const MIN_CHARS = 2;

const desk = isElectron ? window.wanwanDesktop : null;
const hooks = { toast: null, addMsg: null, say: null, onState: null };

let history = [];
let busy = false;
let lastAt = 0;
let lastText = '';
let noApiNoticeAt = 0;
let state = { on: false, running: false, error: '' };

export function supported() {
  return !!(desk && typeof desk.bgVoice === 'function' && typeof desk.onBgVoiceText === 'function');
}

/** 注入主界面能力：提示、聊天记录回显、气泡表情、开关状态刷新。 */
export function configureDesktopVoice(o = {}) {
  for (const k of Object.keys(hooks)) if (typeof o[k] === 'function') hooks[k] = o[k];
}

export function getBgVoiceState() { return { ...state }; }

export function describeError(code) {
  const c = String(code || '');
  if (c === 'script-missing') return '语音识别组件缺失，请重新安装大肥鱼';
  if (c.startsWith('no-zh-recognizer')) return '系统没有中文语音识别引擎，请在 Windows 设置 → 时间和语言 → 语言 里安装中文语音包';
  if (c === 'no-microphone') return '没有检测到麦克风，请检查设备后重试';
  if (c === 'start-timeout') return '语音识别启动超时，请检查麦克风后重试';
  if (c === 'spawn-failed') return '无法启动系统语音识别';
  if (c === 'denied') return '只能在大肥鱼窗口里打开这个功能';
  if (c.startsWith('process-error') || c === 'recognizer-exited') return '语音识别进程意外退出，可重新打开开关';
  return '启动失败：' + (c || '未知错误');
}

function toast(msg) { if (hooks.toast) { try { hooks.toast(msg); } catch {} } }

function applyState(s) {
  if (!s || typeof s !== 'object') return;
  const prevErr = state.error;
  state = { ...state, ...s };
  if (hooks.onState) { try { hooks.onState(state); } catch {} }
  const sw = document.getElementById('bgVoiceSwitch');
  if (sw && typeof s.on === 'boolean') sw.checked = s.on;
  if (s.error && s.error !== prevErr && !s.on) toast(describeError(s.error));
}

export async function initDesktopVoice() {
  if (!supported()) return false;
  if (typeof desk.onBgVoiceText === 'function') desk.onBgVoiceText(onText);
  if (typeof desk.onBgVoiceState === 'function') desk.onBgVoiceState(applyState);
  try { applyState(await desk.bgVoice('status')); } catch {}
  return true;
}

export async function startDesktopVoice() {
  if (!supported()) return { ok: false, error: 'unsupported' };
  const r = await desk.bgVoice('start');
  applyState(r);
  return r;
}

export async function stopDesktopVoice() {
  if (!supported()) return { ok: false, error: 'unsupported' };
  const r = await desk.bgVoice('stop');
  applyState(r);
  return r;
}

/** 她说话期间让识别器歇一下，不然自己的声音会被麦克风收回去形成循环。 */
async function waitSpeakDone(text) {
  const cfg = tts.getTtsConfig();
  const cloud = !['system', 'neural'].includes(cfg.engine);
  await sleep(700);
  const maxMs = Math.min(30000, Math.max(2500, text.length * 260 + 1500));
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const speaking = 'speechSynthesis' in window && !!speechSynthesis.speaking;
    if (cloud) { if (Date.now() - t0 >= Math.min(maxMs, text.length * 260 + 1200)) break; }
    else if (!speaking && Date.now() - t0 > 200) break;
    await sleep(200);
  }
  await sleep(350);
}

async function onText(ev) {
  const text = String(ev?.text || '').trim();
  const now = Date.now();
  if (!text || busy || !state.on || text.length < MIN_CHARS) return;
  if (ev?.confidence && ev.confidence < 0.15) return;
  if (now - lastAt < MIN_GAP_MS) return;
  if (text === lastText && now - lastAt < DUP_GAP_MS) return;
  if (!brain.apiReady()) {
    if (now - noApiNoticeAt > 60000) { noApiNoticeAt = now; toast('请先在设置页配置 AI 模型，她才能回你话'); }
    lastAt = now; lastText = text;
    return;
  }

  busy = true;
  lastAt = now;
  lastText = text;
  try {
    await desk.bgVoice('pause');
    if (hooks.addMsg) { try { hooks.addMsg(text, 'me'); } catch {} }
    history.push({ who: 'me', text });

    const r = await brain.chat(text, history.slice(0, -1).slice(-10), []);
    if (r && !r.t && (r.modelError || r.errorCode)) {
      toast(`模型没有正常回应（${String(r.errorLabel || r.modelError || '未知原因').slice(0, 80)}）`);
      return;
    }
    const reply = String(brain.cleanModelText(r?.t || '') || '').trim();
    if (!reply) return;
    history.push({ who: 'her', text: reply });
    history = history.slice(-12);
    if (hooks.addMsg) { try { hooks.addMsg(reply); } catch {} }
    if (hooks.say) { try { hooks.say(reply, r?.e || 'neutral', 5200, { noVoice: true }); } catch {} }

    await tts.speakText(reply);
    await waitSpeakDone(reply);
  } catch (e) {
    toast('她没听清：' + String(e?.message || e || '出了点问题'));
  } finally {
    busy = false;
    try { await desk.bgVoice('resume'); } catch {}
  }
}
