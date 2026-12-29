'use strict';
// brain.js 与提示词中心的真实请求回归：node tests/prompt-brain.test.js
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
global.fetch = async (url, options = {}) => {
  requests.push({ url, ...options, parsed: JSON.parse(options.body) });
  return {
    ok: true,
    status: 200,
    async json() { return { choices: [{ message: { role: 'assistant', content: '好呀' } }] }; },
  };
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

// 老版本真机上的 Qwen 档案：local=false、资源参数全未设置，应一次性修复；云端档案不迁移。
memory.set('wwp-profiles', JSON.stringify([{
  id: 'old-qwen', name: 'Qwen3.5 4B', base: 'http://192.168.2.156:8080/v1', key: 'test', model: 'Qwen3.5-4B',
  caps: { tools: false, image: false, video: false, file: false, memory: false },
}]));
const migratedQwen = brain.getProfiles().find(p => p.id === 'old-qwen');
assert.strictEqual(migratedQwen.local, true);
assert.strictEqual(migratedQwen.compact, true);
assert.strictEqual(migratedQwen.disableThinking, true);
assert.strictEqual(migratedQwen.historyLimit, 6);
assert.strictEqual(migratedQwen.maxTokens, 512);

const profile = {
  id: 'test-cloud', name: 'test', base: 'http://127.0.0.1:9/v1', key: 'test', model: 'test-model',
  caps: { image: false, video: false, file: true }, embedModel: '',
};
brain.upsertProfile(profile);
brain.setActiveId(profile.id);

(async () => {
  brain.resetPromptConfig();
  await brain.chat('你好', [], [], {});
  let sys = requests.at(-1).parsed.messages[0].content;
  assert(!sys.includes('【用户自定义规则】'), 'default request must not add custom section');
  assert(sys.includes('你是大肥鱼'), 'default persona must remain');
  assert(sys.includes('【知识库'), 'tool/runtime instructions must remain');

  brain.savePromptConfig({ append: '叫我测试哥哥，回复不超过两行。', scenes: { chat: false } });
  await brain.chat('你好', [], [], {});
  sys = requests.at(-1).parsed.messages[0].content;
  assert(!sys.includes('叫我测试哥哥'), 'chat=false must exclude append');

  brain.savePromptConfig({ append: '叫我测试哥哥，回复不超过两行。', scenes: { chat: true } });
  await brain.chat('你好', [], [], {});
  sys = requests.at(-1).parsed.messages[0].content;
  assert(sys.endsWith('【用户自定义规则】\n叫我测试哥哥，回复不超过两行。'), 'chat append should be last');
  assert(sys.includes('【知识库'), 'custom prompt must not remove tool contract');

  brain.savePromptConfig({ append: '自定义核心也要保留追加规则。', advanced: true, core: '你是测试角色。', scenes: { chat: true } });
  await brain.chat('你好', [], [], {});
  sys = requests.at(-1).parsed.messages[0].content;
  assert(sys.includes('你是测试角色。'), 'advanced core should replace persona');
  assert(!sys.includes('你是大肥鱼，小名鱼片'), 'default core should be replaced');
  assert(sys.endsWith('自定义核心也要保留追加规则。'));

  const call = brain.getCallConfig();
  assert(call.systemPrompt.includes('你是测试角色。'));
  assert(call.systemPrompt.includes('自定义核心也要保留追加规则。'));
  assert(call.systemPrompt.includes('多讲讲自己今天遇到的小事'), 'calls should encourage sharing her own life');
  assert(call.systemPrompt.includes('不要反复问"在吗'), 'silence should continue naturally instead of only asking if he is there');

  const preview = brain.previewSystemPrompt('chat', { append: '草稿预览规则', scenes: { chat: true } });
  assert(preview.includes('草稿预览规则'), 'preview must use unsaved draft');
  const afterPreview = brain.getPromptConfig();
  assert.strictEqual(afterPreview.append, '自定义核心也要保留追加规则。', 'preview must not save draft');

  // 本地模型请求：自定义核心与追加规则需绕过短 system 的行过滤。
  const local = { ...profile, id: 'test-local', name: 'local', local: true, key: '', model: 'local-model' };
  brain.upsertProfile(local);
  brain.setActiveId(local.id);
  brain.savePromptConfig({ append: '本地规则' + '长'.repeat(1500), advanced: true, core: '本地自定义核心', scenes: { chat: true } });
  await brain.chat('你好', [], [], {});
  const body = requests.at(-1).parsed;
  sys = body.messages[0].content;
  assert(sys.includes('本地自定义核心'), 'local custom core must survive shortening');
  assert(sys.includes('【用户自定义规则】'), 'local append must survive shortening');
  assert(sys.includes('本地规则'));
  assert.strictEqual(body.tools, undefined, 'legacy local profile defaults to text-only');
  assert.strictEqual(body.max_tokens, 512, 'new local default leaves room for a complete short reply');
  assert.strictEqual(body.reasoning_format, 'auto');
  assert.strictEqual(body.chat_template_kwargs.enable_thinking, false);
  assert(body.messages.at(-1).content.endsWith('/no_think'), 'Qwen fallback no_think directive must reach user turn');

  brain.resetPromptConfig();

  // Skill：先保存一个真实正文到测试 IndexedDB，再验证目录、/命令和 use_skill 工具闭环。
  const skills = brain.skillCenter;
  const skill = await skills.saveSkill(`---
name: mes-points
description: 整理 MES PLC 点表时使用
---
# 点表规范
必须严格按模板顺序，新增行标红，地址小数 0 省略。`);

  brain.setActiveId(profile.id);
  await brain.chat('/mes-points 处理这份点表', [], [], {});
  let skillRequest = requests.at(-1).parsed;
  let skillSystem = skillRequest.messages[0].content;
  assert(skillSystem.includes('【本轮指定技能：mes-points】'));
  assert(skillSystem.includes('新增行标红'));
  assert.strictEqual(skillRequest.messages.at(-1).content, '处理这份点表');
  assert(skillRequest.tools.some(t => t.function.name === 'use_skill'));

  // 旧版自动分工配置不再生效：即使残留 auto/smallId，也只使用当前模型。
  memory.set('wwp-routing', JSON.stringify({ mode: 'auto', smallId: local.id, paidLimit: 123 }));
  await brain.chat('/mes-points 当前模型测试', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.model, profile.model, 'legacy routing must not switch models');
  assert.strictEqual(brain.getNativePrimaryApi().id, profile.id);
  assert.strictEqual(brain.getPaidLimit(), 123, 'existing monthly limit should be inherited');
  const nativeConfig = JSON.parse(brain.getNativeAiConfig());
  assert.strictEqual(nativeConfig.primary.id, profile.id);
  assert.strictEqual(nativeConfig.paidLimit, 123);
  memory.delete('wwp-routing');

  // 手动选择本地模型时明确拒绝，不假装已读取技能。
  brain.setActiveId(local.id);
  const localSkillResult = await brain.chat('/mes-points 本地测试', [], [], {});
  assert(localSkillResult && localSkillResult.api === false);
  assert(localSkillResult.t.includes('工具调用'));
  brain.setActiveId(profile.id);

  // 模型主动调用 use_skill：模拟第一轮 tool_call，第二轮返回最终答复。
  const originalFetch = global.fetch;
  let skillToolRound = 0;
  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    requests.push({ url, ...options, parsed: body });
    const last = body.messages.at(-1);
    if (last.role === 'tool' && last.content.includes('点表规范')) {
      skillToolRound++;
      return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '已按技能规范处理。' } }] }; } };
    }
    if (body.tools && body.tools.some(t => t.function.name === 'use_skill')) {
      return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-skill-1', type: 'function', function: { name: 'use_skill', arguments: JSON.stringify({ name: 'mes-points' }) } }] } }] }; } };
    }
    return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '普通回答' } }] }; } };
  };
  const used = await brain.chat('帮我整理点表', [], [], {});
  assert.strictEqual(used.t, '已按技能规范处理。');
  assert.strictEqual(skillToolRound, 1);
  const toolMessage = requests.at(-1).parsed.messages.find(m => m.role === 'tool' && m.tool_call_id === 'call-skill-1');
  assert(toolMessage && toolMessage.content.includes('新增行标红'));
  global.fetch = originalFetch;
  await skills.deleteSkill(skill.id);

  // 本地只是部署标记：显式打开 tools 后，必须正常发送并执行工具，而不是再次被 local 拦截。
  const capableLocal = brain.upsertProfile({
    ...local,
    caps: { tools: true, image: true, video: true, file: true, memory: true },
    embedModel: 'bge-m3', historyLimit: 0, maxTokens: 4096, compact: false, disableThinking: false,
  });
  brain.setActiveId(capableLocal.id);
  let localToolRound = 0;
  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    requests.push({ url, ...options, parsed: body });
    if (body.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call-local-1')) {
      localToolRound++;
      return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '本地工具已执行' } }] }; } };
    }
    if (body.tools && body.tools.some(t => t.function.name === 'knock')) {
      return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '', tool_calls: [{ id: 'call-local-1', type: 'function', function: { name: 'knock', arguments: '{}' } }] } }] }; } };
    }
    return { ok: true, status: 200, async json() { return { choices: [{ message: { role: 'assistant', content: '普通回答' } }] }; } };
  };
  const localUsed = await brain.chat('敲一下屏幕', [], [], {});
  assert.strictEqual(localUsed.t, '本地工具已执行');
  assert.strictEqual(localToolRound, 1, 'local tool result must be sent back to model');
  const localToolRequest = requests.at(-1).parsed;
  assert(localToolRequest.messages.some(m => m.role === 'tool' && m.tool_call_id === 'call-local-1'));
  assert(localToolRequest.max_tokens >= 1000, 'daily token cap must not truncate tool arguments');
  assert.strictEqual(localToolRequest.chat_template_kwargs, undefined);

  // 视觉/文件能力也由 caps 决定；本地标记不得把附件替换成“未发送”。
  await brain.chat('看看这张图和文件', [], [
    { kind: 'image', name: 'a.png', data: 'data:image/png;base64,AA==' },
    { kind: 'file', name: 'a.txt', text: '文件正文-本地' },
  ], {});
  const attachmentBody = requests.at(-1).parsed;
  const userMsg = attachmentBody.messages.find(m => m.role === 'user' && Array.isArray(m.content));
  assert(userMsg.content.some(p => p.type === 'image_url'), 'vision-capable local profile must receive image');
  assert(userMsg.content.some(p => p.type === 'text' && p.text.includes('文件正文-本地')));
  assert(!JSON.stringify(attachmentBody).includes('未发送给本地模型'));

  // 选择哪个模型就用哪个：工具能力只影响请求形式，不再按任务自动换模型。
  const other = brain.upsertProfile({ ...profile, id: 'other-model', model: 'other-model', caps: { ...profile.caps, memory: false } });
  brain.setActiveId(other.id);
  await brain.chat('你好', [], [], {});
  assert.strictEqual(requests.at(-1).parsed.model, other.model);
  assert.strictEqual(brain.getCallConfig().model, other.model, 'calls must use the same active model');
  assert.strictEqual(brain.getEmbeddingApi(), null, 'must not borrow another profile embedding model');
  assert.strictEqual(brain.getMemoryApi(), null, 'must not use another profile for memory extraction');
  brain.setActiveId(profile.id);
  global.fetch = originalFetch;

  // Qwen/PocketPal 真实异常：无标签 Thinking Process、未闭合 think、整段提示词续写。
  assert.strictEqual(brain.cleanModelText('**Thinking Process:**\n1. Analyze the Request:\n* User Input: Empty'), '');
  assert.strictEqual(brain.cleanModelText('Thinking Process:\n1. Analyze the Request:\n* User Input: Empty'), '');
  assert.strictEqual(brain.cleanModelText('<think>还在分析，没有闭合'), '');
  assert.strictEqual(brain.cleanModelText('<think>分析过程</think>\n\n我在呢。'), '我在呢。');
  assert.strictEqual(brain.cleanModelText('Thinking Process:\nabc\nFinal Response: 今天有点冷，多穿点。'), '今天有点冷，多穿点。');
  assert.strictEqual(brain.cleanModelText('<|im_start|>assistant\n完整回答<|im_end|>'), '完整回答');
  assert.strictEqual(brain.cleanModelText('【底层设定·最高优先级】你是大肥鱼……'), '');

  const qwen = brain.upsertProfile({
    ...local, id: 'qwen-regression', model: 'Qwen3.5-4B',
    caps: { tools: false, image: false, video: false, file: false, memory: false },
    compact: true, disableThinking: true, historyLimit: 6, maxTokens: 512,
  });
  brain.setActiveId(qwen.id);
  let qwenRound = 0;
  global.fetch = async (url, options = {}) => {
    const body = JSON.parse(options.body);
    requests.push({ url, ...options, parsed: body });
    qwenRound++;
    const content = qwenRound === 1
      ? 'Thinking Process:\n1. **Analyze the Request:**\n    * User Input: "在吗'
      : '我在呀，刚画完一张稿子。';
    return {
      ok: true, status: 200,
      async json() { return { choices: [{ message: { role: 'assistant', content }, finish_reason: qwenRound === 1 ? 'length' : 'stop' }] }; },
    };
  };
  const qwenResult = await brain.chat('在吗', [
    { who: 'me', text: '大模型' },
    { who: 'her', text: 'Thinking Process:\n1. **Analyze the Request:**' },
    { who: 'her', text: '【底层设定·最高优先级】你是大肥鱼……' },
  ], [], {});
  assert.strictEqual(qwenResult.t, '我在呀，刚画完一张稿子。');
  assert.strictEqual(qwenResult.truncated, false);
  assert.strictEqual(qwenRound, 2, 'unfinished reasoning must trigger exactly one corrective retry');
  const retryBody = requests.at(-1).parsed;
  assert.strictEqual(retryBody.reasoning_format, 'auto');
  assert.strictEqual(retryBody.chat_template_kwargs.enable_thinking, false);
  assert.strictEqual(retryBody.presence_penalty, undefined);
  assert(!JSON.stringify(retryBody.messages).includes('Thinking Process'), 'broken historical reasoning must not be fed back');
  assert(!JSON.stringify(retryBody.messages).includes('底层设定·最高优先级'), 'prompt echo history must not be fed back');
  assert(retryBody.messages.at(-1).content.includes('/no_think'));

  console.log('PASS prompt-brain: prompts + skills + local tools/attachments + Qwen reasoning/truncation regression');
})().catch(e => { console.error(e); process.exitCode = 1; });
