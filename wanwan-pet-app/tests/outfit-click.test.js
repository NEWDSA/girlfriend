'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const main = read('wanwan-pet/src/main.js');
const css = read('wanwan-pet/styles.css');
const pet = read('wanwan-pet/assets3d/pet.js');

// 回归：电脑端换装点击失效
// 根因是 pointerdown 当下就给 .ow-scroll 加 ow-dragging，配合 CSS 里
// .ow-dragging .ow-card { pointer-events: none }，卡片在按下瞬间失去命中，
// browser 把 click 改投到滚动容器，卡片的"点一下就穿上"监听器永远收不到。
// 修法：ow-dragging 与 setPointerCapture 都推迟到真正拖动（moved）时才做，
// 同时删掉 CSS 里那条 pointer-events: none。

// 按花括号配平提取箭头函数体，并剥离注释，避免匹配到注释里的关键字
function fnBody(src, name) {
  const start = src.indexOf(`const ${name}`);
  assert.ok(start > -1, `应能定位 ${name} 定义`);
  const open = src.indexOf('{', start);
  let depth = 0, inStr = null;
  for (let i = open; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') { i++; continue; }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') { inStr = ch; continue; }
    if (ch === '/' && src[i + 1] === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (ch === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const body = src.slice(open + 1, i);
        return body
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .split('\n')
          .map(line => line.replace(/\/\/.*$/, ''))
          .join('\n');
      }
    }
  }
  throw new Error(`${name} 函数体未闭合`);
}

const downBody = fnBody(main, 'onPointerDown');
assert.ok(
  !/classList\.add\(\s*['"]ow-dragging['"]\s*\)/.test(downBody),
  'onPointerDown 不应添加 ow-dragging 类：单击路径必须让卡片保持可命中'
);
assert.ok(
  !/setPointerCapture/.test(downBody),
  'onPointerDown 不应调用 setPointerCapture：指针捕获会把 click 改投到滚动容器'
);

// CSS 不得再让卡片在拖动态失去命中
assert.ok(
  !/ow-dragging[^{]*\.ow-card[^{]*\{[^}]*pointer-events\s*:\s*none/.test(css),
  'CSS 不应再对 .ow-dragging 下的 .ow-card 设置 pointer-events: none（会吞掉卡片 click）'
);
assert.ok(
  !/\.ow-card\s*\{[^}]*pointer-events\s*:\s*none/.test(css),
  'CSS 不应对 .ow-card 设置 pointer-events: none'
);

// 确认 ow-dragging 在真正拖动时才添加
const moveBody = fnBody(main, 'onPointerMove');
assert.ok(
  /classList\.add\(\s*['"]ow-dragging['"]\s*\)/.test(moveBody),
  'ow-dragging 应在 onPointerMove（真正拖动）中添加'
);
assert.ok(
  /moved\s*=\s*true/.test(moveBody) && /classList\.add\(\s*['"]ow-dragging['"]\s*\)/.test(moveBody),
  'ow-dragging 只应在 moved 变为 true（越过拖动阈值）后添加'
);

// 拖拽误触仍需被拦截，否则删除 pointer-events:none 会导致拖动结束误换装
const captureBody = fnBody(main, 'onClickCapture');
assert.ok(
  /if\s*\(\s*!moved\s*\)\s*return;/.test(captureBody),
  'onClickCapture 应在 moved 为 false 时直接放行'
);
assert.ok(
  /preventDefault/.test(captureBody) && /stopPropagation/.test(captureBody),
  'onClickCapture 应在拖拽时拦截合成 click，防止拖动结束误换装'
);

// 打包产物必须同步：确认主 bundle 里 ow-dragging 与 setPointerCapture 同在拖动分支
const petIdx = pet.indexOf('ow-dragging');
assert.ok(petIdx > -1, '打包产物应包含 ow-dragging 相关逻辑');
const petWindow = pet.slice(Math.max(0, petIdx - 700), petIdx + 300);
assert.ok(
  /setPointerCapture[\s\S]{0,400}classList\.add\("ow-dragging"\)|classList\.add\("ow-dragging"\)[\s\S]{0,200}setPointerCapture/.test(petWindow),
  '打包产物中 ow-dragging 应与 setPointerCapture 相邻（同一拖动分支），不能出现在 pointerdown 分支'
);

console.log('outfit-click: 11 assertions passed');
