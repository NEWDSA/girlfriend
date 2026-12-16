'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const Module = require('module');
const esbuild = require('esbuild');
const { installMemoryIdb } = require('./helpers/memory-idb.cjs');

function loadBrain({ electron = true, pet = false } = {}) {
  installMemoryIdb();
  const memory = new Map();
  global.localStorage = {
    getItem(key) { return memory.has(key) ? memory.get(key) : null; },
    setItem(key, value) { memory.set(key, String(value)); },
    removeItem(key) { memory.delete(key); },
  };
  global.location = { search: pet ? '?mode=pet' : '' };
  global.window = {
    WanwanNative: null,
    wanwanDesktop: electron ? { code: async () => ({ ok: true }) } : null,
    location: global.location,
    URLSearchParams,
    Notification: undefined,
    WanwanCodeWorkspace: {
      handleTool: async (name, args) => JSON.stringify({ ok: true, tool: name, args }),
      contextBlock: () => 'CODE_CONTEXT_TEST',
    },
  };
  Object.defineProperty(global, 'navigator', { value: { userAgent: 'node-test' }, configurable: true });
  const requests = [];
  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    const last = body.messages.at(-1);
    if (last.role === 'tool') {
      return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '工具结果已读' } }] }; } };
    }
    if (body.tools && body.tools.some(t => t.function.name === 'code_list_projects')) {
      return {
        ok: true, status: 200,
        async json() {
          return { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-code-1', type: 'function', function: { name: 'code_list_projects', arguments: '{}' } }] } }] };
        },
      };
    }
    return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '普通回复' } }] }; } };
  };
  const result = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '../wanwan-pet/src/brain.js')],
    bundle: true, write: false, format: 'cjs', platform: 'browser',
  });
  const mod = new Module(`brain-code-${electron}-${pet}.cjs`);
  mod.filename = `brain-code-${electron}-${pet}.cjs`;
  mod.paths = module.paths;
  mod._compile(result.outputFiles[0].text, mod.filename);
  return { brain: mod.exports, requests, memory };
}

test('桌面主窗口注册 code_*，工具调用结果回传', async () => {
  const { brain, requests } = loadBrain({ electron: true, pet: false });
  const profile = { id: 'cloud-code-test', name: 'cloud', base: 'http://127.0.0.1:9/v1', key: 'x', model: 'code-model', caps: { tools: true } };
  brain.upsertProfile(profile);
  brain.setActiveId(profile.id);
  assert.equal(brain.taskNeedsTools({ text: '修下这个 bug' }), true);
  assert.equal(brain.taskNeedsTools({ text: '今天天气不错' }), false);
  await brain.chat('帮我看看项目代码', [], [], {});
  const first = requests[0].body;
  const names = first.tools.map(t => t.function.name);
  for (const name of ['code_list_projects', 'code_read_file', 'code_propose_change', 'code_run_command', 'code_open_ide']) assert.ok(names.includes(name), name);
  assert.ok(first.messages[0].content.includes('桌面代码工作区'));
  assert.ok(first.messages[0].content.includes('CODE_CONTEXT_TEST'));
  const toolMessage = requests.at(-1).body.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call-code-1');
  assert.ok(toolMessage && toolMessage.content.includes('code_list_projects'));
});

test('桌宠和非桌面端不注入 code_*；关闭系统操作后也不可用', async () => {
  for (const opts of [{ electron: true, pet: true }, { electron: false, pet: false }]) {
    const { brain, requests } = loadBrain(opts);
    const profile = { id: 'cloud-code-test', name: 'cloud', base: 'http://127.0.0.1:9/v1', key: 'x', model: 'code-model', caps: { tools: true } };
    brain.upsertProfile(profile);
    brain.setActiveId(profile.id);
    await brain.chat('你好', [], [], {});
    const names = (requests[0].body.tools || []).map(t => t.function.name);
    assert.equal(names.some(n => n.startsWith('code_')), false);
  }
  const { brain, requests, memory } = loadBrain({ electron: true, pet: false });
  memory.set('wwp-sysops', '0');
  const profile = { id: 'cloud-code-test', name: 'cloud', base: 'http://127.0.0.1:9/v1', key: 'x', model: 'code-model', caps: { tools: true } };
  brain.upsertProfile(profile);
  brain.setActiveId(profile.id);
  await brain.chat('你好', [], [], {});
  assert.equal((requests[0].body.tools || []).some(t => t.function.name.startsWith('code_')), false);
});
