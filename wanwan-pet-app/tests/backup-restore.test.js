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
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', 'backup-restore.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const mod = new Module('backup-restore.cjs');
  mod._compile(built.outputFiles[0].text, 'backup-restore.cjs');
  const backup = mod.exports;
  globalThis.localStorage = makeStorage({
    'wwp-chatLog': JSON.stringify([{ role: 'me', text: '你好' }]),
    'wwp-models': JSON.stringify([{ name: 'm1', apiKey: 'sk-secret', base: 'https://api.example.com' }]),
    'wwp-rpc-desktop': JSON.stringify({ url: 'http://1.2.3.4:47820', token: 'pair-secret' }),
    'wwl-reminders': JSON.stringify([{ time: '08:30' }]),
    'wwp-link-trust': JSON.stringify({ publicKey: 'pk-secret', fingerprint: 'abcd1234' }),
    'wwp-trust-key': JSON.stringify({ privateKey: 'priv-secret' }),
    'wwp-device-key': JSON.stringify({ key: 'dev-secret' }),
  });
  delete globalThis.indexedDB;

  const data = await backup.exportAll('1.2.2');
  assert.equal(data.format, 'wanwan-backup');
  assert.equal(data.version, 1);
  assert.ok(data.localStorage['wwp-chatLog'], '聊天记录应被导出');
  assert.ok(data.localStorage['wwl-reminders'], '提醒应被导出');
  assert.equal(data.localStorage['wwp-rpc-desktop'], undefined, '配对 token 不得进备份');
  assert.equal(data.localStorage['wwp-link-trust'], undefined, '可信设备公钥不得进备份');
  assert.equal(data.localStorage['wwp-trust-key'], undefined, '信任密钥不得进备份');
  assert.equal(data.localStorage['wwp-device-key'], undefined, '设备密钥不得进备份');
  assert.equal(data.localStorage['wwp-models'][0].apiKey, '', 'API Key 必须脱敏');
  assert.ok(data.redactedFields.includes('apiKey'), '应记录脱敏字段');
  assert.deepEqual(backup.validateBackup(data), true);

  assert.throws(() => backup.validateBackup({ format: 'other' }), /不是大肥鱼备份文件/);
  assert.throws(() => backup.validateBackup({ ...data, version: 99 }), /版本不兼容/);

  globalThis.localStorage = makeStorage({ 'wwp-chatLog': 'local-new' });
  let r = await backup.importAll(data, 'merge');
  assert.equal(r.localStorage, 2, '合并模式只写入本机缺失的键');
  assert.equal(globalThis.localStorage.getItem('wwp-chatLog'), 'local-new', '合并不得覆盖已有内容');
  assert.equal(globalThis.localStorage.getItem('wwp-rpc-desktop'), null, '恢复也不得写入 token');

  globalThis.localStorage = makeStorage({ 'wwp-chatLog': 'local-new' });
  r = await backup.importAll(data, 'replace');
  assert.equal(r.localStorage, 3);
  assert.equal(globalThis.localStorage.getItem('wwp-chatLog'), JSON.stringify([{ role: 'me', text: '你好' }]), '覆盖模式应替换同名键');

  console.log('backup-restore: 14 assertions passed');
}

main().catch(err => { console.error(err); process.exit(1); });
