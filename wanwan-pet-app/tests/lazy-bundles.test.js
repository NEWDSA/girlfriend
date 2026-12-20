'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const main = read('wanwan-pet/src/main.js');
const attach = read('wanwan-pet/src/attach.js');
const linkViewer = read('wanwan-pet/src/link-viewer.js');
const pkg = JSON.parse(read('package.json'));
const pet = read('wanwan-pet/assets3d/pet.js');
const docReaders = read('wanwan-pet/assets3d/doc-readers.js');
const scene3d = read('wanwan-pet/assets3d/scene3d.js');

assert.ok(!/from\s+['"]\.\/scene\.js['"]/.test(main), 'main.js 不应静态导入 3D 场景');
assert.ok(/function loadScene3d\(/.test(main), 'main.js 应有 3D 场景按需加载器');
assert.ok(/scene3d\.createPet\(/.test(main), '3D 创建应走按需模块');

assert.ok(!/from\s+['"]pdfjs-dist/.test(attach), 'attach.js 不应静态导入 PDF.js');
assert.ok(!/from\s+['"]mammoth/.test(attach), 'attach.js 不应静态导入 mammoth');
assert.ok(/export function loadDocReaders\(/.test(attach), 'attach.js 应导出文档解析按需加载器');
assert.ok(!/from\s+['"]pdfjs-dist/.test(linkViewer), 'link-viewer.js 不应静态导入 PDF.js');
assert.ok(/loadDocReaders\(\)/.test(linkViewer), 'link-viewer.js 应复用按需加载器');

for (const f of ['wanwan-pet/assets3d/doc-readers.js', 'wanwan-pet/assets3d/scene3d.js']) {
  assert.ok(pkg.build.files.includes(f), `打包配置应包含 ${f}`);
}

assert.ok(!/three-vrm/.test(pet), '主 bundle 不应包含 three-vrm');
assert.ok(!/pdf\.worker/.test(pet), '主 bundle 不应包含 PDF worker');
assert.ok(/WanwanDocReaders/.test(docReaders), '文档按需包应暴露 WanwanDocReaders');
assert.ok(/WanwanScene3D/.test(scene3d), '3D 按需包应暴露 WanwanScene3D');

console.log('lazy-bundles: 12 assertions passed');
