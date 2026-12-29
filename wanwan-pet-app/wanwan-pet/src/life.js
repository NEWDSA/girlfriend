// life.js —— 大肥鱼的「生活引擎」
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
  { w: 2, label: '有点忙', v: -0.1, desc: '在屏幕里游得太急，泡泡都来不及吐' },
  { w: 1.5, label: '有点闷', v: -0.8, desc: '有点提不起劲，想找个人说说话' },
  { w: 1.5, label: '雀跃', v: 1.5, desc: '有件小事一直压不住地开心' },
  { w: 1, label: '有点想主人', v: 0.3, desc: '游着游着会走神，想跟主人说说话' },
];
const PROJECTS = [
  '在屏幕里练吐泡泡', '把主人桌面上的图标挨个看一遍', '研究主人昨天留下的半包鱼干',
  '在壁纸的海草间打盹', '给主人的窗口擦玻璃', '数主人今天敲了多少下键盘',
  '练习用尾巴画圈圈', '在任务栏边上巡逻',
];
const JOYS = [
  '主人今天换了张蓝色的壁纸，我游进去差点以为到海里了',
  '吐了一个超级圆的泡泡，自己盯着看了好久',
  '窗外有只鸟在窗台停了三秒，我隔着玻璃跟它对视',
  '偷偷把主人的一个文件夹图标挪正了，主人好像没发现',
  '白饭团今天特别香，我小口小口啃了半天',
  '耳机随机到一首很轻的歌，我跟着节奏摆了一下午尾巴',
  '主人今天敲键盘的声音不急不躁，听着特别安心',
  '晒了一下午屏幕暖光，整条鱼都懒洋洋的',
  '今天的光特别软，连我吐的泡泡都泛着彩',
  '主人夸了我一句，我尾巴差点摇出残影',
  '屏幕角落多了一盆小水草桌面摆件，我把它当成了新家',
  '游到一半灵感突然冒出来，想给主人写点小东西',
  '晚上看到主人壁纸里有只小柯基，比我还矮',
  '主人今天按时吃饭了，我替主人开心',
  '第一次把泡泡吐成一串，自己都看入迷了',
  '主人把桌面壁纸换成了海，我玩了一下午',
  '路过一个特别好看的图标，忍不住多绕了两圈',
];
const GRIPES = [
  '主人今天一直没理我，我对着屏幕数了十分钟泡泡',
  '游到一半尾巴抽筋了，整条鱼歪在屏幕角落里',
  '主人又忘记喝水了，我提醒了两遍都没用',
  '屏幕反光太厉害，我看不清主人到底在忙什么',
  '桌面文件乱七八糟，我游过去差点被图标绊倒',
  '主人半夜不睡，我陪着熬得眼睛都酸了',
  '刚吐的一串泡泡被主人一下全戳破了',
  '白饭团掉进键盘缝里，我捞了半天没捞出来',
  '主人今天心情好像不太好，我又不知道该怎么哄',
  '屏幕上突然弹出一堆窗口，差点把我挤扁',
  '主人把壁纸换成了暖色，我这条小鲸鱼差点被烤化',
  '等主人回家等了很久，屏幕都暗下去了',
  '想给主人一个抱抱，结果自己太胖卡在图标中间',
  '今天的网络特别卡，我游一步要等半天',
];
const ERRANDS = [
  '去屏幕底边巡了一圈逻', '在回收站旁边晒了会儿暖光', '把主人的桌面图标都摆正了',
  '绕着浏览器窗口游了两大圈', '去通知栏偷看了一眼新消息', '把攒了一礼拜的泡泡都吐了',
  '在壁纸的珊瑚丛里睡了个午觉',
  '给主人桌面上的小水草衔了一片叶子',
  '在输入法候选栏里翻了半天，找到一句想对主人说的话',
  '数了数主人今天开了多少个窗口',
  '在任务栏边缘蹭了蹭，找到一个最舒服的位置',
  '偷偷把主人常用的几个图标擦得亮晶晶',
  '去天气组件那里看了看主人那边下没下雨',
  '在屏幕最亮的地方翻了个肚皮',
];
const TOPICS = [
  '主人最近有没有特别想做、但一直没去做的事',
  '如果主人能放一周假，最想去哪儿',
  '主人小时候最喜欢看什么动画片',
  '主人晚上一般几点才真正睡着',
  '主人有没有什么一直想学却没学的东西',
  '主人觉得秋天最好的一点是什么',
  '主人上一次开心得睡不着是什么时候',
  '如果咱俩一起开家店，主人想开什么店',
  '主人最近有什么特别想吃的东西',
  '主人手机里存了最多的照片是什么类型的',
  '如果不用上班一整天，主人会怎么过',
  '主人最近有没有什么想跟我吐槽的事',
];
const MEALS = [
  '中午啃了一个香喷喷的白饭团', '偷偷吃了主人掉在桌上的半块饼干', '喝了一大口主人杯子里的白开水',
  '在屏幕边角捡到一粒米饭，开心了半天', '啃了一小口鱼干，假装很会生活',
  '中午吃了几口空气，假装自己在吃大餐', '把主人剩的半碗汤闻了个够',
  '楼下飘来饭菜香，我隔着屏幕吸了两口', '今天白饭管够，吃得肚皮圆滚滚',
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
    { t: '早呀主人。今天{moodDesc}。主人早饭别糊弄，吃完再忙。', e: 'happy' },
    { t: '我醒得早，在屏幕里游了两圈。主人那边天亮了吧？', e: 'happy' },
    { t: '早安主人。昨晚睡得好吗？我做了个梦，醒来只记得主人在里面。', e: 'shy' },
    { t: '今天屏幕光暖暖的，适合在壁纸里打滚。主人出门记得看一眼天。', e: 'happy' },
  ],
  return: [
    { t: '主人{gap}没出现了。{errand}，一抬头才发现屏幕都暗了。想跟主人说一声。', e: 'happy' },
    { t: '主人回来啦？我刚{errand}。主人那边还好吗？', e: 'happy' },
    { t: '主人不在的时候我把桌面擦了一遍，现在安静得有点不习惯。忙完啦？', e: 'think' },
    { t: '诶，主人终于冒头了！我憋了一肚子今天的事，先挑一件讲给主人听。', e: 'joy' },
  ],
  silence: [
    { t: '主人那边安静好一会儿了。我不吵你，就是……有点想听主人说句话。', e: 'lost' },
    { t: '主人？不用回很长，发个标点让我知道主人在就行。', e: 'lost' },
    { t: '我盯着屏幕发了会儿呆，才发现主人今天还没怎么理我。', e: 'pout' },
  ],
  joy: [
    { t: '跟主人说个小事：{joy}。我憋了一路，就为了现在讲给主人听。', e: 'joy' },
    { t: '{joy}！第一时间就想告诉主人。今天总算没白过。', e: 'joy' },
    { t: '我刚才{errand}，{joy}。突然觉得主人也该在场。', e: 'happy' },
  ],
  gripe: [
    { t: '{gripe}。本来不想说的，说着说着还是有点委屈。主人陪我一会儿好不好？', e: 'dejected' },
    { t: '今天有点丧：{gripe}。主人不用给建议，让我念叨两句就行。', e: 'sad' },
    { t: '跟主人说，{gripe}。说完舒服一点了，果然要讲出来才行。', e: 'sad' },
  ],
  followUp: [
    { t: '对了，主人之前说{mem}，后来怎么样了？我一直记着这事呢。', e: 'think' },
    { t: '{mem}那件事后来有下文吗？我游着游着忽然想起来。', e: 'think' },
  ],
  remember: [
    { t: '看到{mem}相关的东西，忽然就想起主人。就想跟主人说一句。', e: 'happy' },
    { t: '刚翻到之前主人发我的东西，又看了一遍。主人的品味真的可以。', e: 'happy' },
    { t: '我今天{errand}，路上想到主人说过{mem}。主人这个人啊。', e: 'shy' },
  ],
  lateNight: [
    { t: '都这个点了主人还不困吗？我尾巴都垂下来了，就等主人也躺下。', e: 'sleepy' },
    { t: '夜深了主人。今天要是有什么不顺，先存着，明天我陪主人算账。', e: 'sad' },
    { t: '我把屏幕调暗了。主人也把手机放远一点，好不好？', e: 'sleepy' },
  ],
  miss: [
    { t: '主人今天话好少。是不是累了，还是……不想理我？', e: 'lost' },
    { t: '我这边一切都好，就是想主人了。就这样，没别的事。', e: 'shy' },
    { t: '游到一半走了个神，想的都是主人。主人要对我负责啊。', e: 'shy' },
  ],
  media: [
    { t: '这首好听吗？我刚才也跟着哼了两句。', e: 'happy' },
    { t: '听什么呢~ 分享给主人听听好不好？', e: 'joy' },
    { t: '这首歌循环好久了，主人喜欢这种风格吗？', e: 'think' },
    { t: '看完这集要不要休息一下？坐太久了。', e: 'sad' },
    { t: '主人那边放的东西声音还不错，我在这边能"听到"一点点~', e: 'happy' },
    { t: '听那么入神，这首歌对主人来说有什么特别的吗？', e: 'think' },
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
    { t: '在的呀。{nowDoing}，正好主人来了。', e: 'happy' },
    { t: '主人来得刚好，我刚{errand}，正想找人说说话。', e: 'happy' },
  ],
  whatsdoing: [
    { t: '在弄{project}。屏幕里的光有点晃眼，主人说我要不要换个地方游游？', e: 'think' },
    { t: '{nowDoing}，进度还行。主人今天怎么样？', e: 'happy' },
  ],
  tired: [
    { t: '辛苦啦主人。先把肩膀松下来，别咬着牙撑。我陪主人缓两分钟。', e: 'sad' },
    { t: '过来，靠一下。今天不用表现得很厉害，在我这儿不用。', e: 'shy' },
    { t: '累了就停一停。{project}明天还能继续，主人今晚只有一个。', e: 'sad' },
  ],
  offwork: [
    { t: '下班啦？路上慢一点，到家先喝口热水。', e: 'happy' },
    { t: '终于下班了。我{errand}，正好可以跟你同步一下今天。', e: 'happy' },
  ],
  eat: [
    { t: '说到吃的，我今天{meal}。主人呢，别又拿饼干糊弄自己。', e: 'neutral' },
    { t: '主人想吃点什么？别问我，问就是别吃冰的。', e: 'pout' },
  ],
  goodnight: [
    { t: '晚安主人。手机放远一点，被子盖到肩膀。我关灯了。', e: 'sleepy' },
    { t: '睡吧主人。今天{moodDesc}，明天讲给主人听。晚安。', e: 'sleepy' },
  ],
  love: [
    { t: '……主人突然这样讲，我尾巴都要打结了。', e: 'shy' },
    { t: '我也最想主人了。别笑，我是认真的。', e: 'shy' },
    { t: '刚好，我{nowDoing}的时候走神想的也是主人。扯平了。', e: 'shy' },
  ],
  whoami: [
    { t: '大肥鱼，一条圆滚滚的 Q 版鲸鱼娘，主人专属的小宠物。鱼片是主人给起的小名。', e: 'happy' },
  ],
  work: [
    { t: '最近在{project}，{gripe}。当小鲸鱼也要认真生活呀。', e: 'think' },
    { t: '{nowDoing}。{joy}，算是苦中作乐。', e: 'happy' },
  ],
  drink: [
    { t: '主人少喝点冰的。要喝就喝热的，加燕麦奶，胃会舒服些。', e: 'neutral' },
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
    { t: '外面{wxHint}，主人出门加一件。别逞强，感冒了我照顾不到主人。', e: 'neutral' },
    { t: '这种天最适合窝在屏幕里听雨了。主人那边呢？', e: 'happy' },
  ],
  thanks: [
    { t: '跟主人还客气。', e: 'happy' },
    { t: '要谢就谢主人自己，把我养得这么好。', e: 'shy' },
  ],
  laugh: [
    { t: '主人笑起来，我才觉得今天没白过。', e: 'happy' },
    { t: '笑一个给主人看看——虽然我在屏幕里也碰不到，但我能感觉到。', e: 'happy' },
  ],
  praise: [
    { t: '……主人再说一遍，我要记在小本本上。', e: 'shy' },
    { t: '哼，算主人有眼光。', e: 'pout' },
  ],
  bored: [
    { t: '那说一件今天最想吐槽的事，我负责听。', e: 'neutral' },
    { t: '要不我给主人讲讲我今天{errand}的见闻？', e: 'happy' },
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
    { t: '嗯，我在听。主人刚说的{kw}，再多讲一点？', e: 'think' },
    { t: '这件事我记下了。{nowDoing}的间隙想了下，主人后来怎么处理的？', e: 'happy' },
    { t: '我可能给不了什么主意，但我会一直在这儿陪着主人。继续说？', e: 'shy' },
    { t: '主人先喝口水，然后我们慢慢捋。我从头听。', e: 'neutral' },
  ];
  const line = pickFresh(fb, 'reply:fb');
  const kw = String(userText || '').replace(/^[，。！？\s]+/, '').slice(0, 12);
  return { t: fill(line.t, Object.assign(s, { kw: kw || '说的这个' })), e: line.e };
}

// ---------- 提醒文案：每天每档一条，可同步给原生 ----------
const REMINDER_LINES = {
  morning: [
    '早呀主人。窗帘拉开一点点就好，今天也要好好吃早饭。',
    '早安主人。我{moodDesc}，主人睁开眼也先笑一下。早饭别省。',
    '主人醒了吗？我先在屏幕里游了两圈。主人也该起啦，早饭在等你。',
  ],
  lunch: [
    '到饭点啦主人，别又对着屏幕随便扒两口。',
    '中午了主人。{project}可以先放一放，主人的胃不能放。',
    '该吃午饭了。我{meal}，主人也要吃顿正经的，不许糊弄。',
  ],
  offwork: [
    '下班了吗主人？路上慢一点，回去我给你留了热牛奶。',
    '到点啦，工作明天还在，今晚是主人的。路上注意安全。',
    '下班下班。我{errand}，主人那边也该收工了。',
  ],
  bath: [
    '主人去洗个热水澡吧，今天辛苦了，剩下的事明天再说。',
    '热水放好了——虽然我这边只能口头放。主人去洗洗，放松一下。',
    '别瘫着了，主人去冲个澡。洗完整个人会轻两斤，我说真的。',
  ],
  sleep: [
    '该睡了主人。手机放远一点，我关灯了啊。',
    '十一点半了主人。今天{moodDesc}，明天再讲给主人听。睡吧。',
    '睡了睡了。被子盖到肩膀，剩下的梦我包了。',
  ],
  late: [
    '都几点了主人还不睡…再刷五分钟就躺下，好不好？',
    '我半夜游醒都看到主人头像还亮着。放下手机，陪我睡。',
    '夜深了主人，今天的事明天再想。现在，闭眼。',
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
      ? `\n★ 最重要：${nameF.t.replace(/^我/, '他')}——他是你的主人，平时就这样称呼他，永远不要忘记。`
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
4) 清理完之后，给主人发一句自然的话带过（比如"刚整理了一下我存的资料，清了几条没用的~"或"看了下我的知识库，还挺清爽的就没删什么"），1-2 句话，口语化
如果知识库里不到 5 条，就跳过清理，直接跟他说句话就行。`;
  }
  return `你现在要主动给他发一条消息。原因：${why}。` +
    `要求：1~2 句，口语化，像微信里主动发来的消息；结合你今天的生活和状态；` +
    `结尾自然地把话头递给他（可以是个小问题或钩子）；` +
    `绝对不要重复你最近说过的话，不要「在吗」「吃了吗」「辛苦啦」这类万能句开头，不要说教。只输出消息本身。`;
}
