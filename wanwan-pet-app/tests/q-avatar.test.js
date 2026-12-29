'use strict';

// Q 版大肥鱼形象门禁：素材署名/许可、avatar2d 模块重建、旧换装投喂入口清除、
// 缓存戳一致性。用 `node tests/q-avatar.test.js` 直接可跑，风格与其它 tests 一致。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const credits = read('wanwan-pet/CREDITS.md');
const avatar2d = read('wanwan-pet/src/avatar2d.js');
const index = read('wanwan-pet/index.html');

// --- 1. 素材署名链与许可不可丢 ---
for (const kw of ['CC BY-NC-SA 4.0', '上善无形', 'ZipZipPipe', 'PC2005-cloud/dsh-pet']) {
  assert.ok(credits.includes(kw), `CREDITS.md 应保留署名/许可信息「${kw}」`);
}
assert.ok(/非商用|非商业性使用|不得以任何形式商业化/.test(credits),
  'CREDITS.md 应写明非商用边界');

// --- 2. avatar2d.js 应重建为 Q 版动画驱动，不再有旧立绘/眨眼叠层 ---
assert.ok(/export\s+function\s+createAvatar2D\s*\(/.test(avatar2d),
  'avatar2d.js 应导出 createAvatar2D');
assert.ok(!avatar2d.includes('OUTFITS2D'), 'avatar2d.js 不应再有旧换装表 OUTFITS2D');
assert.ok(!avatar2d.includes('blinkOf'), 'avatar2d.js 不应再有旧立绘眨眼叠层 blinkOf');

// --- 3. index.html 不再有换装/投喂/3D 模型入口 ---
for (const kw of ['fitBtn', 'feedBtn', 'alina']) {
  assert.ok(!new RegExp(kw, 'i').test(index), `index.html 不应残留「${kw}」`);
}

// --- 4. 缓存戳必须同步，否则安装包仍旧加载旧 bundle ---
const petStamp = (index.match(/assets3d\/pet\.js\?v=(\d+)/) || [])[1];
const cssStamp = (index.match(/styles\.css\?v=(\d+)/) || [])[1];
assert.ok(petStamp && cssStamp && petStamp === cssStamp,
  'index.html 的 styles.css?v= 与 pet.js?v= 版本号应相等');

console.log('q-avatar: all assertions passed');
