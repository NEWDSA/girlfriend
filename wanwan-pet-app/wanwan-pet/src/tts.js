import { nativeBridge, cap } from './platform.js';
import * as nativeVoice from './native-voice.js';

const LS_KEY = 'wwp-tts';
const DEFAULTS = {
  engine: 'system',
  native: {},
  neural: { voice: '' },
  azure: { key: '', region: 'eastasia', voice: 'zh-CN-XiaoxiaoNeural' },
  edge: { voice: 'zh-CN-XiaoxiaoNeural' },
  volc: { appid: '', token: '', voice: 'zh_female_tianmeixiaoyuan_moon_bigtts', cluster: 'volcano_tts', proxy: '' },
};

export function getTtsConfig() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(LS_KEY) || '{}'); } catch {}
  return {
    engine: c.engine || 'system',
    native: { ...DEFAULTS.native, ...c.native },
    neural: { ...DEFAULTS.neural, ...c.neural },
    azure: { ...DEFAULTS.azure, ...c.azure },
    edge: { ...DEFAULTS.edge, ...c.edge },
    volc: { ...DEFAULTS.volc, ...c.volc },
  };
}

export function setTtsConfig(c) {
  try { localStorage.setItem(LS_KEY, JSON.stringify(c)); } catch {}
}

// ---------- playback ----------
const player = new Audio();
let playerUrl = null;
let unlocked = false;
let seq = 0;
let edgeWs = null;

function unlockAudio() {
  if (unlocked) return;
  unlocked = true;
  player.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
  player.play().catch(() => { unlocked = false; });
}

function playBlob(blob) {
  if (playerUrl) URL.revokeObjectURL(playerUrl);
  playerUrl = URL.createObjectURL(blob);
  player.src = playerUrl;
  return player.play();
}

export function stopTts() {
  seq++;
  try { player.pause(); } catch {}
  if (edgeWs) { try { edgeWs.close(); } catch {} edgeWs = null; }
  if (nativeBridge && nativeBridge.stopSpeak) { try { nativeBridge.stopSpeak(); } catch {} }
  nativeVoice.stopWav();
  const p = cap && cap.Plugins && cap.Plugins.TextToSpeech;
  if (p) { try { p.stop(); } catch {} }
  try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch {}
}

// ---------- system engine ----------
let sysVoice = null;
function pickSysVoice() {
  if (!('speechSynthesis' in window)) return;
  const vs = speechSynthesis.getVoices();
  const zh = vs.filter(v => /^zh|cmn/i.test(v.lang));
  sysVoice = zh.find(v => /xiaoxiao|xiaoyi|huihui|yaoyao|tingting|meijia|sinji|female|女/i.test(v.name))
    || zh.find(v => /CN|Hans/i.test(v.lang)) || zh[0] || null;
}

function webSpeak(text) {
  if (!('speechSynthesis' in window)) return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    if (sysVoice) u.voice = sysVoice;
    u.lang = (sysVoice && sysVoice.lang) || 'zh-CN';
    u.rate = 1.02; u.pitch = 1.12; u.volume = 0.9;
    speechSynthesis.speak(u);
  } catch {}
}

function systemSpeak(text) {
  if (nativeBridge && nativeBridge.speak) {
    const r = nativeBridge.speak(text);
    if (r === 'ok' || r === 'pending' || r === undefined) return true;
    console.warn('原生 TTS 不可用:', r);
    if (r === 'no-chinese') return false;
  }
  const p = cap && cap.Plugins && cap.Plugins.TextToSpeech;
  if (p) {
    try {
      p.speak({ text, lang: 'zh-CN', rate: 1.02, pitch: 1.12, volume: 0.9, category: 'ambient' })
        .catch(() => webSpeak(text));
      return true;
    } catch {}
  }
  webSpeak(text);
  return 'speechSynthesis' in window;
}

// ---------- 端侧神经（安卓系统 TTS 的高质量/神经声线，离线） ----------
let neuralApplied = null;
export function neuralAvailable() {
  return !!(nativeBridge && nativeBridge.speak && nativeBridge.ttsVoices);
}
export function neuralVoices() {
  if (!neuralAvailable()) return { ok: false, voices: [] };
  try {
    const j = JSON.parse(nativeBridge.ttsVoices());
    const voices = (j.voices || []).sort((a, b) =>
      (b.offline - a.offline) || (b.quality - a.quality) || (b.female - a.female));
    return { ok: true, current: j.current, voices };
  } catch { return { ok: false, voices: [] }; }
}
function neuralSpeak(text, cfg) {
  if (!neuralAvailable()) return false;
  const v = cfg.neural && cfg.neural.voice;
  if (v && v !== neuralApplied) {
    try { nativeBridge.ttsSetVoice(v); neuralApplied = v; } catch {}
  }
  const r = nativeBridge.speak(text);
  return r === 'ok' || r === 'pending' || r === undefined;
}

// ---------- helpers ----------
const clean = t => String(t).replace(/[…~·]/g, '，').replace(/\p{Extended_Pictographic}/gu, '').trim();
const escXml = t => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rid = () => [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

function ssml(text, voice) {
  return `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="zh-CN"><voice name="${voice}"><prosody rate="+0%" pitch="+2Hz">${escXml(text)}</prosody></voice></speak>`;
}

// crypto.subtle 在 http://局域网IP 下不可用，Edge 的令牌用纯 JS SHA-256
const SHA_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

function sha256hex(str) {
  const bytes = new TextEncoder().encode(str);
  const l = bytes.length;
  const total = (((l + 8) >> 6) + 1) << 6;
  const buf = new Uint8Array(total);
  buf.set(bytes); buf[l] = 0x80;
  const dv = new DataView(buf.buffer);
  dv.setUint32(total - 4, l * 8, false);
  let H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      const s0 = rotr(x, 7) ^ rotr(x, 18) ^ (x >>> 3);
      const s1 = rotr(y, 17) ^ rotr(y, 19) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H = [(H[0] + a) >>> 0, (H[1] + b) >>> 0, (H[2] + c) >>> 0, (H[3] + d) >>> 0,
         (H[4] + e) >>> 0, (H[5] + f) >>> 0, (H[6] + g) >>> 0, (H[7] + h) >>> 0];
  }
  return H.map(x => x.toString(16).padStart(8, '0')).join('');
}

// ---------- Azure ----------
async function azureBlob(cfg, text) {
  if (!cfg.key) throw new Error('未填 Azure Key');
  const region = (cfg.region || 'eastasia').trim();
  const res = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
    method: 'POST',
    headers: {
      'Ocp-Apim-Subscription-Key': cfg.key,
      'Content-Type': 'application/ssml+xml',
      'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
      'User-Agent': 'wanwan-pet',
    },
    body: ssml(text, cfg.voice || 'zh-CN-XiaoxiaoNeural'),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) throw new Error('Azure 返回 ' + res.status + (res.status === 401 ? '（Key 或区域不对）' : ''));
  return res.blob();
}

// ---------- Edge 免费接口 ----------
const EDGE_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';

function edgeGec() {
  let ticks = (BigInt(Date.now()) + 11644473600000n) * 10000n;
  ticks -= ticks % 3000000000n;
  return sha256hex(ticks.toString() + EDGE_TOKEN).toUpperCase();
}

async function edgeBlob(cfg, text) {
  const gec = edgeGec();
  const url = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TOKEN}&Sec-MS-GEC=${gec}&Sec-MS-GEC-Version=1-130.0.2849.68`;
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    edgeWs = ws;
    ws.binaryType = 'arraybuffer';
    const chunks = [];
    const timer = setTimeout(() => { try { ws.close(); } catch {} finish(reject, new Error('Edge 超时')); }, 15000);
    let settled = false;
    function finish(fn, v) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (edgeWs === ws) edgeWs = null;
      fn(v);
    }
    ws.onopen = () => {
      const ts = new Date().toISOString();
      ws.send(`X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        '{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}');
      ws.send(`X-RequestId:${rid()}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n` +
        ssml(text, cfg.voice || 'zh-CN-XiaoxiaoNeural'));
    };
    ws.onmessage = ev => {
      if (typeof ev.data === 'string') {
        if (ev.data.includes('Path:turn.end')) {
          try { ws.close(); } catch {}
          finish(resolve, new Blob(chunks, { type: 'audio/mpeg' }));
        }
        return;
      }
      const buf = ev.data;
      if (buf.byteLength < 2) return;
      const hlen = new DataView(buf).getUint16(0);
      const header = new TextDecoder().decode(buf.slice(2, 2 + hlen));
      if (header.includes('Path:audio')) chunks.push(buf.slice(2 + hlen));
    };
    ws.onerror = () => finish(reject, new Error('Edge 连接失败（接口可能已失效）'));
    ws.onclose = () => finish(reject, new Error('Edge 连接中断'));
  });
}

// ---------- 火山引擎 ----------
async function volcBlob(cfg, text) {
  if (!cfg.appid || !cfg.token) throw new Error('未填火山 AppID / Token');
  const body = {
    app: { appid: cfg.appid, token: cfg.token, cluster: cfg.cluster || 'volcano_tts' },
    user: { uid: 'wanwan-pet' },
    audio: { voice_type: cfg.voice || 'zh_female_tianmeixiaoyuan_moon_bigtts', encoding: 'mp3', rate: 24000 },
    request: { reqid: rid(), text, operation: 'query' },
  };
  const url = cfg.proxy ? cfg.proxy.trim().replace(/\/+$/, '') : 'https://openspeech.bytedance.com/api/v1/tts';
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer;${cfg.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch (e) {
    if (!cfg.proxy) throw new Error('火山接口浏览器直连被拦，需要代理：电脑运行 node tts-proxy.mjs 后填 http://电脑IP:8787');
    throw e;
  }
  const j = await res.json();
  if (j.code !== 3000 || !j.data) throw new Error(j.message || ('火山返回 code ' + j.code));
  const bin = atob(j.data);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: 'audio/mpeg' });
}

// ---------- 离线原生（sherpa-onnx Kokoro，安卓首次启动下载模型） ----------
export function nativeEngineReady() {
  if (!nativeVoice.nativeVoiceAvailable()) return false;
  try { return !!nativeVoice.voiceStatus().ttsReady; } catch { return false; }
}

/** 合成并直接播放；返回 {path, durationMs}，失败抛错。 */
export async function speakNative(text) {
  const r = await nativeVoice.synthesize(text);
  nativeVoice.playWav(r.id, r.path);
  return r;
}

// ---------- public API ----------
function synth(cfg, text) {
  if (cfg.engine === 'azure') return azureBlob(cfg.azure, text);
  if (cfg.engine === 'edge') return edgeBlob(cfg.edge, text);
  if (cfg.engine === 'volc') return volcBlob(cfg.volc, text);
  return null;
}

export async function speakText(raw) {
  const text = clean(raw);
  if (!text) return;
  stopTts();
  // 通话中且"保持安静"开关打开：其它语音播报一律不出声（原生侧还有兜底拦截）
  if (nativeVoice.inCall() && nativeVoice.getQuietInCall()) return;
  const my = seq;
  const cfg = getTtsConfig();
  if (cfg.engine === 'system') { systemSpeak(text); return; }
  if (cfg.engine === 'native') {
    try { await speakNative(text); return; }
    catch (e) { console.warn('离线语音不可用，回退系统语音:', e); systemSpeak(text); return; }
  }
  if (cfg.engine === 'neural') { if (neuralSpeak(text, cfg)) return; systemSpeak(text); return; }
  try {
    const blob = await synth(cfg, text);
    if (my !== seq) return;
    await playBlob(blob);
  } catch (e) {
    console.warn('云端 TTS 失败，回退系统语音:', e);
    if (my === seq) systemSpeak(text);
  }
}

export async function testTts(cfg, text = '你好呀，我是大肥鱼。今天也要开开心心的。') {
  const t = clean(text);
  stopTts();
  const NO_ZH = '系统语音引擎没有中文语音数据。请在系统设置 → 文本转语音(TTS) 里安装中文语音，或改用 Edge 免费接口';
  if (cfg.engine === 'system') {
    return systemSpeak(t) ? { ok: true, msg: '系统语音试听中' } : { ok: false, msg: NO_ZH };
  }
  if (cfg.engine === 'native') {
    try { await speakNative(t); return { ok: true, msg: '离线中文女声试听中（无需联网）' }; }
    catch (e) { return systemSpeak(t) ? { ok: true, msg: '离线模型未就绪，已用系统语音：' + (e.message || e) } : { ok: false, msg: String(e.message || e) }; }
  }
  if (cfg.engine === 'neural') {
    if (neuralSpeak(t, cfg)) return { ok: true, msg: '端侧神经语音试听中（离线）' };
    return systemSpeak(t) ? { ok: true, msg: '此设备没有端侧声线，已用系统语音' } : { ok: false, msg: NO_ZH };
  }
  try {
    const blob = await synth(cfg, t);
    await playBlob(blob);
    return { ok: true, msg: '云端语音连接成功' };
  } catch (e) {
    return { ok: false, msg: String(e.message || e) };
  }
}

export function initTts() {
  pickSysVoice();
  if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = pickSysVoice;
  window.addEventListener('pointerdown', unlockAudio, { once: true });
}