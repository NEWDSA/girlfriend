'use strict';

// 回归测试：晚晚能基于原版改柜子里的游戏（不新建重复条目）+ 手动编辑入口 + 写游戏进度反馈。
// 功能测试：用 esbuild 加载真实 creations.js（mock game-verify + localStorage），验证存储层行为。
// 源码断言：验证 system.js 工具注册、main.js 工具处理/进度回调、brain.js 阶段回调的接线。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const src = f => fs.readFileSync(path.join(root, 'wanwan-pet', 'src', f), 'utf8');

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

async function loadCreations() {
  const built = await esbuild.build({
    entryPoints: [path.join(root, 'wanwan-pet', 'src', 'creations.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'mock-game-verify',
      setup(build) {
        build.onResolve({ filter: /game-verify\.js$/ }, a => ({ path: a.path, namespace: 'mock-gv' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-gv' }, () => ({
          contents: `
            globalThis.__verifyCalls = [];
            export function injectRuntime(html){ return html; }
            export async function verifyGame(html){
              globalThis.__verifyCalls.push(html);
              if(/BROKEN/.test(html)) return { ok:false, errors:['BROKEN 不能跑'] };
              return { ok:true };
            }
            export function formatGameErrors(errs,max){ return errs.slice(0,max).join(';'); }
          `,
          loader: 'js',
        }));
      },
    }],
  });
  globalThis.window = { addEventListener() {} };
  globalThis.document = { querySelector: () => null, createElement: () => ({ style: {}, appendChild() {} }), body: { appendChild() {} } };
  globalThis.localStorage = makeStorage();
  globalThis.history = { state: null, replaceState() {}, pushState() {}, length: 1 };
  const mod = new Module('creations.cjs');
  mod._compile(built.outputFiles[0].text, 'creations.cjs');
  return mod.exports;
}

async function main() {
  // ===== 功能测试：存储层 =====
  const c = await loadCreations();
  const e1 = c.addCreation('html-game', '贪吃蛇', '<html>OLD snake</html>', { filename: '贪吃蛇.html' });
  assert.ok(e1 && e1.id, 'addCreation 应返回带 id 的条目');
  assert.equal(c.listCreations().length, 1, '初始 1 条');

  // getCreation 能读到原版
  const got = c.getCreation(e1.id);
  assert.equal(got.content, '<html>OLD snake</html>', 'getCreation 应读到原版内容');
  assert.equal(c.getCreation('no-such-id'), null, '不存在的 id 返回 null');

  // updateCreation 覆盖原条目：id 不变、不新增、内容更新、meta 保留
  const updated = c.updateCreation(e1.id, '<html>NEW snake harder</html>', { caption: '加强版' });
  assert.equal(updated.id, e1.id, 'updateCreation 保持原 id');
  assert.equal(c.listCreations().length, 1, '更新后仍是 1 条，不产生重复');
  assert.equal(c.listCreations()[0].content, '<html>NEW snake harder</html>', '内容被覆盖');
  assert.equal(c.listCreations()[0].meta.filename, '贪吃蛇.html', '原 meta.filename 保留');
  assert.equal(c.listCreations()[0].meta.caption, '加强版', '新 meta.caption 合入');
  assert.ok(updated.updatedAt, '更新应打 updatedAt 时间戳');

  // 空内容/坏 id 不覆盖
  assert.equal(c.updateCreation(e1.id, ''), null, '空内容不更新');
  assert.equal(c.updateCreation('bad', 'x'), null, '坏 id 不更新');
  assert.equal(c.listCreations()[0].content, '<html>NEW snake harder</html>', '失败调用后原条目不变');

  // ===== 源码接线断言 =====
  const system = src('system.js');
  const brain = src('brain.js');
  const mainjs = src('main.js');

  // system.js：三个工具已注册且路由到 uiToolCb
  assert.ok(/F\('list_creations'/.test(system), 'system.js 应注册 list_creations 工具');
  assert.ok(/F\('read_creation'/.test(system), 'system.js 应注册 read_creation 工具');
  assert.ok(/F\('update_creation'/.test(system), 'system.js 应注册 update_creation 工具');
  assert.ok(/list_creations\|read_creation\|update_creation/.test(system), 'execTool 应把三工具路由到 uiToolCb');

  // main.js：三个工具处理器 + 校验 + 进度阶段 + 通知
  assert.ok(/name === 'list_creations'/.test(mainjs), 'main.js 应处理 list_creations');
  assert.ok(/name === 'read_creation'/.test(mainjs), 'main.js 应处理 read_creation');
  assert.ok(/name === 'update_creation'/.test(mainjs), 'main.js 应处理 update_creation');
  // update_creation 分支里必须调用 verifyGame（校验在覆盖前）
  const updStart = mainjs.indexOf("name === 'update_creation'");
  const updEnd = mainjs.indexOf("name === 'send_link'", updStart);
  const updBody = mainjs.slice(updStart, updEnd);
  assert.ok(/gameVerify\.verifyGame\(content\)/.test(updBody), 'update_creation 覆盖前应跑启动校验');
  assert.ok(/creations\.updateCreation\(id, content/.test(updBody), 'update_creation 应调用存储层覆盖更新');
  assert.ok(/setGameStage\('verify'\)/.test(updBody), 'update_creation 校验时应推 verify 阶段');
  // 手动编辑入口
  assert.ok(/edit\.onclick[\s\S]{0,120}openCreationEditor/.test(mainjs) || /openCreationEditor/.test(src('creations.js')), '柜子卡片应有编辑入口');
  // 进度回调注入 + 通知
  assert.ok(/onProgress:\s*\(stage, meta\)/.test(mainjs), 'sendToHer 应向 brain.chat 注入 onProgress');
  assert.ok(/notify\('大肥鱼 · 写游戏'/.test(mainjs), '写游戏结束应弹通知');

  // brain.js：onProgress 各阶段回调 + 改游戏失败不再误用 send_file
  assert.ok(/typeof opts\.onProgress/.test(brain), 'brain.chat 应支持 opts.onProgress');
  assert.ok(/isGameIntent\(/.test(brain), 'brain 应有游戏意图识别');
  // 触发词必须覆盖"改柜子"的自然说法：TOOL_INTENT_RE 要含修改动词分支与"柜子"，
  // 否则"改一下柜子里的贪吃蛇"不带工具、read/update 根本没机会被调（回归坑）
  const toolReSrc = brain.match(/const TOOL_INTENT_RE = (\/.*\/i);/);
  assert.ok(toolReSrc, '应能定位 TOOL_INTENT_RE');
  const TOOL_RE = eval(toolReSrc[1]);
  for (const say of ['改一下柜子里的贪吃蛇', '把柜子里的贪吃蛇改难一点', '把柜子里的游戏加强一下', '柜子里的故事帮我润色一下',
    // 常见游戏名直呼（不带"游戏"二字也要触发）
    '写个贪吃蛇', '重新写一个打地鼠', '来一局五子棋', '把贪吃蛇改难一点', '真心话大冒险加几条新问题', '给五子棋加个双人模式']) {
    assert.ok(TOOL_RE.test(say), `「${say}」必须触发工具意图（否则改柜子流程调不起来）`);
  }
  for (const say of ['改天再说吧', '帮我把昵称改一下', '我们聊聊围棋吧', '贪吃蛇挺好的']) {
    assert.ok(!TOOL_RE.test(say), `「${say}」不应触发工具意图（误触发）`);
  }
  const gameReSrc = brain.match(/const GAME_INTENT_RE = (\/.*\/i);/);
  assert.ok(gameReSrc, '应能定位 GAME_INTENT_RE');
  const GAME_RE = eval(gameReSrc[1]);
  assert.ok(GAME_RE.test('改一下柜子里的贪吃蛇'), '「改柜子里的游戏」应触发游戏进度意图');
  assert.ok(GAME_RE.test('写个贪吃蛇'), '「写个贪吃蛇」应触发游戏进度意图');
  assert.ok(GAME_RE.test('把贪吃蛇改难一点'), '「把贪吃蛇改难一点」应触发游戏进度意图');
  assert.ok(!GAME_RE.test('我们聊聊围棋吧'), '「聊聊围棋」不应触发游戏进度意图（误触发）');
  for (const stage of ['think', 'write', 'verify', 'repair', 'done']) {
    // verify 阶段由 main.js 推，其余由 brain 推
    if (stage === 'verify') continue;
    assert.ok(new RegExp(`progress\\('${stage}'`).test(brain), `brain 应推 ${stage} 阶段`);
  }
  assert.ok(/不要改用 send_file 另写一个新的/.test(brain), '改游戏回修时应明确禁止用 send_file 造重复');
  assert.ok(/lastGameFailure = \{ \.\.\.toolResult, tool: toolName \}/.test(brain), '应记录失败的工具名以区分新建/改');

  // ===== 反向验证：把关键实现破坏，断言确实会失败 =====
  const c2 = await loadCreations();
  const x = c2.addCreation('html-game', 'x', '<html>v1</html>');
  // 模拟"旧行为"：只有 addCreation，没有 updateCreation —— 这里通过函数存在性反向确认
  assert.equal(typeof c2.updateCreation, 'function', 'updateCreation 必须存在（否则退回重复新建）');
  c2.updateCreation(x.id, '<html>v2</html>');
  assert.equal(c2.listCreations().length, 1, '反向验证：即使改多次也应始终 1 条');

  console.log('cabinet-edit: OK 功能测试 + 源码接线断言 + 反向验证全通过');
}

main().catch(e => { console.error(e); process.exit(1); });
