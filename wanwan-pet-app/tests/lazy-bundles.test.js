'use strict';

// 按需包基线（feature/whale-q-version）：3D 场景（three.js / three-vrm / alina.glb /
// scene3d.js）、旧 2D 立绘、换装与投喂已整体移除，形象改为 assetsq/ 下的 Q 版大肥鱼
// WebM 动作；按需包只保留文档解析 doc-readers.js 与代码工作区 code-workspace.js。
// 注意：本文件只断言「不含 3D 痕迹」+ 打包配置/素材清单，
// 不断言主 bundle 内的新文案（主 bundle 由主理人最后统一重打）。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const exists = p => fs.existsSync(path.join(root, p));

const main = read('wanwan-pet/src/main.js');
const attach = read('wanwan-pet/src/attach.js');
const linkViewer = read('wanwan-pet/src/link-viewer.js');
const index = read('wanwan-pet/index.html');
const pkg = JSON.parse(read('package.json'));
const pet = exists('wanwan-pet/assets3d/pet.js') ? read('wanwan-pet/assets3d/pet.js') : '';
const docReaders = read('wanwan-pet/assets3d/doc-readers.js');
const codeWorkspace = read('wanwan-pet/assets3d/code-workspace.js');

// --- 1. 源码与主 bundle 不得残留任何 3D 痕迹 ---
const forbidden3d = ['three-vrm', 'three.js', 'loadScene3d', 'WanwanScene3D', 'alina.glb', 'scene3d.js'];
for (const [label, text] of [['main.js', main], ['pet.js', pet]]) {
  for (const token of forbidden3d) {
    assert.ok(!text.includes(token), `${label} 不应残留 3D 痕迹「${token}」`);
  }
}
assert.ok(!/from\s+['"]\.\/scene\.js['"]/.test(main), 'main.js 不应静态导入 3D 场景');

// --- 2. 保留的按需包仍是 esbuild iife bundle，且暴露全局名 ---
if (pet) {
  assert.ok(/^\s*\(\(\)=>\{/.test(pet), 'pet.js 应为 esbuild iife/minify 主 bundle');
  assert.ok(pet.length > 100 * 1024, 'pet.js 主 bundle 体积应大于 100KB');
}
assert.ok(!/pdf\.worker/.test(pet), '主 bundle 不应包含 PDF worker');
assert.ok(/WanwanDocReaders/.test(docReaders), '文档按需包应暴露 WanwanDocReaders');
assert.ok(/WanwanCodeWorkspace/.test(codeWorkspace), '代码工作区按需包应暴露 WanwanCodeWorkspace');

// --- 3. 重依赖仍走按需加载，不得静态打进主 bundle ---
assert.ok(!/from\s+['"]pdfjs-dist/.test(attach), 'attach.js 不应静态导入 PDF.js');
assert.ok(!/from\s+['"]mammoth/.test(attach), 'attach.js 不应静态导入 mammoth');
assert.ok(/export function loadDocReaders\(/.test(attach), 'attach.js 应导出文档解析按需加载器');
assert.ok(!/from\s+['"]pdfjs-dist/.test(linkViewer), 'link-viewer.js 不应静态导入 PDF.js');
assert.ok(/loadDocReaders\(\)/.test(linkViewer), 'link-viewer.js 应复用按需加载器');

// --- 4. 打包清单：移除 3D / 旧 2D，纳入 Q 版素材与署名文件 ---
const files = pkg.build.files;
for (const f of [
  'wanwan-pet/assets3d/pet.js',
  'wanwan-pet/assets3d/hls.min.js',
  'wanwan-pet/assets3d/code-workspace.js',
  'wanwan-pet/assets3d/doc-readers.js',
  'wanwan-pet/assetsq/**/*',
  'wanwan-pet/CREDITS.md',
]) {
  assert.ok(files.includes(f), `打包配置应包含 ${f}`);
}
for (const bad of ['alina.glb', 'scene3d.js', 'assets2d']) {
  assert.ok(!files.some(f => f.includes(bad)), `打包配置不应再包含 ${bad}`);
}

// --- 5. Q 版动作清单可解析，默认待机指向 idle.webm ---
const actions = JSON.parse(read('wanwan-pet/assetsq/actions.json'));
assert.equal(actions.default, 'idle', 'actions.json 默认动作应为 idle');
assert.equal(actions.actions.idle, 'idle.webm', 'actions.json 的 idle 应指向 idle.webm');
assert.ok(Object.values(actions.actions).every(v => /^[a-z0-9]+\.webm$/.test(v)),
  'actions.json 动作文件名应全为 ASCII 小写 .webm');
assert.equal(actions.meta.license, 'CC BY-NC-SA 4.0', '动作清单应标注素材许可');
assert.ok(exists('wanwan-pet/assetsq/idle.webm'), 'assetsq/ 下应存在 idle.webm');

// --- 6. 缓存戳一致性（改前端源码后必须同步递增） ---
const petStamp = (index.match(/assets3d\/pet\.js\?v=(\d+)/) || [])[1];
const cssStamp = (index.match(/styles\.css\?v=(\d+)/) || [])[1];
assert.ok(petStamp && cssStamp && petStamp === cssStamp,
  'index.html 的 styles.css 与 pet.js 缓存戳应一致');

console.log('lazy-bundles: all assertions passed');
