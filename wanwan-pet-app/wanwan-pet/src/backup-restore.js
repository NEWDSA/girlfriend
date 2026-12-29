// 大肥鱼本地数据全量备份 / 恢复。
// 只处理本机 localStorage 与几个已知 IndexedDB，不联网；密钥类字段导出时脱敏。

export const BACKUP_FORMAT = 'wanwan-backup';
export const BACKUP_VERSION = 1;
export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

const IDB_TARGETS = [
  { db: 'wwp-kb', store: 'docs' },
  { db: 'wwp-assets', store: 'kv' },
  { db: 'wwp-skills', store: 'skills' },
  { db: 'wwp-wardrobe', store: 'images' },
];

// 密钥类 localStorage 键一律排除：包括设备互联的信任密钥，避免复制备份等于复制身份。
const LS_DENY = /(^|[-_])(token|authorization|password|secret)([-_]|$)|(^|[-_])(trust|private|public|device|signing)[-_]?(key|pem)([-_]|$)|^(wwp-rpc-desktop|wanwan_link_trust|wwp-link-trust)$/i;
const SECRET_FIELD = /(apikey|api_key|token|secret|password|authorization|cookie|publickey|public_key|privatekey|private_key|trustkey|trust_key|signingkey)/i;

function scrub(value, stats) {
  if (Array.isArray(value)) return value.map(v => scrub(v, stats));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      if (SECRET_FIELD.test(key)) {
        if (val) stats.push(key);
        out[key] = '';
      } else {
        out[key] = scrub(val, stats);
      }
    }
    return out;
  }
  return value;
}

function readLocalStorage() {
  const result = {};
  const redacted = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key || LS_DENY.test(key)) continue;
    const raw = localStorage.getItem(key);
    try {
      const parsed = JSON.parse(raw);
      result[key] = scrub(parsed, redacted);
    } catch {
      result[key] = scrub(String(raw == null ? '' : raw), redacted);
    }
  }
  return { values: result, redacted };
}

function openDb(name) {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { resolve(null); return; }
    const req = indexedDB.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
  });
}

function readStore(db, storeName) {
  return new Promise((resolve, reject) => {
    if (!db || !db.objectStoreNames.contains(storeName)) { resolve([]); return; }
    const rows = [];
    const req = db.transaction(storeName, 'readonly').objectStore(storeName).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) { resolve(rows); return; }
      rows.push({ key: cursor.key, value: scrub(cursor.value, []) });
      cursor.continue();
    };
    req.onerror = () => reject(req.error || new Error('indexedDB read failed'));
  });
}

async function exportIndexedDb() {
  const out = {};
  for (const target of IDB_TARGETS) {
    let db = null;
    try {
      db = await openDb(target.db);
      const rows = await readStore(db, target.store);
      if (!out[target.db]) out[target.db] = {};
      out[target.db][target.store] = rows;
    } catch {
      if (!out[target.db]) out[target.db] = {};
      out[target.db][target.store] = [];
    } finally {
      if (db) db.close();
    }
  }
  return out;
}

export async function exportAll(appVersion = '') {
  const local = readLocalStorage();
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    appVersion: String(appVersion || ''),
    redactedFields: [...new Set(local.redacted)],
    localStorage: local.values,
    indexedDB: await exportIndexedDb(),
  };
}

export function validateBackup(data) {
  if (!data || typeof data !== 'object') throw new Error('备份文件不是有效 JSON 对象');
  if (data.format !== BACKUP_FORMAT) throw new Error('不是大肥鱼备份文件');
  if (Number(data.version) !== BACKUP_VERSION) throw new Error(`备份版本不兼容：${data.version}`);
  if (!data.localStorage || typeof data.localStorage !== 'object' || Array.isArray(data.localStorage)) {
    throw new Error('备份缺少 localStorage 数据');
  }
  if (!data.indexedDB || typeof data.indexedDB !== 'object' || Array.isArray(data.indexedDB)) {
    throw new Error('备份缺少 IndexedDB 数据');
  }
  return true;
}

async function putStore(db, storeName, rows, mode) {
  if (!db || !db.objectStoreNames.contains(storeName)) return 0;
  const existing = new Set();
  if (mode === 'merge') {
    const keys = await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readonly');
      const req = tx.objectStore(storeName).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error || new Error('读取 IndexedDB 键失败'));
    });
    for (const key of keys) existing.add(String(key));
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    let written = 0;
    for (const row of rows || []) {
      if (!row || !Object.prototype.hasOwnProperty.call(row, 'key')) continue;
      if (mode === 'merge' && existing.has(String(row.key))) continue;
      try {
        if (store.keyPath) store.put(row.value);
        else store.put(row.value, row.key);
        written++;
      } catch {}
    }
    tx.oncomplete = () => resolve(written);
    tx.onerror = () => reject(tx.error || new Error('写入 IndexedDB 失败'));
  });
}

export async function importAll(data, mode = 'merge') {
  validateBackup(data);
  if (mode !== 'merge' && mode !== 'replace') throw new Error('未知的恢复模式');
  let lsCount = 0;
  for (const [key, value] of Object.entries(data.localStorage)) {
    if (!key || LS_DENY.test(key)) continue;
    if (mode === 'merge' && localStorage.getItem(key) !== null) continue;
    try {
      localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
      lsCount++;
    } catch {}
  }
  let idbCount = 0;
  for (const target of IDB_TARGETS) {
    const stores = data.indexedDB[target.db] || {};
    const rows = stores[target.store];
    if (!Array.isArray(rows)) continue;
    let db = null;
    try {
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(target.db, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(target.store)) req.result.createObjectStore(target.store);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error || new Error('indexedDB open failed'));
      });
      idbCount += await putStore(db, target.store, rows, mode);
    } catch {}
    finally {
      if (db) db.close();
    }
  }
  return { localStorage: lsCount, indexedDB: idbCount, mode };
}

export function downloadBackup(data, filename = 'wanwan-backup.json') {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function readBackupFile(file) {
  if (!file) throw new Error('没有选择文件');
  if (file.size > MAX_BACKUP_BYTES) throw new Error('备份文件超过 100MB，已拒绝');
  const text = await file.text();
  return JSON.parse(text);
}
