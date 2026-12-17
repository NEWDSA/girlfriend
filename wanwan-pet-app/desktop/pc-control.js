'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { safeDeviceId } = require('./mirror-session');

const GRANT_TTL_MS = 2 * 60 * 60 * 1000;
const STALE_FRAME_MS = 15000;
const IDLE_STOP_MS = 90000;
const NO_VIEWER_STOP_MS = 5 * 60 * 1000;
const MAX_TEXT_LENGTH = 4000;
const MAX_RELATIVE_MOVE = 5000;
const MAX_WHEEL_STEPS = 20;
const MAX_PENDING_COMMANDS = 64;
const MOVE_ACTIONS = new Set(['move', 'relativeMove']);

function text(value, max = 100) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function timingEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function point(args, x, y) {
  const nx = finiteNumber(args[x]);
  const ny = finiteNumber(args[y]);
  if (nx == null || ny == null || nx < 0 || nx > 1 || ny < 0 || ny > 1) return null;
  const round = v => Math.round(v * 100000) / 100000;
  return { [x]: round(nx), [y]: round(ny) };
}

function optionalPoint(args) {
  if (args.x === undefined && args.y === undefined) return {};
  return point(args, 'x', 'y');
}

const MODIFIER_NAMES = {
  ctrl: 0x11, control: 0x11,
  ctrlleft: 0xa2, controlleft: 0xa2,
  ctrlright: 0xa3, controlright: 0xa3,
  alt: 0x12, menu: 0x12,
  altleft: 0xa4, menuleft: 0xa4,
  altright: 0xa5, menuright: 0xa5,
  shift: 0x10,
  shiftleft: 0xa0, shiftright: 0xa1,
  win: 0x5b, meta: 0x5b, super: 0x5b,
  winleft: 0x5b, metaleft: 0x5b, osleft: 0x5b,
  winright: 0x5c, metaright: 0x5c, osright: 0x5c,
};

const KEY_NAMES = {
  escape: 0x1b, esc: 0x1b,
  tab: 0x09, enter: 0x0d, return: 0x0d,
  backspace: 0x08, delete: 0x2e, del: 0x2e, insert: 0x2d,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22,
  pgup: 0x21, pgdn: 0x22,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  arrowleft: 0x25, arrowup: 0x26, arrowright: 0x27, arrowdown: 0x28,
  space: 0x20, spacebar: 0x20,
  capslock: 0x14, numlock: 0x90, scrolllock: 0x91,
  printscreen: 0x2c, pause: 0x13, contextmenu: 0x5d,
  minus: 0xbd, equal: 0xbb, plus: 0xbb,
  bracketleft: 0xdb, bracketright: 0xdd, backslash: 0xdc,
  semicolon: 0xba, quote: 0xde, comma: 0xbc, period: 0xbe,
  slash: 0xbf, backquote: 0xc0, grave: 0xc0, intlbackslash: 0xe2,
  '-': 0xbd, '=': 0xbb, '[': 0xdb, ']': 0xdd, '\\': 0xdc,
  ';': 0xba, "'": 0xde, ',': 0xbc, '.': 0xbe, '/': 0xbf, '`': 0xc0,
  numpad0: 0x60, numpad1: 0x61, numpad2: 0x62, numpad3: 0x63,
  numpad4: 0x64, numpad5: 0x65, numpad6: 0x66, numpad7: 0x67,
  numpad8: 0x68, numpad9: 0x69,
  numpadmultiply: 0x6a, numpadadd: 0x6b, numpadsubtract: 0x6d,
  numpaddecimal: 0x6e, numpaddivide: 0x6f,
};

for (let i = 1; i <= 12; i++) KEY_NAMES[`f${i}`] = 0x70 + i - 1;
Object.assign(KEY_NAMES, MODIFIER_NAMES);

const CODE_TO_VK = {
  Escape: 0x1b, Tab: 0x09, Enter: 0x0d, NumpadEnter: 0x0d,
  Backspace: 0x08, Delete: 0x2e, Insert: 0x2d,
  Home: 0x24, End: 0x23, PageUp: 0x21, PageDown: 0x22,
  ArrowLeft: 0x25, ArrowUp: 0x26, ArrowRight: 0x27, ArrowDown: 0x28,
  Space: 0x20, CapsLock: 0x14, NumLock: 0x90, ScrollLock: 0x91,
  PrintScreen: 0x2c, Pause: 0x13, ContextMenu: 0x5d,
  Minus: 0xbd, Equal: 0xbb, BracketLeft: 0xdb, BracketRight: 0xdd,
  Backslash: 0xdc, Semicolon: 0xba, Quote: 0xde, Comma: 0xbc,
  Period: 0xbe, Slash: 0xbf, Backquote: 0xc0, IntlBackslash: 0xe2,
  NumpadMultiply: 0x6a, NumpadAdd: 0x6b, NumpadSubtract: 0x6d,
  NumpadDecimal: 0x6e, NumpadDivide: 0x6f,
  ControlLeft: 0xa2, ControlRight: 0xa3,
  ShiftLeft: 0xa0, ShiftRight: 0xa1,
  AltLeft: 0xa4, AltRight: 0xa5,
  MetaLeft: 0x5b, MetaRight: 0x5c, OSLeft: 0x5b, OSRight: 0x5c,
};
for (let i = 0; i <= 9; i++) {
  CODE_TO_VK[`Digit${i}`] = 0x30 + i;
  CODE_TO_VK[`Numpad${i}`] = 0x60 + i;
}
for (let i = 0; i < 26; i++) CODE_TO_VK[`Key${String.fromCharCode(65 + i)}`] = 0x41 + i;
for (let i = 1; i <= 12; i++) CODE_TO_VK[`F${i}`] = 0x70 + i - 1;
const LOWER_CODE_TO_VK = Object.create(null);
for (const [code, vk] of Object.entries(CODE_TO_VK)) LOWER_CODE_TO_VK[code.toLowerCase()] = vk;

const MODIFIER_VKS = new Set([
  0x10, 0x11, 0x12, 0x5b, 0x5c,
  0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5,
]);
const ALLOWED_VKS = new Set([
  0x08, 0x09, 0x0d, 0x10, 0x11, 0x12, 0x13, 0x14, 0x1b, 0x20,
  0x2c, 0x2d, 0x2e, 0x5b, 0x5c, 0x5d, 0x90, 0x91,
  0xba, 0xbb, 0xbc, 0xbd, 0xbe, 0xbf, 0xc0,
  0xdb, 0xdc, 0xdd, 0xde, 0xe2,
]);
for (let vk = 0x21; vk <= 0x28; vk++) ALLOWED_VKS.add(vk);
for (let vk = 0x30; vk <= 0x39; vk++) ALLOWED_VKS.add(vk);
for (let vk = 0x41; vk <= 0x5a; vk++) ALLOWED_VKS.add(vk);
for (let vk = 0x60; vk <= 0x6f; vk++) ALLOWED_VKS.add(vk);
for (let vk = 0x70; vk <= 0x7b; vk++) ALLOWED_VKS.add(vk);
for (const vk of MODIFIER_VKS) ALLOWED_VKS.add(vk);

function normalizeVk(value, modifierOnly = false) {
  let n = 0;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && value.trim()) {
    const raw = value.trim();
    n = /^0x[0-9a-f]+$/i.test(raw) ? Number.parseInt(raw.slice(2), 16) : Number(raw);
  }
  if (!Number.isInteger(n) || n < 1 || n > 255 || !ALLOWED_VKS.has(n)) return 0;
  if (modifierOnly && !MODIFIER_VKS.has(n)) return 0;
  return n;
}

function keyTokenVk(value, modifierOnly = false) {
  if (value == null || typeof value === 'object') return 0;
  if (value === ' ') return modifierOnly ? 0 : 0x20;
  const raw = text(value, 40);
  if (!raw) return 0;
  let vk = CODE_TO_VK[raw] || LOWER_CODE_TO_VK[raw.toLowerCase()] || 0;
  if (!vk) {
    const lower = raw.toLowerCase();
    vk = KEY_NAMES[lower] || 0;
    if (!vk && /^[a-z0-9]$/.test(lower)) vk = lower.toUpperCase().charCodeAt(0);
    if (!vk) vk = KEY_NAMES[lower.replace(/[\s_-]+/g, '')] || 0;
  }
  if (!vk || !ALLOWED_VKS.has(vk)) return 0;
  if (modifierOnly && !MODIFIER_VKS.has(vk)) return 0;
  return vk;
}

function explicitVk(args) {
  if (args.vk === undefined || args.vk === null || args.vk === '') return null;
  return normalizeVk(args.vk);
}

function singleKeyVk(args) {
  const vk = explicitVk(args);
  if (vk !== null) return vk;
  if (args.code !== undefined && args.code !== null && args.code !== '') {
    return keyTokenVk(args.code);
  }
  return keyTokenVk(args.key);
}

function readModifiers(args) {
  let raw = args.modifiers;
  if (raw == null) raw = args.mods;
  if (raw == null) return [];
  if (typeof raw === 'string') raw = raw.split('+');
  if (!Array.isArray(raw) || raw.length > 4) return null;
  const mods = [];
  for (const item of raw) {
    const vk = typeof item === 'number' ? normalizeVk(item, true) : keyTokenVk(item, true);
    if (!vk) return null;
    if (!mods.includes(vk)) mods.push(vk);
  }
  return mods;
}

function splitCombo(value) {
  let raw = text(value, 80);
  if (!raw) return null;
  if (raw === '+') return ['+'];
  if (/\+\+$/.test(raw)) raw = raw.slice(0, -1) + 'plus';
  const parts = raw.split('+').map(part => part.trim()).filter(Boolean);
  return parts.length >= 2 ? parts : null;
}

function validText(value) {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(i + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    } else if (unit < 0x20 && unit !== 0x09 && unit !== 0x0a && unit !== 0x0d) {
      return false;
    } else if (unit >= 0x7f && unit <= 0x9f) {
      return false;
    }
  }
  return true;
}

/** 高频电脑操控只接受固定动作；绝对坐标为主屏幕 0..1，相对移动为整数屏幕像素。 */
function normalizePcControl(action, args) {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  action = text(action, 30).toLowerCase();
  const button = value => {
    const b = text(value || 'left', 10).toLowerCase();
    return ['left', 'right', 'middle'].includes(b) ? b : '';
  };

  if (action === 'getcursor') {
    return { action: 'getCursor' };
  }
  if (action === 'move') {
    const p = point(a, 'x', 'y');
    return p ? { action, ...p } : null;
  }
  if (action === 'relativemove') {
    const dxValue = a.dx == null ? 0 : finiteNumber(a.dx);
    const dyValue = a.dy == null ? 0 : finiteNumber(a.dy);
    if (dxValue == null || dyValue == null) return null;
    const dx = Math.round(dxValue);
    const dy = Math.round(dyValue);
    if (!dx && !dy) return null;
    if (Math.abs(dx) > MAX_RELATIVE_MOVE || Math.abs(dy) > MAX_RELATIVE_MOVE) return null;
    return { action: 'relativeMove', dx, dy };
  }
  if (action === 'click') {
    const p = optionalPoint(a);
    const b = button(a.button);
    if (!p || !b) return null;
    let count = 1;
    if (a.count != null) {
      count = finiteNumber(a.count);
      if (count == null || !Number.isInteger(count) || count < 1 || count > 3) return null;
    } else if (a.double != null) {
      if (typeof a.double !== 'boolean') return null;
      count = a.double === true ? 2 : 1;
    }
    return { action, ...p, button: b, count };
  }
  if (action === 'mousedown' || action === 'mouseup') {
    const normalizedAction = action === 'mousedown' ? 'mouseDown' : 'mouseUp';
    const p = optionalPoint(a);
    const b = button(a.button);
    if (!p || !b) return null;
    return { action: normalizedAction, ...p, button: b };
  }
  if (action === 'drag') {
    const p = point(a, 'x1', 'y1');
    const p2 = point(a, 'x2', 'y2');
    const b = button(a.button);
    if (!p || !p2 || !b) return null;
    const duration = Math.max(100, Math.min(3000, Math.round(Number(a.duration) || 450)));
    return { action, ...p, ...p2, button: b, duration };
  }
  if (action === 'scroll') {
    const readAxis = (name, alias) => {
      const value = a[name] == null ? a[alias] : a[name];
      if (value == null) return 0;
      const n = finiteNumber(value);
      if (n == null) return null;
      return Math.round(Math.max(-MAX_WHEEL_STEPS, Math.min(MAX_WHEEL_STEPS, n)) * 1000) / 1000;
    };
    const dx = readAxis('dx', 'deltaX');
    const dy = readAxis('dy', 'deltaY');
    if (dx == null || dy == null || (!dx && !dy)) return null;
    const out = { action, dx, dy };
    if (a.x !== undefined || a.y !== undefined) {
      const p = point(a, 'x', 'y');
      if (!p) return null;
      Object.assign(out, p);
    }
    return out;
  }
  if (action === 'key' || action === 'keydown' || action === 'keyup') {
    const mods = action === 'key' ? readModifiers(a) : [];
    if (mods === null) return null;
    let vk = 0;
    if (action === 'key') {
      const comboSource = a.combo != null ? a.combo : a.key;
      const looksLikeCombo = typeof comboSource === 'string' &&
        comboSource !== '+' && comboSource.includes('+');
      const combo = (a.combo != null || looksLikeCombo) ? splitCombo(comboSource) : null;
      if ((a.combo != null || looksLikeCombo) && !combo) return null;
      if (combo) {
        if (a.vk != null || a.code != null) return null;
        for (const part of combo.slice(0, -1)) {
          const mod = keyTokenVk(part, true);
          if (!mod) return null;
          if (!mods.includes(mod)) mods.push(mod);
        }
        if (mods.length > 4) return null;
        vk = keyTokenVk(combo[combo.length - 1]);
      } else {
        vk = singleKeyVk(a);
      }
      if (!vk) return null;
      return { action, vk, mods };
    }
    vk = singleKeyVk(a);
    if (!vk) return null;
    const out = { action: action === 'keydown' ? 'keyDown' : 'keyUp', vk };
    if (out.action === 'keyDown' && a.repeat === true) out.repeat = true;
    return out;
  }
  if (action === 'text') {
    const value = typeof a.text === 'string' ? a.text : '';
    if (!value || value.length > MAX_TEXT_LENGTH || !validText(value)) return null;
    return { action, text: value };
  }
  if (action === 'releaseall' || action === 'reset') {
    return { action: 'releaseAll' };
  }
  return null;
}

/**
 * Windows 输入助手：常驻 PowerShell 进程按行读取 JSON，避免每次点击都启动
 * PowerShell，也避免把用户文字拼进命令行。脚本由主进程复制到 userData。
 */
class WindowsPcInput {
  constructor({
    scriptFile = '', platform = process.platform, spawnImpl = spawn,
    readyTimeoutMs = 4000, commandTimeoutMs = 9000, stopGraceMs = 250,
    moveCoalesceMs = 8, maxPending = MAX_PENDING_COMMANDS, maxBufferedBytes = 1024 * 1024,
  } = {}) {
    this.scriptFile = scriptFile;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.readyTimeoutMs = readyTimeoutMs;
    this.commandTimeoutMs = commandTimeoutMs;
    this.stopGraceMs = stopGraceMs;
    this.moveCoalesceMs = Math.max(0, Math.min(50, Number(moveCoalesceMs) || 0));
    this.maxPending = maxPending;
    this.maxBufferedBytes = maxBufferedBytes;
    this.child = null;
    this.starting = null;
    this.abortStarting = null;
    this.cleanupPromise = null;
    this.buffer = '';
    this.pending = new Map();
    this.latestMove = null;
    this.moveFlushPromise = null;
    this.moveVersion = 0;
    this.flushedMoveVersion = 0;
    this.moveWaiters = new Set();
    this.seq = 0;
    this.generation = 0;
    this.inputEpoch = 0;
    this.buttonQueues = new Map();
  }

  get supported() {
    return this.platform === 'win32' && !!this.scriptFile;
  }

  ensure() {
    if (!this.supported) return Promise.reject(new Error('当前系统不支持电脑键鼠控制'));
    if (this.cleanupPromise) return Promise.reject(new Error('操作已停止，输入助手正在清理'));
    if (this.starting) return this.starting;
    if (this.child && !this.child.killed) return Promise.resolve();

    let spawnError = null;
    const startPromise = new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnImpl('powershell.exe', [
          '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptFile,
        ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) {
        spawnError = err;
        reject(err);
        return;
      }
      this.child = child;
      this.buffer = '';
      let settled = false;
      let readyTimer = null;
      const finishStart = err => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        if (this.abortStarting === finishStart) this.abortStarting = null;
        if (this.starting === startPromise) this.starting = null;
        if (err) reject(err);
        else resolve();
      };
      this.abortStarting = () => finishStart(new Error('操作已停止'));
      readyTimer = setTimeout(() => {
        if (settled) return;
        finishStart(new Error('Windows 输入助手启动超时'));
        if (this.child === child) this.child = null;
        try { child.kill(); } catch {}
      }, this.readyTimeoutMs);
      if (readyTimer.unref) readyTimer.unref();

      child.stdout.setEncoding('utf8');
      child.outputBuffer = '';
      child.stdout.on('data', chunk => {
        child.outputBuffer += chunk;
        if (child.outputBuffer.length > 1024 * 1024) child.outputBuffer = child.outputBuffer.slice(-65536);
        let index;
        while ((index = child.outputBuffer.indexOf('\n')) >= 0) {
          const line = child.outputBuffer.slice(0, index).replace(/\r$/, '').trim();
          child.outputBuffer = child.outputBuffer.slice(index + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          if (msg.ready === true) {
            if (this.child === child) finishStart(null);
            continue;
          }
          const pending = this.pending.get(String(msg.id || ''));
          if (!pending || (pending.child && pending.child !== child)) continue;
          clearTimeout(pending.timer);
          this.pending.delete(pending.id);
          pending.resolve({
            ok: msg.ok !== false,
            message: text(msg.message, 300) || (msg.ok === false ? '电脑输入执行失败' : '操作已执行'),
            data: msg.data && typeof msg.data === 'object' ? msg.data : null,
          });
        }
      });
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', () => {});
      child.stdin.on('error', err => {
        if (this.child === child) this.rejectAll(err, child);
      });
      child.on('error', err => {
        if (this.child === child) this.child = null;
        finishStart(err);
        this.rejectAll(err, child);
      });
      child.on('exit', () => {
        if (this.child === child) this.child = null;
        finishStart(new Error('Windows 输入助手未能启动'));
        this.rejectAll(new Error('Windows 输入助手已退出'), child);
      });
    });
    this.starting = spawnError ? null : startPromise;
    // 调用方即使漏接 ensure()，也不能形成 unhandled rejection；send 仍会拿到错误。
    startPromise.catch(() => {});
    return startPromise;
  }

  settlePending(id, result) {
    const pending = this.pending.get(id);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    pending.resolve(result);
    return true;
  }

  rejectAll(err, child = null) {
    const result = { ok: false, message: text(err && err.message, 300) || '输入助手不可用' };
    for (const [id, pending] of [...this.pending]) {
      if (child && pending.child && pending.child !== child) continue;
      this.settlePending(id, result);
    }
  }

  resolveQueuedMoves(result) {
    if (this.latestMove) {
      const entry = this.latestMove;
      this.latestMove = null;
      if (entry.resolve) entry.resolve(result);
    }
    for (const [id, pending] of [...this.pending]) {
      if (!MOVE_ACTIONS.has(pending.action)) continue;
      this.settlePending(id, result);
    }
  }

  supersedeMoves() {
    const result = { ok: true, message: '已合并到最新移动', superseded: true };
    for (const [id, pending] of [...this.pending]) {
      if (MOVE_ACTIONS.has(pending.action)) this.settlePending(id, result);
    }
    if (this.latestMove && this.latestMove.resolve) this.latestMove.resolve(result);
  }

  nextId() {
    return `in_${++this.seq}_${crypto.randomBytes(4).toString('hex')}`;
  }

  writableChild() {
    const child = this.child;
    return child && !child.killed && child.stdin && child.stdin.writable ? child : null;
  }

  writeCommand(child, command, id, noAck = false) {
    if (!child || !child.stdin || !child.stdin.writable) throw new Error('输入助手未运行');
    if (child.stdin.writableLength > this.maxBufferedBytes) throw new Error('电脑输入队列已满');
    child.stdin.write(JSON.stringify({ ...command, id, ...(noAck ? { noAck: true } : {}) }) + '\n', 'utf8');
  }

  sendReliable(command) {
    let child;
    try { child = this.writableChild(); } catch {}
    if (!child) return Promise.resolve({ ok: false, message: '输入助手未运行' });
    if (this.pending.size >= this.maxPending) {
      return Promise.resolve({ ok: false, message: '电脑输入队列已满' });
    }
    const id = this.nextId();
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(id);
        if (!pending) return;
        this.pending.delete(id);
        resolve({ ok: false, message: '电脑输入执行超时' });
        // 只终止超时命令所属的当前助手，不能误杀后来重启的新进程。
        if (this.child === pending.child && !this.cleanupPromise) {
          try { this.cancel().catch(() => {}); } catch {}
        }
      }, this.commandTimeoutMs);
      if (timer.unref) timer.unref();
      this.pending.set(id, { id, timer, resolve, action: command.action, child });
      try {
        this.writeCommand(child, command, id, false);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve({ ok: false, message: text(err && err.message, 300) || '无法发送输入指令' });
      }
    });
  }

  enqueueMove(command, quiet) {
    const noAck = quiet === true || command.noAck === true || command.quiet === true;
    this.supersedeMoves();
    return new Promise(resolve => {
      const entry = { command, noAck, resolve: noAck ? null : resolve, version: ++this.moveVersion };
      this.latestMove = entry;
      if (noAck) resolve({ ok: true, message: '移动已排队', queued: true });
      this.scheduleMoveFlush();
    });
  }

  notifyMoveWaiters(force = false) {
    for (const waiter of [...this.moveWaiters]) {
      if (!force && this.flushedMoveVersion < waiter.version && !this.cleanupPromise) continue;
      this.moveWaiters.delete(waiter);
      waiter.resolve();
    }
  }

  waitForMoves(version) {
    if (this.flushedMoveVersion >= version || this.cleanupPromise) return Promise.resolve();
    return new Promise(resolve => this.moveWaiters.add({ version, resolve }));
  }

  scheduleMoveFlush() {
    if (this.moveFlushPromise || this.cleanupPromise || !this.latestMove) return;
    this.moveFlushPromise = new Promise(resolve => {
      const timer = setTimeout(resolve, this.moveCoalesceMs);
      if (timer.unref) timer.unref();
    }).then(() => this.flushMove())
      .catch(() => {})
      .finally(() => {
        this.moveFlushPromise = null;
        if (this.latestMove && !this.cleanupPromise) this.scheduleMoveFlush();
      });
  }

  finishMove(entry) {
    this.flushedMoveVersion = Math.max(this.flushedMoveVersion, entry.version);
    this.notifyMoveWaiters();
  }

  async flushMove() {
    const entry = this.latestMove;
    if (!entry || this.cleanupPromise) return;
    this.latestMove = null;
    try {
      await this.ensure();
      if (this.cleanupPromise) throw new Error('操作已停止');
      // 启动期间又来了更新的位置：本批只结束旧位置，最新位置由下一批发送。
      if (this.latestMove) {
        if (entry.resolve) entry.resolve({ ok: true, message: '已合并到最新移动', superseded: true });
        this.finishMove(entry);
        return;
      }
      const child = this.writableChild();
      if (!child) throw new Error('输入助手未运行');
      if (entry.noAck) {
        this.writeCommand(child, entry.command, this.nextId(), true);
        if (entry.resolve) entry.resolve({ ok: true, message: '移动已发送' });
      } else {
        const result = await this.sendReliable(entry.command);
        if (entry.resolve) entry.resolve(result);
      }
      this.finishMove(entry);
    } catch (err) {
      this.finishMove(entry);
      if (entry.resolve) {
        entry.resolve({ ok: false, message: text(err && err.message, 300) || '移动发送失败' });
      }
    }
  }

  async sendDrag(command) {
    const generation = this.generation;
    const epoch = this.inputEpoch;
    const started = await this.send({
      action: 'mouseDown', x: command.x1, y: command.y1, button: command.button,
    }, { coalesce: false });
    if (!started?.ok) return started || { ok: false, message: '无法开始拖拽' };
    const steps = Math.max(4, Math.min(30, Math.round(command.duration / 40)));
    const pause = Math.max(12, Math.round(command.duration / steps));
    try {
      for (let i = 1; i <= steps; i++) {
        if (generation !== this.generation || epoch !== this.inputEpoch || this.cleanupPromise) {
          if (!this.cleanupPromise) {
            try { await this.sendReliable({ action: 'mouseUp', button: command.button }); } catch {}
          }
          return { ok: false, message: '拖拽已取消', cancelled: true };
        }
        await new Promise(resolve => setTimeout(resolve, pause));
        if (generation !== this.generation || epoch !== this.inputEpoch || this.cleanupPromise) {
          if (!this.cleanupPromise) {
            try { await this.sendReliable({ action: 'mouseUp', button: command.button }); } catch {}
          }
          return { ok: false, message: '拖拽已取消', cancelled: true };
        }
        const t = i / steps;
        await this.send({
          action: 'move',
          x: command.x1 + (command.x2 - command.x1) * t,
          y: command.y1 + (command.y2 - command.y1) * t,
        }, { quiet: true });
      }
      if (generation !== this.generation || this.cleanupPromise) {
        return { ok: false, message: '拖拽已取消', cancelled: true };
      }
      return await this.send({ action: 'mouseUp', x: command.x2, y: command.y2, button: command.button });
    } finally {
      // 正常路径已发送 mouseUp；取消路径由 cancel 的 releaseAll 统一释放，不能再向已停止进程排队。
    }
  }

  async send(command, options = {}) {
    if (!command || typeof command !== 'object') return { ok: false, message: '电脑输入参数无效' };
    if (!this.supported) return { ok: false, message: '当前系统不支持电脑键鼠控制' };
    if (this.cleanupPromise) return { ok: false, message: '输入助手已停止，请重新连接' };
    if (command.action === 'drag') return this.sendDrag(command);
    const isMove = MOVE_ACTIONS.has(command.action);
    const coalesce = isMove && options.coalesce !== false && command.coalesce !== false;
    const quiet = isMove && options.quiet !== false && options.ack !== true &&
      command.ack !== true && command.noAck !== false;
    if (coalesce) return this.enqueueMove(command, quiet);
    const epoch = this.inputEpoch;
    const isReleaseAll = command.action === 'releaseAll';
    if (isReleaseAll) {
      // 让所有此前排队等待的输入在继续执行前失效；releaseAll 本身不等待它们。
      this.inputEpoch++;
      this.supersedeMoves();
      if (this.latestMove) {
        const dropped = this.latestMove;
        this.latestMove = null;
        if (dropped.resolve) dropped.resolve({ ok: true, message: '已被清理操作取消', cancelled: true });
      }
      // 丢弃移动也必须推进屏障并唤醒 key/click，否则它们会永久等待。
      this.flushedMoveVersion = this.moveVersion;
      this.notifyMoveWaiters(true);
    }
    const button = command.button || 'left';
    const orderedButton = ['mouseDown', 'mouseUp', 'click'].includes(command.action);
    let releaseButton = null;
    if (orderedButton) {
      // 必须在任何 await 之前登记，保证同按钮 down→up；mouseUp 只等待前序按钮动作，
      // 不等待后续移动。队列本身吞掉 rejection，不会形成 unhandled promise。
      const previous = this.buttonQueues.get(button) || Promise.resolve();
      let done;
      const current = new Promise(resolve => { done = resolve; });
      const tail = previous.then(() => current);
      this.buttonQueues.set(button, tail);
      await previous;
      releaseButton = () => {
        try { done(); } catch {}
        if (this.buttonQueues.get(button) === tail) this.buttonQueues.delete(button);
      };
    }
    try {
      if (!isReleaseAll && epoch !== this.inputEpoch) {
        return { ok: false, message: '输入已被清理操作取消', cancelled: true };
      }
      const moveBarrier = this.moveVersion;
      // 普通离散动作等待此前移动，保证“先移动到目标再点击”。mouseUp 不等待移动，
      // 但仍通过上面的按钮队列等待 mouseDown；releaseAll 始终优先。
      if (command.action !== 'releaseAll' && command.action !== 'mouseUp') {
        await this.waitForMoves(moveBarrier);
      }
      if (this.cleanupPromise) return { ok: false, message: '输入助手已停止，请重新连接' };
      if (!isReleaseAll && epoch !== this.inputEpoch) {
        return { ok: false, message: '输入已被清理操作取消', cancelled: true };
      }
      try { await this.ensure(); }
      catch (err) { return { ok: false, message: text(err && err.message, 300) }; }
      if (!isReleaseAll && epoch !== this.inputEpoch) {
        return { ok: false, message: '输入已被清理操作取消', cancelled: true };
      }
      return await this.sendReliable(command);
    } finally {
      if (releaseButton) releaseButton();
    }
  }

  releaseAll() {
    return this.send({ action: 'releaseAll' }, { coalesce: false });
  }

  /** 先请求脚本按自身按下集合反向释放，短暂等待后终止进程；可重复调用。 */
  cancel() {
    if (this.cleanupPromise) return this.cleanupPromise;
    this.generation++;
    this.inputEpoch++;
    const child = this.child;
    const abortStarting = this.abortStarting;
    this.child = null;
    this.starting = null;
    this.abortStarting = null;
    this.buffer = '';
    this.rejectAll(new Error('操作已停止'));
    this.resolveQueuedMoves({ ok: false, message: '操作已停止' });
    this.flushedMoveVersion = this.moveVersion;
    this.notifyMoveWaiters(true);
    if (typeof abortStarting === 'function') {
      try { abortStarting(); } catch {}
    }

    this.cleanupPromise = (async () => {
      if (child && !child.killed && child.stdin && child.stdin.writable) {
        try {
          const id = this.nextId();
          const ack = new Promise(resolve => {
            const timer = setTimeout(() => {
              this.pending.delete(id);
              resolve({ ok: false, message: 'reset-timeout' });
            }, Math.max(0, this.stopGraceMs));
            if (timer.unref) timer.unref();
            this.pending.set(id, { id, timer, resolve, action: 'releaseAll', child });
            try { this.writeCommand(child, { action: 'releaseAll' }, id, false); }
            catch (err) {
              clearTimeout(timer);
              this.pending.delete(id);
              resolve({ ok: false, message: text(err && err.message, 300) });
            }
          });
          await ack;
        } catch {}
      }
      if (child && !child.killed) {
        try { child.kill(); } catch {}
        await new Promise(resolve => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            resolve();
          };
          const timer = setTimeout(finish, Math.max(20, Math.min(500, this.stopGraceMs)));
          if (timer.unref) timer.unref();
          child.once('exit', finish);
          if (child.exitCode != null || child.signalCode != null) finish();
        });
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }
      this.rejectAll(new Error('操作已停止'));
      this.resolveQueuedMoves({ ok: false, message: '操作已停止' });
    })().catch(() => {}).finally(() => {
      this.cleanupPromise = null;
    });
    return this.cleanupPromise;
  }

  stop() {
    return this.cancel();
  }
}

/**
 * Windows GDI 屏幕采集助手。PowerShell 进程只输出 WWREADY/文本错误和二进制 JPEG，
 * 不接收脚本或命令；与输入助手分离，避免编码或慢客户端阻塞 SendInput。
 */
class WindowsScreenCapture {
  constructor({
    scriptFile = '', platform = process.platform, spawnImpl = spawn,
    readyTimeoutMs = 4000, requestTimeoutMs = 8000, stopGraceMs = 200,
  } = {}) {
    this.scriptFile = scriptFile;
    this.platform = platform;
    this.spawnImpl = spawnImpl;
    this.readyTimeoutMs = readyTimeoutMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.stopGraceMs = stopGraceMs;
    this.child = null;
    this.starting = null;
    this.pending = null;
    this.receivingFrame = null;
    this.output = Buffer.alloc(0);
    this.seq = 0;
    this.errors = 0;
    this.generation = 0;
    this.captureTail = Promise.resolve();
    this.retryAfter = 0;
    this.cleanupPromise = null;
  }

  get supported() {
    return this.platform === 'win32' && !!this.scriptFile;
  }

  ensure() {
    if (!this.supported) return Promise.reject(new Error('当前系统不支持原生屏幕采集'));
    if (this.cleanupPromise) return Promise.reject(new Error('采集助手正在停止'));
    if (Date.now() < this.retryAfter) return Promise.reject(new Error('原生采集暂时不可用'));
    if (this.starting) return this.starting;
    if (this.child && !this.child.killed) return Promise.resolve();

    let child;
    try {
      child = this.spawnImpl('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', this.scriptFile,
      ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      this.retryAfter = Date.now() + 15000;
      return Promise.reject(err);
    }

    this.child = child;
    this.output = Buffer.alloc(0);
    this.receivingFrame = null;
    let settled = false;
    let readyTimer = null;
    const startPromise = new Promise((resolve, reject) => {
      const finish = err => {
        if (settled) return;
        settled = true;
        clearTimeout(readyTimer);
        if (this.starting === startPromise) this.starting = null;
        if (err) reject(err);
        else resolve();
      };
      this.finishStart = finish;
      readyTimer = setTimeout(() => {
        finish(new Error('原生采集启动超时'));
        this.fail(new Error('原生采集启动超时'), child);
      }, this.readyTimeoutMs);
      if (readyTimer.unref) readyTimer.unref();

      child.stdout.on('data', chunk => {
        if (this.child !== child) return;
        this.output = this.output.length ? Buffer.concat([this.output, chunk]) : Buffer.from(chunk);
        if (this.output.length > 20 * 1024 * 1024) {
          this.fail(new Error('原生采集输出异常'), child);
          return;
        }
        this.consumeOutput(child);
      });
      child.stderr.on('data', () => {});
      child.stdin.on('error', err => {
        if (this.child === child) this.fail(err, child);
      });
      child.on('error', err => {
        if (this.child !== child) return;
        finish(err);
        this.fail(err, child);
      });
      child.on('exit', () => {
        // stop()/fail() 后旧进程的迟到 exit 不得拒绝新进程的 pending 或设置退避。
        if (this.child !== child) return;
        finish(new Error('原生采集助手已退出'));
        this.child = null;
        this.failPending(new Error('原生采集助手已退出'));
        if (!this.cleanupPromise) this.retryAfter = Date.now() + 15000;
      });
    });
    this.starting = startPromise;
    startPromise.catch(() => {});
    return startPromise;
  }

  consumeOutput(child) {
    while (this.output.length) {
      if (this.receivingFrame) {
        const incoming = this.receivingFrame;
        if (this.output.length < incoming.length) return;
        this.receivingFrame = null;
        const frame = Buffer.from(this.output.subarray(0, incoming.length));
        this.output = this.output.subarray(incoming.length);
        const pending = this.pending;
        if (!pending || pending.id !== incoming.id) continue;
        if (frame[0] !== 0xff || frame[1] !== 0xd8) {
          this.settlePending(null, new Error('原生帧不是有效 JPEG 起始数据'));
          continue;
        }
        this.settlePending({
          buffer: frame, width: incoming.width, height: incoming.height, backend: 'gdi',
        }, null);
        continue;
      }
      const newline = this.output.indexOf(0x0a);
      if (newline < 0) return;
      const line = this.output.subarray(0, newline).toString('ascii').replace(/\r$/, '').trim();
      this.output = this.output.subarray(newline + 1);
      if (line === 'WWREADY') {
        if (typeof this.finishStart === 'function') this.finishStart(null);
        continue;
      }
      const error = /^WWERROR\s+(\S+)\s+([A-Za-z0-9+/=]+)$/.exec(line);
      if (error) {
        const pending = this.pending;
        if (pending && pending.id === error[1]) {
          let message = '原生采集失败';
          try { message = Buffer.from(error[2], 'base64').toString('utf8').slice(0, 300) || message; } catch {}
          this.settlePending(null, new Error(message));
        }
        continue;
      }
      const match = /^WWFRAME\s+(\S+)\s+(\d{1,5})\s+(\d{1,5})\s+(\d{1,8})$/.exec(line);
      if (!match) {
        this.fail(new Error('原生采集协议无效'), child);
        return;
      }
      const [, id, widthText, heightText, lengthText] = match;
      const width = Number(widthText);
      const height = Number(heightText);
      const length = Number(lengthText);
      if (width < 1 || height < 1 || width > 10000 || height > 10000 || length < 16 || length > 16 * 1024 * 1024) {
        this.fail(new Error('原生帧尺寸无效'), child);
        return;
      }
      this.receivingFrame = { id, width, height, length };
      // 回到循环顶部按二进制帧体长度接收，不能在 JPEG 中寻找换行或解析文本。
    }
  }

  settlePending(value, error) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(value);
  }

  failPending(error) {
    this.receivingFrame = null;
    this.settlePending(null, error);
  }

  fail(error, child = this.child) {
    if (child && this.child !== child) return;
    this.failPending(error);
    this.retryAfter = Date.now() + 15000;
    if (child && !child.killed) {
      try { child.kill(); } catch {}
    }
    if (this.child === child) this.child = null;
  }

  capture(options = {}) {
    const generation = this.generation;
    const run = this.captureTail.then(
      () => this.captureSerialized(options, generation),
      () => this.captureSerialized(options, generation),
    );
    // 队列本身始终 resolve，避免一次失败阻断后续帧；调用方拿到原始 run 的 rejection。
    this.captureTail = run.catch(() => {});
    return run;
  }

  async captureSerialized({ maxWidth = 1600, quality = 72 } = {}, generation = this.generation) {
    if (generation !== this.generation || this.cleanupPromise) throw new Error('采集助手已停止');
    if (this.pending) throw new Error('已有一帧正在采集');
    await this.ensure();
    if (generation !== this.generation || this.cleanupPromise) throw new Error('采集助手已停止');
    const child = this.child;
    if (!child || !child.stdin || !child.stdin.writable) throw new Error('原生采集助手未运行');
    const id = `cap_${++this.seq}_${crypto.randomBytes(3).toString('hex')}`;
    try {
      const frame = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending || this.pending.id !== id) return;
        this.fail(new Error('原生采集超时'), child);
      }, this.requestTimeoutMs);
      if (timer.unref) timer.unref();
      this.pending = { id, timer, resolve, reject, child };
      try {
        child.stdin.write(JSON.stringify({ action: 'capture', id, maxWidth, quality }) + '\n', 'utf8');
      } catch (err) {
        this.settlePending(null, err);
      }
      });
      this.errors = 0;
      return frame;
    } catch (err) {
      this.errors++;
      if (this.errors >= 3) {
        this.errors = 0;
        this.retryAfter = Date.now() + 15000;
      }
      throw err;
    }
  }

  stop() {
    if (this.cleanupPromise) return this.cleanupPromise;
    this.generation++;
    this.retryAfter = 0;
    this.failPending(new Error('采集助手已停止'));
    const child = this.child;
    this.child = null;
    if (typeof this.finishStart === 'function') this.finishStart(new Error('采集助手已停止'));
    this.cleanupPromise = (async () => {
      if (child && !child.killed) {
        try { child.kill(); } catch {}
        await new Promise(resolve => {
          const timer = setTimeout(resolve, Math.max(20, Math.min(500, this.stopGraceMs)));
          if (timer.unref) timer.unref();
          child.once('exit', () => { clearTimeout(timer); resolve(); });
          if (child.exitCode != null || child.signalCode != null) { clearTimeout(timer); resolve(); }
        });
        if (child.exitCode == null && child.signalCode == null) {
          try { child.kill('SIGKILL'); } catch {}
        }
      }
    })().catch(() => {}).finally(() => { this.cleanupPromise = null; });
    return this.cleanupPromise;
  }
}

/** 一个设备对应一个电脑画面会话；帧仅保存在内存中。 */
class PcControlHub extends EventEmitter {
  constructor({ captureScreen = null, input = null } = {}) {
    super();
    this.captureScreen = captureScreen;
    this.input = input;
    this.sessions = new Map();
  }

  start(deviceId, options = {}) {
    deviceId = safeDeviceId(deviceId);
    if (!deviceId) return null;
    const existing = this.get(deviceId);
    if (existing && ['starting', 'streaming'].includes(existing.state)) {
      if (options.base) existing.base = String(options.base);
      if (options.fps != null) existing.fps = Math.max(2, Math.min(24, Math.round(Number(options.fps) || existing.fps)));
      if (options.maxWidth != null) existing.maxWidth = Math.max(640, Math.min(2560, Math.round(Number(options.maxWidth) || existing.maxWidth)));
      if (options.quality != null) existing.quality = Math.max(35, Math.min(92, Math.round(Number(options.quality) || existing.quality)));
      if (options.transport) existing.transport = options.transport;
      this.emitUpdate(existing);
      return existing;
    }
    if (existing) this.stop(deviceId, 'restart-after-error');
    for (const other of [...this.sessions.keys()]) {
      if (other !== deviceId) this.stop(other, 'another-device-started');
    }
    const fps = Math.max(2, Math.min(24, Math.round(Number(options.fps) || 15)));
    const maxWidth = Math.max(640, Math.min(2560, Math.round(Number(options.maxWidth) || 1280)));
    const quality = Math.max(35, Math.min(92, Math.round(Number(options.quality) || 72)));
    const session = {
      deviceId,
      base: String(options.base || ''),
      grant: crypto.randomBytes(24).toString('base64url'),
      frame: null,
      seq: 0,
      width: 0,
      height: 0,
      state: 'starting',
      error: '',
      startedAt: Date.now(),
      lastFrameAt: 0,
      lastViewerAt: Date.now(),
      frames: 0,
      bytes: 0,
      lastFrameBytes: 0,
      captureMs: 0,
      captureBackend: '',
      fallbackFrames: 0,
      actualFps: 0,
      fpsStartedAt: Date.now(),
      fpsFrames: 0,
      droppedFrames: 0,
      viewers: new Set(),
      grantExpiresAt: Date.now() + GRANT_TTL_MS,
      fps, maxWidth, quality,
      transport: ['auto', 'rtc', 'jpeg'].includes(options.transport) ? options.transport : 'auto',
      rtcConnected: false,
      rtcConnecting: false,
      timer: null,
      stopped: false,
      failures: 0,
    };
    this.sessions.set(deviceId, session);
    this.emitUpdate(session);
    this.schedule(session, 30);
    return session;
  }

  get(deviceId) {
    return this.sessions.get(safeDeviceId(deviceId)) || null;
  }

  public(session, base = '') {
    if (!session) return null;
    const root = session.base || base;
    return {
      deviceId: session.deviceId,
      state: session.state,
      error: session.error,
      width: session.width,
      height: session.height,
      frames: session.frames,
      bytes: session.bytes,
      lastFrameBytes: session.lastFrameBytes,
      captureMs: session.captureMs,
      captureBackend: session.captureBackend,
      fallbackFrames: session.fallbackFrames || 0,
      actualFps: session.actualFps,
      targetFps: session.fps,
      droppedFrames: session.droppedFrames || 0,
      fps: session.fps,
      startedAt: session.startedAt,
      lastFrameAt: session.lastFrameAt,
      streamUrl: root ? `${root}/v1/pc-control/${session.deviceId}/stream?grant=${encodeURIComponent(session.grant)}` : '',
      snapshotUrl: root ? `${root}/v1/pc-control/${session.deviceId}/snapshot?grant=${encodeURIComponent(session.grant)}` : '',
    };
  }

  publicAll(base = '') {
    return [...this.sessions.values()].map(s => this.public(s, base));
  }

  emitUpdate(session, extra = {}) {
    try { this.emit('update', { ...this.public(session), ...extra }); } catch {}
  }

  schedule(session, delay) {
    if (session.stopped) return;
    clearTimeout(session.timer);
    session.timer = setTimeout(() => this.capture(session), Math.max(0, delay));
    if (session.timer.unref) session.timer.unref();
  }

  async capture(session) {
    if (session.stopped || session.rtcConnected || session.rtcConnecting || session.transport === 'rtc') return;
    const began = Date.now();
    try {
      if (typeof this.captureScreen !== 'function') throw new Error('screen-capture-unavailable');
      const shot = await this.captureScreen({ maxWidth: session.maxWidth, quality: session.quality });
      if (session.stopped) return;
      const buffer = shot && shot.buffer;
      if (!Buffer.isBuffer(buffer) || buffer.length < 16) throw new Error('bad-screen-frame');
      session.frame = buffer;
      session.width = Math.max(0, Math.min(10000, Number(shot.width) || 0));
      session.height = Math.max(0, Math.min(10000, Number(shot.height) || 0));
      session.seq++;
      session.frames++;
      session.fpsFrames++;
      session.bytes += buffer.length;
      session.lastFrameBytes = buffer.length;
      session.captureMs = Date.now() - began;
      session.captureBackend = String(shot.backend || 'electron').slice(0, 20);
      if (session.captureBackend !== 'gdi') session.fallbackFrames++;
      const fpsElapsed = Date.now() - session.fpsStartedAt;
      if (fpsElapsed >= 1000) {
        session.actualFps = Math.round(session.fpsFrames * 10000 / fpsElapsed) / 10;
        session.fpsFrames = 0;
        session.fpsStartedAt = Date.now();
      }
      session.lastFrameAt = Date.now();
      session.grantExpiresAt = Date.now() + GRANT_TTL_MS;
      session.failures = 0;
      const first = session.state !== 'streaming';
      session.state = 'streaming';
      session.error = '';
      if (first || session.frames % 30 === 0) this.emitUpdate(session);
      this.broadcast(session);
    } catch (err) {
      if (session.stopped) return;
      session.failures++;
      session.error = text(err && err.message, 300) || '电脑画面采集失败';
      if (session.failures >= 3 && session.state !== 'error') {
        session.state = 'error';
        this.emitUpdate(session);
      }
    }
    if (session.stopped) return;
    if (session.viewers.size === 0 && session.frame && Date.now() - session.lastViewerAt > IDLE_STOP_MS) {
      this.stop(session.deviceId, 'idle-timeout');
      return;
    }
    if (session.viewers.size === 0 && !session.frame && Date.now() - session.startedAt > NO_VIEWER_STOP_MS) {
      this.stop(session.deviceId, 'capture-timeout');
      return;
    }
    const interval = 1000 / session.fps;
    // 采集本身串行；只等待本帧剩余预算，不再额外强加 60ms（否则 15fps 实际不足 10fps）。
    this.schedule(session, Math.max(10, interval - (Date.now() - began)));
  }

  broadcast(session) {
    if (!session.viewers.size || !session.frame) return;
    const header = Buffer.from(
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${session.frame.length}\r\n` +
      `X-WW-Seq: ${session.seq}\r\n\r\n`
    );
    for (const res of [...session.viewers]) {
      if (res.writableEnded || res.destroyed) { session.viewers.delete(res); continue; }
      if (res.writableLength > 4 * 1024 * 1024) {
        session.viewers.delete(res);
        try { res.destroy(); } catch {}
        continue;
      }
      try { res.write(header); res.write(session.frame); res.write('\r\n'); }
      catch {
        session.viewers.delete(res);
        try { res.destroy(); } catch {}
      }
    }
  }

  async perform(deviceId, action, args) {
    const session = this.get(deviceId);
    const command = normalizePcControl(action, args);
    if (!command) return { ok: false, error: 'bad-pc-control', message: '电脑操作参数无效' };
    // 释放按键是生命周期清理：即使画面已停或帧已过期，也必须能送达助手。
    if (command.action === 'releaseAll') {
      if (!this.input || typeof this.input.releaseAll === 'function') {
        if (this.input && typeof this.input.releaseAll === 'function') {
          const released = await this.input.releaseAll();
          return released && released.ok === true
            ? { ok: true, message: '已释放按键' }
            : { ok: false, error: 'pc-input-failed', message: released?.message || '按键释放失败' };
        }
      }
    }
    if (!session) return { ok: false, error: 'pc-session-inactive', message: '电脑画面控制尚未开启' };
    const rtcReady = session.rtcConnected && session.state === 'streaming';
    const jpegReady = session.frame && Date.now() - session.lastFrameAt <= STALE_FRAME_MS;
    if (session.state !== 'streaming' || (!rtcReady && !jpegReady)) {
      return { ok: false, error: 'pc-not-ready', message: '电脑画面尚未就绪，请稍候或重新开始' };
    }
    if (!this.input || typeof this.input.send !== 'function') {
      return { ok: false, error: 'pc-input-unavailable', message: '电脑输入控制不可用' };
    }
    const quiet = command.action === 'move' || command.action === 'relativeMove';
    const result = await this.input.send(command, quiet ? { quiet: true } : {});
    return result && result.ok === true
      ? {
        ok: true,
        message: result.message || '操作已执行',
        superseded: result.superseded === true,
        ...(command.action === 'getCursor' && (result.cursor || result.data)
          ? { cursor: result.cursor || result.data } : {}),
      }
      : { ok: false, error: 'pc-input-failed', message: (result && result.message) || '电脑未执行操作' };
  }

  releaseInput(deviceId = '') {
    if (!this.input) return Promise.resolve({ ok: false });
    if (deviceId && this.get(deviceId)) return Promise.resolve({ ok: true, skipped: true });
    if (typeof this.input.releaseAll === 'function') return this.input.releaseAll();
    if (typeof this.input.cancel === 'function') return this.input.cancel();
    return Promise.resolve({ ok: false });
  }

  setRtcState(deviceId, state, extra = {}) {
    const session = this.get(deviceId);
    if (!session) return false;
    if (state === 'connecting') {
      session.rtcConnecting = true;
      clearTimeout(session.timer);
      session.timer = null;
    } else if (state === 'connected') {
      session.rtcConnecting = false;
      session.rtcConnected = true;
      clearTimeout(session.timer);
      session.timer = null;
      session.state = 'streaming';
      session.error = '';
    } else if (state === 'failed' || state === 'closed') {
      session.rtcConnected = false;
      session.rtcConnecting = false;
      if (!session.stopped && !session.timer) this.schedule(session, 30);
    }
    this.emitUpdate(session, { rtcState: state, ...extra });
    return true;
  }

  stop(deviceId, reason = 'stopped') {
    const session = this.get(deviceId);
    if (!session) return false;
    session.stopped = true;
    clearTimeout(session.timer);
    session.timer = null;
    this.destroyViewers(session, reason);
    this.sessions.delete(session.deviceId);
    this.emitUpdate(session, { removed: true, reason });
    if (!this.sessions.size && this.input && typeof this.input.cancel === 'function') {
      try { this.input.cancel(); } catch {}
    }
    return true;
  }

  closeAll(reason = 'stopped') {
    for (const id of [...this.sessions.keys()]) this.stop(id, reason);
    if (this.input && typeof this.input.stop === 'function') {
      try { this.input.stop(); } catch {}
    }
  }

  destroyViewers(session, reason) {
    for (const res of session.viewers) {
      try {
        if (!res.writableEnded) res.end(`\r\n--frame\r\nContent-Type: text/plain\r\n\r\n${reason}\r\n`);
      } catch {}
      try { res.destroy(); } catch {}
    }
    session.viewers.clear();
  }

  authorize(url, deviceId) {
    const session = this.get(deviceId);
    if (!session || session.grantExpiresAt < Date.now()) return null;
    if (!timingEqual(url.searchParams.get('grant'), session.grant)) return null;
    return session;
  }

  async handle(req, res, url, deviceId, action) {
    if (!['stream', 'snapshot'].includes(action)) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return this.json(res, 405, { ok: false, error: 'method-not-allowed' });
    }
    const session = this.authorize(url, deviceId);
    if (!session) {
      return this.json(res, 403, { ok: false, error: 'invalid-or-expired-grant' });
    }
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    if (action === 'snapshot') {
      if (!session.frame) return this.json(res, 404, { ok: false, error: 'no-frame-yet' });
      // 快照模式没有 MJPEG 长连接；每次成功鉴权的取帧都代表仍有观看者，不能按无 viewer 回收。
      session.lastViewerAt = Date.now();
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': session.frame.length,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(session.frame);
      return true;
    }
    this.stream(req, res, session);
    return true;
  }

  stream(req, res, session) {
    session.lastViewerAt = Date.now();
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store, no-cache',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    session.viewers.add(res);
    if (session.frame) {
      try {
        res.write(Buffer.from(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${session.frame.length}\r\n\r\n`));
        res.write(session.frame);
        res.write('\r\n');
      } catch {}
    } else {
      try { res.write(': waiting for desktop frame\r\n\r\n'); } catch {}
    }
    const remove = () => {
      session.viewers.delete(res);
      clearInterval(keepAlive);
    };
    const keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) return remove();
      try { res.write(': keepalive\r\n\r\n'); } catch { remove(); }
    }, 15000);
    if (keepAlive.unref) keepAlive.unref();
    req.on('close', remove);
    res.on('close', remove);
  }

  json(res, code, value) {
    const data = Buffer.from(JSON.stringify(value));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
    res.end(data);
  }
}

module.exports = {
  PcControlHub,
  WindowsPcInput,
  WindowsScreenCapture,
  normalizePcControl,
  pcKeyToVk: keyTokenVk,
  normalizePcVk: normalizeVk,
  PC_INPUT_LIMITS: Object.freeze({
    textLength: MAX_TEXT_LENGTH,
    relativeMove: MAX_RELATIVE_MOVE,
    wheelSteps: MAX_WHEEL_STEPS,
    pendingCommands: MAX_PENDING_COMMANDS,
  }),
};
