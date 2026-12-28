'use strict';
// AI 诊断修复回归：DeepSeek thinking 开关、输出上限调节、纯聊天不带 tools、失败透出与工具循环耗尽文案。
// 运行：node tests/ai-failure.test.js
const assert = require('assert');
const path = require('path');
const Module = require('module');
const esbuild = require('esbuild');
const { installMemoryIdb } = require('./helpers/memory-idb.cjs');
installMemoryIdb();

const memory = new Map();
global.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); },
};
global.location = { search: '' };
global.window = {
  WanwanNative: null,
  location: global.location,
  URLSearchParams,
  Notification: undefined,
};
Object.defineProperty(global, 'navigator', { value: { userAgent: 'node-test' }, configurable: true });

const requests = [];
let handler = async () => ({ ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '在呢' } }] }; } });
global.fetch = async (url, options = {}) => {
  requests.push({ url, ...options, parsed: JSON.parse(options.body) });
  return handler(url, options);
};

const result = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../wanwan-pet/src/brain.js')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
});
const mod = new Module('brain-bundle.cjs');
mod.filename = 'brain-bundle.cjs';
mod.paths = module.paths;
mod._compile(result.outputFiles[0].text, mod.filename);
const brain = mod.exports;

const deepseekBase = {
  id: 'ds-flash', name: 'DeepSeek Flash', base: 'https://api.deepseek.com/v1', key: 'sk-test', model: 'deepseek-flash',
  caps: { tools: true, image: false, video: false, file: true, memory: true }, embedModel: '',
};

(async () => {
  // 旧档案显式 disableThinking=false 也要一次性迁移为关闭思考；显式字段保留时 normalize 不强行改写。
  memory.set('wwp-profiles', JSON.stringify([{ ...deepseekBase, disableThinking: false }]));
  const migrated = brain.getProfiles().find(p => p.id === 'ds-flash');
  assert.strictEqual(migrated.disableThinking, true, 'existing deepseek-flash profile should migrate to thinking disabled');
  assert.strictEqual(brain.normalizeProfile({ base: deepseekBase.base, model: 'deepseek-flash' }).disableThinking, true);
  assert.strictEqual(brain.normalizeProfile({ base: deepseekBase.base, model: 'deepseek-flash', disableThinking: false }).disableThinking, false);
  assert.strictEqual(brain.normalizeProfile({ base: deepseekBase.base, model: 'deepseek-v4-pro' }).disableThinking, false);
  brain.setActiveId('ds-flash');

  // 纯聊天：不带 tools（不再每次传 21 个工具），DeepSeek 用 thinking:{type:'disabled'}，惩罚项归零。
  await brain.chat('你好', [], [], {});
  let body = requests.at(-1).parsed;
  assert.strictEqual(body.tools, undefined, 'plain chat must not send 21 tools');
  assert.strictEqual(body.tool_choice, undefined);
  assert.deepStrictEqual(body.thinking, { type: 'disabled' });
  assert.strictEqual(body.reasoning_format, undefined, 'DeepSeek must not receive llama.cpp reasoning_format');
  assert.strictEqual(body.chat_template_kwargs, undefined, 'DeepSeek must not receive Qwen chat_template_kwargs');
  assert.strictEqual(body.presence_penalty, 0, 'reasoning model penalty must be 0');
  assert.strictEqual(body.frequency_penalty, 0, 'reasoning model penalty must be 0');
  assert(!JSON.stringify(body.messages).includes('/no_think'), 'DeepSeek must not receive /no_think');

  // 工具意图（包括"写个游戏"）：才带 tools。
  await brain.chat('帮我写个高级点的游戏', [], [], {});
  body = requests.at(-1).parsed;
  assert(Array.isArray(body.tools) && body.tools.length > 0, 'action request should include tools');
  await brain.chat('帮我搜一下今天天气', [], [], {});
  body = requests.at(-1).parsed;
  assert(Array.isArray(body.tools) && body.tools.length > 0, 'search request should include tools');

  // 输出 Token 上限：调大调小都生效；工具请求最低保持 8000，调大时跟随上限。
  brain.upsertProfile({ ...deepseekBase, maxTokens: 2000 });
  await brain.chat('你好', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.max_tokens, 2000, 'plain chat should honor raised maxTokens');
  brain.upsertProfile({ ...deepseekBase, maxTokens: 300 });
  await brain.chat('你好', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.max_tokens, 300, 'plain chat should honor lowered maxTokens');
  await brain.chat('帮我敲一下屏幕', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.max_tokens, 8000, 'tool request keeps at least 8000 tokens');
  brain.upsertProfile({ ...deepseekBase, maxTokens: 12000 });
  await brain.chat('帮我敲一下屏幕', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.max_tokens, 12000, 'tool request follows maxTokens above 8000');

  // 模型失败不再静默返回 null：带错误码、状态说明和接口详情。
  brain.upsertProfile(deepseekBase);
  handler = async () => ({ ok: false, status: 500, async text() { return '{"error":{"message":"service down"}}'; } });
  let r = await brain.chat('你好', [], [], {});
  assert(r && r.api === false && r.t === '');
  assert.strictEqual(r.errorCode, 'http-500');
  assert(r.errorLabel.includes('HTTP 500') && r.errorLabel.includes('模型服务暂时不可用'));
  assert.strictEqual(r.errorDetail, 'service down');

  handler = async () => ({ ok: false, status: 401, async text() { return '{"error":{"message":"invalid key"}}'; } });
  r = await brain.chat('你好', [], [], {});
  assert.strictEqual(r.errorCode, 'http-401');
  assert(r.errorLabel.includes('API Key 无效'));

  handler = async () => { const e = new Error('aborted'); e.name = 'AbortError'; throw e; };
  r = await brain.chat('你好', [], [], {});
  assert.strictEqual(r.errorCode, 'timeout');
  assert(r.errorLabel.includes('超时'));

  handler = async () => ({ ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '' }, finish_reason: 'length' }] }; } });
  r = await brain.chat('你好', [], [], {});
  assert.strictEqual(r.errorCode, 'empty-response');
  assert(r.errorLabel.includes('正文'));

  // 工具循环 5 轮耗尽：返回明确文案，而不是 null。
  brain.upsertProfile(deepseekBase);
  let round = 0;
  handler = async () => {
    round++;
    return {
      ok: true, status: 200,
      async json() {
        return { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-' + round, type: 'function', function: { name: 'knock', arguments: '{}' } }] } }] };
      },
    };
  };
  const before = requests.length;
  r = await brain.chat('帮我敲一下屏幕', [], [], {});
  assert.strictEqual(requests.length - before, 5, 'tool loop should stop after 5 rounds');
  assert.strictEqual(r.errorCode, 'tool-loop-exhausted');
  assert(r.t.includes('5 轮') && r.errorLabel.includes('5 轮'));

  // 本地模型超时秒数可调：写入档案、钳制范围并驱动聊天/测试请求的超时。
  const localBase = {
    id: 'local-timeout-test', name: '本地超时测试', base: 'http://127.0.0.1:11434/v1', key: '', model: 'qwen2.5:7b',
    local: true, caps: { tools: false, image: false, video: false, file: true, memory: false }, embedModel: '',
  };
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 0 }), 180000, 'local default plain timeout keeps 180s');
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 0 }, true), 300000, 'local default tool timeout keeps 300s');
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 600 }), 600000, 'explicit localTimeout drives plain chat');
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 600 }, true), 600000, 'explicit localTimeout drives tool chat');
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 5 }), 10000, 'localTimeout clamps to 10s minimum');
  assert.strictEqual(brain.localTimeoutMs({ ...localBase, localTimeout: 99999 }), 1800000, 'localTimeout clamps to 1800s maximum');
  assert.strictEqual(brain.localTimeoutMs({ base: 'https://api.deepseek.com/v1', model: 'deepseek-flash', localTimeout: 600 }), 0, 'cloud profile ignores localTimeout');
  assert.strictEqual(brain.normalizeProfile({ ...localBase, localTimeout: 99999 }).localTimeout, 1800, 'normalizeProfile clamps localTimeout');
  assert.strictEqual(brain.normalizeProfile({ ...localBase, localTimeout: -5 }).localTimeout, 0, 'negative localTimeout falls back to default');

  brain.upsertProfile({ ...localBase, localTimeout: 600 });
  brain.setActiveId('local-timeout-test');
  handler = async () => ({ ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '在呢' } }] }; } });
  const origSetTimeout = global.setTimeout;
  const delays = [];
  global.setTimeout = (fn, ms, ...args) => { delays.push(ms); return origSetTimeout(fn, ms, ...args); };
  try {
    await brain.chat('你好', [], [], {});
    assert(delays.includes(600000), 'chat request should use configured localTimeout seconds');
    delays.length = 0;
    const tr = await brain.testApi(brain.getApi());
    assert(tr.ok, 'testApi should succeed');
    assert(delays.includes(600000), 'testApi request should use configured localTimeout seconds');
  } finally {
    global.setTimeout = origSetTimeout;
  }
  const nativeCfg = JSON.parse(brain.getNativeAiConfig());
  assert.strictEqual(nativeCfg.primary.localTimeout, 600, 'native sync should carry localTimeout');
  brain.upsertProfile({ ...localBase, localTimeout: 0 });
  assert.strictEqual(brain.localTimeoutMs(brain.getApi()), 180000, 'localTimeout=0 falls back to default after save');

  // 安卓 CapacitorHttp 会忽略 AbortSignal：fetch 挂起不返回时，超时护栏仍必须到点拒绝。
  brain.upsertProfile({ ...localBase, localTimeout: 10 });
  brain.setActiveId('local-timeout-test');
  handler = () => new Promise(() => {}); // 永不返回，且不响应 abort
  const origST = global.setTimeout;
  global.setTimeout = (fn, ms, ...args) => origST(fn, ms === 10000 ? 30 : ms, ...args);
  try {
    const t0 = Date.now();
    const hung = await brain.chat('挂起测试', [], [], {});
    assert.strictEqual(hung.errorCode, 'timeout', 'hanging fetch ignoring AbortSignal must still time out');
    assert(Date.now() - t0 < 5000, 'timeout guard should fire without waiting real seconds');
  } finally {
    global.setTimeout = origST;
  }

  console.log('PASS ai-failure: thinking disabled + token limit + tool intent + visible errors + tool loop exhausted + local timeout configurable + hanging fetch guard');
})().catch(e => { console.error(e); process.exitCode = 1; });
