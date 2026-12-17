// 提示词中心：只保存用户可配置的核心人设与追加规则。
// 时间、生活状态、记忆、知识库、工具说明和确认协议仍由原有代码维护。
import persona from '../persona.json';

const STORAGE_KEY = 'wwp-prompt-center';
const STORE_PREFIX = 'wwp-';
export const APPEND_MAX = 12000;
export const CORE_MAX = 20000;
export const LOCAL_CUSTOM_MAX = 1200;
export const LOCAL_CORE_MAX = 1600;
export const CUSTOM_HEADER = '【用户自定义规则】';

export const PROMPT_SCENES = [
  { id: 'chat', label: '主聊天' },
  { id: 'proactive', label: '主动消息' },
  { id: 'call', label: '双向通话' },
  { id: 'voice', label: '后台语音' },
  { id: 'notification', label: '媒体通知' },
  { id: 'telegram', label: 'Telegram' },
];

const DEFAULT_SCENES = () => Object.fromEntries(PROMPT_SCENES.map(s => [s.id, true]));

export function defaultConfig() {
  return { version: 1, append: '', advanced: false, core: '', scenes: DEFAULT_SCENES() };
}

function readStorage() {
  try {
    const raw = localStorage.getItem(STORE_PREFIX + 'prompt-center');
    return raw == null ? null : JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeStorage(cfg) {
  try {
    localStorage.setItem(STORE_PREFIX + 'prompt-center', JSON.stringify(cfg));
    return true;
  } catch {
    return false;
  }
}

function clip(value, max) {
  return String(value == null ? '' : value).slice(0, max);
}

export function normalizeConfig(input) {
  const d = defaultConfig();
  const raw = input && typeof input === 'object' ? input : {};
  const scenes = DEFAULT_SCENES();
  for (const s of PROMPT_SCENES) {
    if (raw.scenes && typeof raw.scenes === 'object' && typeof raw.scenes[s.id] === 'boolean') {
      scenes[s.id] = raw.scenes[s.id];
    }
  }
  return {
    version: 1,
    append: clip(raw.append, APPEND_MAX),
    advanced: raw.advanced === true,
    core: clip(raw.core, CORE_MAX),
    scenes,
  };
}

export function getConfig() {
  return normalizeConfig(readStorage());
}

export function saveConfig(input) {
  const cfg = normalizeConfig(input);
  if (!writeStorage(cfg)) throw new Error('prompt-save-failed');
  return cfg;
}

export function resetConfig() {
  const cfg = defaultConfig();
  try { localStorage.removeItem(STORE_PREFIX + 'prompt-center'); } catch {}
  return cfg;
}

export function defaultCore() {
  return persona.core.join('\n');
}

/** 高级覆盖只替换核心人设；写游戏开关对应的可选爱好段仍由原开关控制。 */
export function resolveCore(cfg = getConfig(), { gameWrite = false } = {}) {
  const custom = cfg && cfg.advanced ? String(cfg.core || '').trim() : '';
  const base = custom || defaultCore();
  return gameWrite && persona.gameHobby ? `${base}\n${persona.gameHobby}` : base;
}

export function customRules(scene, cfg = getConfig(), local = false) {
  if (!cfg || !cfg.scenes || cfg.scenes[scene] !== true) return '';
  const text = String(cfg.append || '').trim();
  if (!text) return '';
  return local ? clip(text, LOCAL_CUSTOM_MAX).trim() : text;
}

export function customBlock(scene, cfg = getConfig(), local = false) {
  const text = customRules(scene, cfg, local);
  return text ? `\n\n${CUSTOM_HEADER}\n${text}` : '';
}

/** 中文按约 1 字/token，英文和代码按约 4 字符/token 估算，仅用于提示用户控制长度。 */
export function estimateTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  const other = s.length - cjk;
  return Math.ceil(cjk + other / 4);
}
