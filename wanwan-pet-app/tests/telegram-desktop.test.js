'use strict';
// 离线协议回归：node tests/telegram-desktop.test.js
// 只使用模拟 Telegram/AI 传输与临时 userData，不读取真实 Token，不访问网络。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TelegramBot = require('../desktop/telegram.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-tg-test-'));
let now = 1000000;
let updates = [];
let sent = [];
let aiCalls = 0;
let conflictOnce = false;
let aiFail = false;
let aiReply = '我在呢';
let partialFailNext = false;
let nextUpdateId = 100;

function makeBot() {
  const bot = new TelegramBot({
    app: { getPath: () => dir },
    net: {}, session: {},
    backoff: [5, 10],
    now: () => now,
    notifyReply: () => {},
  });
  bot.requestJson = async (url, options = {}) => {
    const body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
    if (url.includes('api.telegram.org')) {
      const method = url.split('/').pop();
      if (method === 'getMe') return { status: 200, json: { ok: true, result: { username: 'wanwan_test_bot' } } };
      if (method === 'getUpdates') {
        if (!conflictOnce) {
          conflictOnce = true;
          const err = new Error('conflict'); err.code = 409; throw err;
        }
        const list = updates.filter(u => u.update_id >= (body.offset || 0));
        updates = [];
        return { status: 200, json: { ok: true, result: list } };
      }
      if (method === 'sendMessage') {
        sent.push(body);
        if (partialFailNext && body.text.length < 4000) {
          partialFailNext = false;
          throw new Error('simulated second-part send failure');
        }
        return { status: 200, json: { ok: true, result: { message_id: 5000 + sent.length } } };
      }
    }
    if (url.includes('/chat/completions')) {
      aiCalls++;
      if (aiFail) return { status: 500, json: {} };
      assert(body.messages.some(m => m.content === '你好呀'));
      return { status: 200, json: { choices: [{ message: { content: aiReply } }] } };
    }
    throw new Error('unexpected URL');
  };
  return bot;
}

function message(text, chatId = 42, messageId = 10) {
  const update_id = nextUpdateId++;
  return { update_id, message: { message_id: messageId, chat: { id: chatId, type: chatId < 0 ? 'group' : 'private' }, text } };
}
async function waitFor(fn, timeout = 1800) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (fn()) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('wait timeout');
}

(async () => {
  let bot = makeBot();
  bot.init();
  assert.strictEqual((await bot.handle('saveToken', { token: '123456:TEST_SECRET_1234567890' })).ok, true);
  assert.strictEqual((await bot.handle('syncContext', {
    ai: { base: 'http://ai.test/v1', model: 'm', key: 'ai-secret' },
    persona: JSON.stringify({ core: ['你是晚晚'], context: '今天在家' }),
    history: [{ who: 'me', text: '普通上下文' }],
  })).ok, true);

  const tgMessages = bot.buildAiMessages('测试', []);
  assert.strictEqual(tgMessages[0].role, 'system');
  assert(tgMessages[0].content.includes('你是晚晚'));
  assert(tgMessages[0].content.includes('今天在家'));
  await bot.handle('syncContext', {
    persona: JSON.stringify({ core: '你是晚晚', context: '今天在家', telegramCustom: '\n\n【用户自定义规则】\nTelegram 专属测试规则' }),
  });
  assert(bot.buildAiMessages('测试', [])[0].content.includes('Telegram 专属测试规则'));

  const pair = await bot.handle('startPair', {});
  updates.push(message('/start WRONG', 42, 10));
  await bot.handle('setEnabled', { enabled: true });
  await waitFor(() => sent.some(x => x.text.includes('无效或已过期')));
  assert.strictEqual(bot.state.chatId, '');
  assert(!JSON.stringify(bot.snapshot()).includes('TEST_SECRET'));

  // 过期的正确配对码也不能绑定。
  now += 10 * 60 * 1000 + 1;
  updates.push(message('/start ' + pair.pairCode, 42, 11));
  await waitFor(() => sent.filter(x => x.text.includes('无效或已过期')).length >= 2);
  assert.strictEqual(bot.state.chatId, '');
  const pair2 = await bot.handle('startPair', {});
  updates.push(message('/start ' + pair2.pairCode, 42, 12));
  await waitFor(() => bot.state.chatId === '42');

  updates.push(message('陌生人消息', 99, 13));
  updates.push(message('群聊消息', -7, 14));
  updates.push({ update_id: nextUpdateId++, message: { message_id: 15, chat: { id: 42, type: 'private' }, photo: [{}] } });
  updates.push(message('/help', 42, 16));
  await new Promise(r => setTimeout(r, 120));
  assert.strictEqual(aiCalls, 0, 'strangers/group/command must not call AI');

  updates.push(message('你好呀', 42, 17));
  await waitFor(() => bot.state.entries.some(e => e.who === 'her' && e.text === '我在呢'));
  assert.strictEqual(aiCalls, 1);
  assert(sent.some(x => x.chat_id === '42' && x.text === '我在呢'));
  const firstEntryKey = bot.state.entries.find(e => e.who === 'me').key;
  assert(firstEntryKey.startsWith('b123456c42m'));
  const secretFree = JSON.stringify(bot.snapshot());
  assert(!secretFree.includes('TEST_SECRET') && !secretFree.includes('ai-secret'));

  const oldOffset = bot.state.offset;
  const duplicate = message('你好呀', 42, 17);
  duplicate.update_id = oldOffset - 1;
  await bot.processUpdate(duplicate, bot.state.token);
  await new Promise(r => setTimeout(r, 80));
  assert.strictEqual(aiCalls, 1);

  aiFail = true;
  const beforeHer = bot.state.entries.filter(e => e.who === 'her').length;
  const failedUpdate = message('失败测试', 42, 18);
  updates.push(failedUpdate);
  await waitFor(() => sent.some(x => x.text.includes('暂时没接上')) && bot.state.offset > failedUpdate.update_id);
  assert.strictEqual(bot.state.entries.filter(e => e.who === 'her').length, beforeHer);
  aiFail = false;

  // 长回复第二段失败：第一段已发送，必须立即保留 App 日记和对话。
  aiReply = 'a'.repeat(5000); // 5000 UTF-16 chars -> 4000 + 1000
  const aiCallsBeforePartial = aiCalls;
  partialFailNext = true;
  updates.push(message('你好呀', 42, 19));
  await waitFor(() => bot.state.entries.some(e => e.who === 'her' && e.text.length === 4000)).catch(err => {
    console.error('DEBUG partial', { status: bot.status, lastError: bot.lastError, busy: bot.busy, aiCalls,
      entries: bot.state.entries.map(e => ({ who: e.who, len: e.text.length })),
      sent: sent.map(x => x.text.length), offset: bot.state.offset, update: updates.map(u=>u.update_id) });
    throw err;
  });
  const partialHer = bot.state.entries.filter(e => e.who === 'her').slice(-1)[0];
  assert.strictEqual(partialHer.text, aiReply.slice(0, 4000));
  assert.strictEqual(bot.state.dialog.filter(m => m.who === 'her').slice(-1)[0].text.length, 4000);
  assert.strictEqual(aiCalls, aiCallsBeforePartial + 1, 'partial send must not call AI again');

  const long = 'a'.repeat(8500) + '😀';
  const parts = TelegramBot.splitMessage(long, 4000);
  assert.strictEqual(parts.length, 3);
  assert.strictEqual(parts.join(''), long);
  assert(parts.every(p => p.length <= 4000));

  // 当前模型/人设可更新；显式 ai:null 必须清空旧配置；空 Key 的本地模型允许使用。
  await bot.handle('syncContext', { ai: { base: 'http://new.test/v1', model: 'new', key: 'new-secret' } });
  assert.strictEqual(bot.state.ai.model, 'new');
  await bot.handle('syncContext', { ai: { base: 'http://local.test/v1', model: 'local', key: '' } });
  assert.strictEqual(bot.aiConfig().model, 'local');
  await bot.handle('syncContext', { ai: null });
  assert.strictEqual(bot.state.ai.base, '');
  assert.strictEqual(bot.aiConfig(), null);

  // 停用并模拟重启：offset/seen/entries 恢复，旧 update 不会再次 AI。
  await bot.handle('setEnabled', { enabled: false });
  const savedOffset = bot.state.offset;
  const savedEntries = bot.state.entries.length;
  const savedAiCalls = aiCalls;
  bot.stop('restart test');
  bot = makeBot();
  bot.init();
  assert.strictEqual(bot.state.offset, savedOffset);
  assert.strictEqual(bot.state.entries.length, savedEntries);
  const replay = message('你好呀', 42, 17);
  replay.update_id = savedOffset - 1;
  await bot.processUpdate(replay, bot.state.token);
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(aiCalls, savedAiCalls);

  await bot.handle('saveToken', { token: '765432:OTHER_SECRET_1234567890' });
  assert.strictEqual(bot.state.chatId, '');
  assert.strictEqual(bot.state.entries.length, 0);
  assert.notStrictEqual(bot.entryKey('42', 'm', 17), firstEntryKey);
  bot.stop('test done');

  console.log('PASS telegram desktop: valid/expired/wrong pairing, stranger/group/media/command filters');
  console.log('PASS telegram desktop: update dedup, AI failure, partial long-reply persistence, ai:null, restart, token rotation');
  console.log('state dir:', dir);
})().catch(err => { console.error(err); process.exit(1); });
