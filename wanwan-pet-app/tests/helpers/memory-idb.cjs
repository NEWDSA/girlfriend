'use strict';
// 仅供 Node 测试的极简 IndexedDB：支持 get/put/delete 和事务完成回调。
class FakeRequest {
  constructor() { this.onsuccess = null; this.onerror = null; this.result = undefined; this.error = null; }
  ok(result) { this.result = result; queueMicrotask(() => this.onsuccess && this.onsuccess()); return this; }
  fail(error) { this.error = error; queueMicrotask(() => this.onerror && this.onerror()); return this; }
}
class FakeTransaction {
  constructor(db, mode) { this.db = db; this.mode = mode; this.oncomplete = null; this.onerror = null; this.onabort = null; this.done = false; }
  objectStore(name) { return new FakeStore(this, name); }
  complete() { if (this.done) return; this.done = true; queueMicrotask(() => this.oncomplete && this.oncomplete()); }
}
class FakeStore {
  constructor(tx, name) { this.tx = tx; this.name = name; }
  records() {
    if (!this.tx.db.records.has(this.name)) this.tx.db.records.set(this.name, new Map());
    return this.tx.db.records.get(this.name);
  }
  get(id) {
    const r = new FakeRequest();
    r.ok(this.records().has(id) ? structuredClone(this.records().get(id)) : undefined);
    queueMicrotask(() => this.tx.complete());
    return r;
  }
  put(value) {
    const r = new FakeRequest();
    if (this.tx.mode !== 'readwrite') return r.fail(new Error('readonly'));
    this.records().set(value.id, structuredClone(value));
    queueMicrotask(() => this.tx.complete());
    return r.ok(value.id);
  }
  delete(id) {
    const r = new FakeRequest();
    if (this.tx.mode !== 'readwrite') return r.fail(new Error('readonly'));
    this.records().delete(id);
    queueMicrotask(() => this.tx.complete());
    return r.ok(undefined);
  }
}
function installMemoryIdb() {
  const databases = new Map();
  global.indexedDB = {
    open(dbName) {
      if (!databases.has(dbName)) databases.set(dbName, { records: new Map(), tx: null });
      const db = databases.get(dbName);
      const r = new FakeRequest();
      r.result = {
        objectStoreNames: { contains: () => true },
        transaction(_names, mode) { const tx = new FakeTransaction(db, mode); db.tx = tx; return tx; },
      };
      queueMicrotask(() => r.onsuccess && r.onsuccess());
      return r;
    },
  };
  return databases;
}
module.exports = { installMemoryIdb };
