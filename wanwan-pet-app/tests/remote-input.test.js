'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../wanwan-pet/src/remote-input.js'), 'utf8');
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
let input;

test.before(async () => { input = await import(moduleUrl); });

function recorder() {
  const calls = [];
  const keyboard = new input.PcKeyboardState((action, args) => calls.push({ action, args }));
  return { calls, keyboard };
}

test('普通按键按下/抬起和重复键只维护一个持有状态', () => {
  const { calls, keyboard } = recorder();
  assert.equal(keyboard.keyDown({ code: 'KeyA' }), true);
  keyboard.keyDown({ code: 'KeyA', repeat: true });
  keyboard.keyUp({ code: 'KeyA' });
  assert.deepEqual(calls.map(c => c.action), ['keyDown', 'keyUp']);
  assert.equal(calls[0].args.code, 'KeyA');
  assert.equal(keyboard.keyUp({ code: 'KeyA' }), false);
});

test('Ctrl 与 C 分别按下后正确抬起，blur 释放全部并发送清理', () => {
  const { calls, keyboard } = recorder();
  keyboard.keyDown({ code: 'ControlLeft' });
  keyboard.keyDown({ code: 'KeyC' });
  keyboard.keyUp({ code: 'KeyC' });
  keyboard.keyUp({ code: 'ControlLeft' });
  assert.deepEqual(calls.map(c => c.action), ['keyDown', 'keyDown', 'keyUp', 'keyUp']);
  keyboard.keyDown({ code: 'ShiftLeft' });
  keyboard.keyDown({ code: 'KeyA' });
  keyboard.blur();
  assert.ok(calls.some(c => c.action === 'keyUp' && c.args.code === 'ShiftLeft'));
  assert.equal(calls.at(-1).action, 'releaseAll');
  assert.equal(keyboard.physical.size, 0);
});

test('中文 composition 与 keyCode 229 不转发，结束后恢复', () => {
  const { calls, keyboard } = recorder();
  keyboard.setComposing(true);
  assert.equal(keyboard.keyDown({ code: 'KeyN', keyCode: 229 }), false);
  keyboard.setComposing(false);
  assert.equal(keyboard.keyDown({ code: 'KeyN', keyCode: 229 }), false);
  assert.equal(keyboard.keyDown({ code: 'KeyN' }), true);
  assert.equal(calls.length, 1);
});

test('虚拟修饰键锁定后只发送一次组合，不遗留主按键', () => {
  const { calls, keyboard } = recorder();
  keyboard.toggleModifier('ControlLeft');
  keyboard.keyDown({ code: 'KeyV' });
  assert.deepEqual(calls[0], { action: 'key', args: { code: 'KeyV', modifiers: ['ControlLeft'] } });
  keyboard.keyUp({ code: 'KeyV' });
  assert.equal(calls.length, 1, '组合键已经原子释放，keyup 不再重复发送');
  assert.equal(keyboard.locked.has('ctrl'), false, '虚拟修饰键只作用于下一次组合');
  assert.equal(keyboard.isLocked('ctrl'), false);
  keyboard.clearLocked();
  keyboard.combo('KeyZ', ['ctrl']);
  assert.deepEqual(calls.at(-1).args.modifiers, ['ctrl']);
});

test('未知键与浏览器/系统保留组合不进入协议', () => {
  const { calls, keyboard } = recorder();
  assert.equal(keyboard.keyDown({ code: 'BrowserBack' }), false);
  assert.equal(keyboard.keyDown({ code: 'MetaLeft', key: 'Meta' }), true, 'Win 键允许转发，但由失焦/关闭清理');
  assert.ok(calls.length >= 1);
});

test('滚轮换算有界，保留小数精度', () => {
  assert.deepEqual(input.wheelDelta({ deltaY: 120, deltaMode: 0 }), { dx: 0, dy: 3 });
  assert.deepEqual(input.wheelDelta({ deltaY: 3, deltaMode: 1 }), { dx: 0, dy: 3 });
  assert.equal(input.wheelDelta({ deltaY: 10000 }).dy, 20);
});

test('指针灵敏度归一化并保存到合法范围', () => {
  assert.equal(input.normalizePointerSensitivity(1.25), 1.3, '界面步长为 0.1');
  assert.equal(input.normalizePointerSensitivity(0.1), 0.6);
  assert.equal(input.normalizePointerSensitivity(9), 2);
  assert.equal(input.normalizePointerSensitivity('bad', 1.4), 1.4);
});

test('虚拟绝对指针按远端宽高比移动，并在边缘夹紧；反向滑动可继续', () => {
  const start = { x: 0.5, y: 0.5 };
  const moved = input.movePointerPoint(start, 90, 60, { sensitivity: 1, aspect: 16 / 9, travel: 360 });
  assert.ok(Math.abs(moved.x - 0.75) < 0.0001);
  assert.ok(Math.abs(moved.y - (0.5 + 60 * (16 / 9) / 360)) < 0.0001);
  const edge = input.movePointerPoint({ x: 0.99, y: 0.01 }, 500, -500, { sensitivity: 2 });
  assert.deepEqual(edge, { x: 1, y: 0 });
  const back = input.movePointerPoint(edge, -90, 90, { sensitivity: 1, aspect: 16 / 9, travel: 360 });
  assert.ok(back.x < 1 && back.y > 0, '到边后可反向滑回，不需要把手指移回起点');
});

function touchpadHarness() {
  let now = 1000;
  const timers = new Map();
  let timerId = 0;
  const events = [];
  const gesture = new input.TouchpadGesture((type, data) => events.push({ type, ...data }), {
    now: () => now,
    setTimer: (fn, ms) => {
      const id = ++timerId;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimer: id => timers.delete(id),
  });
  return {
    gesture, events, timers,
    advance(ms) { now += ms; },
    fireLongPress() {
      for (const [id, timer] of [...timers]) {
        if (timer.at <= now + 700) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
  };
}

test('触控板两次轻点各发一次 tap，不产生 count=2 或额外双击', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.gesture.up(1);
  h.advance(100);
  h.gesture.down(1, 104, 102);
  h.gesture.up(1);
  const taps = h.events.filter(e => e.type === 'tap');
  assert.equal(taps.length, 2);
  assert.deepEqual(taps.map(e => e.double), [false, true]);
  assert.equal(h.events.some(e => e.type === 'dragStart'), false);
});

test('第二次轻点后按住滑动才开始拖拽，抬起只结束一次', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.gesture.up(1);
  h.advance(90);
  h.gesture.down(1, 100, 100);
  h.gesture.move(1, 120, 110);
  assert.deepEqual(h.events.map(e => e.type).filter(t => t === 'dragStart'), ['dragStart']);
  h.gesture.move(1, 140, 120);
  h.gesture.up(1);
  assert.equal(h.events.filter(e => e.type === 'dragEnd').length, 1);
  assert.equal(h.events.filter(e => e.type === 'tap').length, 1, '拖拽结束不能补一次点击');
});

test('首次按住滑动只移动指针，不误发左键按下', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.gesture.move(1, 120, 100);
  assert.equal(h.events.filter(e => e.type === 'move').length, 1);
  assert.equal(h.events.some(e => e.type === 'dragStart'), false);
  h.gesture.up(1);
  assert.equal(h.events.some(e => e.type === 'tap'), false);
});

test('快速点按相距过远时不按双击拖拽处理', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.gesture.up(1);
  h.advance(80);
  h.gesture.down(1, 220, 100);
  h.gesture.move(1, 250, 100);
  assert.equal(h.events.some(e => e.type === 'dragStart'), false);
});

test('长按右键后继续滑动不会补发左键拖拽', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.advance(650);
  h.fireLongPress();
  h.gesture.move(1, 130, 110);
  assert.equal(h.events.some(e => e.type === 'dragStart'), false);
  h.gesture.up(1);
  assert.equal(h.events.some(e => e.type === 'dragEnd'), false);
});

test('长按只触发一次右键；取消拖拽发送 dragEnd 以释放鼠标', () => {
  const h = touchpadHarness();
  h.gesture.down(1, 100, 100);
  h.advance(650);
  h.fireLongPress();
  h.gesture.up(1);
  assert.equal(h.events.filter(e => e.type === 'rightTap').length, 1);

  const second = touchpadHarness();
  second.gesture.down(2, 50, 50);
  second.gesture.up(2);
  second.advance(80);
  second.gesture.down(2, 50, 50);
  second.gesture.move(2, 80, 60);
  second.gesture.cancel(2);
  const end = second.events.find(e => e.type === 'dragEnd');
  assert.equal(end.cancelled, true);
  second.gesture.reset();
});
