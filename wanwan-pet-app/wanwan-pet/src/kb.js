// 本地知识库：IndexedDB 存文档分块，优先向量检索（/embeddings），失败退回关键词检索。
const DB_NAME = 'wwp-kb';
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

export async function listDocs() {
  const docs = await getAll();
  return docs
    .sort((a, b) => b.at - a.at)
    .map(d => ({
      id: d.id, name: d.name, at: d.at, chars: d.chars, chunks: d.chunks.length,
      vectorized: d.vectorized, lastHitAt: d.lastHitAt || null,
      daysSinceLastHit: d.lastHitAt ? Math.floor((Date.now() - d.lastHitAt) / 86400000) : null,
      daysSinceAdded: Math.floor((Date.now() - d.at) / 86400000),
    }));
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
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.key },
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

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export async function addDoc(name, text, cfg) {
  const chunks = chunkText(text);
  if (!chunks.length) return { ok: false, msg: '没有提取到文字' };
  const doc = {
    id: uid(), name: String(name || '未命名').slice(0, 60), at: Date.now(),
    chars: text.length, chunks: chunks.map(t => ({ t })), vectorized: false, embedModel: '',
  };
  if (cfg && cfg.embedModel && cfg.base && cfg.key) {
    try {
      const vecs = await embed(chunks, cfg);
      doc.chunks = chunks.map((t, i) => ({ t, v: vecs[i] }));
      doc.vectorized = true;
      doc.embedModel = cfg.embedModel;
    } catch (e) {
      doc.embedError = String((e && e.message) || e);
    }
  }
  await put(doc);
  return { ok: true, id: doc.id, chunks: chunks.length, vectorized: doc.vectorized, embedError: doc.embedError };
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

export async function retrieve(query, cfg, k = 4) {
  const q = String(query || '').trim();
  if (!q) return [];
  const docs = await getAll();
  if (!docs.length) return [];
  let qvec = null;
  if (cfg && cfg.embedModel && cfg.base && cfg.key && docs.some(d => d.vectorized && d.embedModel === cfg.embedModel)) {
    try { [qvec] = await embed([q.slice(0, 500)], cfg); } catch {}
  }
  const terms = tokenize(q);
  const scored = [];
  const hitIds = new Set();
  for (const d of docs) {
    for (const c of d.chunks) {
      let s = 0;
      if (qvec && c.v && c.v.length === qvec.length) {
        const sim = cosine(qvec, c.v);
        if (sim >= 0.35) s = sim;
      } else {
        const ks = keywordScore(terms, c.t);
        if (ks >= 0.15) s = ks * 0.9;
      }
      if (s > 0) { scored.push({ doc: d.name, text: c.t, s }); hitIds.add(d.id); }
    }
  }
  // 命中过的文档更新 lastHitAt（写回 IndexedDB）
  if (hitIds.size) {
    const now = Date.now();
    for (const d of docs) if (hitIds.has(d.id)) { d.lastHitAt = now; await put(d); }
  }
  scored.sort((a, b) => b.s - a.s);
  return scored.slice(0, k);
}