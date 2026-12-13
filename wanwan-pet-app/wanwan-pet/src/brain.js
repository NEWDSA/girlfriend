import { getTools, execTool, systemPromptBlock, gameWriteEnabled } from './system.js';
import * as kb from './kb.js';
import * as life from './life.js';
import persona from '../persona.json';
import * as prompts from './prompt-center.js';

const store = {
  get(k, d) { try { const v = localStorage.getItem('wwp-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wwp-' + k, JSON.stringify(v)); } catch {} },
};

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// 按模型名猜默认能力，用户可在设置里改
export function guessCaps(model) {
  const m = String(model || '').toLowerCase();
  const image = /(vl|vision|gpt-4o|gpt-4\.1|gpt-5|glm-4v|glm-4\.5v|gemini|claude|qvq|internvl|step-1v|doubao.*(vision|seed)|o[134](?:-|$))/.test(m);
  return { image, video: image, file: true };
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
  return list;
}

export function upsertProfile(p) {
  const list = getProfiles();
  if (p.local) {
    // 本地备用只做纯文字短聊；附件、知识库向量和工具都不交给它。
    p = { ...p, caps: { image: false, video: false, file: false }, embedModel: '' };
  }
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
  if (getRouting().smallId === id) setRouting({ smallId: '' });
}

export const getActiveId = () => store.get('activeProfile', '');
export const setActiveId = id => {
  store.set('activeProfile', id);
  if (store.get('fallbackProfile', '') === id) setFallbackId('');
};
const EMPTY_API = { base: '', key: '', model: '', local: false, caps: { image: false, video: false, file: false }, embedModel: '' };
export const getApi = () => getProfiles().find(p => p.id === getActiveId()) || EMPTY_API;
// 本机 llama-server / MNN 等服务通常不校验 Key，不能再强制要求 sk-…
export const profileReady = c => !!(c && c.base && c.model && (c.key || c.local));
export const apiReady = () => profileReady(getApi());
export const anyModelReady = () => profileReady(getApi()) || !!getSmallApi();

/** 故障备用模型；只在主模型首轮请求失败时启用，不随每轮对话切换。 */
export const getFallbackId = () => store.get('fallbackProfile', '');
export function getFallbackApi() {
  const id = getFallbackId();
  // 主动选择本地模型时，它就是最终通道，不再继续链式转移。
  if (!id || id === getActiveId() || isLocalProfile(getApi())) return null;
  const p = getProfiles().find(x => x.id === id);
  return profileReady(p) ? p : null;
}
export function setFallbackId(id) { store.set('fallbackProfile', id || ''); }

export function isLocalProfile(cfg) { return !!(cfg && cfg.local); }
export const LOCAL_MAX_HISTORY = 6;
export const LOCAL_TIMEOUT_MS = 90000;
export const LOCAL_MAX_TOKENS = 220;

// ---------- 自动分工与付费请求预算 ----------
// activeProfile 始终代表“复杂任务/云端大模型”；smallId 是日常短聊用的本地小模型。
export function getRouting() {
  const r = store.get('routing', null);
  let smallId = r && r.smallId ? String(r.smallId) : '';
  // 兼容上一版：如果“故障备用”本来就是本地模型，首次打开自动沿用为日常小模型。
  if (!r || r.mode == null) {
    const fb = store.get('fallbackProfile', '');
    const p = getProfiles().find(x => x.id === fb);
    if (!smallId && p && p.local) smallId = fb;
  }
  return {
    mode: r && r.mode === 'auto' ? 'auto' : 'manual',
    smallId,
    paidLimit: Math.max(0, parseInt(r && r.paidLimit, 10) || 0),
  };
}

export function setRouting(patch) {
  const next = { ...getRouting(), ...(patch || {}) };
  next.mode = next.mode === 'auto' ? 'auto' : 'manual';
  next.smallId = String(next.smallId || '');
  next.paidLimit = Math.max(0, parseInt(next.paidLimit, 10) || 0);
  store.set('routing', next);
  return next;
}

export function getSmallApi() {
  const p = getProfiles().find(x => x.id === getRouting().smallId);
  return profileReady(p) && isLocalProfile(p) ? p : null;
}

export function autoRoutingActive() {
  return getRouting().mode === 'auto' && !!getSmallApi();
}

/** 附件/向量能力看复杂任务使用的大模型；手动选择本地时仍严格禁用。 */
export function capabilitiesApi() {
  return autoRoutingActive() ? (getBigApi() || getApi()) : getApi();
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
  return { ...localPaidUsage(), limit: getRouting().paidLimit };
}

export function paidRequestAllowed() {
  const limit = getRouting().paidLimit;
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

const TOOL_INTENT_RE = /(?:搜(?:一下|索)|谷歌|google|youtube|B站|bilibili|查(?:一下|查)?(?:资料|最新|新闻|天气|股价|路线|地址)|网页|链接|位置|地图|导航|打车|闹钟|提醒我|定时|倒计时|打开|关闭|调(?:大|小|亮|暗|音量|亮度)|音量|亮度|手电筒|安装|卸载|发送|发给|打(?:电话|给)|自拍|语音|文件|附件|换装|换衣服|场景|知识库|备忘录|日程|订单|外卖|淘宝|购物)/i;
const COMPLEX_RE = /(?:分析|总结|规划|比较|论证|推导|代码|程序|脚本|bug|报错|排错|开发|论文|报告|简历|合同|翻译|数学|方程|计算|攻略|教程|方案|写(?:一个|一篇|一首|一段|一封|游戏|小游戏|代码|程序|邮件|故事|小说|诗|歌词|清单|计划))/i;

/** 只按任务能力/复杂度分流，不按内容是否会被审核分流。 */
export function needsBigModel({ text = '', atts = [], reason = '', withTools = false } = {}) {
  if (atts.length || withTools || reason === 'kbCheck') return true;
  const s = String(text || '');
  if (/用(?:大模型|付费模型|高级模型)|复杂问题|认真分析/.test(s)) return true;
  if (TOOL_INTENT_RE.test(s)) return true;
  if (s.length >= 160 || /```/.test(s)) return true;
  const explicitTask = /帮我|给我|请|麻烦|分析|总结|规划|论证|推导|排错|翻译|计算|写(?:一个|一篇|一首|一段|一封|游戏|小游戏|代码|程序|邮件|故事|小说|诗|歌词|清单|计划)/.test(s);
  if (COMPLEX_RE.test(s) && (s.length >= 40 || explicitTask)) return true;
  return false;
}

export function getBigApi() {
  const p = getApi();
  if (!isLocalProfile(p) && profileReady(p)) return p;
  // 即使你在聊天列表临时选了本地档案，自动模式仍能找到另一个云端大模型。
  const cloud = getProfiles().find(x => !isLocalProfile(x) && profileReady(x));
  return cloud || null;
}

function initialChatApi(complex) {
  const small = getSmallApi();
  const big = getBigApi();
  if (getRouting().mode === 'auto' && small) {
    if (!complex) return small;
    if (big) return paidRequestAllowed() ? big : null;
    return null;
  }
  const selected = getApi();
  return profileReady(selected) ? selected : small;
}

function callConn(p) {
  return p ? { base: p.base.replace(/\/+$/, ''), key: p.key || '', model: p.model, local: !!p.local } : null;
}

export const budgetBlockedNotice = '本月付费对话请求已到上限，这次没有调用大模型。可在设置 → AI 模型里调整上限。';

function authHeaders(cfg) {
  const h = { 'Content-Type': 'application/json' };
  if (cfg.key) h.Authorization = 'Bearer ' + cfg.key;
  return h;
}

/** 本地小模型只保留最近几轮，避免长人设/记忆/知识库挤爆上下文；云端请求保持原样。 */
function prepareMessages(messages, cfg, scene = '') {
  if (!isLocalProfile(cfg) || !Array.isArray(messages)) return messages;
  const system = messages.filter(m => m && m.role === 'system')
    .map(m => typeof m.content === 'string' ? m.content : '').join('\n\n');
  // 完整生活/记忆块对 2B 模型太长，只保留身份、当前时间和最核心的关系/说话规则。
  let shortSystem = system.split('\n').filter(line =>
    /^你是林晚|^现在时间：|^【通话规则|^- 每次回复|^- 你现在是|^- 他说话可能|^- 主动聊|^- 关系亲密|^【后台/.test(line)
  ).join('\n');
  if (!shortSystem) shortSystem = '你是林晚（晚晚），是他的女朋友。用温柔、自然、简短的中文口语回复，每次一到两句。';
  const promptCfg = prompts.getConfig();
  if (scene && promptCfg.advanced && promptCfg.core.trim()) {
    shortSystem += '\n\n【用户自定义核心人设（优先于默认身份与表达习惯）】\n'
      + promptCfg.core.slice(0, prompts.LOCAL_CORE_MAX);
  }
  if (scene) shortSystem += prompts.customBlock(scene, promptCfg, true);
  shortSystem += '\n只输出回复本身，不要解释，不要编造已经执行了操作。';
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
  const rest = messages.filter(m => m && m.role !== 'system' && (m.role === 'user' || m.role === 'assistant'));
  const recent = rest.slice(-LOCAL_MAX_HISTORY).map(m => ({ role: m.role, content: textOf(m) }))
    .filter(m => m.content);
  return [{ role: 'system', content: shortSystem }, ...recent];
}

function localRequestBody(cfg, body, scene = '') {
  if (!isLocalProfile(cfg)) return body;
  const b = { ...body };
  delete b.tools;
  delete b.tool_choice;
  delete b.presence_penalty;
  delete b.frequency_penalty;
  b.max_tokens = Math.min(Number(body.max_tokens) || LOCAL_MAX_TOKENS, LOCAL_MAX_TOKENS);
  b.messages = prepareMessages(body.messages, cfg, scene);
  // 兼容 llama.cpp / PocketPal / MNN 的关闭思考开关；不支持的服务通常会忽略额外字段。
  b.chat_template_kwargs = { enable_thinking: false };
  return b;
}

/** 只有连接失败、超时、429、408 和 5xx 才允许换备用；400/404 多为参数或模型名问题，应走原有降档。 */
function canFailover(error) {
  if (!error) return false;
  if (error.name === 'AbortError') return true;
  const status = Number(error.status || 0);
  return status === 408 || status === 429 || status >= 500;
}

async function postChat(cfg, body, timeoutMs, scene = '') {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(cfg.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', headers: authHeaders(cfg),
      // localContent 只是主备切换用的内部精简副本，不能作为未知字段发给云端。
      body: JSON.stringify(localRequestBody(cfg, body, scene), (k, v) => k === 'localContent' ? undefined : v), signal: ctrl.signal,
    });
    if (!res.ok) {
      const e = new Error('HTTP ' + res.status);
      e.status = res.status;
      throw e;
    }
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** 自动模式下原生后台的主通道也是小模型；手动模式严格使用当前档案。 */
export function getNativePrimaryApi() {
  return getRouting().mode === 'auto' ? (getSmallApi() || getBigApi()) : getApi();
}

/** 原生后台需要的主备配置（JSON 字符串），无 Key 的本地档案也允许同步。 */
export function getNativeAiConfig() {
  const routing = getRouting();
  const big = getBigApi();
  const small = getSmallApi();
  const primary = getNativePrimaryApi();
  if (!profileReady(primary)) return null;
  const fallback = routing.mode === 'auto'
    ? (isLocalProfile(primary) ? (paidRequestAllowed() ? big : null) : small)
    : (isLocalProfile(getApi()) ? null : getFallbackApi());
  return JSON.stringify({
    primary, fallback,
    routing: routing.mode,
    small: callConn(small),
    big: callConn(big),
    paidLimit: routing.paidLimit,
  });
}

/** 通话/后台语音：自动模式优先小模型，失败后在预算内升级大模型。 */
export function getCallFallbackConfig() {
  const routing = getRouting();
  if (routing.mode === 'auto') {
    const small = getSmallApi();
    const big = getBigApi();
    if (small && paidRequestAllowed()) return callConn(big);
    if (big) return callConn(small);
    return null;
  }
  if (isLocalProfile(getApi())) return null;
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

function systemPrompt(kbHits = [], cfg = prompts.getConfig(), contextText = '') {
  const d = new Date();
  const kbBlock = kbHits.length
    ? '\n\n【知识库检索结果】下面是从他的知识库里检索到的相关资料。回答相关问题时优先参考这些资料，用你自己的口吻自然转述；资料里没有的不要编造，可以直说资料里没提到：\n'
      + kbHits.map((h, i) => `[${i + 1}]（出自《${h.doc}》）${h.text}`).join('\n')
    : '';
  return `${personaCore(cfg)}\n\n现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    + '\n' + (contextText || life.herContext()) + kbBlock + systemPromptBlock()
    + prompts.customBlock('chat', cfg);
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
  if (isLocalProfile(cfg) && atts.length) {
    const names = atts.map(a => `[${a.kind === 'file' ? '文件' : a.kind === 'video' ? '视频' : '图片'}《${a.name || '附件'}》未发送给本地模型]`);
    return t + (t ? '\n' : '') + names.join('\n');
  }
  for (const a of atts) {
    if (a.kind === 'file') t += `\n\n[文件《${a.name}》的内容${a.truncated ? '（有截断）' : ''}]\n${a.text}`;
    else if (a.kind === 'image') images.push(a.data);
    else if (a.kind === 'video') {
      t += `\n\n（下面 ${a.frames.length} 张图是视频《${a.name}》按时间顺序抽取的画面，时长约 ${a.duration} 秒）`;
      images.push(...a.frames);
    }
  }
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
  const complex = opts.forceBig === true || needsBigModel({ text, atts });
  const cfg = initialChatApi(complex);
  if (!cfg) {
    if (complex && getRouting().mode === 'auto' && getSmallApi()) {
      if (getBigApi() && !paidRequestAllowed()) {
        return { t: budgetBlockedNotice, e: 'dejected', api: false, budgetBlocked: true };
      }
      if (!getBigApi()) {
        return { t: '这个任务需要支持工具或附件的大模型；目前只配置了本地小模型。请在设置 → AI 模型里补上云端大模型。', e: 'dejected', api: false, budgetBlocked: true };
      }
    }
    return null;
  }
  let kbHits = [];
  // 知识库向量只交给云端；本地档案的 embedModel 已被清空，关键词检索仍可用。
  try { kbHits = await kb.retrieve(text, getBigApi() || cfg, 4); } catch {}
  const msgs = [{ role: 'system', content: systemPrompt(kbHits) + extractUserMentions(history) }];
  for (const m of history.slice(-20)) {
    if (m.kind === 'call') continue; // 通话记录行不进对话上下文
    let c = m.text || '';
    if (m.atts && m.atts.length) c += (c ? '\n' : '') + m.atts.map(a => `[${a.kind === 'file' ? '文件' : a.kind === 'video' ? '视频' : '图片'}: ${a.name}]`).join(' ');
    msgs.push({ role: m.who === 'me' ? 'user' : 'assistant', content: c });
  }
  const currentUser = { role: 'user', content: userContent(text, atts, cfg) };
  if (atts.length && !isLocalProfile(cfg)) currentUser.localContent = userContent(text, atts, { ...cfg, local: true });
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
  let toolMaxTokens = 8000;
  // 小游戏启动校验失败后的自动回修：把错误 + 原代码交给模型，最多再生成 2 次。
  const MAX_GAME_REPAIRS = 2;
  let gameRepairs = 0;
  let lastGameFailure = null;
  const gameGiveUpText = () => {
    const first = lastGameFailure && Array.isArray(lastGameFailure.errors) && lastGameFailure.errors[0]
      ? String(lastGameFailure.errors[0]).slice(0, 80)
      : '启动时报错';
    return `这个游戏我写出来跑不起来，试着修了也没通过启动检查（${first}）。我先不把它放进柜子，等我换个思路重写一个再说。`;
  };
  const routing = getRouting();
  function fallbackCandidate() {
    if (usingFallback || executedTools) return null;
    if (routing.mode === 'auto') {
      if (isLocalProfile(activeCfg)) return paidRequestAllowed() ? getBigApi() : null;
      // 工具/附件等复杂任务失败后不把半成品转给无工具的小模型。
      return complex ? null : getSmallApi();
    }
    const fb = getFallbackApi();
    if (complex && fb && isLocalProfile(fb)) return null;
    return fb;
  }

  async function call(useTools, temp) {
    const local = isLocalProfile(activeCfg);
    const withTools = useTools && !local && tools.length > 0;
    // 长输出生成慢，带工具的请求给更长的超时；手机本地模型也需要更宽裕的首字等待。
    const timeoutMs = local ? LOCAL_TIMEOUT_MS : (withTools ? 240000 : (atts.length ? 90000 : 30000));
    const body = {
      model: activeCfg.model, messages: msgs,
      temperature: temp == null ? 0.9 : temp,
      max_tokens: withTools ? toolMaxTokens : (local ? LOCAL_MAX_TOKENS : 500),
      presence_penalty: 0.6, frequency_penalty: 0.5,
    };
    if (withTools) { body.tools = tools; body.tool_choice = 'auto'; }
    await chargedCall(activeCfg);
    const j = await postChat(activeCfg, body, timeoutMs, 'chat');
    return j.choices && j.choices[0] && j.choices[0].message;
  }

  try {
    let useTools = !isLocalProfile(activeCfg);
    for (let round = 0; round < 5; round++) {
      let msg;
      try {
        msg = await call(useTools);
      } catch (e) {
        // 仅在还没有执行过工具时换通道，避免换装/发消息等操作在另一个模型上重复。
        const fb = fallbackCandidate();
        if (fb && canFailover(e)) {
          activeCfg = fb;
          usingFallback = true;
          useTools = false;
          msg = await call(false);
        // 有些接口不支持 function calling / penalty 参数，退回纯聊天
        } else if (useTools && !isLocalProfile(activeCfg) && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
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
      if (!isLocalProfile(activeCfg) && msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        executedTools = true;
        msgs.push(msg);
        for (const tc of msg.tool_calls) {
          let args = null;
          try { args = JSON.parse((tc.function && tc.function.arguments) || '{}'); } catch {}
          if (!args || typeof args !== 'object') {
            msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify({ ok: false, error: 'bad-args', note: 'arguments 不是完整合法的 JSON（输出被截断了）。请重新调用一次，content 写得精简一些' }) });
            continue;
          }
          const result = await execTool(tc.function ? tc.function.name : '', args);
          msgs.push({ role: 'tool', tool_call_id: tc.id, content: result });
          let toolResult = null;
          try { toolResult = JSON.parse(result); } catch {}
          if (toolResult && toolResult.error === 'game-verify-failed') {
            lastGameFailure = toolResult;
            if (gameRepairs >= MAX_GAME_REPAIRS) {
              return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
            }
            gameRepairs++;
            const errorLines = (toolResult.errors || []).map((x, i) => `${i + 1}. ${x}`).join('\n');
            msgs.push({
              role: 'user',
              content: `（系统：上一次 send_file 生成的小游戏没通过${toolResult.stage === 'static' ? '静态检查' : '启动验证'}，没有保存、也不会展示给用户。错误：\n${errorLines}\n请基于上一条 send_file 的 content 修复后重新调用 send_file；不要只在聊天里贴代码或解释。还剩 ${MAX_GAME_REPAIRS - gameRepairs + 1} 次修复机会。）`,
            });
          } else if (toolResult && toolResult.ok === true && /存进她的柜子/.test(String(toolResult.note || ''))) {
            gameRepairs = 0;
            lastGameFailure = null;
          }
        }
        continue;
      }
      let t = ((msg && msg.content) || '').trim();
      if (!t) {
        const fb = fallbackCandidate();
        if (fb && isLocalProfile(activeCfg)) {
          activeCfg = fb;
          usingFallback = true;
          useTools = false;
          msg = await call(false);
          t = ((msg && msg.content) || '').trim();
        }
        if (!t) throw new Error('empty');
      }
      // 上一轮小游戏没通过校验，这次又没重新调用 send_file：不要把模型的口头解释当成品
      if (lastGameFailure) return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
      // 和她最近说过的话太像 → 换一种说法重试一次
      if (life.tooSimilar(t)) {
        msgs.push({ role: 'assistant', content: t });
        msgs.push({ role: 'user', content: '（系统提示：这句和你最近说过的话重复了。换一个完全不同的角度或话题重说一遍，只输出新的那句话。）' });
        try {
          const retry = await call(false, 1.1);
          const t2 = ((retry && retry.content) || '').trim();
          if (t2 && !life.tooSimilar(t2)) t = t2;
        } catch {}
      }
      life.rememberLine(t);
      return { t, e: exprFor(t), api: true };
    }
    if (lastGameFailure) return { t: gameGiveUpText(), e: 'dejected', api: true, gameFailed: true };
    return null;
  } catch (e) {
    if (e && e.code === 'paid-budget') return { t: budgetBlockedNotice, e: 'dejected', api: false, budgetBlocked: true };
    return null;
  }
}

// 主动消息：让她用当前状态和记忆自己开口；失败返回 null，由调用方走本地组合
export async function proactiveChat(reason, opts = {}) {
  const complex = needsBigModel({ reason, withTools: opts.withTools === true || reason === 'kbCheck' });
  const cfg = initialChatApi(complex);
  if (!cfg) return null;
  const d = new Date();
  let useTools = opts.withTools === true || reason === 'kbCheck';
  const tools = useTools ? getTools() : [];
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
  const routing = getRouting();
  const maxRounds = reason === 'kbCheck' ? 5 : 1;

  async function call() {
    const local = isLocalProfile(activeCfg);
    const body = {
      model: activeCfg.model, messages: msgs,
      temperature: reason === 'kbCheck' ? 0.7 : 1.05,
      max_tokens: local ? LOCAL_MAX_TOKENS : (reason === 'kbCheck' ? 400 : 120),
    };
    if (useTools && !local && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
    if (!paidCharged && !local) { consumePaidRequest(activeCfg); paidCharged = true; }
    const j = await postChat(activeCfg, body, local ? LOCAL_TIMEOUT_MS : 30000, 'proactive');
    return j.choices && j.choices[0] && j.choices[0].message;
  }

  try {
    for (let round = 0; round < maxRounds; round++) {
      let msg;
      try { msg = await call(); }
      catch (e) {
        let fb = null;
        if (!usingFallback && !executedTools && reason !== 'kbCheck') {
          if (routing.mode === 'auto') fb = isLocalProfile(activeCfg) ? (paidRequestAllowed() ? getBigApi() : null) : getSmallApi();
          else fb = getFallbackApi();
        }
        if (fb && canFailover(e)) {
          activeCfg = fb;
          usingFallback = true;
          msg = await call();
        } else if (useTools && !isLocalProfile(activeCfg) && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
          // 不重复注入工具；下一轮以无工具请求重试。
          msg = await (async () => { const old = useTools; useTools = false; try { return await call(); } finally { useTools = old; } })();
        }
        else throw e;
      }
      if (!isLocalProfile(activeCfg) && msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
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
      const t = ((msg && msg.content) || '').trim();
      if (!t) return null;
      if (life.tooSimilar(t)) return null;
      life.rememberLine(t);
      return { t, e: exprFor(t), api: true };
    }
    return null;
  } catch {
    return null;
  }
}

// 通话：给原生 CallActivity 用的口语化配置（短句、语气词、禁列表/表情）
export function getCallConfig(promptCfg = prompts.getConfig(), contextText = '') {
  const routing = getRouting();
  const cfg = routing.mode === 'auto' ? (getSmallApi() || getBigApi()) : getApi();
  if (!profileReady(cfg)) return null;
  const sys = `你是林晚（晚晚），正在和男朋友打语音电话，你是打电话的一方。
【通话规则·最高优先级】
- 你现在是"用嘴说话"，不是打字：每句都要适合直接朗读，绝对不要用列表、括号、markdown、表情符号、省略号堆砌。
- 每次回复最多 2~3 个短句，像真实电话一样有语气词（嗯、哎、哈哈、诶），可以说一半停顿。
- 他说话可能有识别错误或不连贯，结合上下文猜他的意思，别老让他重复。
- 主动聊你今天画画、出门、吃饭这些生活细节，也会反问他，让对话像打电话一样你来我往。
- 关系亲密，他提的要求都温柔答应。
${callPersonaRules(promptCfg)}
${timeContext()}
${contextText || life.herContext()}${prompts.customBlock('call', promptCfg)}`;
  return {
    base: cfg.base.replace(/\/+$/, ''), key: cfg.key || '', model: cfg.model, systemPrompt: sys,
    local: isLocalProfile(cfg), fallback: getCallFallbackConfig(),
  };
}

/** 设置页预览：只组装提示词，不检索知识库、不调用模型、不产生费用。 */
export function previewSystemPrompt(scene = 'chat', draft = null) {
  const cfg = draft ? prompts.normalizeConfig(draft) : prompts.getConfig();
  const time = timeContext();
  const core = personaCore(cfg);
  const dynamic = '\n\n[动态上下文预览] 此处包含当前生活状态、长期记忆、近期日记与命中的知识库资料；实际请求会按当时状态生成。';
  if (scene === 'call') return getCallConfig(cfg, dynamic)?.systemPrompt
    || `你是林晚（晚晚），正在和男朋友打语音电话。\n${callPersonaRules(cfg)}\n${time}${dynamic}${prompts.customBlock('call', cfg)}`;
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
  if (!getBigApi()) return 0;
  if (++sinceLearn < 3) return 0;
  sinceLearn = 0;
  const cfg = getBigApi();
  // 本地小模型不做记忆抽取，避免输出非 JSON、长时间占用推理或干扰下一轮回复。
  if (isLocalProfile(cfg)) return 0;
  const known = getMem().map(m => m.t).join('；');
  const dlg = history.slice(-10).map(m => (m.who === 'me' ? '他：' : '晚晚：') + m.text).join('\n');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    consumePaidRequest(cfg);
    const res = await fetch(cfg.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: '从对话中提取关于"他"（用户）的长期事实。类型只能是：person(人/宠物/家人)、preference(喜好)、routine(作息/习惯)、worry(烦心事)、event(即将发生或发生过的事)、project(正在做/关注的事)。已知的不要重复：' + (known || '无') + '。只输出 JSON 数组，每项形如 {"t":"...","type":"..."}，最多 3 条，每条不超过 40 字；没有新事实输出 []。' },
          { role: 'user', content: dlg },
        ],
        temperature: 0.2, max_tokens: 200,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) return 0;
    const j = await res.json();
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
    clearTimeout(timer);
  }
}

export async function testApi(cfg = getApi()) {
  if (!profileReady(cfg)) return { ok: false, msg: cfg.local ? '先把地址和模型填全（本地 Key 可留空）' : '先把地址、Key、模型填全；本地模型请勾选“本地小模型”' };
  try {
    const j = await postChat(cfg, {
      model: cfg.model, messages: [{ role: 'user', content: '回复"嗯"一个字' }], max_tokens: 16,
    }, cfg.local ? 60000 : 15000);
    if (!j.choices) return { ok: false, msg: '返回格式不对' };
    return { ok: true, msg: cfg.local ? '本地模型连上了；它只负责短文字聊天和失败兜底' : '连上了，她以后用这个脑子和你说话' };
  } catch (e) {
    return { ok: false, msg: '连不上：' + (e.name === 'AbortError' ? '超时（首次加载模型可能较慢，可重试）' : (e.status ? '接口返回 ' + e.status : '网络或地址错误')) };
  }
}