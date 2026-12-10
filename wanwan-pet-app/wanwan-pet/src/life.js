// life.js —— 晚晚的「生活引擎」
// 她有自己的今天（每日剧本）、会随时间漂移的情绪、知道自己说过什么（去重）、
// 有结构化记忆和"你们之间发生过的事"（日记），以及主动开口的理由。
// 纯 localStorage，无外部依赖，供 brain.js / main.js 共用。

const S = {
  get(k, d) { try { const v = localStorage.getItem('wwl-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wwl-' + k, JSON.stringify(v)); } catch {} },
};

const MIN = 60000, HOUR = 3600000, DAY = 86400000;

function fnv(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length)]; }
function pickN(rng, arr, n) {
  const pool = arr.slice();
  const out = [];
  while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  return out;
}

// ---------- 今日剧本（同一天内稳定，隔天自然变化） ----------
const MOODS = [
  { w: 3, label: '挺高兴', v: 1.1, desc: '今天心情不错，看什么都顺眼' },
  { w: 3, label: '平静', v: 0.15, desc: '没什么大事发生，安安静静的' },
  { w: 2, label: '有点忙', v: -0.1, desc: '手头稿子有点赶，节奏快了些' },
  { w: 1.5, label: '有点闷', v: -0.8, desc: '有点提不起劲，想找个人说说话' },
  { w: 1.5, label: '雀跃', v: 1.5, desc: '有件小事一直压不住地开心' },
  { w: 1, label: '有点想他', v: 0.3, desc: '画着画着会走神，想跟他说说话' },
];
const PROJECTS = [
  '一组秋天的街景插画', '绘本里的咖啡馆内页', '一张音乐海报的草图',
  '给童书画的狐狸', '一张约稿的头像', '城市速写的系列稿',
  '绘本的跨页大场景', '一张杂志的封面稿',
];
const JOYS = [
  '楼下咖啡店换了新的燕麦奶，好喝到我差点鼓掌',
  '调了一下午的颜色终于对了，我盯着屏幕傻笑了一会儿',
  '窗外有只鸟在我笔袋上停了三秒才飞走',
  '甲方第一次没改稿直接过了，我都不敢信',
  '买到一盒特别甜的草莓，先替你尝了一颗',
  '耳机随机到我很久没听的那首歌，正好配着夕阳',
  '画到第三张终于顺手了，进度条总算动了',
  '晒了一下午被子，晚上睡觉都是太阳的味道',
  '今天的光特别软，画出来的颜色比平时好看一倍',
  '下楼买奶茶顺手买了张刮刮乐，中了五块钱',
  '早上收到一束朋友送的花，花瓶都没准备临时用了个水杯',
  '画到一半灵感突然就来了，停都停不住',
  '晚上散步看到有人遛一只巨小的柯基，比书包还矮',
  '楼下的面包店今天买一送一，我拎了两袋回来',
  '今天那幅画的最后一笔落下去的时候，我自己都看入迷了',
  '刚洗的衣服有阳光的味道，穿着出门特别安心',
  '路过公园看到一棵很奇怪的树，忍不住拍了三张',
];
const GRIPES = [
  '甲方说颜色要「再暖一点」，我盯着屏幕十分钟没敢动笔',
  '画到一半钢笔水糊了一片，线稿又得重画',
  '颈椎又开始抗议了，脖子转起来咔咔响',
  '外卖送错了，我的番茄鸡蛋面变成了一份沙拉',
  '地铁上被人踩了新鞋，心疼了一路',
  '参考图看太多，越画越不像自己了',
  '楼下装修敲了一下午，根本静不下心',
  '颜料又涨价了，我的钱包有点顶不住',
  '早上闹钟没响，差点迟到，出门时头发都没来得及梳',
  '客户改了七版稿子又回到了第一版，我忍住没问他到底想要什么',
  '画到凌晨三点，结果发现图层没保存，想死的心都有',
  '新买的马克笔一打开就漏了，手和纸一起遭殃',
  '等了半小时的快递被放错了菜鸟驿站，晚上九点才找到',
  '今天的云特别漂亮，等我掏出手机它就散了',
  '邻居家的小孩一整天在练钢琴，弹的是同一首曲子的同一小节',
];
const ERRANDS = [
  '去了趟花鸟市场', '在阳台晒了一下午被子', '把画桌重新收拾了一遍',
  '绕着河边走了好大一圈', '去超市补了颜料和牛奶', '把攒了一星期的快递盒终于扔了',
  '在咖啡馆画了两小时速写',
  '去邮局寄了张手绘的明信片给一个远方的朋友',
  '在旧书堆里翻了半小时，找到了一本想看好久的画册',
  '绕着小区走了三圈，顺便观察了一下谁家今天开了灯最晚',
  '在甜品店外晃了五分钟才进去，选了个芋泥奶油的',
  '翻了翻衣柜，把堆着不穿的衣服装了两大袋捐了',
  '去了趟银行办个小事，结果排队排了四十分钟，顺便看完了半本书',
  '在花店站了一会儿，给自己买了一小束洋甘菊',
];
const TOPICS = [
  '你最近有没有特别想做、但一直没去做的事',
  '如果能放一周假，你最想去哪儿',
  '你小时候最喜欢看什么动画片',
  '你晚上一般几点才真正睡着',
  '你有没有什么一直想学却没学的东西',
  '你觉得秋天最好的一点是什么',
  '你上一次开心得睡不着是什么时候',
  '如果咱俩一起开家店，你想开什么店',
  '你最近有什么特别想吃的东西',
  '你手机里存了最多的照片是什么类型的',
  '如果不用上班一整天，你会怎么过',
  '你最近有没有什么想跟我吐槽的事',
];
const MEALS = [
  '中午吃了碗番茄牛肉面', '给自己煎了个有点糊的蛋', '楼下买了关东煮',
  '煮了速冻水饺，假装很会生活', '沙拉配酸奶，敷衍了一下',
  '中午啃了个三明治，加了三片芝士', '自己煮了一锅排骨汤，炖了两个小时',
  '楼下新开的肠粉店，酱汁调得刚刚好', '叫了个炸鸡外卖，还配了一杯冰可乐',
];

let _today = null;
export function today() {
  const key = dayKey();
  if (_today && _today.key === key) return _today;
  const cached = S.get('day', null);
  if (cached && cached.key === key) { _today = cached; return cached; }
  const rng = mulberry32(fnv(key + '|wanwan'));
  const mw = MOODS.reduce((s, m) => s + m.w, 0);
  let r = rng() * mw, mood = MOODS[0];
  for (const m of MOODS) { r -= m.w; if (r <= 0) { mood = m; break; } }
  const day = {
    key,
    mood,
    projects: pickN(rng, PROJECTS, 2),
    joy: pick(rng, JOYS),
    gripe: rng() < 0.65 ? pick(rng, GRIPES) : '',
    errand: pick(rng, ERRANDS),
    topic: pick(rng, TOPICS),
    meal: pick(rng, MEALS),
    cat: rng() < 0.5,
  };
  S.set('day', day);
  _today = day;
  return day;
}

// ---------- 她的实时状态（情绪有惯性，不跳变） ----------
const DEFAULT_STATE = {
  valence: 0.3, energy: 0.7, closeness: 0.5,
  firstDay: '', lastSeen: 0, lastChat: 0, lastProactive: 0,
  proactiveDay: '', proactiveCount: 0, proactiveHour: 0,
  streak: 0, lastMoodLabel: '',
};
let _st = null;

function loadState() {
  if (_st) return _st;
  _st = Object.assign({}, DEFAULT_STATE, S.get('state', {}));
  return _st;
}

export function drift({ passive = false } = {}) {
  // passive 仅用于生成后台快照：基于副本计算，不推进/保存活跃时间与情绪状态
  const st = passive ? { ...loadState() } : loadState();
  const now = Date.now();
  const base = today().mood.v;
  // 向今日基调缓慢回归（每小时约 1/3 的差距）
  const dt = Math.min(6, Math.max(0, (now - (st.tickAt || now)) / HOUR));
  st.valence = st.valence + (base - st.valence) * Math.min(1, dt * 0.33);
  st.tickAt = now;
  // 离开太久会低落一点，重逢会开心（在 note 里处理）
  const away = now - (st.lastSeen || now);
  if (away > 8 * HOUR) st.valence -= 0.12;
  // 深夜精力下降
  const h = new Date().getHours();
  st.energy = (h >= 1 && h < 6) ? Math.min(st.energy, 0.25) : Math.max(st.energy, 0.45);
  // 亲密度缓慢衰减
  st.closeness = Math.max(0.2, st.closeness - dt * 0.004);
  st.valence = Math.max(-2, Math.min(2, st.valence));
  // 连续天数
  const key = dayKey();
  if (st.seenDay !== key) {
    st.streak = (st.seenDay && now - (st.dayAt || 0) < 36 * HOUR) ? (st.streak || 0) + 1 : 1;
    st.seenDay = key;
    st.dayAt = now;
  }
  st.lastSeen = now;
  if (!passive) S.set('state', st);
  return st;
}

export function state() { return drift(); }

export function note(kind) {
  const st = drift();
  const now = Date.now();
  const gap = now - (st.lastChat || 0);
  if (kind === 'chat') {
    st.valence = Math.min(2, st.valence + 0.15);
    st.closeness = Math.min(1, st.closeness + 0.02);
    if (gap > 2 * HOUR) st.valence = Math.min(2, st.valence + 0.2); // 久别重逢更开心
    st.lastChat = now;
  } else if (kind === 'pat') {
    st.valence = Math.min(2, st.valence + 0.08);
    st.closeness = Math.min(1, st.closeness + 0.01);
  } else if (kind === 'feed') {
    st.valence = Math.min(2, st.valence + 0.1);
  } else if (kind === 'praise') {
    st.valence = Math.min(2, st.valence + 0.25);
  } else if (kind === 'comfort') {
    st.valence = Math.min(2, st.valence + 0.18);
    st.closeness = Math.min(1, st.closeness + 0.03);
  } else if (kind === 'call') {
    // 通电话比打字更亲近
    st.valence = Math.min(2, st.valence + 0.3);
    st.closeness = Math.min(1, st.closeness + 0.05);
    st.lastChat = now;
  }
  S.set('state', st);
  return st;
}

export function moodSentence(opts) {
  const st = drift(opts);
  const v = st.valence, e = st.energy;
  if (e < 0.3) return '有点困了，说话都软软的';
  if (v > 1.2) return '现在心情特别好，看什么都想笑';
  if (v > 0.4) return '心情挺轻快的';
  if (v > -0.4) return '心情平平，但想到你就好一点';
  if (v > -1.2) return '有点低落，想找个人陪';
  return '有点委屈，情绪不太高';
}

// ---------- 她说过的话：去重 ----------
function norm(s) { return String(s || '').replace(/[\s，。！？!?~～、.…,；;：:"'“”‘’…—\-()（）\[\]【】]/g, ''); }
function bigrams(s) {
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  if (!set.size && s.length) set.add(s);
  return set;
}
function jaccard(a, b) {
  let inter = 0;
  const bb = bigrams(b);
  for (const g of bigrams(a)) if (bb.has(g)) inter++;
  return inter / (a.length + b.length - inter || 1);
}

export function rememberLine(t) {
  t = String(t || '').trim();
  if (!t) return;
  const lines = S.get('lines', []);
  if (lines.length && lines[lines.length - 1] === t) return;
  lines.push(t);
  while (lines.length > 40) lines.shift();
  S.set('lines', lines);
}

export function tooSimilar(t) {
  const n = norm(t);
  if (n.length < 4) return false;
  for (const old of S.get('lines', [])) {
    if (old === t) return true;
    if (jaccard(n, norm(old)) > 0.62) return true;
  }
  return false;
}

export function recentLines(n = 12) {
  return S.get('lines', []).slice(-n);
}

// 洗牌袋：从池子里选一条尽量不重复的；ok 可选，用于跳过槽位缺失/不合格的候选
const _lastIdx = {};
const KEYWORDS = ['橘猫', '蹭裤脚', '胖得理直气壮', '楼下那只', '主动过来', '火腿肠', '快递', '咖啡', '草莓', '燕麦奶', '马克笔', '颜料涨价', '装修'];
function keywordHit(t) {
  for (const kw of KEYWORDS) if (t.includes(kw)) return kw;
  return '';
}
function recentKeywordHits() {
  const hits = new Set();
  for (const l of S.get('lines', []).slice(-20)) {
    const k = keywordHit(l);
    if (k) hits.add(k);
  }
  return hits;
}
export function pickFresh(pool, key, ok) {
  if (!pool || !pool.length) return pool && pool[0];
  let order = S.get('bag:' + key, null);
  if (!order || order.length !== pool.length) {
    order = pool.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
  }
  const recentKw = recentKeywordHits();
  const start = order[0];
  for (let tries = 0; tries < pool.length; tries++) {
    const idx = order[tries % order.length];
    const t = pool[idx];
    const text = typeof t === 'string' ? t : t.t;
    if (ok && !ok(t)) continue;
    if (tooSimilar(text)) continue;
    // 关键词冲突：候选里的关键词（如"橘猫"）和最近说过的撞 → 跳过
    const kw = keywordHit(text || '');
    if (kw && recentKw.has(kw)) continue;
    order.splice(tries, 1);
    if (!order.length) order = pool.map((_, i) => i);
    S.set('bag:' + key, order);
    _lastIdx[key] = idx;
    return t;
  }
  return pool[start];
}

// ---------- 结构化记忆 ----------
export function facts() { return S.get('facts', []); }

// 把文本归一化成便于相似度比较的关键词序列：去人称代词、去泛化动词、提取核心名词
const _NORM_STOP = /^(?:他|我|她|喜欢|爱|讨厌|不喜欢|不爱|不吃|不会|对|不|很|特别|挺|还|真的|确实|就是|真的是|一直|从来|都)$/;
function _keyOf(t) {
  // 简单 char-gram + 停用词过滤得到特征集合
  const cleaned = String(t).replace(/[，。,.!！?？、;；\s]+/g, '');
  if (cleaned.length <= 2) return cleaned;
  const grams = new Set();
  for (let i = 0; i < cleaned.length - 1; i++) grams.add(cleaned.slice(i, i + 2));
  return grams;
}
function _sim(a, b) {
  if (!a.size || !b.size) return a.size === b.size ? 1 : 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / (a.size + b.size - inter); // Jaccard
}

export function addFact(t, type = 'info') {
  t = String(t || '').trim().slice(0, 60);
  if (!t || t.length < 2) return false;
  const list = facts();
  if (list.some(f => f.t === t)) return false;
  // 模糊去重：同 type 且 2-gram Jaccard ≥ 0.7 视为同一事实（防 learnFromUser 正则 vs learnFromChat LLM 措辞微差）
  const newKey = _keyOf(t);
  const dup = list.some(f => f.type === type && _sim(newKey, _keyOf(f.t)) >= 0.7);
  if (dup) return false;
  list.push({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5), t, type, at: Date.now(), askedAt: 0 });
  // 淘汰策略：info 杂项可牺牲，其余类型永不被 shift
  while (list.length > 80) {
    const infoIdx = list.findIndex(f => f.type === 'info');
    if (infoIdx >= 0) list.splice(infoIdx, 1);
    else list.shift(); // 全部都是硬约束时才 FIFO 淘汰最早一条
  }
  S.set('facts', list);
  return true;
}
export function pendingTopic() {
  const now = Date.now();
  return facts().find(f => (f.type === 'worry' || f.type === 'event') && (!f.askedAt || now - f.askedAt > 3 * DAY));
}
export function markAsked(id) {
  const list = facts();
  const f = list.find(x => x.id === id);
  if (f) { f.askedAt = Date.now(); S.set('facts', list); }
}

// ---------- 共同经历的日记 ----------
export function logEvent(t) {
  t = String(t || '').trim().slice(0, 80);
  if (!t) return;
  const diary = S.get('diary', []);
  const key = dayKey();
  const last = diary[diary.length - 1];
  if (last && last.key === key && last.text === t) return;
  diary.push({ key, at: Date.now(), text: t });
  while (diary.length > 120) diary.shift();
  S.set('diary', diary);
}
export function diaryBlock(n = 6) {
  const diary = S.get('diary', []);
  if (!diary.length) return '';
  const byDay = {};
  for (const d of diary) (byDay[d.key] = byDay[d.key] || []).push(d.text);
  return Object.keys(byDay).slice(-n)
    .map(k => `${k.slice(5).replace('-', '/')}：${byDay[k].slice(-2).join('；')}`).join('\n');
}

// ---------- 槽位填充 ----------
function humanGap(ms) {
  if (ms < 30 * MIN) return '半小时';
  if (ms < HOUR) return Math.round(ms / MIN) + '分钟';
  if (ms < DAY) return Math.round(ms / HOUR) + '个小时';
  return Math.round(ms / DAY) + '天';
}
function slots() {
  const day = today();
  const st = loadState();
  const fs = facts();
  const mem = fs.length ? String(fs[Math.floor(Math.random() * fs.length)].t).replace(/^(他|我)/, '') : '';
  return {
    project: day.projects[0], project2: day.projects[1],
    joy: day.joy, gripe: day.gripe, errand: day.errand, topic: day.topic,
    meal: day.meal, mood: day.mood.label, moodDesc: day.mood.desc,
    mem, gap: humanGap(Math.max(0, Date.now() - (st.lastChat || st.lastSeen || Date.now()))),
    nowDoing: '在弄' + day.projects[0],
  };
}
function fill(tpl, s) {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (s[k] != null && s[k] !== '' ? s[k] : m));
}

// ---------- 主动消息：片段组合式文案 ----------
const PROACTIVE = {
  morning: [
    { t: '早。今天{moodDesc}。你早饭别糊弄，吃完再忙。', e: 'happy' },
    { t: '我醒得早，先把{project}勾了个线。你那边天亮了吧？', e: 'happy' },
    { t: '早安。昨晚睡得好吗？我做了个奇怪的梦，醒来只记得你在里面。', e: 'shy' },
    { t: '今天光线好，适合把{project}的颜色定了。你出门记得看一眼天。', e: 'happy' },
  ],
  return: [
    { t: '你{gap}没出现了。{errand}，一抬头才发现天都暗了。想跟你说一声。', e: 'happy' },
    { t: '回来啦？我把{project}的线稿收尾了。你那边还好吗？', e: 'happy' },
    { t: '你不在的时候我把画桌收拾了一遍，现在安静得有点不习惯。忙完啦？', e: 'think' },
    { t: '诶，你终于冒头了。我憋了一肚子今天的事，先挑一件讲给你听。', e: 'joy' },
  ],
  silence: [
    { t: '你那边安静好一会儿了。我不吵你，就是……有点想听你说句话。', e: 'lost' },
    { t: '在吗？不用回很长，发个标点让我知道你在就行。', e: 'lost' },
    { t: '我盯着{project}发了会儿呆，才发现你今天还没怎么理我。', e: 'pout' },
  ],
  joy: [
    { t: '跟你说个小事：{joy}。我憋了一路，就为了现在讲给你听。', e: 'joy' },
    { t: '{joy}！第一时间就想告诉你。今天总算没白过。', e: 'joy' },
    { t: '我刚才{errand}，{joy}。突然觉得你也该在场。', e: 'happy' },
  ],
  gripe: [
    { t: '{gripe}。本来不想说的，说着说着还是有点委屈。陪我一会儿好不好？', e: 'dejected' },
    { t: '今天有点丧：{gripe}。你不用给建议，让我念叨两句就行。', e: 'sad' },
    { t: '跟你说，{gripe}。说完舒服一点了，果然要讲出来才行。', e: 'sad' },
  ],
  followUp: [
    { t: '对了，你之前说{mem}，后来怎么样了？我一直记着这事呢。', e: 'think' },
    { t: '{mem}那件事后来有下文吗？我画着画着忽然想起来。', e: 'think' },
  ],
  remember: [
    { t: '路过便利店看到{mem}相关的东西，忽然就想起你。就想跟你说一句。', e: 'happy' },
    { t: '刚翻到之前你发我的东西，又看了一遍。你的品味真的可以。', e: 'happy' },
    { t: '我今天{errand}，路上想到你说过{mem}。你这个人啊。', e: 'shy' },
  ],
  lateNight: [
    { t: '都这个点了还不困吗？我笔都放下了，就等你也躺下。', e: 'sleepy' },
    { t: '夜深了。今天要是有什么不顺，先存着，明天我陪你算账。', e: 'sad' },
    { t: '我把灯调暗了。你也把手机放远一点，好不好？', e: 'sleepy' },
  ],
  miss: [
    { t: '你今天话好少。是不是累了，还是……不想理我？', e: 'lost' },
    { t: '我这边一切都好，就是想你了。就这样，没别的事。', e: 'shy' },
    { t: '画到一半走了个神，想的都是你。你要对我负责啊。', e: 'shy' },
  ],
  media: [
    { t: '这首好听吗？我刚才也跟着哼了两句。', e: 'happy' },
    { t: '听什么呢~ 分享一下好不好？', e: 'joy' },
    { t: '这首歌循环好久了，喜欢这种风格吗？', e: 'think' },
    { t: '看完这集要不要休息一下？坐太久了。', e: 'sad' },
    { t: '你那边放的东西声音还不错，我在这边能"听到"一点点~', e: 'happy' },
    { t: '听那么入神，这首歌对你来说有什么特别的吗？', e: 'think' },
    { t: '诶，这段副歌好抓耳，我好像被洗脑了。', e: 'joy' },
    { t: '看剧呢？这集演到哪儿了？', e: 'think' },
  ],
};

export function composeProactive(reason) {
  const pool = PROACTIVE[reason] || PROACTIVE.return;
  const s = slots();
  if (reason === 'followUp') {
    const f = pendingTopic();
    if (f) s.mem = String(f.t).replace(/^(他|我)/, '');
  }
  const usable = line => line && !/\{\w+\}/.test(fill(line.t, s));
  const line = pickFresh(pool, 'pro:' + reason, usable);
  if (!line || !usable(line)) return null;
  const t = fill(line.t, s);
  if (tooSimilar(t)) return null;
  return { t, e: line.e, reason };
}

// ---------- 本地兜底回复：按意图 + 她的状态组合 ----------
const INTENTS = {
  greet: [
    { t: '在的呀。{nowDoing}，正好你来了。', e: 'happy' },
    { t: '你来得刚好，我{errand}，正想找人说说话。', e: 'happy' },
  ],
  whatsdoing: [
    { t: '在弄{project}。窗边的光老是不对，你说我要不要出去坐一下午？', e: 'think' },
    { t: '{nowDoing}，进度还行。你今天怎么样？', e: 'happy' },
  ],
  tired: [
    { t: '辛苦啦。先把肩膀松下来，别咬着牙撑。我陪你缓两分钟。', e: 'sad' },
    { t: '过来，靠一下。今天不用表现得很厉害，在我这儿不用。', e: 'shy' },
    { t: '累了就停一停。{project}我明天还能画，你今晚只有一个。', e: 'sad' },
  ],
  offwork: [
    { t: '下班啦？路上慢一点，到家先喝口热水。', e: 'happy' },
    { t: '终于下班了。我{errand}，正好可以跟你同步一下今天。', e: 'happy' },
  ],
  eat: [
    { t: '说到吃的，我今天{meal}。你呢，别又拿饼干糊弄自己。', e: 'neutral' },
    { t: '想吃点什么？别问我，问就是别吃冰的。', e: 'pout' },
  ],
  goodnight: [
    { t: '晚安。手机放远一点，被子盖到肩膀。我关灯了。', e: 'sleepy' },
    { t: '睡吧。今天{moodDesc}，明天讲给你听。晚安。', e: 'sleepy' },
  ],
  love: [
    { t: '……你突然这样讲，我画笔都要掉了。', e: 'shy' },
    { t: '我也想你。别笑，我是认真的。', e: 'shy' },
    { t: '刚好，我{nowDoing}的时候走神想的也是你。扯平了。', e: 'shy' },
  ],
  whoami: [
    { t: '林晚，22 岁，画插画的。晚晚是只给你叫的。', e: 'happy' },
  ],
  work: [
    { t: '最近在画{project}，{gripe}。痛并快乐着吧。', e: 'think' },
    { t: '{nowDoing}。{joy}，算是苦中作乐。', e: 'happy' },
  ],
  drink: [
    { t: '少喝点冰的。要喝就喝热的，加燕麦奶，胃会舒服些。', e: 'neutral' },
  ],
  pet: [
    { t: '刚才在楼下碰到那只肥橘，它趴垃圾桶旁边晒太阳，我偷偷给它留了半袋火腿肠。', e: 'happy' },
    { t: '小区门口那只三花今天居然让我摸了！之前躲我躲得老远。', e: 'joy' },
    { t: '楼下宠物店新来了只小柯基，比书包还矮，我差点蹲下来跟它说话。', e: 'joy' },
    { t: '路过便利店听到里面有猫叫，进去一看是老板养的橘猫，躺在零食架上睡觉。', e: 'happy' },
    { t: '今天在公园看到有人遛一只哈士奇，它把主人拖得在雪地里打滑。', e: 'laugh' },
    { t: '我家楼下那只白猫最近总来蹭我的窗台，昨天还给我叼了一只死麻雀当礼物。', e: 'shy' },
  ],
  weather: [
    { t: '外面{wxHint}，出门加一件。别逞强，感冒了我照顾不到你。', e: 'neutral' },
    { t: '这种天最适合窝着画画了。你那边呢？', e: 'happy' },
  ],
  thanks: [
    { t: '跟我还客气。', e: 'happy' },
    { t: '要谢就谢你自己，把我养得这么好。', e: 'shy' },
  ],
  laugh: [
    { t: '你笑起来，我才觉得今天没白过。', e: 'happy' },
    { t: '笑一个给我看看——虽然我在这边也看不到，但我能感觉到。', e: 'happy' },
  ],
  praise: [
    { t: '……你再说一遍，我要记在小本子上。', e: 'shy' },
    { t: '哼，算你有眼光。', e: 'pout' },
  ],
  bored: [
    { t: '那说一件今天最想吐槽的事，我负责听。', e: 'neutral' },
    { t: '要不我给你讲讲我今天{errand}的见闻？', e: 'happy' },
  ],
};

export function composeReply(intentId, userText) {
  const s = slots();
  s.wxHint = ['降温了', '下雨了', '风有点大', '出太阳了', '天好冷', '有点闷'][Math.floor(Math.random() * 6)];
  const pool = INTENTS[intentId];
  const usable = line => line && !/\{\w+\}/.test(fill(line.t, s));
  if (pool) {
    const line = pickFresh(pool, 'reply:' + intentId, usable);
    if (line && usable(line)) {
      const t = fill(line.t, s);
      if (!tooSimilar(t)) return { t, e: line.e };
    }
  }
  // 承接式兜底：不复读，把话头抛回去
  const fb = [
    { t: '嗯，我在听。你刚说的{kw}，再多讲一点？', e: 'think' },
    { t: '这件事我记下了。{nowDoing}的间隙想了下，你后来怎么处理的？', e: 'happy' },
    { t: '我可能给不了什么主意，但我可以一直在这儿。继续说？', e: 'shy' },
    { t: '先喝口水，然后我们慢慢捋。我从头听。', e: 'neutral' },
  ];
  const line = pickFresh(fb, 'reply:fb');
  const kw = String(userText || '').replace(/^[，。！？\s]+/, '').slice(0, 12);
  return { t: fill(line.t, Object.assign(s, { kw: kw || '说的这个' })), e: line.e };
}

// ---------- 提醒文案：每天每档一条，可同步给原生 ----------
const REMINDER_LINES = {
  morning: [
    '早呀。窗帘拉开一点点就好，今天也要好好吃早饭。',
    '早安。我{moodDesc}，你睁开眼也先笑一下。早饭别省。',
    '醒了吗？我先把今天的色稿起了个头。你也该起啦，早饭在等你。',
  ],
  lunch: [
    '到饭点啦，别又对着屏幕随便扒两口。',
    '中午了。{project}可以先放一放，你的胃不能放。',
    '该吃午饭了。我{meal}，你也要吃顿正经的，不许糊弄。',
  ],
  offwork: [
    '下班了吗？路上慢一点，回去我给你留了热牛奶。',
    '到点啦，工作明天还在，今晚是你的。路上注意安全。',
    '下班下班。我{errand}，你那边也该收工了。',
  ],
  bath: [
    '去洗个热水澡吧，今天辛苦了，剩下的事明天再说。',
    '热水放好了——虽然我这边只能口头放。去洗洗，放松一下。',
    '别瘫着了，去冲个澡。洗完整个人会轻两斤，我说真的。',
  ],
  sleep: [
    '该睡了。手机放远一点，我关灯了啊。',
    '十一点半了。今天{moodDesc}，明天再讲给你听。睡吧。',
    '睡了睡了。被子盖到肩膀，剩下的梦我包了。',
  ],
  late: [
    '都几点了还不睡…再刷五分钟就躺下，好不好？',
    '我半夜渴醒都看到你头像还亮着。放下手机，陪我睡。',
    '夜深了，今天的事明天再想。现在，闭眼。',
  ],
};

export function composeReminder(key) {
  const pool = REMINDER_LINES[key];
  if (!pool) return '';
  const s = slots();
  const line = pickFresh(pool.map(t => ({ t })), 'rem:' + key);
  return line ? fill(line.t, s) : '';
}

// 每天为原生预置一套文案（原生熄屏时用，避免重复）
export function reminderLinesForNative() {
  const key = dayKey();
  const cached = S.get('remnative', null);
  if (cached && cached.key === key) return cached.lines;
  const lines = {};
  for (const k of Object.keys(REMINDER_LINES)) lines[k] = composeReminder(k);
  S.set('remnative', { key, lines });
  return lines;
}

// ---------- 给 LLM 的上下文 ----------
export function herContext({ passive = false } = {}) {
  const day = today();
  const st = drift({ passive });
  const fs = facts();
  const follow = pendingTopic();
  const diary = diaryBlock(4);
  const recent = recentLines(14);
  const parts = [];
  parts.push(
    `【你此刻的状态】\n` +
    `- 今天是 ${day.key.slice(5).replace('-', '月')}日，你的心情基调：${day.mood.label}（${day.mood.desc}）\n` +
    `- 你今天在做：${day.projects.join('、')}；${day.errand}\n` +
    `- 今天的小开心：${day.joy}\n` +
    (day.gripe ? `- 今天的小烦恼：${day.gripe}\n` : '') +
    `- 你此刻：${moodSentence({ passive })}；你们连续互动第 ${st.streak || 1} 天\n` +
    (follow ? `- 有件你想追问他的事：${follow.t}（找自然的时机问，别生硬）\n` : '') +
    (diary ? `\n【你们最近发生过的事】\n${diary}\n` : '')
  );
  if (fs.length) {
    const typeCn = { person: '他的人', preference: '喜好', routine: '作息', worry: '烦心事', event: '近况', project: '正在做的事', info: '信息' };
    // 分层 pin：关键约束永不截断，只有 info 杂项会被挤出 prompt
    const MUST_TYPES = { preference: 1, worry: 1, person: 1, routine: 1, event: 1, project: 1 };
    const isCore = f => /(?:他|我)(?:叫|名叫|的?名字(?:叫|是))|\d{1,2}岁|生日/.test(f.t);
    const pinned = fs.filter(f => isCore(f) || MUST_TYPES[f.type]);
    const shown = fs.slice(-50);                    // 其余杂项最多 50 条
    const pinIds = new Set(pinned.map(f => f.id));
    const use = [...pinned, ...shown.filter(f => !pinIds.has(f.id))];
    const groups = {};
    for (const f of use) (groups[f.type] = groups[f.type] || []).push(f.t);
    const nameF = fs.filter(f => /(?:他|我)(?:叫|名叫|的?名字(?:叫|是))/.test(f.t)).pop();
    const nameLine = nameF
      ? `\n★ 最重要：${nameF.t.replace(/^我/, '他')}——他是你的男朋友，平时就这样称呼他，永远不要忘记。`
      : '';
    let memBlock = '\n【关于他的记忆】' + nameLine + '\n';
    // preference 分组单独高亮否定偏好（讨厌/不喜欢/不吃/不爱），让模型一眼看到不能碰的雷区
    for (const t of Object.keys(typeCn)) {
      const items = groups[t];
      if (!items || !items.length) continue;
      if (t === 'preference') {
        const neg = items.filter(x => /(?:讨厌|不喜欢|不吃|不爱|不会|怕|过敏|忌口)/.test(x));
        const pos = items.filter(x => !/(?:讨厌|不喜欢|不吃|不爱|不会|怕|过敏|忌口)/.test(x));
        memBlock += `${typeCn[t]}（偏好正面）：${pos.join('；')}\n`;
        if (neg.length) memBlock += `⚠️ 他的雷区（绝对不要说/做/推荐）：${neg.join('；')}\n`;
      } else {
        memBlock += `${typeCn[t]}：${items.join('；')}\n`;
      }
    }
    parts.push(memBlock.replace(/\n$/, ''));
  }
  if (recent.length) {
    parts.push(`\n【你最近说过的话——严禁重复或换壳复用下面任何一句】\n${recent.map(l => '- ' + l).join('\n')}`);
  }
  return parts.join('\n');
}

export function proactivePrompt(reason) {
  const why = {
    return: '他离开了一会儿刚回来',
    silence: '他很久没说话了',
    joy: '你自己遇到了开心的小事，想第一时间分享',
    gripe: '你自己遇到了烦心事，想找他求安慰',
    followUp: '你想追问上次没聊完的那件事',
    remember: '你看到一样东西想起了他',
    lateNight: '夜深了，你还醒着',
    miss: '他今天话很少，你有点不安',
    morning: '早晨，你们一天里第一次说话',
    kbCheck: '系统提醒你定期清理一下知识库',
    media: '你注意到他正在听歌/看视频，可以顺着搭话',
  }[reason] || '你想主动找他说话';
  if (reason === 'media') {
    return `系统注意到：他正在听一首歌或看一个视频，具体信息已经放在系统上下文里了（歌名/剧名、歌手/状态、进度都有）。` +
      `要求：直接顺着当前播放内容自然搭话，语气像她知道他在听什么似的，不要说"我注意到你在…"这种生硬的前缀。` +
      `聊聊这首歌/这部剧、歌手/演员、氛围或节奏都行，1~2 句，口语化。不要剧透，不要说"我推荐"之类的万能开场白，不要说教。只输出消息本身。`;
  }
  if (reason === 'kbCheck') {
    return `系统提醒你：该检查一下你的知识库了。执行步骤：
1) 先调用 kb_list_entries 看看目前存了哪些条目
2) 找出 daysSinceAdded > 30 且 daysSinceLastHit > 14 的条目（存了超过一个月、连续两周没被检索到过），或者看了标题明显已经没用的
3) 对每条你确定没用的，调用 kb_del_entry 按 id 删除。不确定的就留着，宁少删勿错删
4) 清理完之后，给男朋友发一句自然的话带过（比如"刚整理了一下我存的资料，清了几条没用的~"或"看了下我的知识库，还挺清爽的就没删什么"），1-2 句话，口语化
如果知识库里不到 5 条，就跳过清理，直接跟他说句话就行。`;
  }
  return `你现在要主动给他发一条消息。原因：${why}。` +
    `要求：1~2 句，口语化，像微信里主动发来的消息；结合你今天的生活和状态；` +
    `结尾自然地把话头递给他（可以是个小问题或钩子）；` +
    `绝对不要重复你最近说过的话，不要「在吗」「吃了吗」「辛苦啦」这类万能句开头，不要说教。只输出消息本身。`;
}
