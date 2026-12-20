'use strict';

const test = require('node:test');
const { beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

const {
  WindowsPcInput,
  WindowsScreenCapture,
  PcControlHub,
  normalizePcControl,
  pcKeyToVk,
  normalizePcVk,
  PC_INPUT_LIMITS,
} = require('../desktop/pc-control');

function normalized(action, args) {
  return normalizePcControl(action, args);
}

test('鼠标协议：绝对坐标、可选坐标、count 与相对像素边界', () => {
  assert.deepEqual(normalized('getCursor', {}), { action: 'getCursor' });
  assert.deepEqual(normalized('move', { x: 0.1234567, y: '0.8' }), {
    action: 'move', x: 0.12346, y: 0.8,
  });
  assert.equal(normalized('move', { x: -0.01, y: 0.2 }), null);
  assert.equal(normalized('move', { x: 0.2 }), null);
  assert.equal(normalized('move', { x: 'NaN', y: 0.2 }), null);

  assert.deepEqual(normalized('click', {}), {
    action: 'click', button: 'left', count: 1,
  });
  assert.deepEqual(normalized('click', {
    x: 0.5, y: 0.5, button: 'right', double: true,
  }), {
    action: 'click', x: 0.5, y: 0.5, button: 'right', count: 2,
  });
  assert.equal(normalized('click', { count: 4 }), null);
  assert.equal(normalized('click', { count: '2' }).count, 2);
  assert.equal(normalized('click', { double: 1 }), null);
  assert.equal(normalized('click', { button: 'xbutton1' }), null);
  assert.equal(normalized('click', { x: 0.2 }), null, '只给一个坐标必须拒绝');

  assert.deepEqual(normalized('mouseDown', { button: 'middle' }), {
    action: 'mouseDown', button: 'middle',
  });
  assert.deepEqual(normalized('mouseup', { x: 0, y: 1, button: 'left' }), {
    action: 'mouseUp', x: 0, y: 1, button: 'left',
  });

  assert.deepEqual(normalized('relativeMove', { dx: 12.4, dy: -8.6 }), {
    action: 'relativeMove', dx: 12, dy: -9,
  });
  assert.equal(normalized('relativeMove', { dx: PC_INPUT_LIMITS.relativeMove + 1, dy: 0 }), null);
  assert.equal(normalized('relativeMove', { dx: 0, dy: 0 }), null);
  assert.equal(normalized('relativeMove', { dx: 'bad', dy: 1 }), null);
});

test('滚轮协议：格数/小数、可选坐标、别名和范围限制', () => {
  assert.deepEqual(normalized('scroll', { dx: -1, dy: 2 }), { action: 'scroll', dx: -1, dy: 2 });
  assert.deepEqual(normalized('scroll', {
    deltaX: 0.25, deltaY: -0.5, x: 0.5, y: 0.5,
  }), { action: 'scroll', dx: 0.25, dy: -0.5, x: 0.5, y: 0.5 });
  assert.deepEqual(normalized('scroll', { dx: 999, dy: -999 }), {
    action: 'scroll', dx: 20, dy: -20,
  });
  assert.equal(normalized('scroll', { dx: 0, dy: 0 }), null);
  assert.equal(normalized('scroll', { dx: 1, x: 0.5 }), null);
});

test('键盘映射：BrowserEvent.code、旧名称、组合键与稳定字段', () => {
  const cases = [
    ['KeyA', 0x41], ['Digit1', 0x31], ['F1', 0x70], ['F12', 0x7b],
    ['ArrowUp', 0x26], ['ControlLeft', 0xa2], ['ShiftRight', 0xa1],
    ['AltRight', 0xa5], ['MetaLeft', 0x5b], ['Minus', 0xbd],
    ['BracketLeft', 0xdb], ['Numpad5', 0x65], ['Home', 0x24],
    ['Escape', 0x1b], ['Space', 0x20], ['ContextMenu', 0x5d],
  ];
  for (const [code, vk] of cases) {
    assert.equal(pcKeyToVk(code), vk, code);
    assert.equal(normalized('keyDown', { code }).vk, vk, code);
  }

  assert.equal(pcKeyToVk('c'), 0x43, '旧版字母名称保持兼容');
  assert.equal(pcKeyToVk('pageup'), 0x21);
  assert.equal(pcKeyToVk('win'), 0x5b);
  assert.equal(pcKeyToVk('arrowleft'), 0x25);
  assert.equal(normalizePcVk(0x74), 0x74);
  assert.equal(normalizePcVk('0x7A'), 0x7a);

  assert.deepEqual(normalized('key', { key: 'c', modifiers: ['ctrl'] }), {
    action: 'key', vk: 0x43, mods: [0x11],
  });
  assert.deepEqual(normalized('key', { code: 'KeyV', modifiers: ['ControlLeft'] }), {
    action: 'key', vk: 0x56, mods: [0xa2],
  });
  assert.deepEqual(normalized('key', { combo: 'Ctrl+Shift+Z' }), {
    action: 'key', vk: 0x5a, mods: [0x11, 0x10],
  });
  assert.deepEqual(normalized('key', { key: 'alt+tab' }), {
    action: 'key', vk: 0x09, mods: [0x12],
  });
  assert.deepEqual(normalized('keyUp', { key: 'ShiftRight' }), {
    action: 'keyUp', vk: 0xa1,
  });
  assert.deepEqual(normalized('keyDown', { code: 'KeyW', repeat: true }), {
    action: 'keyDown', vk: 0x57, repeat: true,
  });
});

test('输入安全：拒绝任意 VK、伪造动作、非法修饰键与文本代理对', () => {
  for (const vk of [0x5e, 0x7c, 0x88, 0x92, 0xff, 0, -1, '255']) {
    assert.equal(normalizePcVk(vk), 0, `VK ${vk}`);
  }
  assert.equal(normalizePcVk(0x5d), 0x5d, 'ContextMenu 是白名单键');
  assert.equal(normalizePcVk(0x91), 0x91, 'ScrollLock 是白名单键');
  assert.deepEqual(normalized('key', { vk: 0x44 }), { action: 'key', vk: 0x44, mods: [] });
  assert.equal(normalized('keyDown', { vk: 0x123 }), null);
  assert.equal(normalized('key', { key: 'c', modifiers: ['f1'] }), null);
  assert.equal(normalized('key', { combo: 'Ctrl+Alt+F13' }), null);
  assert.deepEqual(normalized('key', { combo: 'Win+D' }), {
    action: 'key', vk: 0x44, mods: [0x5b],
  }, 'Win+D 可作为用户明确快捷指令归一化，但测试绝不执行');
  assert.equal(normalized('run-command', { command: 'whoami' }), null);
  assert.equal(normalized('key', { key: 'c;calc' }), null);
  assert.equal(normalized('text', { text: '\ud800' }), null);
  assert.equal(normalized('text', { text: '\udc00' }), null);
  assert.equal(normalized('text', { text: '\u0000' }), null);
  assert.equal(normalized('text', { text: 'x'.repeat(PC_INPUT_LIMITS.textLength + 1) }), null);
  assert.deepEqual(normalized('text', { text: '  中文🙂\n\t' }), {
    action: 'text', text: '  中文🙂\n\t',
  }, '文本不能 trim，合法代理对应原样保留');

  assert.deepEqual(normalized('reset', {}), { action: 'releaseAll' });
  assert.deepEqual(normalized('releaseAll', {}), { action: 'releaseAll' });
});

class FakeStdin extends EventEmitter {
  constructor(owner) {
    super();
    this.owner = owner;
    this.writable = true;
    this.writableLength = 0;
    this.lines = [];
  }

  write(chunk, encoding, callback) {
    const commands = String(chunk).trim().split('\n').filter(Boolean).map(JSON.parse);
    this.lines.push(...commands);
    // 生产端的 stop() 会发送 releaseAll 并等待回执；假进程必须模拟这个回执，
    // 否则 cancel() 里 unref 的定时器会随事件循环耗尽而留下永不结算的 Promise。
    if (this.owner && this.owner.autoAckRelease) {
      for (const command of commands) {
        if (command.action === 'releaseAll' && !command.noAck) {
          const owner = this.owner;
          queueMicrotask(() => owner.ack(command));
        }
      }
    }
    if (callback) callback();
    return true;
  }
}

class FakeChild extends EventEmitter {
  constructor({ autoReady = true, autoAckRelease = true } = {}) {
    super();
    this.autoAckRelease = autoAckRelease;
    this.stdin = new FakeStdin(this);
    this.stdout = new EventEmitter();
    this.stdout.setEncoding = () => {};
    this.stderr = new EventEmitter();
    this.stderr.setEncoding = () => {};
    this.killed = false;
    this.exitCode = null;
    this.signalCode = null;
    this.autoReady = autoReady;
  }

  ready() {
    this.stdout.emit('data', '{"ready":true}\n');
  }

  ack(command, extra = {}) {
    this.stdout.emit('data', JSON.stringify({ id: command.id, ok: true, ...extra }) + '\n');
  }

  kill() {
    if (this.killed) return true;
    this.killed = true;
    this.exitCode = -1;
    queueMicrotask(() => this.emit('exit', null, 'SIGTERM'));
    return true;
  }
}

function fakeSpawn(children) {
  return () => {
    const child = new FakeChild();
    children.push(child);
    if (child.autoReady) queueMicrotask(() => child.ready());
    return child;
  };
}

async function flushTurns(count = 8) {
  for (let i = 0; i < count; i++) await new Promise(resolve => setImmediate(resolve));
}

// 生产端多处超时定时器调用了 unref()，在真实 Electron 进程里没问题，
// 但在 node:test 单测里会让事件循环提前耗尽，导致等待中的 Promise 被判 cancelled。
// 每项测试期间挂一个 ref 的轻量心跳，让这些定时器有机会正常结算。
let loopKeepAlive = null;
beforeEach(() => { loopKeepAlive = setInterval(() => {}, 50); });
afterEach(() => { if (loopKeepAlive) clearInterval(loopKeepAlive); loopKeepAlive = null; });

test('常驻进程：移动 quiet 合并最新值，离散 click/key 保留回执', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 5, stopGraceMs: 30,
  });
  const first = await input.send({ action: 'move', x: 0.1, y: 0.1 });
  assert.equal(first.ok, true);
  const secondPromise = input.send({ action: 'move', x: 0.9, y: 0.9 });
  const thirdPromise = input.send({ action: 'relativeMove', dx: 20, dy: -10 });
  const [second, third] = await Promise.all([secondPromise, thirdPromise]);
  assert.equal(second.queued, true, 'quiet 移动不等待 PowerShell 回执');
  assert.equal(third.ok, true);
  await new Promise(resolve => setTimeout(resolve, 25));
  await flushTurns();

  assert.equal(children.length, 1);
  const moves = children[0].stdin.lines.filter(c => c.action === 'relativeMove' || c.action === 'move');
  assert.equal(moves.length, 1, '合并窗口内只写入最新移动');
  assert.equal(moves[0].dx, 20);
  assert.equal(moves[0].noAck, true);

  const clickPromise = input.send({ action: 'click', x: 0.5, y: 0.5, button: 'left', count: 1 });
  await flushTurns();
  let click = children[0].stdin.lines.find(c => c.action === 'click');
  assert.ok(click && !click.noAck);
  children[0].ack(click);
  assert.equal((await clickPromise).ok, true);

  const keyPromise = input.send({ action: 'keyDown', vk: 0x10 });
  await flushTurns();
  const key = children[0].stdin.lines.find(c => c.action === 'keyDown');
  assert.ok(key);
  children[0].ack(key);
  assert.equal((await keyPromise).ok, true);

  const resetPromise = input.releaseAll();
  await flushTurns();
  const reset = children[0].stdin.lines.find(c => c.action === 'releaseAll');
  assert.ok(reset);
  children[0].ack(reset);
  assert.equal((await resetPromise).ok, true);
  await input.stop();
});

test('可靠移动等待回执，离散命令队列有上限', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 0, maxPending: 1, stopGraceMs: 20,
  });
  const movePromise = input.send({ action: 'move', x: 0.2, y: 0.3 }, { ack: true });
  await new Promise(resolve => setTimeout(resolve, 15));
  await flushTurns();
  const move = children[0].stdin.lines.find(c => c.action === 'move');
  assert.ok(move && !move.noAck);
  let settled = false;
  movePromise.then(() => { settled = true; });
  await flushTurns();
  assert.equal(settled, false, 'ack:true 时不能在收到结果前完成');
  children[0].ack(move);
  assert.equal((await movePromise).ok, true);

  const clickPromise = input.send({ action: 'click', button: 'left', count: 1 });
  await flushTurns();
  const busy = await input.send({ action: 'keyUp', vk: 0x10 });
  assert.equal(busy.ok, false);
  assert.match(busy.message, /队列已满/);
  const click = children[0].stdin.lines.find(c => c.action === 'click');
  children[0].ack(click);
  assert.equal((await clickPromise).ok, true);
  await input.stop();
});

test('离散命令超时会触发 reset/kill，且不会产生未处理拒绝', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    commandTimeoutMs: 15, stopGraceMs: 20,
  });
  const result = await input.send({ action: 'keyDown', vk: 0x10 });
  assert.equal(result.ok, false);
  assert.match(result.message, /超时/);
  await new Promise(resolve => setTimeout(resolve, 45));
  const reset = children[0].stdin.lines.find(c => c.action === 'releaseAll');
  assert.ok(reset, '超时后必须先尝试释放');
  assert.equal(children[0].killed, true);
  assert.equal(input.starting, null);
});

test('cancel 先发送 releaseAll，再结束；重复 cancel 共用清理', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 0, stopGraceMs: 40,
  });
  await input.ensure();
  const cancel1 = input.cancel();
  const cancel2 = input.cancel();
  assert.equal(cancel1, cancel2);
  const reset = children[0].stdin.lines.find(c => c.action === 'releaseAll');
  assert.ok(reset, '停止时必须优先请求 reset');
  children[0].ack(reset);
  await cancel1;
  assert.equal(children[0].killed, true);
  assert.equal(input.starting, null);
  assert.equal(input.flushedMoveVersion, input.moveVersion, '取消后不得给新会话遗留未完成移动屏障');
});

test('启动失败和启动中 cancel 都复位 starting，不留下永久状态', async () => {
  const bad = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1',
    spawnImpl: () => { throw new Error('spawn failed'); },
  });
  const result = await bad.send({ action: 'click', button: 'left', count: 1 });
  assert.equal(result.ok, false);
  assert.equal(bad.starting, null);

  const children = [];
  const starting = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1',
    spawnImpl: () => {
      const child = new FakeChild({ autoReady: false });
      children.push(child);
      return child;
    },
    readyTimeoutMs: 5000, stopGraceMs: 20,
  });
  const pending = starting.ensure();
  const cancelled = starting.cancel();
  await assert.rejects(pending, /操作已停止/);
  await cancelled;
  assert.equal(starting.starting, null);
  assert.equal(starting.child, null);
});

test('mouseUp 等待同按钮 mouseDown，但不等待后续移动，保证 down/up 顺序', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 25, stopGraceMs: 20,
  });
  await input.ensure();
  const downPromise = input.send({ action: 'mouseDown', button: 'left' });
  await flushTurns();
  const down = children[0].stdin.lines.find(c => c.action === 'mouseDown');
  const upPromise = input.send({ action: 'mouseUp', button: 'left' });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(!children[0].stdin.lines.some(c => c.action === 'mouseUp'), 'down 未完成时 up 不得提前写入');
  children[0].ack(down);
  await flushTurns();
  const up = children[0].stdin.lines.find(c => c.action === 'mouseUp');
  assert.ok(up);
  children[0].ack(up);
  await Promise.all([downPromise, upPromise]);
  const actions = children[0].stdin.lines.map(c => c.action).filter(a => a === 'mouseDown' || a === 'mouseUp');
  assert.deepEqual(actions, ['mouseDown', 'mouseUp']);
  await input.stop();
});

test('releaseAll 使排队中的旧 mouseDown 失效，清理后不会再次按下', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 30, stopGraceMs: 20,
  });
  await input.ensure();
  const movePromise = input.send({ action: 'move', x: 0.2, y: 0.2 }, { ack: true });
  const downPromise = input.send({ action: 'mouseDown', button: 'left' });
  const releasePromise = input.releaseAll();
  await flushTurns();
  const release = children[0].stdin.lines.find(c => c.action === 'releaseAll');
  assert.ok(release);
  children[0].ack(release);
  const down = children[0].stdin.lines.find(c => c.action === 'mouseDown');
  if (down) children[0].ack(down);
  const move = children[0].stdin.lines.find(c => c.action === 'move');
  if (move) children[0].ack(move);
  await Promise.all([movePromise, downPromise, releasePromise]);
  assert.ok(!children[0].stdin.lines.some(c => c.action === 'mouseDown'), 'releaseAll 后不得执行排队的旧 down');
  assert.ok(children[0].stdin.lines.some(c => c.action === 'releaseAll'));
  const newKeyPromise = input.send({ action: 'key', vk: 0x41, mods: [] });
  await flushTurns();
  const newKey = children[0].stdin.lines.find(c => c.action === 'key' && c.vk === 0x41);
  assert.ok(newKey, '清理后的新 key 不得被旧移动屏障卡住');
  children[0].ack(newKey);
  assert.equal((await newKeyPromise).ok, true);
  await input.stop();
});

test('长拖拽拆成可取消的按下/移动/抬起，不调用阻塞式 drag', async () => {
  const children = [];
  const input = new WindowsPcInput({
    platform: 'win32', scriptFile: 'fake.ps1', spawnImpl: fakeSpawn(children),
    moveCoalesceMs: 0, stopGraceMs: 20,
  });
  const dragPromise = input.send({
    action: 'drag', x1: 0.1, y1: 0.1, x2: 0.9, y2: 0.9, button: 'left', duration: 160,
  });
  await flushTurns();
  const down = children[0].stdin.lines.find(c => c.action === 'mouseDown');
  assert.ok(down);
  children[0].ack(down);
  await new Promise(resolve => setTimeout(resolve, 220));
  await flushTurns();
  const ups = children[0].stdin.lines.filter(c => c.action === 'mouseUp');
  assert.ok(ups.length >= 1);
  for (const up of ups) children[0].ack(up);
  assert.ok(!children[0].stdin.lines.some(c => c.action === 'drag'), '不得再发送不可中断的长 drag');
  await dragPromise;
  await input.stop();
});

class FakeCaptureChild extends FakeChild {
  constructor() {
    super({ autoReady: false });
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
  }

  output(buffer) {
    this.stdout.emit('data', buffer);
  }

  frame(command, jpeg = Buffer.alloc(32, 0x5a)) {
    jpeg[0] = 0xff; jpeg[1] = 0xd8;
    const header = Buffer.from(`WWFRAME ${command.id} 640 360 ${jpeg.length}\n`, 'ascii');
    this.output(Buffer.concat([header, jpeg]));
  }
}

test('原生屏幕采集：分片帧、连续两帧、参数透传与停止清理', async () => {
  const children = [];
  const capture = new WindowsScreenCapture({
    platform: 'win32', scriptFile: 'fake-capture.ps1', stopGraceMs: 20,
    spawnImpl: () => {
      const child = new FakeCaptureChild();
      children.push(child);
      queueMicrotask(() => child.output(Buffer.from('WWREADY\n')));
      return child;
    },
  });
  const firstPromise = capture.capture({ maxWidth: 1280, quality: 66 });
  await flushTurns();
  const first = children[0].stdin.lines[0];
  assert.equal(first.action, 'capture');
  assert.equal(first.maxWidth, 1280);
  assert.equal(first.quality, 66);
  const jpeg = Buffer.alloc(997, 0x5a);
  jpeg[0] = 0xff; jpeg[1] = 0xd8;
  const header = Buffer.from(`WWFRAME ${first.id} 1280 720 ${jpeg.length}\n`, 'ascii');
  const wire = Buffer.concat([header, jpeg]);
  const cuts = [1, 7, header.length - 1, header.length + 1, header.length + 333, wire.length];
  let start = 0;
  for (const end of cuts) {
    children[0].output(wire.subarray(start, end));
    start = end;
    await flushTurns(2);
  }
  const shot = await firstPromise;
  assert.equal(shot.width, 1280);
  assert.equal(shot.height, 720);
  assert.equal(shot.backend, 'gdi');
  assert.deepEqual(shot.buffer, jpeg);

  const secondPromise = capture.capture({ maxWidth: 960, quality: 60 });
  await flushTurns();
  const second = children[0].stdin.lines[1];
  children[0].frame(second);
  const next = await secondPromise;
  assert.equal(next.buffer.length, 32);
  assert.equal(children.length, 1);
  await capture.stop();
  assert.equal(children[0].killed, true);
});

test('原生屏幕采集：错误结果恢复，超时会结束坏进程', async () => {
  const children = [];
  const capture = new WindowsScreenCapture({
    platform: 'win32', scriptFile: 'fake-capture.ps1', requestTimeoutMs: 30, stopGraceMs: 20,
    spawnImpl: () => {
      const child = new FakeCaptureChild();
      children.push(child);
      queueMicrotask(() => child.output(Buffer.from('WWREADY\n')));
      return child;
    },
  });
  const failed = capture.capture();
  await flushTurns();
  const command = children[0].stdin.lines[0];
  const reason = Buffer.from('encoded failure').toString('base64');
  children[0].output(Buffer.from(`WWERROR ${command.id} ${reason}\n`));
  await assert.rejects(failed, /encoded failure/);

  const timeout = capture.capture();
  await assert.rejects(timeout, /超时/);
  assert.equal(children[0].killed, true);
  await capture.stop();
});

test('原生屏幕采集：旧进程迟到 exit 不影响新进程，并发 capture 串行结算', async () => {
  const children = [];
  const capture = new WindowsScreenCapture({
    platform: 'win32', scriptFile: 'fake-capture.ps1', requestTimeoutMs: 1000, stopGraceMs: 20,
    spawnImpl: () => {
      const child = new FakeCaptureChild();
      children.push(child);
      const index = children.length - 1;
      queueMicrotask(() => child.output(Buffer.from('WWREADY\n')));
      if (index === 0) {
        // 第一次 capture 建立 pending 后模拟进程失败；随后立即启动第二代。
        setTimeout(() => {
          if (capture.child === child) capture.fail(new Error('old failure'), child);
        }, 5);
      }
      return child;
    },
  });
  const first = capture.capture().catch(err => err);
  const firstResult = await first;
  assert.match(firstResult.message, /old failure/);
  const old = children[0];
  capture.retryAfter = 0; // 模拟 15 秒降级期结束后的下一次采集。
  const secondPromise = capture.capture();
  await flushTurns();
  const second = children[1];
  assert.ok(second && second !== old);
  // 旧进程的迟到退出事件不得清理新 pending 或设置 15 秒退避。
  old.emit('exit');
  assert.equal(capture.child, second);
  assert.equal(capture.retryAfter, 0);
  const command = second.stdin.lines[0];
  second.frame(command);
  assert.equal((await secondPromise).width, 640);

  const a = capture.capture();
  const b = capture.capture();
  await flushTurns();
  assert.equal(children.length, 2, '并发调用不得重复启动进程');
  assert.equal(second.stdin.lines.length, 2, '第二帧必须排队，不能覆盖第一帧 pending');
  const cmdA = second.stdin.lines[1];
  second.frame(cmdA);
  assert.equal((await a).buffer.length, 32);
  await flushTurns();
  assert.equal(second.stdin.lines.length, 3, 'a 完成后 b 才能写入');
  const cmdB = second.stdin.lines[2];
  second.frame(cmdB);
  assert.equal((await b).buffer.length, 32);
  await capture.stop();
});

test('快照请求续期观看会话，不会在持续拉帧 90 秒后被空闲回收', async () => {
  const hub = new PcControlHub({ captureScreen: async () => {
    const buffer = Buffer.alloc(32, 0x5a);
    buffer[0] = 0xff; buffer[1] = 0xd8;
    return { buffer, width: 1280, height: 720, backend: 'gdi' };
  } });
  hub.schedule = () => {};
  const session = hub.start('dev_81723aef4fcc03c9', { fps: 20, maxWidth: 1280 });
  await hub.capture(session);
  session.lastViewerAt = Date.now() - 91000;
  const req = { method: 'GET' };
  const headers = {};
  const res = {
    writableEnded: false,
    writeHead(code, values) { this.statusCode = code; Object.assign(headers, values); },
    setHeader() {},
    end(body) { this.body = body; this.ended = true; },
  };
  const url = new URL(`http://127.0.0.1/v1/pc-control/${session.deviceId}/snapshot?grant=${encodeURIComponent(session.grant)}`);
  const handled = await hub.handle(req, res, url, session.deviceId, 'snapshot');
  assert.equal(handled, true);
  assert.equal(res.statusCode, 200);
  assert.ok(Date.now() - session.lastViewerAt < 1000);
  assert.ok(hub.get(session.deviceId), '快照取帧后不得立即按 idle 停止');
  hub.stop(session.deviceId, 'test-done');
});

test('getCursor 复用控制结果并返回归一化坐标，不执行鼠标移动', async () => {
  const input = {
    async send(command) {
      assert.deepEqual(command, { action: 'getCursor' });
      return { ok: true, data: { x: 0.25, y: 0.75, px: 480, py: 675 } };
    },
  };
  const hub = new PcControlHub({ captureScreen: async () => {
    const buffer = Buffer.alloc(32, 0x5a);
    buffer[0] = 0xff; buffer[1] = 0xd8;
    return { buffer, width: 1280, height: 720 };
  }, input });
  hub.schedule = () => {};
  const session = hub.start('dev_81723aef4fcc03c9', { fps: 20 });
  await hub.capture(session);
  const result = await hub.perform(session.deviceId, 'getCursor', {});
  assert.equal(result.ok, true);
  assert.deepEqual(result.cursor, { x: 0.25, y: 0.75, px: 480, py: 675 });
  hub.stop(session.deviceId, 'test-done');
});

test('电脑采集调度：15fps 不额外等待 60ms，统计标记实际后端', async () => {
  const delays = [];
  const hub = new PcControlHub({ captureScreen: async () => {
    const buffer = Buffer.alloc(32, 0x5a);
    buffer[0] = 0xff; buffer[1] = 0xd8;
    return { buffer, width: 1600, height: 900, backend: 'gdi' };
  } });
  hub.schedule = (session, delay) => {
    delays.push(delay);
    if (delays.length > 1) session.stopped = true; // 只跑一帧，避免测试保留真实定时器。
  };
  const session = hub.start('dev_81723aef4fcc03c9', { fps: 15, maxWidth: 1600 });
  await new Promise(resolve => setTimeout(resolve, 30));
  await hub.capture(session);
  assert.equal(session.state, 'streaming');
  assert.equal(session.captureBackend, 'gdi');
  assert.equal(session.fallbackFrames, 0);
  assert.ok(delays.at(-1) <= 67, `帧间等待应接近 66ms 预算，实际 ${delays.at(-1)}`);
  hub.stop(session.deviceId, 'test-done');
});

test('PowerShell 源码静态约束：仅白名单所需 Win32 入口与安全文本通道', () => {
  const script = fs.readFileSync(path.join(__dirname, '..', 'desktop', 'pc-input.ps1'), 'utf8');
  assert.match(script, /SendInput/);
  assert.match(script, /GetAsyncKeyState/);
  assert.match(script, /pressedKeys/);
  assert.match(script, /pressedButtons/);
  assert.match(script, /KEYEVENTF_UNICODE/);
  assert.match(script, /high, low|high \/ low|high surrogate/);
  assert.match(script, /releaseAll/);
  assert.doesNotMatch(script, /Win\+D|ShowDesktop|cmd\.exe|powershell\.exe|Invoke-Expression|Start-Process/);
});
