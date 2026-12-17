'use strict';
// 提示词中心回归：node tests/prompt-center.test.js
const assert = require('assert');
const path = require('path');
const Module = require('module');
const esbuild = require('esbuild');

const memory = new Map();
global.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); },
};

const result = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../wanwan-pet/src/prompt-center.js')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
});
const code = result.outputFiles[0].text;
const mod = new Module('prompt-center-bundle');
mod.filename = 'prompt-center-bundle.cjs';
mod.paths = module.paths;
mod._compile(code, mod.filename);
const p = mod.exports;

const initial = p.defaultConfig();
assert.strictEqual(initial.append, '');
assert.strictEqual(initial.advanced, false);
assert.strictEqual(initial.core, '');
for (const scene of p.PROMPT_SCENES) assert.strictEqual(initial.scenes[scene.id], true);
assert.strictEqual(p.customBlock('chat', initial), '');
assert.strictEqual(p.resolveCore(initial), p.defaultCore(), 'default core must remain persona.json core');

const normalized = p.normalizeConfig({
  append: '  自定义规则  ',
  advanced: false,
  core: 'ignored while advanced=false',
  scenes: { chat: false, call: true, unknown: false },
});
assert.strictEqual(normalized.append, '  自定义规则  ');
assert.strictEqual(normalized.scenes.chat, false);
assert.strictEqual(normalized.scenes.call, true);
assert.strictEqual(normalized.scenes.voice, true, 'missing scene falls back to enabled');
assert.strictEqual(normalized.scenes.unknown, undefined, 'unknown scenes are dropped');
assert.strictEqual(p.customBlock('chat', normalized), '');
assert(p.customBlock('call', normalized).includes('自定义规则'));
assert.strictEqual(p.resolveCore(normalized), p.defaultCore());

const advanced = p.normalizeConfig({ advanced: true, core: '自定义核心' });
assert.strictEqual(p.resolveCore(advanced), '自定义核心');
const blankAdvanced = p.normalizeConfig({ advanced: true, core: '   ' });
assert.strictEqual(p.resolveCore(blankAdvanced), p.defaultCore(), 'blank advanced core falls back');
assert(p.resolveCore(advanced, { gameWrite: true }).includes('自定义核心'));

const huge = '字'.repeat(p.APPEND_MAX + 500);
assert.strictEqual(p.normalizeConfig({ append: huge }).append.length, p.APPEND_MAX);
const local = p.customRules('chat', p.normalizeConfig({ append: huge }), true);
assert.strictEqual(local.length, p.LOCAL_CUSTOM_MAX);
assert(p.customBlock('call', normalized).startsWith('\n\n' + p.CUSTOM_HEADER));

p.saveConfig({ append: '保存测试', scenes: { chat: false } });
assert.strictEqual(p.getConfig().append, '保存测试');
assert.strictEqual(p.getConfig().scenes.chat, false);
assert.strictEqual(p.getConfig().scenes.voice, true);
p.resetConfig();
assert.strictEqual(p.getConfig().append, '');
assert.strictEqual(p.getConfig().advanced, false);

assert(p.estimateTokens('你好') >= 2);
assert(p.estimateTokens('abcd') >= 1);
console.log('PASS prompt-center: defaults, normalization, scenes, core override, limits, persistence, reset');
