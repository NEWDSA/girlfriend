'use strict';
// SKILL.md 解析与 IndexedDB 存储回归：node tests/skill-center.test.js
const assert = require('assert');
const path = require('path');
const Module = require('module');
const esbuild = require('esbuild');
const { installMemoryIdb } = require('./helpers/memory-idb.cjs');

const memory = new Map();
global.localStorage = {
  getItem(key) { return memory.has(key) ? memory.get(key) : null; },
  setItem(key, value) { memory.set(key, String(value)); },
  removeItem(key) { memory.delete(key); },
};
installMemoryIdb();

const result = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '../wanwan-pet/src/skills.js')],
  bundle: true, write: false, format: 'cjs', platform: 'node',
});
const mod = new Module('skills-bundle.cjs');
mod.filename = 'skills-bundle.cjs';
mod.paths = module.paths;
mod._compile(result.outputFiles[0].text, mod.filename);
const skills = mod.exports;

(async () => {
  const parsed = skills.parseSkillMarkdown(`---
name: MES PLC Points
description: 按模板整理 MES/PLC 交互点表
---
# 规范
1. 按模板顺序。
2. 地址小数为 0 时省略。
`);
  assert.strictEqual(parsed.name, 'mes-plc-points');
  assert(parsed.description.includes('MES/PLC'));
  assert(parsed.body.includes('按模板顺序'));

  const noFront = skills.parseSkillMarkdown('# 点表规范\n\n严格按模板顺序填写。', 'PLC 点表');
  assert(noFront.name.includes('plc'));
  assert(noFront.description.includes('严格按模板'));

  const saved = await skills.saveSkill(`---
name: mes-plc-points
description: 按模板整理 MES/PLC 交互点表
---
# 规范
严格按模板顺序，新增行标红。
`, { source: 'test.md' });
  assert(saved.id.startsWith('sk_'));
  assert.strictEqual(skills.listSkills().length, 1);
  const loaded = await skills.getSkillBody(saved.name);
  assert.strictEqual(loaded.body, '# 规范\n严格按模板顺序，新增行标红。');

  const updated = await skills.saveSkill(`---
name: mes-plc-points
description: 更新后的描述
---
更新后的正文`, { id: saved.id });
  assert.strictEqual(updated.id, saved.id);
  assert.strictEqual(skills.listSkills().length, 1);
  assert.strictEqual((await skills.getSkillBody(saved.id)).body, '更新后的正文');

  const other = await skills.saveSkill('---\nname: other\n---\n其他技能');
  await assert.rejects(() => skills.saveSkill('---\nname: mes-plc-points\n---\n重复', { id: other.id }), /同名/);
  assert.strictEqual(skills.listSkills().length, 2, 'failed duplicate must not add index row');
  assert.strictEqual((await skills.getSkillBody(other.id)).body, '其他技能', 'duplicate edit must not overwrite other record');

  await skills.setSkillEnabled(saved.id, false);
  assert.strictEqual(skills.skillsCatalog().length, 1);
  assert(!skills.catalogBlock().includes('mes-plc-points'));
  await skills.setSkillEnabled(saved.id, true);
  assert(skills.catalogBlock().includes('mes-plc-points'));

  const command = skills.findSkillByCommand('/mes-plc-points 处理这个表');
  assert.strictEqual(command.skill.id, saved.id);
  assert.strictEqual(command.text, '处理这个表');
  assert.strictEqual(skills.findSkillByCommand('/unknown'), null, 'unknown slash text must pass through');
  assert.strictEqual(skills.findSkillByCommand('普通聊天 /mes-plc-points'), null);
  assert(skills.skillBodyBlock(command.skill, '正文').includes('本轮指定技能'));

  await skills.deleteSkill(saved.id);
  assert.strictEqual(skills.listSkills().length, 1);
  assert.strictEqual(await skills.getSkillBody(saved.id), null);
  console.log('PASS skill-center: frontmatter, IndexedDB body, update, duplicate guard, toggle, catalog, /command, delete');
})().catch(e => { console.error(e); process.exit(1); });
