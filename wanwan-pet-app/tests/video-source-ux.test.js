'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const main = read('wanwan-pet/src/main.js');
const css = read('wanwan-pet/styles.css');
const pet = read('wanwan-pet/assets3d/pet.js');

// 回归：看片里「＋片源」原本是片源 chips 的最后一个，源多时 chips 区限高滚动，
// 必须滑到底部才能看到；片源管理里「我的片源」又被批量导入/解析桥挤到页面下方。
// 现在要求：管理入口固定在 chips 滚动区外；管理页把添加表单与片源列表放最前，
// 批量导入/解析桥收进折叠区。

const discoverStart = main.indexOf('id="wwDiscover"');
const discoverEnd = main.indexOf('<!-- 详情页 -->', discoverStart);
assert.ok(discoverStart > -1 && discoverEnd > discoverStart, '应能定位发现页模板');
const discoverHtml = main.slice(discoverStart, discoverEnd);

const sitesBlock = discoverHtml.match(/<div class="ww-sites" id="wwSites">[\s\S]*?<\/div>/);
assert.ok(sitesBlock, '应能定位片源 chips 容器');
assert.ok(
  !sitesBlock[0].includes('wwSourceManage') && !sitesBlock[0].includes('__manage__'),
  '片源管理入口不能放在可滚动的 #wwSites 里'
);
assert.ok(
  /class="ww-source-manage"[^>]*id="wwSourceManage"|id="wwSourceManage"[^>]*class="ww-source-manage"/.test(discoverHtml),
  '发现页应有独立的「＋片源」固定按钮'
);
assert.ok(
  !main.includes('data-site="__manage__"'),
  '旧的 __manage__ chip 分支应已移除'
);
assert.ok(
  main.includes("querySelector('#wwSourceManage')"),
  '应给固定的「＋片源」按钮绑定打开片源管理'
);

const managerStart = main.indexOf('function openCmsManager');
const managerEnd = main.indexOf('// ---------- mini ----------', managerStart);
assert.ok(managerStart > -1 && managerEnd > managerStart, '应能定位 openCmsManager');
const managerSrc = main.slice(managerStart, managerEnd);

const iAdd = managerSrc.indexOf('id="cmsAdd"');
const iList = managerSrc.indexOf('id="cmsList"');
const iImportFold = managerSrc.indexOf('id="cmsImportFold"');
const iBridgeFold = managerSrc.indexOf('id="cmsBridgeFold"');
assert.ok(iAdd > -1 && iList > iAdd, '添加表单应在片源列表之前');
assert.ok(iList > -1 && iImportFold > iList, '批量导入折叠区应在片源列表之后');
assert.ok(iBridgeFold > iList, '解析桥折叠区应在片源列表之后');
assert.ok(
  /<details[^>]*id="cmsImportFold"/.test(managerSrc) && /<details[^>]*id="cmsBridgeFold"/.test(managerSrc),
  '批量导入与解析桥应使用可折叠的 details 区块'
);

assert.ok(/\.ww-sites-row\s*\{/.test(css), 'CSS 应有片源栏与固定管理按钮的并排布局');
assert.ok(/\.ww-source-manage\s*\{/.test(css), 'CSS 应有固定的「＋片源」按钮样式');
assert.ok(/\.ww-cms-fold\s*\{/.test(css), 'CSS 应有片源管理折叠区样式');

// 打包产物也要包含本次改动，避免源码改了但实际加载的 pet.js 没重打
assert.ok(pet.includes('wwSourceManage'), 'pet.js 应包含新的固定片源管理入口');
assert.ok(pet.includes('cmsImportFold') && pet.includes('cmsBridgeFold'), 'pet.js 应包含片源管理折叠区');

console.log('video-source-ux: all assertions passed');
