// 本地知识库：IndexedDB 存文档与分块，优先向量检索（/embeddings），失败退回关键词检索。
const DB_NAME = 'wwp-kb';
const CATS_KEY = 'wwp-kb-categories';
const DEFAULT_CATEGORIES = [
  { id: 'work', name: '工作项目', builtIn: true },
  { id: 'life', name: '生活习惯', builtIn: true },
  { id: 'interests', name: '兴趣偏好', builtIn: true },
  { id: 'study', name: '学习资料', builtIn: true },
  { id: 'chat', name: '聊天归档', builtIn: true },
];
let dbPromise = null;

function db() {
  if (!dbPromise) {
    dbPromise = new Promise((res, rej) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore('docs', { keyPath: 'id' });
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
  }
  return dbPromise;
}

async function getAll() {
  const d = await db();
  return new Promise((res, rej) => {
    const rq = d.transaction('docs', 'readonly').objectStore('docs').getAll();
    rq.onsuccess = () => res(rq.result || []);
    rq.onerror = () => rej(rq.error);
  });
}

async function getRaw(id) {
  const d = await db();
  return new Promise((res, rej) => {
    const rq = d.transaction('docs', 'readonly').objectStore('docs').get(id);
    rq.onsuccess = () => res(rq.result || null);
    rq.onerror = () => rej(rq.error);
  });
}

async function put(doc) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('docs', 'readwrite');
    t.objectStore('docs').put(doc);
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
}

export async function delDoc(id) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('docs', 'readwrite');
    t.objectStore('docs').delete(id);
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
}

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- 分类：定义存 localStorage，资料只存稳定的 categoryId ----------

export function cleanCategoryName(value) {
  return String(value == null ? '' : value).trim().slice(0, 16);
}

export function listCategories() {
  let raw = null;
  try { raw = localStorage.getItem(CATS_KEY); } catch {}
  if (raw == null) {
    const initial = DEFAULT_CATEGORIES.map(c => ({ ...c }));
    try { localStorage.setItem(CATS_KEY, JSON.stringify(initial)); } catch {}
    return initial;
  }
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('bad categories');
    const seen = new Set();
    return parsed.filter(c => c && typeof c.id === 'string' && c.id && typeof c.name === 'string')
      .filter(c => !seen.has(c.id) && seen.add(c.id))
      .map(c => ({ id: c.id, name: cleanCategoryName(c.name), builtIn: !!c.builtIn }))
      .filter(c => c.name);
  } catch {
    return DEFAULT_CATEGORIES.map(c => ({ ...c }));
  }
}

function saveCategories(cats) {
  try { localStorage.setItem(CATS_KEY, JSON.stringify(cats)); } catch {}
}

export function createCategory(name) {
  const clean = cleanCategoryName(name);
  if (!clean) throw new Error('分类名称不能为空');
  const cats = listCategories();
  if (cats.some(c => c.name.toLowerCase() === clean.toLowerCase())) throw new Error('已有同名分类');
  const cat = { id: 'c-' + uid(), name: clean, builtIn: false };
  cats.push(cat);
  saveCategories(cats);
  return cat;
}

export function renameCategory(id, name) {
  const clean = cleanCategoryName(name);
  if (!clean) throw new Error('分类名称不能为空');
  const cats = listCategories();
  const cat = cats.find(c => c.id === id);
  if (!cat) throw new Error('分类不存在');
  if (cats.some(c => c.id !== id && c.name.toLowerCase() === clean.toLowerCase())) throw new Error('已有同名分类');
  cat.name = clean;
  saveCategories(cats);
  return cat;
}

/** 按 id 或精确名称查找分类；空值返回未分类，找不到返回 null。 */
export function resolveCategory(ref, cats = listCategories()) {
  const value = String(ref == null ? '' : ref).trim();
  if (!value || value === 'none' || value === 'uncategorized' || value === '未分类') {
    return { id: '', name: '未分类' };
  }
  const lower = value.toLowerCase();
  const found = cats.find(c => c.id === value || c.name === value || c.name.toLowerCase() === lower);
  return found ? { id: found.id, name: found.name } : null;
}

export function categoryName(id, cats = listCategories()) {
  return (cats.find(c => c.id === id) || {}).name || '未分类';
}

/** 删除分类只解除资料归属，不删除资料。 */
export async function deleteCategory(id) {
  const categoryId = String(id || '');
  if (!categoryId) return 0;
  const moved = await reassignCategoryDocs(categoryId, '');
  saveCategories(listCategories().filter(c => c.id !== categoryId));
  return moved;
}

export async function reassignCategoryDocs(categoryId, nextCategoryId = '') {
  const from = String(categoryId || '');
  const to = String(nextCategoryId || '');
  if (!from || from === to) return 0;
  const d = await db();
  let count = 0;
  await new Promise((res, rej) => {
    const t = d.transaction('docs', 'readwrite');
    const store = t.objectStore('docs');
    const rq = store.openCursor();
    rq.onsuccess = () => {
      const cursor = rq.result;
      if (!cursor) return;
      const doc = cursor.value;
      if ((doc.categoryId || '') === from) {
        doc.categoryId = to;
        doc.updatedAt = Date.now();
        cursor.update(doc);
        count++;
      }
      cursor.continue();
    };
    rq.onerror = () => rej(rq.error);
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
  return count;
}

// ---------- 旧记录兼容与展示 ----------

/** 旧版长段落按 60 字重叠切分；查看时去掉能确认的重叠部分，无法完全还原原文。 */
export function mergeChunkText(chunks) {
  const texts = (chunks || []).map(c => String((c && c.t) || '').trim()).filter(Boolean);
  if (!texts.length) return '';
  let out = texts[0];
  for (let i = 1; i < texts.length; i++) {
    const next = texts[i];
    if (!next || out.endsWith(next)) continue;
    const max = Math.min(120, out.length, next.length);
    let overlap = 0;
    for (let k = max; k >= 8; k--) {
      if (out.slice(-k) === next.slice(0, k)) { overlap = k; break; }
    }
    if (overlap) out += next.slice(overlap);
    else out += (out.endsWith('\n') ? '' : '\n\n') + next;
  }
  return out;
}

function chunkTexts(doc) {
  return Array.isArray(doc.chunks) ? doc.chunks : [];
}

function docText(doc) {
  if (typeof doc.content === 'string') return doc.content;
  return mergeChunkText(chunkTexts(doc));
}

function makePreview(doc) {
  return docText(doc).replace(/\s+/g, ' ').trim().slice(0, 150);
}

function daysSince(ts, now) {
  return ts ? Math.floor((now - ts) / 86400000) : null;
}

function toMeta(doc, now = Date.now()) {
  const chunks = chunkTexts(doc);
  return {
    id: doc.id,
    name: doc.name,
    categoryId: doc.categoryId || '',
    at: doc.at,
    updatedAt: doc.updatedAt || doc.at,
    chars: doc.chars ?? docText(doc).length,
    chunks: chunks.length,
    vectorized: !!doc.vectorized,
    embedModel: doc.embedModel || '',
    embedError: doc.embedError || '',
    source: doc.source || '',
    lastHitAt: doc.lastHitAt || null,
    daysSinceLastHit: daysSince(doc.lastHitAt, now),
    daysSinceAdded: daysSince(doc.at, now),
    hasContent: typeof doc.content === 'string' && !!doc.content.trim(),
    legacyContent: typeof doc.content !== 'string',
    preview: makePreview(doc),
  };
}

function toDetail(doc) {
  return {
    ...toMeta(doc),
    content: docText(doc),
  };
}

function categoryMatches(value, filter) {
  if (filter == null || filter === 'all') return true;
  if (filter === '' || filter === 'uncategorized' || filter === 'none') return !value;
  return value === filter;
}

function queryMatches(doc, terms) {
  if (!terms.length) return true;
  const chunks = chunkTexts(doc);
  const haystack = [doc.name, typeof doc.content === 'string' ? doc.content : '', ...chunks.map(c => c.t)]
    .join('\n').toLowerCase();
  return terms.every(term => haystack.includes(term));
}

export async function listDocs(filter = {}) {
  const docs = await getAll();
  const query = String((filter && filter.query) || '').trim().toLowerCase();
  const terms = query ? query.split(/\s+/).filter(Boolean) : [];
  const categoryId = filter && filter.categoryId;
  const now = Date.now();
  return docs
    .filter(d => categoryMatches(d.categoryId || '', categoryId))
    .filter(d => queryMatches(d, terms))
    .sort((a, b) => (b.updatedAt || b.at || 0) - (a.updatedAt || a.at || 0))
    .map(d => toMeta(d, now));
}

export async function searchDocs(filter = {}) {
  return listDocs(filter);
}

export async function getDoc(id) {
  const doc = await getRaw(String(id || ''));
  return doc ? toDetail(doc) : null;
}

export function chunkText(text, size = 450, overlap = 60) {
  const clean = String(text || '').replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];
  const chunks = [];
  let cur = '';
  const flush = () => { if (cur.trim()) chunks.push(cur.trim()); cur = ''; };
  for (const p of clean.split(/\n{2,}/)) {
    if (cur && (cur + '\n\n' + p).length > size) flush();
    if (p.length <= size) { cur = cur ? cur + '\n\n' + p : p; continue; }
    flush();
    for (let i = 0; i < p.length; i += size - overlap) {
      chunks.push(p.slice(i, i + size));
      if (i + size >= p.length) break;
    }
  }
  flush();
  return chunks.slice(0, 400);
}

async function embed(texts, cfg) {
  const base = cfg.base.replace(/\/+$/, '');
  const out = [];
  for (let i = 0; i < texts.length; i += 16) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(base + '/embeddings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(cfg.key ? { Authorization: 'Bearer ' + cfg.key } : {}) },
        body: JSON.stringify({ model: cfg.embedModel, input: texts.slice(i, i + 16) }),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const data = (j.data || []).slice().sort((a, b) => a.index - b.index);
      if (data.length !== Math.min(16, texts.length - i)) throw new Error('返回数量不对');
      for (const d of data) out.push(d.embedding);
    } finally {
      clearTimeout(timer);
    }
  }
  return out;
}

function canEmbed(cfg) {
  return !!(cfg && cfg.embedModel && cfg.base && (cfg.key || cfg.local));
}

async function applyEmbeddings(doc, chunks, cfg) {
  doc.vectorized = false;
  doc.embedModel = '';
  doc.embedError = '';
  if (!canEmbed(cfg)) return;
  try {
    const vecs = await embed(chunks.map(c => c.t), cfg);
    doc.chunks = chunks.map((c, i) => ({ t: c.t, v: vecs[i] }));
    doc.vectorized = true;
    doc.embedModel = cfg.embedModel;
  } catch (e) {
    doc.embedError = String((e && e.message) || e);
  }
}

export async function addDoc(name, text, cfg, options = {}) {
  const rawText = String(text || '');
  const chunks = chunkText(rawText);
  if (!chunks.length) return { ok: false, msg: '没有提取到文字' };
  const now = Date.now();
  const categories = listCategories();
  const requestedCategory = String(options.categoryId || '');
  const categoryId = categories.some(c => c.id === requestedCategory) ? requestedCategory : '';
  const doc = {
    id: uid(), name: String(name || '未命名').slice(0, 60), at: now, updatedAt: now,
    categoryId, source: String(options.source || 'manual').slice(0, 24),
    content: rawText, chars: rawText.length, chunks: chunks.map(t => ({ t })),
    vectorized: false, embedModel: '',
  };
  await applyEmbeddings(doc, chunks.map(t => ({ t })), cfg);
  await put(doc);
  return {
    ok: true, id: doc.id, chunks: chunks.length, vectorized: doc.vectorized,
    embedError: doc.embedError, categoryId: doc.categoryId,
  };
}

/** 标题/分类修改不重算分块；正文变化才重新分块和向量化。 */
export async function updateDoc(id, patch = {}, cfg = null) {
  const doc = await getRaw(String(id || ''));
  if (!doc) throw new Error('这条资料已不存在');
  let contentChanged = false;
  if (patch.name !== undefined) {
    const name = String(patch.name == null ? '' : patch.name).trim().slice(0, 60);
    if (!name) throw new Error('标题不能为空');
    doc.name = name;
  }
  if (patch.categoryId !== undefined) {
    const categoryId = String(patch.categoryId || '');
    if (categoryId && !listCategories().some(c => c.id === categoryId)) throw new Error('分类不存在，请重新选择');
    doc.categoryId = categoryId;
  }
  if (patch.content !== undefined) {
    const content = String(patch.content);
    if (!content.trim()) throw new Error('正文不能为空');
    const previousContent = typeof doc.content === 'string' ? doc.content : mergeChunkText(doc.chunks);
    if (content !== previousContent) {
      const chunks = chunkText(content);
      if (!chunks.length) throw new Error('正文没有有效文字');
      doc.chunks = chunks.map(t => ({ t }));
      doc.chars = content.length;
      contentChanged = true;
      await applyEmbeddings(doc, doc.chunks, cfg);
    }
    // 旧资料即使正文未改动，也把查看时的合并文本保存下来；内容相同则不重复切分/向量化。
    doc.content = content;
  }
  doc.updatedAt = Date.now();
  await put(doc);
  return { ok: true, ...toDetail(doc), contentChanged };
}

const STOP = new Set('的了是我你他她它们在有和就不人都一很也到说要去会着看好这那什么怎么吗呢吧啊呀嘛么请帮告诉'.split(''));

function tokenize(text) {
  const t = String(text).toLowerCase();
  const terms = [...(t.match(/[a-z0-9_]{2,}/g) || [])];
  const zh = t.replace(/[^一-鿿]/g, '');
  for (let i = 0; i < zh.length - 1; i++) {
    const g = zh.slice(i, i + 2);
    if (!STOP.has(g[0]) && !STOP.has(g[1])) terms.push(g);
  }
  return [...new Set(terms)];
}

function keywordScore(terms, text) {
  if (!terms.length) return 0;
  const t = text.toLowerCase();
  let hit = 0;
  for (const w of terms) {
    let idx = t.indexOf(w), n = 0;
    while (idx >= 0 && n < 3) { n++; idx = t.indexOf(w, idx + w.length); }
    hit += n / 3;
  }
  return hit / terms.length;
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

async function touchLastHit(ids) {
  if (!ids.size) return;
  const d = await db();
  const now = Date.now();
  await new Promise((res, rej) => {
    const t = d.transaction('docs', 'readwrite');
    const rq = t.objectStore('docs').openCursor();
    rq.onsuccess = () => {
      const cursor = rq.result;
      if (!cursor) return;
      if (ids.has(cursor.primaryKey)) {
        const doc = cursor.value;
        doc.lastHitAt = now;
        cursor.update(doc);
      }
      cursor.continue();
    };
    rq.onerror = () => rej(rq.error);
    t.oncomplete = res;
    t.onerror = () => rej(t.error);
  });
}

export async function retrieve(query, cfg, k = 4) {
  const q = String(query || '').trim();
  if (!q) return [];
  const docs = await getAll();
  if (!docs.length) return [];
  let qvec = null;
  if (cfg && cfg.embedModel && cfg.base && (cfg.key || cfg.local) && docs.some(d => d.vectorized && d.embedModel === cfg.embedModel)) {
    try { [qvec] = await embed([q.slice(0, 500)], cfg); } catch {}
  }
  const terms = tokenize(q);
  const scored = [];
  const hitIds = new Set();
  for (const d of docs) {
    for (const c of chunkTexts(d)) {
      let s = 0;
      if (qvec && c.v && c.v.length === qvec.length) {
        const sim = cosine(qvec, c.v);
        if (sim >= 0.35) s = sim;
      } else {
        const ks = keywordScore(terms, c.t);
        if (ks >= 0.15) s = ks * 0.9;
      }
      if (s > 0) {
        scored.push({ docId: d.id, doc: d.name, categoryId: d.categoryId || '', text: c.t, s });
        hitIds.add(d.id);
      }
    }
  }
  await touchLastHit(hitIds).catch(() => {});
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, k);
}
