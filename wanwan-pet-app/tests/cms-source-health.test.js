'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

async function main() {
  const built = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', 'cms-source.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
  globalThis.location = { search: '' };
  globalThis.localStorage = makeStorage();
  const mod = new Module('cms-source.cjs');
  mod._compile(built.outputFiles[0].text, 'cms-source.cjs');
  const cms = mod.exports;

  const a = cms.addSource('源A', 'https://a.example.com/api.php', { type: 'cms' });
  const b = cms.addSource('源B', 'https://b.example.com/api.php', { type: 'cms' });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(cms.addSource('源A重复', 'https://a.example.com/api.php', { type: 'cms' }).ok, false, '同地址不得重复添加');
  assert.equal(cms.loadSources().length, 2);

  const imp = cms.importSources(JSON.stringify([
    { name: '源A-导入', api: 'https://a.example.com/api.php' },
    { name: '源C', api: 'https://c.example.com/api.php' },
    { name: '源C重复', api: 'https://c.example.com/api.php' },
  ]));
  assert.equal(imp.ok, true);
  assert.equal(imp.count, 1, '导入时应跳过已存在与同批重复的地址');
  assert.equal(imp.skipped, 1, '同批重复已在提取阶段去重，这里只跳过与现有重复的 A');
  assert.equal(cms.loadSources().length, 3);

  cms.saveProbeResult({ id: a.source.id, ok: true, count: 12, latency: 800, error: '' });
  let h = cms.getSourceHealth(a.source.id);
  assert.equal(h.score, 100, '低延迟成功应得满分');
  assert.equal(h.cooling, false);
  assert.equal(h.failStreak, 0);

  cms.saveProbeResult({ id: b.source.id, ok: false, count: 0, latency: 0, error: 'timeout' });
  h = cms.getSourceHealth(b.source.id);
  assert.equal(h.failStreak, 1);
  assert.equal(h.score, 65);
  assert.equal(h.cooling, true, '首次失败应进入冷却');
  assert.ok(h.cooldownUntil > Date.now());

  const firstCooldown = h.cooldownUntil;
  cms.recordSourceOutcome(b.source.id, { ok: false, count: 0, latency: 0, error: 'timeout' });
  h = cms.getSourceHealth(b.source.id);
  assert.equal(h.failStreak, 2);
  assert.equal(h.score, 30);
  assert.ok(h.cooldownUntil > firstCooldown, '连续失败应延长冷却');

  const picked = cms.selectHealthySources(cms.loadSources());
  const pickedIds = picked.map(s => s.id);
  const cId = cms.loadSources()[2].id;
  assert.equal(pickedIds.length, 2, '默认应跳过冷却中的源');
  assert.ok(pickedIds.includes(a.source.id), '健康源A应保留');
  assert.ok(pickedIds.includes(cId), '未探测的源C应保留');
  assert.ok(!pickedIds.includes(b.source.id), '冷却中的源B应被跳过');
  const withCooldown = cms.selectHealthySources(cms.loadSources(), { includeCooldown: true });
  assert.equal(withCooldown.length, 3, 'includeCooldown 时应保留全部源');
  assert.notEqual(withCooldown[0].id, b.source.id, '强制包含冷却源时，健康源应排在前面');

  cms.recordSourceOutcome(b.source.id, { ok: true, count: 6, latency: 1200, error: '' });
  h = cms.getSourceHealth(b.source.id);
  assert.equal(h.failStreak, 0);
  assert.equal(h.cooling, false, '成功后应清除冷却');
  assert.equal(h.score, 100);

  cms.resetSourceHealth(b.source.id);
  h = cms.getSourceHealth(b.source.id);
  assert.equal(h.score, 100);
  assert.equal(h.lastProbe, 0, '重置后不应残留探测结果');

  // 同一毫秒内连续添加两个源，id 不能重复，否则两者的健康状态会互相覆盖。
  const same1 = cms.addSource('同时1', 'https://same1.example.com/api.php', { type: 'cms' });
  const same2 = cms.addSource('同时2', 'https://same2.example.com/api.php', { type: 'cms' });
  assert.notEqual(same1.source.id, same2.source.id, '同一毫秒内添加的源 id 必须不同');
  const allIds = cms.loadSources().map(s => s.id);
  assert.equal(new Set(allIds).size, allIds.length, '所有片源 id 必须唯一');

  console.log('cms-source-health: 29 assertions passed');
}

main().catch(err => { console.error(err); process.exit(1); });
