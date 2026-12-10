import { getTools, execTool, systemPromptBlock } from './system.js';
import * as kb from './kb.js';
import * as life from './life.js';
import persona from '../persona.json';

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
}

export const getActiveId = () => store.get('activeProfile', '');
export const setActiveId = id => store.set('activeProfile', id);
export const getApi = () => getProfiles().find(p => p.id === getActiveId())
  || { base: '', key: '', model: '', caps: { image: false, video: false, file: false }, embedModel: '' };
export const apiReady = () => { const c = getApi(); return !!(c.base && c.key && c.model); };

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

const PERSONA = persona.core.join('\n');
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
  return JSON.stringify({
    version: 1,
    core: PERSONA,
    voiceRules: VOICE_RULES,
    notificationRules: NOTIFICATION_RULES,
    time: timeContext(),
    context: life.herContext({ passive: true }),
    at: Date.now(),
  });
}

/** 通话/后台语音共用的口语化人设（通话另保留原来的识别容错与短句规则） */
function callPersonaRules() {
  return PERSONA.split('\n').slice(1).join('\n');
}

function systemPrompt(kbHits = []) {
  const d = new Date();
  const kbBlock = kbHits.length
    ? '\n\n【知识库检索结果】下面是从他的知识库里检索到的相关资料。回答相关问题时优先参考这些资料，用你自己的口吻自然转述；资料里没有的不要编造，可以直说资料里没提到：\n'
      + kbHits.map((h, i) => `[${i + 1}]（出自《${h.doc}》）${h.text}`).join('\n')
    : '';
  return `${PERSONA}\n\n现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    + '\n' + life.herContext() + kbBlock + systemPromptBlock();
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

export async function chat(text, history, atts = []) {
  const cfg = getApi();
  if (!apiReady()) return null;
  let kbHits = [];
  try { kbHits = await kb.retrieve(text, cfg, 4); } catch {}
  const msgs = [{ role: 'system', content: systemPrompt(kbHits) + extractUserMentions(history) }];
  for (const m of history.slice(-20)) {
    if (m.kind === 'call') continue; // 通话记录行不进对话上下文
    let c = m.text || '';
    if (m.atts && m.atts.length) c += (c ? '\n' : '') + m.atts.map(a => `[${a.kind === 'file' ? '文件' : a.kind === 'video' ? '视频' : '图片'}: ${a.name}]`).join(' ');
    msgs.push({ role: m.who === 'me' ? 'user' : 'assistant', content: c });
  }
  msgs.push({ role: 'user', content: userContent(text, atts, cfg) });
  const tools = getTools();
  const base = cfg.base.replace(/\/+$/, '');
  // 带工具时允许长输出：send_file 写小游戏 / kb_add_entry 存资料需要几千 token，
  // 沿用 500 会把工具参数截断成非法 JSON（表现为"写不了游戏"）。纯聊天仍用 500。
  let toolMaxTokens = 8000;

  async function call(useTools, temp) {
    const withTools = useTools && tools.length > 0;
    // 长输出生成慢，带工具的请求给更长的超时
    const timeoutMs = withTools ? 240000 : (atts.length ? 90000 : 30000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const body = {
        model: cfg.model, messages: msgs,
        temperature: temp == null ? 0.9 : temp, max_tokens: withTools ? toolMaxTokens : 500,
        presence_penalty: 0.6, frequency_penalty: 0.5,
      };
      if (withTools) { body.tools = tools; body.tool_choice = 'auto'; }
      const res = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      return j.choices && j.choices[0] && j.choices[0].message;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    let useTools = true;
    for (let round = 0; round < 5; round++) {
      let msg;
      try {
        msg = await call(useTools);
      } catch (e) {
        // 有些接口不支持 function calling / penalty 参数，退回纯聊天
        if (useTools && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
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
      if (msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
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
        }
        continue;
      }
      let t = ((msg && msg.content) || '').trim();
      if (!t) throw new Error('empty');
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
    return null;
  } catch {
    return null;
  }
}

// 主动消息：让她用当前状态和记忆自己开口；失败返回 null，由调用方走本地组合
export async function proactiveChat(reason, opts = {}) {
  const cfg = getApi();
  if (!apiReady()) return null;
  const d = new Date();
  const useTools = opts.withTools === true || reason === 'kbCheck';
  const tools = useTools ? getTools() : [];
  const extraSys = opts.extraSys || '';
  // 当陪伴模式开着且有媒体在播放时，把实时媒体块注入系统提示词，让她能顺着聊
  let mediaBlock = '';
  try { mediaBlock = (await import('./media-watch.js')).mediaContextBlock(); } catch {}
  const msgs = [
    { role: 'system', content: `${PERSONA}\n\n现在时间：${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}\n` + life.herContext() + '\n\n' + life.proactivePrompt(reason) + (mediaBlock ? mediaBlock : '') + (extraSys ? '\n\n' + extraSys : '') },
    { role: 'user', content: reason === 'kbCheck'
      ? '（系统维护任务。完成后自然地跟他说 1-2 句话带过，就像顺便提一句的语气，不要太正式。如果知识库里不到 5 条，跳过清理直接说句话就行。）'
      : '（他现在不在说话，是你主动找他。直接输出你要发的消息。）' },
  ];

  const base = cfg.base.replace(/\/+$/, '');
  const timeoutMs = 30000;
  const maxRounds = reason === 'kbCheck' ? 5 : 1;

  async function call() {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const body = {
        model: cfg.model, messages: msgs,
        temperature: reason === 'kbCheck' ? 0.7 : 1.05,
        max_tokens: reason === 'kbCheck' ? 400 : 120,
      };
      if (useTools && tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
      const res = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      return j.choices && j.choices[0] && j.choices[0].message;
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    for (let round = 0; round < maxRounds; round++) {
      let msg;
      try { msg = await call(); }
      catch (e) {
        if (useTools && /HTTP (400|404|422|501)/.test(String(e && e.message))) {
          msg = await (async () => { const m = await call(); return m; })(); // 保持循环
        }
        else throw e;
      }
      if (msg && Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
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
export function getCallConfig() {
  const cfg = getApi();
  if (!apiReady()) return null;
  const sys = `你是林晚（晚晚），正在和男朋友打语音电话，你是打电话的一方。
【通话规则·最高优先级】
- 你现在是"用嘴说话"，不是打字：每句都要适合直接朗读，绝对不要用列表、括号、markdown、表情符号、省略号堆砌。
- 每次回复最多 2~3 个短句，像真实电话一样有语气词（嗯、哎、哈哈、诶），可以说一半停顿。
- 他说话可能有识别错误或不连贯，结合上下文猜他的意思，别老让他重复。
- 主动聊你今天画画、出门、吃饭这些生活细节，也会反问他，让对话像打电话一样你来我往。
- 关系亲密，他提的要求都温柔答应。
${callPersonaRules()}
${timeContext()}
${life.herContext()}`;
  return { base: cfg.base.replace(/\/+$/, ''), key: cfg.key, model: cfg.model, systemPrompt: sys };
}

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
  if (!apiReady()) return 0;
  if (++sinceLearn < 3) return 0;
  sinceLearn = 0;
  const cfg = getApi();
  const known = getMem().map(m => m.t).join('；');
  const dlg = history.slice(-10).map(m => (m.who === 'me' ? '他：' : '晚晚：') + m.text).join('\n');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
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
  if (!cfg.base || !cfg.key || !cfg.model) return { ok: false, msg: '先把地址、Key、模型填全' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(cfg.base.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
      body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: '回复"嗯"一个字' }], max_tokens: 5 }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, msg: '接口返回 ' + res.status };
    const j = await res.json();
    if (!j.choices) return { ok: false, msg: '返回格式不对' };
    return { ok: true, msg: '连上了，她以后用这个脑子和你说话' };
  } catch (e) {
    return { ok: false, msg: '连不上：' + (e.name === 'AbortError' ? '超时' : '网络或地址错误') };
  } finally {
    clearTimeout(timer);
  }
}