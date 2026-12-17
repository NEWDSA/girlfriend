'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../wanwan-pet/src/phone-control-panel.js'), 'utf8');
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
let panel;

test.before(async () => { panel = await import(moduleUrl); });

test('滚轮映射为方向正确且有界的安卓滑动', () => {
  const down = panel.androidWheelToSwipe(-3);
  const up = panel.androidWheelToSwipe(3);
  assert.ok(down.y2 < down.y1, '向下滚轮应向上滑动内容');
  assert.ok(up.y2 > up.y1, '向上滚轮应向下滑动内容');
  assert.ok(down.y1 >= 0 && down.y2 <= 1);
  assert.equal(panel.androidWheelToSwipe(0), null);
  assert.ok(Math.abs(panel.androidWheelToSwipe(99).y2 - panel.androidWheelToSwipe(10).y2) < 1e-9);
});

test('Esc/导航/回车映射，普通字母不伪造系统注入', () => {
  assert.deepEqual(panel.androidKeyEvent({ code: 'Escape' }), { supported: true, key: 'back' });
  assert.equal(panel.androidKeyEvent({ code: 'ArrowDown' }).key, 'down');
  assert.equal(panel.androidKeyEvent({ code: 'Enter' }).action, 'enter');
  assert.equal(panel.androidKeyEvent({ code: 'Backspace' }).action, 'backspace');
  const letter = panel.androidKeyEvent({ code: 'KeyA' });
  assert.equal(letter.supported, false);
  assert.match(letter.reason, /发送文字/);
  assert.equal(panel.androidKeyEvent({ code: 'KeyC', ctrlKey: true }).supported, false);
  assert.equal(panel.shouldUseRightAsBack({ button: 2 }), true);
});
