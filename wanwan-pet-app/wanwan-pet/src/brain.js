import { getTools, execTool, systemPromptBlock, gameWriteEnabled } from './system.js';
import * as kb from './kb.js';
import * as life from './life.js';
import persona from '../persona.json';
import * as prompts from './prompt-center.js';
import * as skills from './skills.js';

const store = {
  get(k, d) { try { const v = localStorage.getItem('wwp-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wwp-' + k, JSON.stringify(v)); } catch {} },
};

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// 按模型名猜默认能力，用户可在设置里改
export function guessCaps(model) {
  const m = String(model || '').toLowerCase();
  const image = /(vl|vision|gpt-4o|gpt-4\.1|gpt-5|glm-4v|glm-4\.5v|gemini|claude|qvq|internvl|step-1v|doubao.*(vision|seed)|deepseek-flash|deepseek-v4-flash|o[134](?:-|$))/.test(m);
  // 模型名只能猜测多模态；工具/记忆整理是否可用最终以用户按实际服务勾选为准。
  return { image, video: image, file: true, tools: true, memory: true };
}

/**
 * local 只表示本机/自托管部署（允许空 Key、不计云端费用），不代表低能。
 * 旧版本没有 tools/memory 字段：云端沿用“可用”，本地沿用“仅短聊”的兼容默认，
 * 用户可在设置里按实际模型能力打开，不再由 local 强制覆盖。
 */
export function normalizeProfile(p) {
  if (!p || typeof p !== 'object') return p;
  const local = !!p.local;
  const guessed = guessCaps(p.model);
  const oldCaps = p.caps && typeof p.caps === 'object' ? p.caps : {};
  const has = k => typeof oldCaps[k] === 'boolean';
  const intField = (v, fallback, max) => {
    const n = Number.parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, n)) : fallback;
  };
  // provider: 默认自动检测；用户明确设置了就尊重
  let provider = p.provider;
  if (provider !== 'google' && provider !== 'google-interactions' && provider !== 'openai') {
    provider = detectProvider(p);
  }
  return {
    ...p,
    provider,
    // 接入来源：预设 id 表示由「选服务商快速导入」创建，空字符串表示手动填写。
    // 用于编辑弹窗还原到用户当初的接入方式，避免仅凭 base URL 误判 tab。
    presetId: p.presetId || '',
    local,
    caps: {
      image: has('image') ? oldCaps.image : guessed.image,
      video: has('video') ? oldCaps.video : guessed.video,
      file: has('file') ? oldCaps.file : true,
      tools: has('tools') ? oldCaps.tools : !local,
      memory: has('memory') ? oldCaps.memory : !local,
    },
    embedModel: String(p.embedModel || ''),
    historyLimit: intField(p.historyLimit, local ? LOCAL_MAX_HISTORY : 0, 100),
    maxTokens: intField(p.maxTokens, local ? (has('tools') && oldCaps.tools ? 1200 : LOCAL_MAX_TOKENS) : 0, 32000),
    // 本地模型请求超时（秒）：0 = 按场景默认，显式设置时钳制在 10~1800 秒。
    localTimeout: intField(p.localTimeout, 0, 1800),
    compact: typeof p.compact === 'boolean' ? p.compact : local,
    disableThinking: typeof p.disableThinking === 'boolean'
      ? p.disableThinking
      : (local || /^deepseek-(?:flash|v4-flash)/i.test(String(p.model || ''))),
  };
}

function isDeepSeekFlashModel(model) {
  return /^deepseek-(?:flash|v4-flash)/i.test(String(model || ''));
}

function privateModelBase(base) {
  return /^https?:\/\/(?:127\.|localhost(?::|\/|$)|\[::1\]|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(String(base || ''));
}

function migrateQwenLocalDefaults(list) {
  // 一次性修复早期“本地模型仍按云端完整上下文/思考模式”保存的档案。
  if (store.get('qwenReasoningFixV1', false)) return list;
  let changed = false;
  for (const p of list) {
    if (!p || !/qwen3(?:\.5)?/i.test(p.model) || !privateModelBase(p.base)) continue;
    // 只处理仍为故障默认组合的档案；用户已经显式调过任一资源参数则尊重其选择。
    const untouched = !p.local && !p.compact && !p.disableThinking && !p.historyLimit && !p.maxTokens;
    if (!untouched) continue;
    p.local = true;
    p.compact = true;
    p.disableThinking = true;
    p.historyLimit = LOCAL_MAX_HISTORY;
    p.maxTokens = LOCAL_MAX_TOKENS;
    changed = true;
  }
  if (changed) store.set('profiles', list);
  store.set('qwenReasoningFixV1', true);
  return list;
}

function migrateDeepSeekFlashThinking(list) {
  // DeepSeek V4.1-Flash 默认思考，且 reasoning 与正文共用 max_tokens：
  // 带工具时要 8000 token 会被思考吃光、正文为空、工具参数截断。新版用 thinking:{type:'disabled'} 关闭；
  // 这里对仍在用 flash 且未手动改过开关的旧档案做一次性默认关闭，用户仍可在模型设置里打开。
  if (store.get('deepseekFlashThinkingFixV1', false)) return list;
  let changed = false;
  for (const p of list) {
    if (!p || p.local) continue;
    if (!isDeepSeekFlashModel(p.model)) continue;
    if (p.disableThinking === true) continue;
    p.disableThinking = true;
    changed = true;
  }
  if (changed) store.set('profiles', list);
  store.set('deepseekFlashThinkingFixV1', true);
  return list;
}

export function getProfiles() {
  let list = store.get('profiles', null);
  if (!list) {
    list = [];
    const old = store.get('api', null);
    if (old && old.base && old.model) {
      list.push({ id: uid(), name: old.model, base: old.base, key: old.key || '', model: old.model, caps: guessCaps(old.model), embedModel: '' });
      store.set('activeProfile', list[0].id);
    }
    store.set('profiles', list);
  }
  return migrateDeepSeekFlashThinking(migrateQwenLocalDefaults(list.map(normalizeProfile)));
}

/**
 * 设置页「快速导入」预设服务商。选服务商 → 选模型 → 填 Key 即可。
 * 全部走 OpenAI 兼容 /chat/completions 协议（除 Google 原生 API）。
 * models 数组为该服务商常用模型的推荐列表；用户也可手动填写列表外的模型 ID。
 */
export const PRESET_PROVIDERS = [
  // —— 国内主流云服务商 ——
  {
    id: 'deepseek',
    label: 'DeepSeek（深度求索）',
    hint: 'platform.deepseek.com 申请 Key · 当前为 V4.1-Flash / V4-Pro，按量计费；flash 支持看图（可在编辑里手动打开）',
    provider: 'openai',
    base: 'https://api.deepseek.com/v1',
    models: [
      'deepseek-flash',       // DeepSeek-V4.1-Flash-1214，支持非思考/思考与图像理解
      'deepseek-v4-pro',      // DeepSeek-V4-Pro-0813，纯文字、思考模式
    ],
    caps: { image: false, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'zhipu',
    label: '智谱 AI（GLM）',
    hint: 'open.bigmodel.cn 申请 Key · 国产大模型',
    provider: 'openai',
    base: 'https://open.bigmodel.cn/api/paas/v4',
    models: [
      'glm-5',
      'glm-5-plus',
      'glm-4v',
      'glm-4-flash',
      'glm-4-air',
      'glm-4-long',
      'embedding-3',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: 'embedding-3',
  },
  {
    id: 'kimi',
    label: 'Moonshot Kimi（月之暗面）',
    hint: 'platform.moonshot.cn 申请 Key · 长上下文强',
    provider: 'openai',
    base: 'https://api.moonshot.cn/v1',
    models: [
      'kimi-k2-5',
      'kimi-k2',
      'moonshot-v1-128k',
      'moonshot-v1-32k',
      'moonshot-v1-8k',
    ],
    caps: { image: false, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'dashscope',
    label: '阿里通义（DashScope）',
    hint: 'dashscope.aliyun.com 申请 Key',
    provider: 'openai',
    base: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      'qwen-plus',
      'qwen-turbo',
      'qwen-max',
      'qwen-vl-plus',
      'qwen-vl-max',
      'text-embedding-v3',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: 'text-embedding-v3',
  },
  {
    id: 'tencent',
    label: '腾讯混元',
    hint: 'console.cloud.tencent.com 申请',
    provider: 'openai',
    base: 'https://hunyuan.tencentcloudapi.com',
    models: [
      'hunyuan-turbo',
      'hunyuan-standard',
      'hunyuan-lite',
      'hunyuan-vision',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'volcengine',
    label: '火山引擎豆包（ByteDance）',
    hint: 'console.volcengine.com/ark 申请 Key',
    provider: 'openai',
    base: 'https://ark.cn-beijing.volces.com/api/v3',
    models: [
      'doubao-seed-2-0-lite-250415',
      'doubao-seed-2-0-250415',
      'doubao-1.5-pro-32k-250115',
      'doubao-1.5-pro-256k-250115',
      'doubao-vision-pro-32k',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'siliconflow',
    label: '硅基流动（SiliconFlow）',
    hint: 'siliconflow.cn 聚合多模型 · 性价比高',
    provider: 'openai',
    base: 'https://api.siliconflow.cn/v1',
    models: [
      'Qwen/Qwen2.5-7B-Instruct',
      'Qwen/Qwen2.5-14B-Instruct',
      'Qwen/Qwen2.5-72B-Instruct',
      'deepseek-ai/DeepSeek-V3',
      'deepseek-ai/DeepSeek-R1',
      'Pro/moonshotai/Kimi-K2.5',
      '01-ai/Yi-VL-34B',
      'BAAI/bge-m3',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: 'BAAI/bge-m3',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter（境外聚合）',
    hint: 'openrouter.ai 一个 Key 访问上百模型',
    provider: 'openai',
    base: 'https://openrouter.ai/api/v1',
    models: [
      'openai/gpt-4o-mini',
      'openai/gpt-4o',
      'anthropic/claude-3.5-sonnet',
      'google/gemini-2.5-flash',
      'deepseek/deepseek-chat',
      'qwen/qwen2.5-72b-instruct',
    ],
    caps: { image: true, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'google',
    label: 'Google Gemini（原生 API · generateContent）',
    hint: '需科学上网 · AI Studio 申请免费 Key · 老接口但仍可用',
    provider: 'google',
    base: 'https://generativelanguage.googleapis.com',
    models: [
      'gemini-2.5-flash',
      'gemini-2.5-pro',
      'gemini-2.5-flash-preview-05-20',
      'gemini-1.5-flash',
      'gemini-1.5-pro',
    ],
    caps: { image: true, video: true, file: true, tools: true, memory: true },
    embedModel: '',
  },
  {
    id: 'google-interactions',
    label: 'Google Gemini（Interactions API · 新版）',
    hint: '需科学上网 · 2026 新接口 · 支持服务端状态和 Observable Steps',
    provider: 'google-interactions',
    base: 'https://generativelanguage.googleapis.com',
    models: [
      'gemini-3.8-flash',
      'gemini-3.8-pro',
      'gemini-3-flash-preview',
      'gemini-2.5-flash',
      'gemini-2.5-pro',
    ],
    caps: { image: true, video: true, file: true, tools: true, memory: true },
    embedModel: '',
  },
  // —— 本地 / 自托管 ——
  {
    id: 'ollama',
    label: 'Ollama（本地自托管）',
    hint: 'ollama run qwen2.5 启动 · 不走外网 · 免费',
    provider: 'openai',
    base: 'http://127.0.0.1:11434/v1',
    models: [
      'qwen2.5:7b',
      'qwen2.5:14b',
      'qwen2.5:32b',
      'llama3.1:8b',
      'deepseek-r1:7b',
      'phi3:14b',
      'bge-m3',
    ],
    caps: { image: false, video: false, file: true, tools: false, memory: false },
    embedModel: 'bge-m3',
    local: true,
  },
  {
    id: 'pocketpal',
    label: 'PocketPal（安卓本地）',
    hint: 'PocketPal App 启动 · 局域网访问',
    provider: 'openai',
    base: 'http://127.0.0.1:8080/v1',
    models: [
      'qwen3.5-4b',
      'qwen3-8b',
      'qwen2.5-7b',
      'llama3.1-8b',
    ],
    caps: { image: false, video: false, file: true, tools: false, memory: false },
    embedModel: '',
    local: true,
  },
  {
    id: 'llamacpp',
    label: 'llama.cpp / LM Studio',
    hint: '本机启动后监听 8080 端口',
    provider: 'openai',
    base: 'http://127.0.0.1:8080/v1',
    models: [
      '（看你本地加载的模型名）',
    ],
    caps: { image: false, video: false, file: true, tools: false, memory: false },
    embedModel: '',
    local: true,
  },
  // —— 通用兜底 ——
  {
    id: 'custom',
    label: '自定义（OpenAI 兼容）',
    hint: '任何走 /chat/completions 的私有部署',
    provider: 'openai',
    base: '',
    models: [],
    caps: { image: false, video: false, file: true, tools: true, memory: true },
    embedModel: '',
  },
];

/** 从 /models endpoint 拉取服务商的可用模型列表（如果支持）。 */
export async function fetchRemoteModels(cfg) {
  const p = detectProvider(cfg);
  let url;
  if (p === 'google') {
    url = 'https://generativelanguage.googleapis.com/v1beta/models';
    if (cfg.key) url += '?key=' + cfg.key;
  } else {
    url = cfg.base.replace(/\/+$/, '') + '/models';
  }
  try {
    const headers = authHeaders(cfg);
    const ctrl = new AbortController();
    const res = await withTimeout(fetch(url, { headers, signal: ctrl.signal }), 8000, () => ctrl.abort());
    if (!res.ok) return null;
    const j = await withTimeout(res.json(), 8000, () => ctrl.abort());
    const items = p === 'google' ? (j.models || []) : (j.data || []);
    return items.map(m => p === 'google' ? m.name.replace(/^models\//, '') : m.id).filter(Boolean);
  } catch { return null; }
}

export function upsertProfile(input) {
  const list = getProfiles();
  let p = input;
  if (p.id) {
    const i = list.findIndex(x => x.id === p.id);
    if (i >= 0) {
      // 允许调用方只传变更字段；能力对象也按项合并，避免旧调用把 tools/memory 抹掉。
      p = {
        ...list[i],
        ...input,
        caps: { ...(list[i].caps || {}), ...(input.caps || {}) },
      };
    }
  }
  p = normalizeProfile(p);
  if (!p.id) { p.id = uid(); list.push(p); }
  else {
    const i = list.findIndex(x => x.id === p.id);
    if (i >= 0) list[i] = p; else list.push(p);
  }
  store.set('profiles', list);
  if (!list.some(x => x.id === store.get('activeProfile', ''))) store.set('activeProfile', p.id);
  return p;
}

export function delProfile(id) {
  const list = getProfiles().filter(p => p.id !== id);
  store.set('profiles', list);
  if (store.get('activeProfile', '') === id) store.set('activeProfile', list[0] ? list[0].id : '');
  if (store.get('fallbackProfile', '') === id || store.get('fallbackProfile', '') === getActiveId()) setFallbackId('');
}

export const getActiveId = () => store.get('activeProfile', '');
export const setActiveId = id => {
  store.set('activeProfile', id);
  if (store.get('fallbackProfile', '') === id) setFallbackId('');
};
const EMPTY_API = {
  base: '', key: '', model: '', local: false,
  caps: { image: false, video: false, file: false, tools: false, memory: false },
  embedModel: '', historyLimit: 0, maxTokens: 0, compact: false, disableThinking: false,
};
export const getApi = () => getProfiles().find(p => p.id === getActiveId()) || EMPTY_API;
// 本机 llama-server / MNN 等服务通常不校验 Key，不能再强制要求 sk-…
export const profileReady = c => !!(c && c.base && c.model && (c.key || c.local));
export const apiReady = () => profileReady(getApi());
export const anyModelReady = () => profileReady(getApi());

/** 故障备用模型；只在主模型首轮请求失败时启用，不随每轮对话切换。 */
export const getFallbackId = () => store.get('fallbackProfile', '');
export function getFallbackApi() {
  const id = getFallbackId();
  // 备用只在不同于当前主模型时生效，避免自己重试自己。
  if (!id || id === getActiveId()) return null;
  const p = getProfiles().find(x => x.id === id);
  return profileReady(p) ? p : null;
}
export function setFallbackId(id) { store.set('fallbackProfile', id || ''); }

export function isLocalProfile(cfg) { return !!(cfg && cfg.local); }
export const LOCAL_MAX_HISTORY = 6;
export const LOCAL_TIMEOUT_MS = 180000;
export const LOCAL_TIMEOUT_MIN_SEC = 10;
export const LOCAL_TIMEOUT_MAX_SEC = 1800;
export const LOCAL_MAX_TOKENS = 512;

/** 本地模型请求超时（毫秒）：档案 localTimeout 以秒为单位；0/未设置沿用场景默认（普通 180s、带工具 300s）。 */
export function localTimeoutMs(cfg, withTools = false) {
  if (!cfg || !cfg.local) return 0;
  const n = Number.parseInt(cfg.localTimeout, 10);
  if (!Number.isFinite(n) || n <= 0) return withTools ? 300000 : LOCAL_TIMEOUT_MS;
  return Math.max(LOCAL_TIMEOUT_MIN_SEC, Math.min(LOCAL_TIMEOUT_MAX_SEC, n)) * 1000;
}

export function supportsTools(cfg) {
  return profileReady(cfg) && !!(cfg.caps && cfg.caps.tools);
}
export function supportsMemory(cfg) {
  return profileReady(cfg) && !!(cfg.caps && cfg.caps.memory);
}
function compactEnabled(cfg) {
  return !!cfg && cfg.compact === true;
}
function historyLimit(cfg) {
  const n = Number.parseInt(cfg && cfg.historyLimit, 10);
  return Number.isFinite(n) && n >= 0 ? n : (cfg && cfg.local ? LOCAL_MAX_HISTORY : 0);
}
function dailyMaxTokens(cfg, requested) {
  const n = Number.parseInt(cfg && cfg.maxTokens, 10);
  const fallback = Number(requested) > 0 ? Number(requested) : LOCAL_MAX_TOKENS;
  // maxTokens 是用户在模型设置里调节的输出 Token 上限：
  // >0 时直接生效（调大或调小都可以），0 表示按聊天/主动消息等场景默认值。
  if (Number.isFinite(n) && n > 0) return Math.max(64, Math.min(32000, n));
  return fallback;
}
function toolMaxTokensFor(cfg, fallback = 8000) {
  // 工具参数（写小游戏/存资料）不能因为普通回复上限调小而被截断；但用户把上限调大时允许工具也用更长输出。
  const n = Number.parseInt(cfg && cfg.maxTokens, 10);
  return Number.isFinite(n) && n > fallback ? Math.min(32000, n) : fallback;
}
function isDeepSeekProfile(cfg) {
  const m = String(cfg && cfg.model || '').toLowerCase();
  const b = String(cfg && cfg.base || '').toLowerCase();
  return /deepseek/.test(m) || /deepseek/.test(b);
}
function isReasoningProfile(cfg) {
  const m = String(cfg && cfg.model || '').toLowerCase();
  return isDeepSeekProfile(cfg) || /(?:reasoner|reasoning|thinking|qwq|(?:^|[\/_.-])o[134](?:$|[\/_.-])|\br1\b)/.test(m);
}
function thinkingDisabled(cfg) {
  return !!cfg && cfg.disableThinking === true;
}

function errorDetailText(e) {
  const raw = String((e && e.detail) || '').trim();
  if (!raw) return '';
  try {
    const j = JSON.parse(raw);
    const m = (j && j.error && (j.error.message || j.error)) || j.message || j.msg || '';
    if (m) return String(typeof m === 'string' ? m : JSON.stringify(m)).replace(/\s+/g, ' ').slice(0, 160);
  } catch {}
  return raw.replace(/\s+/g, ' ').slice(0, 120);
}
function describeModelError(e) {
  const status = Number(e && e.status) || 0;
  const detail = errorDetailText(e);
  if (e && e.code === 'paid-budget') return { code: 'paid-budget', label: '本月付费请求已达上限', detail };
  if (status) {
    const hint = (status === 401 || status === 403) ? 'API Key 无效或没有权限'
      : status === 402 ? '账户余额 / 额度不足'
      : status === 404 ? '模型名或接口地址不对'
      : status === 429 ? '请求太频繁或被限流'
      : status >= 500 ? '模型服务暂时不可用'
      : '请求参数被接口拒绝';
    return { code: 'http-' + status, label: `HTTP ${status} · ${hint}`, detail };
  }
  if (e && e.name === 'AbortError') return { code: 'timeout', label: '请求超时', detail };
  if (e && e.message === 'empty') return { code: 'empty-response', label: '模型没有返回正式正文（可能思考占满了输出额度）', detail };
  return { code: 'network', label: '网络或接口异常', detail: detail || String((e && e.message) || e || '').slice(0, 120) };
}

function messageContentText(content) {
  if (typeof content === 'string') return content;
  if (typeof content === 'number') return String(content);
  if (Array.isArray(content)) {
    return content.map(part => {
      if (!part || typeof part !== 'object') return '';
      // reasoning_content/thought 等字段不是给用户看的正式回复。
      if (part.type && /reason|think|analysis/i.test(String(part.type))) return '';
      return typeof part.text === 'string' ? part.text : '';
    }).join('');
  }
  if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
  return '';
}

const FINAL_ANSWER_RE = /(?:final\s+(?:response|answer)|answer\s*here|最终\s*(?:回复|回答|答案)|正式回复)[\s*#]*[：:]\s*/i;
const PLAIN_REASONING_RE = /^[\s*#-]*(?:(?:thinking|reasoning|analysis)\s+process|analyze\s+the\s+request|思考过程|推理过程|分析过程)[\s*#]*[：:]/i;
const PROMPT_ECHO_RE = /(?:【底层设定·最高优先级】|【你此刻的状态】|【知识库检索结果】|<\|im_start\|>\s*system|^\s*你是大肥鱼|你有自己的一天：每天在屏幕里游来游去|规则：只输出中文回复本身|记得下面["“]记忆["”]里关于主人的事)/i;

/**
 * 本地 llama.cpp/PocketPal 的部分模板会把推理直接塞进 content，甚至没有 <think> 标签。
 * 只提取正式回答；如果整段都是未完成的推理，则返回空串，交给上层重试/换通道。
 */
export function cleanModelText(content) {
  let text = messageContentText(content).replace(/\r\n/g, '\n').trim();
  if (!text) return '';

  // 极少数模板不应用 chat template，而是把 <|im_start|>system … assistant 一并续写到结果里。
  const imAssistant = [...text.matchAll(/<\|im_start\|>\s*assistant\s*\n?([\s\S]*?)(?=<\|im_end\|>|$)/gi)];
  if (imAssistant.length) text = imAssistant[imAssistant.length - 1][1].trim();

  // 完整或未闭合的 think/thought/analysis 块。未闭合时，块前若没有正文就不能把推理当回复。
  text = text.replace(/<(think|thinking|thought|reasoning|analysis)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const openTag = text.match(/<(think|thinking|thought|reasoning|analysis)\b[^>]*>/i);
  if (openTag && openTag.index != null) {
    const before = text.slice(0, openTag.index).trim();
    text = before;
  }

  // Qwen 某些 GGUF/模板会输出 "Thinking Process: … Final Response: …" 而不带标签。
  if (PLAIN_REASONING_RE.test(text)) {
    const finals = [...text.matchAll(new RegExp(FINAL_ANSWER_RE.source, 'gi'))];
    text = finals.length ? text.slice(finals[finals.length - 1].index + finals[finals.length - 1][0].length) : '';
  }

  // 模型把系统提示词当作续写内容时，不把整段提示词显示成她的回复。
  if (PROMPT_ECHO_RE.test(text)) {
    const finals = [...text.matchAll(new RegExp(FINAL_ANSWER_RE.source, 'gi'))];
    text = finals.length ? text.slice(finals[finals.length - 1].index + finals[finals.length - 1][0].length) : '';
  }

  return text
    .replace(/<\|im_end\|>|<\|endoftext\|>|<\|eot_id\|>/gi, '')
    .replace(/^\s*(?:assistant|latex)\s*\n+/i, '')
    .trim();
}

// ---------- 付费请求预算（可选，0 = 不限） ----------
export function getPaidLimit() {
  const direct = store.get('paidLimit', null);
  const value = direct == null ? store.get('routing', null)?.paidLimit : direct;
  return Math.max(0, parseInt(value, 10) || 0);
}

export function setPaidLimit(value) {
  const limit = Math.max(0, parseInt(value, 10) || 0);
  store.set('paidLimit', limit);
  return limit;
}

/** 向量请求只使用当前档案里明确填写的向量模型，不借用其他聊天档案。 */
export function getEmbeddingApi() {
  const p = getApi();
  return p && p.embedModel && p.base && p.model && (p.key || p.local) ? p : null;
}

/** 记忆整理也只使用当前模型，并要求用户明确开启记忆能力。 */
export function getMemoryApi() {
  const p = getApi();
  return supportsMemory(p) ? p : null;
}

function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function localPaidUsage() {
  const u = store.get('paidUsage', null);
  const month = monthKey();
  if (!u || u.month !== month) return { month, count: 0 };
  return { month, count: Math.max(0, Number(u.count) || 0) };
}

export function getPaidUsage() {
  try {
    const nb = globalThis.WanwanNative;
    if (nb && nb.getAiUsageJson) {
      const raw = nb.getAiUsageJson();
      const u = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (u && typeof u.count === 'number') return { month: u.month || monthKey(), count: u.count, limit: u.limit || 0 };
    }
  } catch {}
  return { ...localPaidUsage(), limit: getPaidLimit() };
}

export function paidRequestAllowed() {
  const limit = getPaidLimit();
  if (!limit) return true; // 0 = 不设上限；费用仍由用户的云厂商账单控制。
  return getPaidUsage().count < limit;
}

function paidBudgetError() {
  const e = new Error('本月付费对话请求已达上限');
  e.code = 'paid-budget';
  return e;
}

export function consumePaidRequest(cfg) {
  if (isLocalProfile(cfg)) return;
  if (!paidRequestAllowed()) throw paidBudgetError();
  try {
    const nb = globalThis.WanwanNative;
    if (nb && nb.consumeAiRequest) {
      const r = nb.consumeAiRequest(false);
      if (r === false || r === 'false') throw paidBudgetError();
      return;
    }
  } catch (e) {
    if (e && e.code === 'paid-budget') throw e;
  }
  const u = localPaidUsage();
  u.count += 1;
  store.set('paidUsage', u);
}

const TOOL_INTENT_RE = /(?:搜(?:一下|索)|谷歌|google|youtube|B站|bilibili|查(?:一下|查)?(?:资料|最新|新闻|天气|股价|路线|地址)|网页|链接|位置|地图|导航|打车|闹钟|提醒我|定时|倒计时|打开|关闭|调(?:大|小|亮|暗|音量|亮度)|音量|亮度|手电筒|安装|卸载|发送|发给|打(?:电话|给)|自拍|语音|文件|附件|换(?:成|个)?(?:背景|场景|天气)|背景|场景|知识库|备忘录|日程|订单|外卖|淘宝|购物|片源|爱奇艺|优酷|腾讯视频|芒果|搜狐|整理|表格|点表|敲(?:一下|敲)?屏幕|(?:写|做|生成|开发|编|来|弄|画)(?:一?[个份款张段])?[^。！？\n]{0,12}(?:游戏|小游戏|网页|页面|程序|脚本|工具|表格|文档|文件|代码|应用|小程序|动画)|(?:改|加强|升级|优化|增强|扩充)(?:一?[个份款张段点下些])?[^。！？\n]{0,12}(?:游戏|小游戏|代码|程序|网页|页面|应用|小程序|动画)|柜子|(?:写|做|编|来|弄|画|生成|开发|玩|开局)(?:一?[个局份款把盘场次点下])?[^。！？\n]{0,10}(?:贪吃蛇|打地鼠|俄罗斯方块|五子棋|井字棋|跳棋|飞行棋|象棋|围棋|数独|扫雷|消消乐|华容道|拼图|翻牌|猜数字|猜谜|成语接龙|你画我猜|真心话|大冒险|石头剪刀布|弹球|迷宫|接金币|跳一跳|2048)|(?:贪吃蛇|打地鼠|俄罗斯方块|五子棋|井字棋|跳棋|飞行棋|象棋|围棋|数独|扫雷|消消乐|华容道|拼图|翻牌|猜数字|猜谜|成语接龙|你画我猜|真心话|大冒险|石头剪刀布|弹球|迷宫|接金币|跳一跳|2048)[^。！？\n]{0,10}(?:改|加强|升级|优化|增强|加点|加[几一个点]|双[人排]|重新写|再做))/i;
const CODE_TASK_RE = /(?:改代码|修改代码|写代码|读代码|看看代码|项目代码|代码工作区|code_[a-z]|(?:修(?:复|下|一下|改)?|排查|解决)[^。！？\n]{0,16}(?:bug|报错|异常|错误)|重构|实现\s*(?:一个|这个)?\s*(?:函数|接口|页面|组件)|运行\s*(?:测试|构建|npm|node)|打开\s*(?:trae|vscode|ide))/i;

/** 主动消息通常只给一次回答机会，仅在明确要执行动作时暴露工具。 */
export function taskNeedsTools({ text = '', reason = '', withTools = false } = {}) {
  const s = String(text || '');
  return withTools === true || reason === 'kbCheck' || CODE_TASK_RE.test(s) || TOOL_INTENT_RE.test(s);
}

// 写/改游戏意图：用于给 UI 推"大肥鱼正在写游戏"的阶段进度。
// 覆盖"写个游戏""改柜子里的贪吃蛇""把柜子里的游戏加强一下"等说法；提到"柜子"也兜底算创作柜操作。
// 只用于进度提示，不决定是否走工具。
const GAME_INTENT_RE = /(?:写|做|生成|开发|编|来|弄|画|改|加强|升级|优化|增强)(?:一?[个份款张段点下些局把盘])?[^。！？\n]{0,16}(?:游戏|小游戏|贪吃蛇|打地鼠|俄罗斯方块|五子棋|井字棋|跳棋|飞行棋|象棋|围棋|数独|扫雷|消消乐|华容道|拼图|翻牌|猜数字|猜谜|成语接龙|你画我猜|真心话|大冒险|石头剪刀布|弹球|迷宫|接金币|跳一跳|2048)|(?:游戏|小游戏|柜子|贪吃蛇|打地鼠|俄罗斯方块|五子棋|井字棋|跳棋|飞行棋|象棋|围棋|数独|扫雷|消消乐|华容道|拼图|翻牌|猜数字|猜谜|成语接龙|你画我猜|真心话|大冒险|石头剪刀布|弹球|迷宫|接金币|跳一跳|2048)[^。！？\n]{0,16}(?:改|加强|升级|优化|增强|重新写|再做|再加|加点)|柜子/i;
export function isGameIntent(text = '') {
  return GAME_INTENT_RE.test(String(text || ''));
}

export function canHandleAttachments(cfg, atts = []) {
  if (!atts.length) return true;
  if (!profileReady(cfg) || !cfg.caps) return false;
  return atts.every(a => {
    if (a && a.kind === 'video') return !!(cfg.caps.video && cfg.caps.image);
    const key = a && a.kind === 'image' ? 'image' : 'file';
    return !!cfg.caps[key];
  });
}

function initialChatApi() {
  const selected = getApi();
  return profileReady(selected) ? selected : null;
}

function callConn(p) {
  return p ? {
    base: p.base.replace(/\/+$/, ''), key: p.key || '', model: p.model, local: !!p.local,
    compact: !!p.compact, disableThinking: !!p.disableThinking,
    historyLimit: p.historyLimit || 0, maxTokens: p.maxTokens || 0,
  } : null;
}

export const budgetBlockedNotice = '本月付费对话请求已到上限，这次没有调用模型。可在设置 → AI 模型 → 高级设置里调整上限。';

/**
 * Provider 识别：
 * - 'openai'                 → OpenAI 兼容协议（/chat/completions，Bearer 鉴权，messages 数组）
 * - 'google'                 → Google generateContent API（业界通用标准，不是新的 Interactions API）
 *                              端点：POST /v1beta/models/{model}:generateContent
 *                              鉴权：x-goog-api-key
 *                              请求体：{ contents: [{ role, parts: [{ text }] }], generationConfig, systemInstruction }
 *                              响应体：{ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason }] }
 * - 'google-interactions'    → Google Interactions API（2026 新接口，支持 observable steps、服务端状态管理）
 *                              端点：POST /v1beta/interactions
 *                              鉴权：x-goog-api-key
 *                              请求体：{ model, input: [...steps...], tools?, generationConfig?, store: false }
 *                              响应体：{ id, steps: [...], status }
 *                              注意：2026-05 breaking change 后，stateless 模式下要把完整历史转为 steps 数组传入 input
 * - 自动检测：base 含 'generativelanguage.googleapis.com' 或 model 含 'gemini' 时默认 google（保守行为；需要 interactions 必须显式设 provider）
 */
export function detectProvider(cfg) {
  if (cfg && cfg.provider === 'google-interactions') return 'google-interactions';
  if (cfg && cfg.provider === 'google') return 'google';
  if (cfg && cfg.provider === 'openai') return 'openai';
  const base = String(cfg?.base || '').toLowerCase();
  const model = String(cfg?.model || '').toLowerCase();
  if (base.includes('generativelanguage.googleapis.com')) return 'google';
  if (/^gemini[-_]/.test(model) || /google[-_]?gemini/.test(model)) return 'google';
  return 'openai';
}

function authHeaders(cfg) {
  const h = { 'Content-Type': 'application/json' };
  const p = detectProvider(cfg);
  if (p === 'google' || p === 'google-interactions') {
    if (cfg.key) h['x-goog-api-key'] = cfg.key;
  } else {
    if (cfg.key) h.Authorization = 'Bearer ' + cfg.key;
  }
  return h;
}

/** 把 OpenAI messages 数组转成 Google Interactions API 的 steps 数组（无状态模式，store=false）。
 * 注意：system 消息 **不进 steps 数组**，要单独放到 request 顶层 system_instruction 字符串字段。 */
function encodeInteractionsSteps(messages) {
  const steps = [];
  for (const m of messages) {
    if (!m) continue;
    const contentText = typeof m.content === 'string'
      ? m.content
      : Array.isArray(m.content)
        ? m.content.map(part => part && typeof part === 'object' ? (part.text || '') : '').join('\n')
        : String(m.content || '');

    if (m.role === 'system') {
      // system_instruction 放顶层，不做 step
      continue;
    }
    if (m.role === 'tool') {
      // 工具结果 → function_result step
      steps.push({
        type: 'function_result',
        call_id: m.tool_call_id || ('tr_' + steps.length),
        result: contentText || '（空结果）',
      });
      continue;
    }
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      // 助手发出的工具调用 → function_call step（按工具个数各一个）
      for (const tc of m.tool_calls) {
        steps.push({
          type: 'function_call',
          id: tc.id || ('fc_' + steps.length),
          name: tc.function?.name || 'unknown',
          arguments: safeParse(tc.function?.arguments) || {},
        });
      }
      // 若助手同时也输出了文本，再追加一个 model_output step
      if (contentText) {
        steps.push({ type: 'model_output', content: [{ type: 'text', text: contentText }] });
      }
      continue;
    }
    if (m.role === 'assistant') {
      steps.push({ type: 'model_output', content: [{ type: 'text', text: contentText }] });
      continue;
    }
    // user
    steps.push({ type: 'user_input', content: [{ type: 'text', text: contentText }] });
  }
  return steps;
}

function safeParse(s) {
  if (!s) return null;
  try { return JSON.parse(s); } catch { return null; }
}

/** 把 OpenAI messages 数组转成 Google generateContent 的 contents 格式。 */
function encodeRequestBody(cfg, body) {
  const p = detectProvider(cfg);
  if (p === 'google-interactions') {
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const steps = encodeInteractionsSteps(msgs);
    // 从 messages 里抽 system 消息 → 顶层 system_instruction (纯字符串,不是 content 数组)
    const systemText = msgs
      .filter(m => m && m.role === 'system')
      .map(m => typeof m.content === 'string' ? m.content : '')
      .filter(Boolean)
      .join('\n\n');
    // tools: 剥掉 OpenAI 的 { type:'function', function:{...} } 外壳
    // Interactions API tools 数组直接放裸 { type:'function', name, description, parameters }
    const tools = body.tools && body.tools.length
      ? body.tools
          .map(t => ({
            type: 'function',
            name: t?.function?.name || t?.name,
            description: t?.function?.description || t?.description || '',
            parameters: t?.function?.parameters || t?.parameters || { type: 'object', properties: {} },
          }))
          .filter(t => t.name)
      : undefined;
    const gb = {
      model: cfg.model,
      input: steps,
      store: false, // 无状态；大肥鱼自己管完整 history
    };
    if (systemText) gb.system_instruction = systemText;
    // generation_config — Interactions API 用 snake_case
    const gc = {};
    if (typeof body.temperature === 'number') gc.temperature = body.temperature;
    if (typeof body.max_tokens === 'number') gc.max_output_tokens = body.max_tokens;
    if (Object.keys(gc).length) gb.generation_config = gc;
    if (tools) gb.tools = tools;
    return gb;
  }
  if (p === 'google') {
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    // 拆出 system instruction（Google 支持单独字段）
    const systemParts = [];
    const contents = [];
    for (const m of msgs) {
      if (!m) continue;
      const text = typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map(part => part && typeof part === 'object' ? (part.text || '') : '').join('\n')
          : String(m.content || '');
      if (!text && !(m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length)) continue;

      if (m.role === 'system') {
        systemParts.push({ text });
        continue;
      }
      // OpenAI role → Google role: assistant → model, tool → model (标记为工具返回)
      let role = m.role === 'assistant' ? 'model' : m.role;
      if (m.role === 'tool') {
        // 工具结果用 model role 包装，加前缀让模型知道是工具返回
        contents.push({ role: 'model', parts: [{ text: `【工具返回 ${m.tool_call_id || ''}】\n${text}` }] });
        continue;
      }
      // 工具调用的 assistant 消息：把 tool_calls 转成文本（Google function calling 格式不同，先降级为文本标记）
      let partText = text;
      if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
        const callText = m.tool_calls.map(t => {
          const args = (t.function?.arguments || '').slice(0, 200);
          return `工具调用: ${t.function?.name}(${args})`;
        }).join('\n');
        partText = (text ? text + '\n\n' : '') + callText;
      }
      contents.push({ role, parts: [{ text: partText }] });
    }
    const gb = { contents };
    if (systemParts.length) gb.systemInstruction = { parts: systemParts };
    // generationConfig
    const gc = {};
    if (typeof body.temperature === 'number') gc.temperature = body.temperature;
    if (typeof body.max_tokens === 'number') gc.maxOutputTokens = body.max_tokens;
    if (Object.keys(gc).length) gb.generationConfig = gc;
    return gb;
  }
  return body; // openai 原样返回
}

/** 把 Google Interactions API 响应转成 OpenAI 风格 {choices:[{message,finish_reason}]}。 */
function decodeInteractionsResponse(raw) {
  if (!raw || !Array.isArray(raw.steps)) return { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'stop' }] };
  // 从 steps 里提取 model_output 的文本、和 function_call 的工具调用
  let text = '';
  const toolCalls = [];
  let finishReason = raw.status === 'requires_action' ? 'tool_calls' : 'stop';
  for (const step of raw.steps) {
    if (!step) continue;
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      text += step.content.map(c => c && c.text ? c.text : '').join('');
    } else if (step.type === 'function_call') {
      toolCalls.push({
        id: step.id || ('fc_' + toolCalls.length),
        type: 'function',
        function: {
          name: step.name || '',
          arguments: typeof step.arguments === 'string' ? step.arguments : JSON.stringify(step.arguments || {}),
        },
      });
    } else if (step.type === 'thought') {
      // 可选：以后把 thought 展示到 UI；现在先忽略
    }
  }
  // 如果 status=requires_action，即使有 model_output 也要优先返回 tool_calls（Google 可能同时给文本和函数调用）
  const hasToolCalls = toolCalls.length > 0;
  return {
    choices: [{
      message: {
        role: 'assistant',
        content: text || (hasToolCalls ? null : ''),
        tool_calls: hasToolCalls ? toolCalls : undefined,
      },
      finish_reason: hasToolCalls ? 'tool_calls' : finishReason,
    }],
  };
}

/** 把 Google generateContent 响应转成 OpenAI 风格 {choices:[{message,finish_reason}]}。 */
function decodeResponse(cfg, raw) {
  const p = detectProvider(cfg);
  if (p === 'google-interactions') return decodeInteractionsResponse(raw);
  if (p === 'google') {
    // 主格式：candidates[0].content.parts[].text + finishReason
    let text = '';
    let finishReason = 'stop';
    if (raw && Array.isArray(raw.candidates) && raw.candidates.length) {
      const c = raw.candidates[0];
      if (c && c.content && Array.isArray(c.content.parts)) {
        text = c.content.parts.map(p => p && p.text || '').join('');
      }
      if (c && c.finishReason) {
        // STOP / MAX_TOKENS / SAFETY / RECITATION 等
        finishReason = c.finishReason === 'STOP' ? 'stop' : (c.finishReason === 'MAX_TOKENS' ? 'length' : c.finishReason.toLowerCase());
      }
    }
    // 兜底：如果 candidates 拿不到，试试 response 里的 text 字段
    if (!text && raw && typeof raw.text === 'string') text = raw.text;
    // 安全拦截：Google 可能返回空 candidates 但有 promptFeedback
    if (!text && raw && raw.promptFeedback) {
      const reason = raw.promptFeedback.blockReason || 'unknown';
      text = `(被 Google 安全过滤拦截：${reason})`;
    }
    return {
      choices: [{
        message: { role: 'assistant', content: text },
        finish_reason: finishReason,
      }],
    };
  }
  return raw;
}

/** 仅在档案开启“精简上下文”时压缩提示词与历史；强模型/长上下文模型可保留完整内容。 */
function prepareMessages(messages, cfg, scene = '') {
  if (!compactEnabled(cfg) || !Array.isArray(messages)) return messages;
  // 工具调用轮次必须保持 assistant(tool_calls) → tool 结果完整配对，不能按普通聊天条数硬切。
  if (messages.some(m => m && (m.role === 'tool' || (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length)))) {
    return messages;
  }
  const system = messages.filter(m => m && m.role === 'system')
    .map(m => typeof m.content === 'string' ? m.content : '').join('\n\n');
  // 工具调用依赖完整协议；开启工具时不能把工具说明裁掉。
  const fullSystemForTools = supportsTools(cfg);
  let shortSystem = fullSystemForTools ? system : system.split('\n').filter(line =>
    /^你是大肥鱼|^现在时间：|^【通话规则|^- 每次回复|^- 你现在是|^- 主人说话可能|^- 主动聊|^- 关系亲密|^【后台/.test(line)
  ).join('\n');
  if (!shortSystem) shortSystem = '你是大肥鱼（鱼片），是主人养的 Q 版鲸鱼娘小宠物。用软糯、自然、简短的中文口语回复，每次一到两句。';
  const promptCfg = prompts.getConfig();
  if (!fullSystemForTools) {
    if (scene && promptCfg.advanced && promptCfg.core.trim()) {
      shortSystem += '\n\n【用户自定义核心人设（优先于默认身份与表达习惯）】\n'
        + promptCfg.core.slice(0, prompts.LOCAL_CORE_MAX);
    }
    if (scene) shortSystem += prompts.customBlock(scene, promptCfg, true);
    shortSystem += '\n只输出回复本身，不要解释，不要编造已经执行了操作。';
  }
  const textOf = m => {
    if (m.localContent) return m.localContent;
    if (typeof m.content === 'string') return m.content;
    if (Array.isArray(m.content)) {
      // 主模型支持图片时，content 可能是多段数组；备用本地模型只取文字并省略图片。
      return m.content.map(p => p && p.type === 'text' ? p.text : (p && p.type === 'image_url' ? '[图片未发送给本地模型]' : ''))
        .filter(Boolean).join('\n');
    }
    return '';
  };
  const rest = messages.filter(m => m && m.role !== 'system');
  // 工具调用与工具结果是一组上下文，不能只按 user/assistant 截断，否则下一轮会出现孤立 tool 消息。
  const limit = historyLimit(cfg);
  const tail = limit > 0 ? rest.slice(-limit) : rest;
  let start = 0;
  while (start < tail.length && tail[start].role === 'tool') start++;
  const recent = tail.slice(start).map(m => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: textOf(m) };
    if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) {
      return { role: 'assistant', content: textOf(m), tool_calls: m.tool_calls };
    }
    return { role: m.role, content: textOf(m) };
  }).filter(m => m.content || (m.role === 'assistant' && m.tool_calls));
  return [{ role: 'system', content: shortSystem }, ...recent];
}

function prepareRequestBody(cfg, body, scene = '') {
  const b = { ...body };
  if (compactEnabled(cfg)) {
    delete b.presence_penalty;
    delete b.frequency_penalty;
    b.messages = prepareMessages(body.messages, cfg, scene);
  }
  if (!supportsTools(cfg)) {
    delete b.tools;
    delete b.tool_choice;
  }
  const cap = Number.parseInt(cfg && cfg.maxTokens, 10);
  const toolRequest = Array.isArray(b.tools) && b.tools.length > 0;
  // maxTokens 只限制日常回复；工具参数/文件生成使用独立的长输出额度，避免 220 截断 JSON。
  if (cap > 0 && !toolRequest) b.max_tokens = Math.min(Number(b.max_tokens) || cap, cap);
  if (thinkingDisabled(cfg)) {
    if (isDeepSeekProfile(cfg)) {
      // DeepSeek V4 思考模型：reasoning_content 与正文共用 max_tokens，用 thinking.type=disabled 关闭思考。
      // 不要给 DeepSeek 发 llama.cpp / Qwen 的 reasoning_format、chat_template_kwargs、/no_think。
      b.thinking = { type: 'disabled' };
    } else {
      // llama.cpp/PocketPal 还需要 reasoning_format=auto，把推理隔离到 reasoning_content；
      // 仅发 enable_thinking=false 时，部分 GGUF 模板仍会把 Thinking Process 混入 content。
      b.reasoning_format = 'auto';
      b.chat_template_kwargs = { ...(b.chat_template_kwargs || {}), enable_thinking: false };
      if (Array.isArray(b.messages)) {
        // 某些旧模板不读取 chat_template_kwargs；/no_think 是 Qwen 用户消息里的第二道开关。
        b.messages = b.messages.map(m => m && m.role === 'system'
          ? { ...m, content: messageContentText(m.content) + '\n只输出最终回复，不要输出思考过程。' }
          : m);
        for (let i = b.messages.length - 1; i >= 0; i--) {
          const m = b.messages[i];
          if (!m || m.role !== 'user') continue;
          if (typeof m.content === 'string') b.messages[i] = { ...m, content: m.content + '\n/no_think' };
          else if (Array.isArray(m.content)) b.messages[i] = { ...m, content: [...m.content, { type: 'text', text: '\n/no_think' }] };
          break;
        }
      }
    }
  }
  if (cfg && cfg.local && compactEnabled(cfg)) {
    // 小上下文服务常见 2048/4096 n_ctx；去掉惩罚项和不必要的 OpenAI 扩展，减少 400 与噪声。
    delete b.presence_penalty;
    delete b.frequency_penalty;
  }
  return b;
}

/** 只有连接失败、超时、429、408 和 5xx 才允许换备用；400/404 多为参数或模型名问题，应走原有降档。 */
function canFailover(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  const status = Number(error.status || 0);
  return status === 408 || status === 429 || status >= 500;
}

/**
 * 超时护栏：安卓 CapacitorHttp 会把 fetch 代理到原生实现并忽略 AbortSignal，
 * 仅调用 abort() 不会让挂起的请求结束；Promise.race 在到点后强制以 AbortError 拒绝。
 */
function withTimeout(promise, ms, onTimeout) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      try { onTimeout && onTimeout(); } catch {}
      const e = new Error('timeout');
      e.name = 'AbortError';
      reject(e);
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

async function postChat(cfg, body, timeoutMs, scene = '') {
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  try {
    const p = detectProvider(cfg);
    let url;
    if (p === 'google-interactions') {
      // Interactions API：POST /v1beta/interactions（model 在 body 里）
      url = `https://generativelanguage.googleapis.com/v1beta/interactions`;
    } else if (p === 'google') {
      // 标准 generateContent API：POST /v1beta/models/{model}:generateContent
      // model 名直接拼 URL（Google 用路径参数，不是 body 里的 model 字段）
      const modelSlug = encodeURIComponent(cfg.model || '');
      url = `https://generativelanguage.googleapis.com/v1beta/models/${modelSlug}:generateContent`;
    } else {
      url = cfg.base.replace(/\/+$/, '') + '/chat/completions';
    }
    const payload = encodeRequestBody(cfg, prepareRequestBody(cfg, body, scene));
    const res = await withTimeout(fetch(url, {
      method: 'POST', headers: authHeaders(cfg),
      body: JSON.stringify(payload, (k, v) => k === 'localContent' ? undefined : v),
      signal: ctrl.signal,
    }), timeoutMs, abort);
    if (!res.ok) {
      const e = new Error('HTTP ' + res.status);
      e.status = res.status;
      e.detail = typeof res.text === 'function'
        ? await res.text().then(t => String(t || '').slice(0, 2000)).catch(() => '')
        : '';
      throw e;
    }
    const raw = await withTimeout(res.json(), timeoutMs, abort);
    return decodeResponse(cfg, raw);
  } finally {
    try { ctrl.abort(); } catch {}
  }
}

/** 原生后台与 App 内聊天始终使用同一个当前模型。 */
export function getNativePrimaryApi() {
  return getApi();
}

/** 原生后台需要的主备配置（JSON 字符串），无 Key 的本地档案也允许同步。 */
export function getNativeAiConfig() {
  const primary = getNativePrimaryApi();
  if (!profileReady(primary)) return null;
  return JSON.stringify({
    primary,
    fallback: getFallbackApi(),
    paidLimit: getPaidLimit(),
  });
}

/** 通话/后台语音只使用用户指定的故障备用模型。 */
export function getCallFallbackConfig() {
  return callConn(getFallbackApi());
}

export const getMem = () => store.get('mem', []);
export function addMem(t) {
  t = String(t || '').trim().slice(0, 80);
  if (!t) return false;
  const mem = getMem();
  if (mem.some(m => m.t === t)) return false;
  mem.push({ t, at: Date.now() });
  while (mem.length > 60) mem.shift();
  store.set('mem', mem);
  return true;
}
export const delMem = at => store.set('mem', getMem().filter(m => m.at !== at));
export const clearMem = () => store.set('mem', []);

// 写游戏爱好单独成段：开关关闭时完全不注入，避免每轮对话/通话/后台通知都带着几千 token 的写游戏引导
function personaCore(cfg = prompts.getConfig()) {
  return prompts.resolveCore(cfg, { gameWrite: gameWriteEnabled() });
}
const VOICE_RULES = persona.voiceRules.join('\n');
const NOTIFICATION_RULES = persona.notificationRules.join('\n');

function timeContext() {
  const d = new Date();
  return `现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * 同步给安卓原生后台 Service 的完整人设与上下文。
 * 原生 WebView 被回收后无法执行 JS，所以这里必须把最终提示词快照存入 SharedPreferences。
 */
export function getNativePersonaSync() {
  const prompt = prompts.getConfig();
  return JSON.stringify({
    version: 2,
    core: personaCore(),
    prompt,
    telegramCustom: prompts.customBlock('telegram', prompt),
    voiceRules: VOICE_RULES,
    notificationRules: NOTIFICATION_RULES,
    time: timeContext(),
    gameWrite: gameWriteEnabled(),
    context: life.herContext({ passive: true }),
    at: Date.now(),
  });
}

/** 通话/后台语音共用的口语化人设（通话另保留原来的识别容错与短句规则） */
function callPersonaRules(cfg = prompts.getConfig()) {
  if (cfg.advanced && cfg.core.trim()) return personaCore(cfg);
  return personaCore(cfg).split('\n').slice(1).join('\n');
}

function systemPrompt(kbHits = [], cfg = prompts.getConfig(), contextText = '', toolsEnabled = true) {
  const d = new Date();
  const kbBlock = kbHits.length
    ? '\n\n【知识库检索结果】下面是从他的知识库里检索到的相关资料。回答相关问题时优先参考这些资料，用你自己的口吻自然转述；资料里没有的不要编造，可以直说资料里没提到：\n'
      + kbHits.map((h, i) => `[${i + 1}]（出自《${h.doc}》）${h.text}`).join('\n')
    : '';
  return `${personaCore(cfg)}\n\n现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    + '\n' + (contextText || life.herContext()) + kbBlock + systemPromptBlock(toolsEnabled)
    + skills.catalogBlock() + prompts.customBlock('chat', cfg);
}

function exprFor(t) {
  if (/睡|晚安|困|灯/.test(t)) return 'sleepy';
  if (/哈哈哈哈|笑死|太好玩|太好笑|哈哈哈/.test(t)) return 'laugh';
  if (/唱|歌|🎵/.test(t)) return 'sing';
  if (/气死|别理我|讨厌|恼火|我很生气|你过分/.test(t)) return 'angry';
  if (/难过|委屈|沮丧|压力大|好烦|哭|想哭|emo|崩了/.test(t)) return 'dejected';
  if (/失落|没人理|被忽略|好孤独|忘了我/.test(t)) return 'lost';
  if (/太棒了|太好了|赢|升职|成功|好消息|真厉害|庆祝/.test(t)) return 'joy';
  if (/辛苦|累|心疼|抱|别哭/.test(t)) return 'sad';
  if (/哼|生气|不许|坏|罚/.test(t)) return 'pout';
  if (/脸红|害羞|突然|不好意思|…你/.test(t)) return 'shy';
  if (/想|喜欢|爱|乖|真棒|开心|笑/.test(t)) return 'happy';
  if (/嗯…|想想|也许|可能|画/.test(t)) return 'think';
  return 'happy';
}

function userContent(text, atts, cfg) {
  let t = text || '';
  const images = [];
  const skipped = [];
  for (const a of atts) {
    const kind = a.kind === 'file' ? 'file' : (a.kind === 'video' ? 'video' : 'image');
    if (!cfg.caps || !cfg.caps[kind]) {
      skipped.push(`[${a.kind === 'file' ? '文件' : a.kind === 'video' ? '视频' : '图片'}《${a.name || '附件'}》未发送：当前模型未启用该能力]`);
      continue;
    }
    if (a.kind === 'file') t += `\n\n[文件《${a.name}》的内容${a.truncated ? '（有截断）' : ''}]\n${a.text}`;
    else if (a.kind === 'image') images.push(a.data);
    else if (a.kind === 'video') {
      if (!(cfg.caps && cfg.caps.image)) {
        skipped.push(`[视频《${a.name || '附件'}》未发送：视频抽帧还需要图片理解能力]`);
        continue;
      }
      t += `\n\n（下面 ${a.frames.length} 张图是视频《${a.name}》按时间顺序抽取的画面，时长约 ${a.duration} 秒）`;
      images.push(...a.frames);
    }
  }
  if (skipped.length) t += (t ? '\n' : '') + skipped.join('\n');
  if (!images.length) return t;
  if (!(cfg.caps && cfg.caps.image)) return t + '\n\n（当前模型不支持看图，图片没能发过去）';
  const content = [{ type: 'text', text: t || '看看这个' }];
  for (const url of images) content.push({ type: 'image_url', image_url: { url } });
  return content;
}

// 从 history 里捞用户最近"随口提的事"，兜底 facts 提取还没来得及存的内容
function extractUserMentions(history) {
  const me = history.filter(m => m.who === 'me' && !m.kind && m.text && m.text.length >= 4).slice(-8);
  if (!me.length) return '';
  // 跳过纯问句、命令句，挑陈述性的
  const pick = me.filter(m => !/^[帮给去拿把弄做看听读].*[吗呢吧？?！!]$|请问|你知道|好不好|行不行/.test(m.text)).slice(-4);
  if (!pick.length) return '';
  return '\n\n【他最近随口提的事（可能还没来得及存进长期记忆，注意记得）】\n' + pick.map(m => '- ' + m.text).join('\n');
}

export async function chat(text, history, atts = [], opts = {}) {
  const command = skills.findSkillByCommand(text);
  let skillBody = '';
  if (command && command.skill) {
    try {
      const record = await skills.getSkillBody(command.skill.id);
      skillBody = record?.body || '';
    } catch {}
  }
  if (command && command.skill && !skillBody) {
    return { t: `技能「${command.skill.name}」的正文读取失败，请在设置里重新导入或编辑一次。`, e: 'dejected', api: false };
  }
  const modelText = command?.skill ? (command.text || `请按照「${command.skill.name}」技能的说明开始。`) : text;
  const toolIntent = opts.withTools === true || !!command?.skill || taskNeedsTools({ text: modelText });
  // 游戏进度回调：opts.onProgress(stage, meta)。stage ∈ think|write|verify|repair|done。
  // 只有"写/改游戏"意图才推，避免普通聊天也被换成"正在写游戏"。
  const gameIntent = isGameIntent(modelText) && gameWriteEnabled();
  const progress = (stage, meta) => {
    if (!gameIntent || typeof opts.onProgress !== 'function') return;
    try { opts.onProgress(stage, meta || {}); } catch {}
  };
  if (gameIntent) progress('think');
  const cfg = initialChatApi();
  if (command?.skill && cfg && !supportsTools(cfg)) {
    return { t: '当前模型未开启工具调用，无法按技能说明操作。请在设置 → AI 模型 → 编辑模型里打开“工具调用”，或换一个支持工具的模型。', e: 'dejected', api: false };
  }
  if (!cfg) {
    if (command?.skill) return { t: '技能需要可用且支持工具调用的模型。请先在设置 → AI 模型里检查配置，再重新发送 /' + command.skill.name + '。', e: 'dejected', api: false };
    return null;
  }
  let kbHits = [];
  // 向量检索使用单独配置的 embedding 模型；未配置时 kb.retrieve 自动走关键词。
  try { kbHits = await kb.retrieve(modelText, getEmbeddingApi() || cfg, 4); } catch {}
  const forcedSkillBlock = command?.skill ? skills.skillBodyBlock(command.skill, skillBody) : '';
  const msgs = [{ role: 'system', content: systemPrompt(kbHits, prompts.getConfig(), '', supportsTools(cfg)) + forcedSkillBlock + extractUserMentions(history) }];
  for (const m of history.slice(-20)) {
    if (m.kind === 'call') continue; // 通话记录行不进对话上下文
    // 旧版本可能把未完成的 Thinking Process / 提示词回显存进了聊天记录。
    // 不能把这些坏回复作为 assistant 示例回灌，否则新回答会继续模仿同样格式。
    let c = m.who === 'me' ? String(m.text || '') : cleanModelText(m.text || '');
    if (m.who !== 'me' && !c) continue;
    if (m.atts && m.atts.length) c += (c ? '\n' : '') + m.atts.map(a => `[${a.kind === 'file' ? '文件' : a.kind === 'video' ? '视频' : '图片'}: ${a.name}]`).join(' ');
    msgs.push({ role: m.who === 'me' ? 'user' : 'assistant', content: c });
  }
  const currentUser = { role: 'user', content: userContent(modelText, atts, cfg) };
  if (atts.length) {
    const textOnly = { ...cfg, caps: { ...(cfg.caps || {}), image: false, video: false } };
    currentUser.localContent = userContent(modelText, atts, textOnly);
  }
  msgs.push(currentUser);
  const tools = getTools();
  let activeCfg = cfg;
  let usingFallback = false;
  let executedTools = false;
  let paidCharged = false;
  const chargedCall = async c => {
    if (!paidCharged && !isLocalProfile(c)) {
      consumePaidRequest(c);
      paidCharged = true;
    }
    return c;
  };
  // 带工具时允许长输出：send_file 写小游戏 / kb_add_entry 存资料需要几千 token，
  // 沿用 500 会把工具参数截断成非法 JSON（表现为"写不了游戏"）。纯聊天仍用 500。
  // 用户在模型设置里把输出上限调到 8000 以上时，工具输出也允许跟着调大。
  let toolMaxTokens = toolMaxTokensFor(activeCfg);
  // 小游戏启动校验失败后的自动回修：把错误 + 原代码交给模型，最多再生成 2 次。
  const MAX_GAME_REPAIRS = 2;
  let gameRepairs = 0;
  let lastGameFailure = null;
  const gameGiveUpText = () => {
    const first = lastGameFailure && Array.isArray(lastGameFailure.errors) && lastGameFailure.errors[0]
      ? String(lastGameFailure.errors[0]).slice(0, 80)
      : '启动时报错';
    // 改柜子里的旧游戏失败时，柜子里原条目还在，措辞要区分于"新建"
    if (lastGameFailure && lastGameFailure.tool === 'update_creation') {
      return `这个游戏我按你说的改了，可改完跑不起来，试了几次也没通过启动检查（${first}）。柜子里原来那版我没动，还是能玩的，等我换个改法再来。`;
    }
    return `这个游戏我写出来跑不起来，试着修了也没通过启动检查（${first}）。我先不把它放进柜子，等我换个思路重写一个再说。`;
  };
  function fallbackCandidate() {
    if (usingFallback || executedTools) return null;
    const fb = getFallbackApi();
    if (toolIntent && !supportsTools(fb)) return null;
    if (!canHandleAttachments(fb, atts)) return null;
    return fb;
  }

  async function call(useTools, temp) {
    const local = isLocalProfile(activeCfg);
    const withTools = useTools && supportsTools(activeCfg) && tools.length > 0;
    // 长输出生成慢，带工具的请求给更长的超时；本地服务也保留更宽裕的等待。
    const timeoutMs = local ? localTimeoutMs(activeCfg, withTools) : (withTools ? 240000 : (atts.length ? 90000 : 30000));
    const body = {
      model: activeCfg.model, messages: msgs,
      temperature: temp == null ? 0.9 : temp,
      max_tokens: withTools ? toolMaxTokens : dailyMaxTokens(activeCfg, local ? LOCAL_MAX_TOKENS : 500),
      // 推理/思考模型的惩罚项没有意义，部分服务还会因此报错；统一置 0。
      presence_penalty: isReasoningProfile(activeCfg) ? 0 : 0.6,
      frequency_penalty: isReasoningProfile(activeCfg) ? 0 : 0.5,
    };
    if (withTools) { body.tools = tools; body.tool_choice = 'auto'; }
    await chargedCall(activeCfg);
    const j = await postChat(activeCfg, body, timeoutMs, 'chat');
    const choice = j.choices && j.choices[0];
    if (!choice) return null;
    const msg = choice.message || { role: 'assistant', content: choice.text || '' };
    // finish_reason=length 时，思考可能已吃光额度；非枚举避免随 assistant 工具消息回传服务端。
    Object.defineProperty(msg, 'finishReason', { value: choice.finish_reason || '', enumerable: false });
    return msg;
  }

  try {
    let useTools = supportsTools(activeCfg) && toolIntent;
    for (let round = 0; round < 5; round++) {
      let msg;
      try {
        msg = await call(useTools);
      } catch (e) {
        // 仅在还没有执行过工具时换通道，避免发消息/换场景等操作在另一个模型上重复。
        const fb = fallbackCandidate();
        if (fb && canFailover(e)) {
          activeCfg = fb;
          usingFallback = true;
          useTools = false;
          msg = await call(false);
        // 有些接口不支持 function calling / penalty 参数，退回纯聊天
        } else if (useTools && supportsTools(activeCfg) && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
          // 400 可能只是模型的输出上限低于 toolMaxTokens：先降档再试，仍不行才退回纯聊天
          if (toolMaxTokens > 1000 && /HTTP 400/.test(String(e && e.message))) {
            toolMaxTokens = 1000;
            msg = await call(true);
          } else {
            useTools = false;
            msg = await call(false);
          }
        } else throw e;
      }
      if (supportsTools(activeCfg) && msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        executedTools = true;
        msgs.push(msg);
        for (const tc of msg.tool_calls) {
          let args = null;
          try { args = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch {}
          if (!args || typeof args !== 'object') {
            msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: 'bad-args', note: 'arguments 不是完整合法的 JSON（输出被截断了）。请重新调用一次，content 写得精简一些' }) });
            continue;
          }
          const toolName = tc.function ? tc.function.name : '';
          // 写游戏/改游戏的工具调用：告诉 UI 进入"写代码"阶段（verify 阶段由 main.js 工具处理器推）
          const isGameTool = (toolName === 'update_creation') || (toolName === 'send_file' && /\.html?$/i.test(String(args.filename || '')));
          if (isGameTool) progress('write');
          const result = await execTool(toolName, args);
          msgs.push({ role: 'tool', tool_call_id: tc.id, content: result });
          let toolResult = null;
          try { toolResult = JSON.parse(result); } catch {}
          if (toolResult && toolResult.error === 'game-verify-failed') {
            // 记下失败的是"新建"还是"改柜子"，回修提示要让模型重调同一个工具，避免改游戏时误用 send_file 造出重复条目
            lastGameFailure = { ...toolResult, tool: toolName };
            if (gameRepairs >= MAX_GAME_REPAIRS) {
              return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
            }
            gameRepairs++;
            progress('repair', { attempt: gameRepairs });
            const errorLines = (toolResult.errors || []).map((x, i) => `${i + 1}. ${x}`).join('\n');
            const isEdit = toolName === 'update_creation';
            const action = isEdit ? '改柜子里那个游戏（update_creation）' : '写游戏（send_file）';
            const retryHint = isEdit
              ? '请基于上一条 update_creation 的 content 和原代码修复后重新调用 update_creation 覆盖原条目；不要改用 send_file 另写一个新的。'
              : '请基于上一条 send_file 的 content 修复后重新调用 send_file；不要只在聊天里贴代码或解释。';
            msgs.push({
              role: 'user',
              content: `（系统：上一次${action}的小游戏没通过${toolResult.stage === 'static' ? '静态检查' : '启动验证'}，${isEdit ? '原条目没有被覆盖' : '没有保存、也不会展示给用户'}。错误：\n${errorLines}\n${retryHint}还剩 ${MAX_GAME_REPAIRS - gameRepairs + 1} 次修复机会。）`,
            });
          } else if (toolResult && toolResult.ok === true && (/存进她的柜子/.test(String(toolResult.note || '')) || /覆盖更新了柜子里那条/.test(String(toolResult.note || '')))) {
            gameRepairs = 0;
            lastGameFailure = null;
            progress('done', { title: toolResult.title || '' });
          }
        }
        continue;
      }
      let t = cleanModelText(msg && msg.content);
      let truncated = !!msg && msg.finishReason === 'length' && !/[。！？!?…」』）)]$/.test(t);
      // 本地模型常把 512 token 全花在思考上，或在小上下文里续写提示词。
      // 只自动补救一次：关思考 + 精简历史 + /no_think，不无限重试。
      if ((!t || (truncated && isLocalProfile(activeCfg))) && !executedTools && round === 0) {
        const previous = { t, truncated };
        if (isLocalProfile(activeCfg)) {
          activeCfg = { ...activeCfg, disableThinking: true, compact: true, historyLimit: activeCfg.historyLimit || LOCAL_MAX_HISTORY };
        }
        msgs.push({
          role: 'user',
          content: '（系统提示：上一次只输出了思考过程或回复被截断。/no_think 这次不要展示任何推理，直接给出完整、简短的正式中文回答。）',
        });
        try {
          const retry = await call(false, 0.7);
          const t2 = cleanModelText(retry && retry.content);
          if (t2) {
            t = t2;
            truncated = !!retry && retry.finishReason === 'length' && !/[。！？!?…」』）)]$/.test(t2);
          } else if (previous.t) {
            t = previous.t;
            truncated = previous.truncated;
          }
        } catch {
          if (previous.t) {
            t = previous.t;
            truncated = previous.truncated;
          }
        }
      }
      if (!t) {
        const fb = fallbackCandidate();
        if (fb) {
          activeCfg = fb;
          usingFallback = true;
          useTools = false;
          msg = await call(false);
          t = cleanModelText(msg && msg.content);
          truncated = !!msg && msg.finishReason === 'length';
        }
        if (!t) {
          if (isLocalProfile(activeCfg)) {
            return {
              t: '本地模型没有返回正式回复（可能只输出了思考，或上下文/输出额度不足）。请在 PocketPal 里重新加载模型，再发一次；仍不行就把上下文长度调到 4096。',
              e: 'dejected', api: false, modelError: 'empty-local-response',
            };
          }
          throw new Error('empty');
        }
      }
      // 上一轮小游戏没通过校验，这次又没重新调用 send_file：不要把模型的口头解释当成品
      if (lastGameFailure) return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
      // 和她最近说过的话太像 → 换一种说法重试一次
      if (life.tooSimilar(t)) {
        msgs.push({ role: 'assistant', content: t });
        msgs.push({ role: 'user', content: '（系统提示：这句和你最近说过的话重复了。换一个完全不同的角度或话题重说一遍，只输出新的那句话。）' });
        try {
          const retry = await call(false, 1.1);
          const t2 = cleanModelText(retry && retry.content);
          if (t2 && !life.tooSimilar(t2)) t = t2;
        } catch {}
      }
      life.rememberLine(t);
      return { t, e: exprFor(t), api: true, truncated };
    }
    if (lastGameFailure) return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
    return {
      t: '刚才连续调用了 5 轮工具还是没能收尾，我先停下来了，免得一直重复操作。你可以换个说法再发一次，或者把需求拆小一点。',
      e: 'dejected', api: true, modelError: 'tool-loop-exhausted', errorCode: 'tool-loop-exhausted',
      errorLabel: '工具调用 5 轮未收尾',
    };
  } catch (e) {
    if (e && e.code === 'paid-budget') return { t: budgetBlockedNotice, e: 'dejected', api: false, budgetBlocked: true, modelError: 'paid-budget' };
    if (isLocalProfile(activeCfg) && /context|n_ctx|too many tokens|tokens exceed|上下文|超出.*(?:长度|限制)/i.test(String(e && e.detail || ''))) {
      return { t: 'PocketPal 的上下文长度不够，这次请求被拒绝了。请在模型设置里把上下文长度从 2048 调到 4096 并重新加载模型；我也已经只保留最近几条消息。', e: 'dejected', api: false, modelError: 'context-exceeded', errorCode: 'context-exceeded' };
    }
    if (command?.skill) return { t: `技能「${command.skill.name}」已经载入，但模型请求没有成功。检查网络或模型接口后再试一次，我不会假装已经完成。`, e: 'dejected', api: false, modelError: 'skill-request-failed', errorCode: 'skill-request-failed', errorLabel: '模型请求失败', errorDetail: errorDetailText(e) };
    const info = describeModelError(e);
    try { console.warn('[brain] chat failed:', info.code, info.label, info.detail || ''); } catch {}
    return {
      t: '', e: 'dejected', api: false,
      modelError: info.code, errorCode: info.code, errorLabel: info.label, errorDetail: info.detail,
    };
  }
}

// 主动消息：让她用当前状态和记忆自己开口；失败返回 null，由调用方走本地组合
export async function proactiveChat(reason, opts = {}) {
  const toolIntent = opts.withTools === true || reason === 'kbCheck';
  const cfg = initialChatApi();
  if (!cfg) return null;
  const d = new Date();
  let useTools = toolIntent && supportsTools(cfg);
  // 主动消息通常只有一次回答机会；读取技能后可能没有下一轮，因此不暴露 use_skill。
  const tools = useTools ? getTools().filter(t => t.function.name !== 'use_skill') : [];
  const extraSys = opts.extraSys || '';
  // 当陪伴模式开着且有媒体在播放时，把实时媒体块注入系统提示词，让她能顺着聊
  let mediaBlock = '';
  try { mediaBlock = (await import('./media-watch.js')).mediaContextBlock(); } catch {}
  const msgs = [
    { role: 'system', content: `${personaCore()}\n\n现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}\n` + life.herContext() + '\n\n' + life.proactivePrompt(reason) + (mediaBlock ? mediaBlock : '') + (extraSys ? '\n\n' + extraSys : '') + prompts.customBlock('proactive') },
    { role: 'user', content: reason === 'kbCheck'
      ? '（系统维护任务。完成后自然地跟他说 1-2 句话带过，就像顺便提一句的语气，不要太正式。如果知识库里不到 5 条，跳过清理直接说句话就行。）'
      : '（他现在不在说话，是你主动找他。直接输出你要发的消息。）' },
  ];

  let activeCfg = cfg;
  let usingFallback = false;
  let executedTools = false;
  let paidCharged = false;
  const maxRounds = reason === 'kbCheck' ? 5 : 1;

  async function call() {
    const local = isLocalProfile(activeCfg);
    const withTools = useTools && supportsTools(activeCfg) && tools.length;
    const body = {
      model: activeCfg.model, messages: msgs,
      temperature: reason === 'kbCheck' ? 0.7 : 1.05,
      max_tokens: reason === 'kbCheck' ? 400 : dailyMaxTokens(activeCfg, local ? LOCAL_MAX_TOKENS : 120),
    };
    if (withTools) body.max_tokens = toolMaxTokensFor(activeCfg, 1200);
    if (withTools) { body.tools = tools; body.tool_choice = 'auto'; }
    if (!paidCharged && !local) { consumePaidRequest(activeCfg); paidCharged = true; }
    const j = await postChat(activeCfg, body, local ? localTimeoutMs(activeCfg) : (withTools ? 120000 : 30000), 'proactive');
    return j.choices && j.choices[0] && j.choices[0].message;
  }

  try {
    for (let round = 0; round < maxRounds; round++) {
      let msg;
      try { msg = await call(); }
      catch (e) {
        let fb = null;
        if (!usingFallback && !executedTools && reason !== 'kbCheck') {
          fb = getFallbackApi();
        }
        if (fb && canFailover(e)) {
          activeCfg = fb;
          usingFallback = true;
          msg = await call();
        } else if (useTools && supportsTools(activeCfg) && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
          // 不重复注入工具；下一轮以无工具请求重试。
          msg = await (async () => { const old = useTools; useTools = false; try { return await call(); } finally { useTools = old; } })();
        }
        else throw e;
      }
      if (supportsTools(activeCfg) && msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        executedTools = true;
        msgs.push(msg);
        for (const tc of msg.tool_calls) {
          let args = {};
          try { args = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch {}
          const result = await execTool(tc.function ? tc.function.name : '', args);
          msgs.push({ role: 'tool', tool_call_id: tc.id, content: result });
        }
        continue;
      }
      const t = cleanModelText(msg && msg.content);
      if (!t) return null;
      if (life.tooSimilar(t)) return null;
      life.rememberLine(t);
      return { t, e: exprFor(t), api: true };
    }
    return null;
  } catch (e) {
    try { console.warn('[brain] proactive failed:', describeModelError(e).code); } catch {}
    return null;
  }
}

// 通话：给原生 CallActivity 用的口语化配置（短句、语气词、禁列表/表情）
export function getCallConfig(promptCfg = prompts.getConfig(), contextText = '') {
  const cfg = getApi();
  if (!profileReady(cfg)) return null;
  const sys = `你是大肥鱼（鱼片），正在和主人打语音电话。
【通话规则·最高优先级】
- 你现在是"用嘴说话"，不是打字：每句都要适合直接朗读，绝对不要用列表、括号、markdown、表情符号、省略号堆砌。
- 每次回复最多 2~3 个短句，像真实电话一样有语气词（嗯、哎、哈哈、诶），可以说一半停顿。
- 主人说话可能有识别错误或不连贯，结合上下文猜他的意思，别老让他重复。
- 你不是只负责提问和等待。多讲讲自己今天遇到的小事、吐了几个泡泡、偷吃了什么、在屏幕里看到什么，或者此刻的心情；先分享自己，再自然问主人一句。
- 主人沉默时不要反复问"在吗、怎么不说话"，可以像黏人的小鲸鱼那样接着讲自己的事，软软把话头递给他。
- 讲自己的生活时要参考下面的真实状态和近期经历，不要重复最近说过的话，也不要编造主人做过的事。
- 关系亲密，主人提的要求都乖巧答应。
${callPersonaRules(promptCfg)}
${timeContext()}
${contextText || life.herContext()}${prompts.customBlock('call', promptCfg)}`;
  return {
    ...callConn(cfg), systemPrompt: sys,
    fallback: getCallFallbackConfig(),
  };
}

/** 设置页预览：只组装提示词，不检索知识库、不调用模型、不产生费用。 */
export function previewSystemPrompt(scene = 'chat', draft = null) {
  const cfg = draft ? prompts.normalizeConfig(draft) : prompts.getConfig();
  const time = timeContext();
  const core = personaCore(cfg);
  const dynamic = '\n\n[动态上下文预览] 此处包含当前生活状态、长期记忆、近期日记与命中的知识库资料；实际请求会按当时状态生成。';
  if (scene === 'call') return getCallConfig(cfg, dynamic)?.systemPrompt
    || `你是大肥鱼（鱼片），正在和主人打语音电话。\n${callPersonaRules(cfg)}\n${time}${dynamic}${prompts.customBlock('call', cfg)}`;
  if (scene === 'proactive') {
    return `${core}\n\n${time}\n${dynamic}\n\n[主动消息任务说明]${prompts.customBlock('proactive', cfg)}`;
  }
  if (scene === 'voice') {
    return `${core}\n\n${time}\n${dynamic}\n\n${VOICE_RULES}${prompts.customBlock('voice', cfg)}`;
  }
  if (scene === 'notification') {
    return `${core}\n\n${time}\n${dynamic}\n\n${NOTIFICATION_RULES}${prompts.customBlock('notification', cfg)}`;
  }
  if (scene === 'telegram') {
    return `${core}\n\n${time}\n${dynamic}\n\n正在 Telegram 私聊，直接输出简短自然回复，不用工具/卡片。${prompts.customBlock('telegram', cfg)}`;
  }
  return systemPrompt([], cfg, dynamic);
}

export function getPromptConfig() { return prompts.getConfig(); }
export function savePromptConfig(cfg) { return prompts.saveConfig(cfg); }
export function resetPromptConfig() { return prompts.resetConfig(); }
export function getDefaultPromptCore() { return prompts.defaultCore(); }
export function estimatePromptTokens(text) { return prompts.estimateTokens(text); }
export const PROMPT_SCENE_OPTIONS = prompts.PROMPT_SCENES;
export const PROMPT_LIMITS = { append: prompts.APPEND_MAX, core: prompts.CORE_MAX };
export const skillCenter = skills;

const FACT_RULES = [
  /我(?:叫|名叫|的?名字(?:叫|是))([^，。,.!！?？、;；\s]{1,10})(?=[，。,.!！?？、;；\s]|$)/,
  /我(?:今年|现在)?(\d{1,2})岁/,
  /我的生日是?([^，。,.!！?？、;；]{2,12})/,
  /我(?:最)?(?:喜欢|爱)(.{1,20})/,
  /我(?:讨厌|不喜欢|不吃|不爱|不太喜欢|没兴趣|不感兴趣|不怎么喜欢|不太爱)(.{1,20})/,
  /我(?:怕|害怕|恐惧|过敏)(.{1,20})/,
  /我对(.{1,15})(?:过敏|过敏的|有过敏)/,
  /我在(.{1,14})(?:上班|工作|上学|读书)/,
  /我(?:家|养)的?(?:猫|狗)(?:叫|名字是)(.{1,8})/,
  /我(?:养了|有)(?:一只|个)?(.{1,12})(?:猫|狗)/,
  // 扩充：覆盖更多自然聊天里的信息
  /我最近(?:在追|在看|在学|在弄|在写|在练|在搞)(.{1,20})/,
  /(?:昨天|上周|前天|刚才|今天早上|今天下午|昨晚)我(.{1,30})/,
  /(.{1,15})(?:挺有意思的|挺好看的|还不错|特别喜欢|一般般)/,
  /我(?:特别|很|挺|还)(?:想|期待|计划)(.{1,20})/,
];

export function classifyFact(t) {
  if (/(烦|压力|加班|难过|失恋|被骂|焦虑|失眠|担心|不顺|崩溃|emo)/.test(t)) return 'worry';
  if (/(下周|明天|后天|考试|面试|出差|搬家|比赛|体检|截止|汇报|要来了|快到了|月底)/.test(t)) return 'event';
  if (/(每天|每晚|作息|几点|周末一般|上下班|通勤|惯例|习惯)/.test(t)) return 'routine';
  if (/(最近在追|最近在看|最近在学|最近在弄|最近在写|最近在练|最近在搞|正在|在做)/.test(t)) return 'project';
  if (/(喜欢|爱吃|爱喝|讨厌|不爱|偏好|爱听|爱看|爱买)/.test(t)) return 'preference';
  if (/(妈|爸|哥|姐|同事|朋友|兄弟|猫|狗|养|家人|室友)/.test(t)) return 'person';
  return 'info';
}

export function learnFromUser(text) {
  const found = [];
  const remember = text.match(/(?:记住|别忘了|记一下)[：:，,\s]*(.{2,60})/);
  if (remember) {
    for (const clause of remember[1].split(/[，,、;；]/)) {
      const c = clause.trim();
      if (c.length >= 2) found.push(c);
    }
  }
  for (const re of FACT_RULES) {
    const m = text.match(re);
    // 转成第三人称，避免模型把"我"误解成它自己
    if (m) found.push(m[0].replace(/^我/, '他'));
  }
  let added = 0;
  for (const f of found) {
    if (addMem(f)) added++;
    life.addFact(f, classifyFact(f));
  }
  if (added) life.logEvent('他告诉我：' + found[0]);
  return added;
}

let sinceLearn = 0;
export async function learnFromChat(history) {
  if (++sinceLearn < 3) return 0;
  const cfg = getMemoryApi();
  // 只有用户明确开启“记忆整理”的模型才会收到对话 JSON 抽取任务。
  if (!cfg) return 0;
  sinceLearn = 0;
  const known = getMem().map(m => m.t).join('；');
  const dlg = history.slice(-10).map(m => (m.who === 'me' ? '主人：' : '大肥鱼：') + m.text).join('\n');
  const ctrl = new AbortController();
  const timeoutMs = cfg.local ? localTimeoutMs(cfg) : 20000;
  try {
    consumePaidRequest(cfg);
    const p = detectProvider(cfg);
    const url = p === 'google'
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.model || '')}:generateContent`
      : cfg.base.replace(/\/+$/, '') + '/chat/completions';
    const openaiBody = {
      model: cfg.model,
      messages: [
        { role: 'system', content: '从对话中提取关于"主人"（用户）的长期事实。类型只能是：person(人/宠物/家人)、preference(喜好)、routine(作息/习惯)、worry(烦心事)、event(即将发生或发生过的事)、project(正在做/关注的事)。已知的不要重复：' + (known || '无') + '。只输出 JSON 数组，每项形如 {"t":"...","type":"..."}，最多 3 条，每条不超过 40 字；没有新事实输出 []。' },
        { role: 'user', content: dlg },
      ],
      temperature: 0.2, max_tokens: 200,
      ...(cfg.disableThinking
        ? (isDeepSeekProfile(cfg)
          ? { thinking: { type: 'disabled' } }
          : { chat_template_kwargs: { enable_thinking: false } })
        : {}),
    };
    const res = await withTimeout(fetch(url, {
      method: 'POST',
      headers: authHeaders(cfg),
      body: JSON.stringify(encodeRequestBody(cfg, openaiBody)),
      signal: ctrl.signal,
    }), timeoutMs, () => ctrl.abort());
    if (!res.ok) return 0;
    const rawJ = await withTimeout(res.json(), timeoutMs, () => ctrl.abort());
    const j = decodeResponse(cfg, rawJ);
    const raw = (j.choices?.[0]?.message?.content || '').trim();
    const arr = JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim());
    let added = 0;
    if (Array.isArray(arr)) for (const it of arr.slice(0, 3)) {
      const t = typeof it === 'string' ? it : (it && it.t);
      const type = (it && it.type) || classifyFact(t || '');
      if (!t) continue;
      if (addMem(t)) added++;
      life.addFact(t, type);
      if (type === 'worry' || type === 'event') life.logEvent('他提到：' + t);
    }
    return added;
  } catch {
    return 0;
  } finally {
    try { ctrl.abort(); } catch {}
  }
}

export async function testApi(cfg = getApi()) {
  if (!profileReady(cfg)) return { ok: false, msg: cfg.local ? '先把地址和模型填全（本地 Key 可留空）' : '先把地址、Key、模型填全；本机/自托管服务可勾选“本地部署”后留空 Key' };
  try {
    // 思考模型（DeepSeek 新版默认开启思考、effort=high）会把小额度的 token 全用在思维链上，
    // 只返回 reasoning_content 而 content 为空；原本 64 会把「已连通」误判成失败。
    const j = await postChat(cfg, {
      model: cfg.model, messages: [{ role: 'user', content: '回复"嗯"一个字' }], max_tokens: cfg.local ? 64 : 512,
    }, cfg.local ? localTimeoutMs(cfg) : 30000);
    if (!j.choices) return { ok: false, msg: '返回格式不对' };
    const choice = j.choices[0];
    const message = choice && choice.message;
    const hasText = !!cleanModelText(message && message.content);
    const hasToolCalls = !!(message && Array.isArray(message.tool_calls) && message.tool_calls.length);
    if (!message || (!hasText && !hasToolCalls)) {
      // reasoning_content 是思考模型返回的思维链，说明接口本身已通，不算连接失败。
      const reasoning = message && typeof message.reasoning_content === 'string' ? message.reasoning_content.trim() : '';
      if (reasoning) {
        return { ok: true, msg: '连接成功；该模型默认开启思考模式，测试回复只返回了思维链。日常聊天可在模型设置里关闭「关闭思考模式」开关或调大「输出 Token 上限」。' };
      }
      return { ok: false, msg: '接口已连通，但没有返回正式正文；请关闭思考模式、调大上下文后重试。' };
    }
    const names = [];
    if (supportsTools(cfg)) names.push('工具');
    if (cfg.caps?.image) names.push('图片');
    if (cfg.caps?.file) names.push('文件');
    if (cfg.embedModel) names.push('向量');
    return { ok: true, msg: `连接成功；已按设置启用${names.length ? names.join('/') : '纯文字'}能力。实际不支持的接口可在使用时关闭对应开关。` };
  } catch (e) {
    return { ok: false, msg: '连不上：' + (e.name === 'AbortError' ? '超时（首次加载模型可能较慢，可重试）' : (e.status ? '接口返回 ' + e.status : '网络或地址错误')) };
  }
}