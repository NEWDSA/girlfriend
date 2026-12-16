/** 平板物理键盘 → Windows 远程按键状态机。不依赖 DOM，便于测试。 */

const MODIFIER_CODES = new Set([
  'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
  'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'OSLeft', 'OSRight',
]);

const KNOWN_CODES = new Set([
  'Escape', 'Tab', 'CapsLock', 'Space', 'Enter', 'NumpadEnter', 'Backspace',
  'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown',
  'PrintScreen', 'ScrollLock', 'Pause', 'ContextMenu', 'NumLock',
  'Minus', 'Equal', 'BracketLeft', 'BracketRight', 'Backslash', 'Semicolon',
  'Quote', 'Comma', 'Period', 'Slash', 'Backquote', 'IntlBackslash',
  'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract', 'NumpadDecimal', 'NumpadDivide',
]);
for (let i = 1; i <= 12; i++) KNOWN_CODES.add(`F${i}`);
for (let i = 0; i <= 9; i++) {
  KNOWN_CODES.add(`Digit${i}`);
  KNOWN_CODES.add(`Numpad${i}`);
}
for (let i = 0; i < 26; i++) KNOWN_CODES.add(`Key${String.fromCharCode(65 + i)}`);

const MODIFIER_NAMES = {
  ControlLeft: 'ctrl', ControlRight: 'ctrl',
  ShiftLeft: 'shift', ShiftRight: 'shift',
  AltLeft: 'alt', AltRight: 'alt',
  MetaLeft: 'win', MetaRight: 'win', OSLeft: 'win', OSRight: 'win',
};

export function isModifierCode(code) { return MODIFIER_CODES.has(code); }
export function isKnownPcCode(code) { return KNOWN_CODES.has(code) || MODIFIER_CODES.has(code); }

export class PcKeyboardState {
  constructor(send) {
    this.send = send;
    this.physical = new Map(); // code -> 是否已发送 keyDown
    this.locked = new Map(); // ctrl/alt/shift/win -> 锁定次数/来源
    this.composing = false;
    this.enabled = true;
  }

  setComposing(value) { this.composing = !!value; }

  isLocked(name) {
    if (this.locked.has(name)) return true;
    // 物理按住的 Ctrl/Shift/Alt/Win 也在对应按钮上显示激活。
    for (const code of this.physical.keys()) {
      if (MODIFIER_NAMES[code] === name) return true;
    }
    return false;
  }

  toggleModifier(code) {
    const name = MODIFIER_NAMES[code] || code;
    if (this.locked.has(name)) this.locked.delete(name);
    else this.locked.set(name, { code });
    return this.isLocked(name);
  }

  clearLocked() { this.locked.clear(); }

  modifiersFor(code) {
    const mods = [];
    for (const [name, info] of this.locked) {
      if (info?.code && info.code !== code) mods.push(info.code);
      else if (!info?.code) mods.push(name);
    }
    return [...new Set(mods)];
  }

  keyDown(event = {}) {
    if (!this.enabled || this.composing || event.isComposing || event.keyCode === 229) return false;
    const code = event.code || '';
    if (!isKnownPcCode(code)) return false;
    if (this.physical.has(code)) return true;
    const repeat = event.repeat === true;
    this.physical.set(code, { repeat });
    if (isModifierCode(code)) {
      this.send('keyDown', { code });
    } else {
      const mods = this.modifiersFor(code);
      if (mods.length) {
        // 虚拟修饰键使用一次完整组合，不留下按住的物理键，也不继续锁定到下一键。
        this.send('key', { code, modifiers: mods });
        this.physical.set(code, { combo: true });
        this.locked.clear();
      } else {
        this.send('keyDown', { code, ...(repeat ? { repeat: true } : {}) });
      }
    }
    return true;
  }

  keyUp(event = {}) {
    const code = event.code || '';
    if (!this.physical.has(code)) return false;
    const held = this.physical.get(code);
    this.physical.delete(code);
    if (isModifierCode(code) || !held?.combo) this.send('keyUp', { code });
    return true;
  }

  /** 虚拟按钮触发的一次性组合键，例如 Ctrl+C。 */
  combo(key, modifiers = []) {
    const mods = [];
    const locked = [...this.locked.entries()];
    for (const [name, info] of locked) {
      if (info?.code) mods.push(info.code);
      else mods.push(name);
    }
    for (const mod of modifiers) {
      const name = MODIFIER_NAMES[mod] || mod;
      if (['ctrl', 'alt', 'shift', 'win'].includes(name) && !mods.includes(name) &&
          !mods.some(existing => (MODIFIER_NAMES[existing] || existing) === name)) mods.push(name);
    }
    this.send('key', { key, modifiers: mods });
    // 虚拟修饰键默认用于下一次组合，避免一次 Ctrl+C 后所有后续点击都带 Ctrl。
    this.locked.clear();
    return mods;
  }

  releaseAll() {
    const codes = [...this.physical.keys()].reverse();
    for (const code of codes) {
      try { this.send('keyUp', { code }); } catch {}
    }
    this.physical.clear();
    this.locked.clear();
    this.composing = false;
    this.send('releaseAll', {});
  }

  blur() {
    // 失焦后不能继续收到 keyup，因此释放全部实际按住的键并清空锁定修饰键。
    this.releaseAll();
  }
}

export function wheelDelta(event = {}) {
  const mode = Number(event.deltaMode) || 0;
  const scale = mode === 1 ? 1 : mode === 2 ? 3 : 0.025;
  return {
    dx: Math.max(-20, Math.min(20, (Number(event.deltaX) || 0) * scale)),
    dy: Math.max(-20, Math.min(20, (Number(event.deltaY) || 0) * scale)),
  };
}

export const POINTER_SENSITIVITY_MIN = 0.6;
export const POINTER_SENSITIVITY_MAX = 2;
export const POINTER_DOUBLE_TAP_MS = 360;
export const POINTER_LONG_PRESS_MS = 620;
const POINTER_DRAG_SLOP_PX = 8;
const POINTER_REPEAT_SLOP_PX = 36;

export function normalizePointerSensitivity(value, fallback = 1.25) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(POINTER_SENSITIVITY_MIN, Math.min(POINTER_SENSITIVITY_MAX, Math.round(n * 10) / 10));
}

/**
 * 触控板采用绝对虚拟坐标：相对滑动只移动本地虚拟指针，再发送归一化 move。
 * travel 是横向跨越整个远端画面所需的基准手指距离；纵向按远端宽高比换算，
 * 保证同样的手指位移在 X/Y 上对应相近的远端像素，而不是把纵向速度拉得过快。
 */
export function movePointerPoint(point, dx, dy, options = {}) {
  const clamp01 = value => Math.max(0, Math.min(1, value));
  const oldX = Number(point?.x);
  const oldY = Number(point?.y);
  const x = Number.isFinite(oldX) ? clamp01(oldX) : 0.5;
  const y = Number.isFinite(oldY) ? clamp01(oldY) : 0.5;
  const travel = Math.max(240, Math.min(640, Number(options.travel) || 360));
  const aspect = Math.max(0.2, Math.min(5, Number(options.aspect) || 16 / 9));
  const sensitivity = normalizePointerSensitivity(options.sensitivity, 1.25);
  const rawDx = Number(dx) || 0;
  const rawDy = Number(dy) || 0;
  return {
    x: clamp01(x + rawDx * sensitivity / travel),
    y: clamp01(y + rawDy * sensitivity * aspect / travel),
  };
}

/**
 * 手机/平板触控板手势状态机。只输出语义事件，不依赖 DOM。
 * tap 始终是一次单击：连续两次 tap 交给 Windows 组成双击，避免第二下再发 count=2
 * 与第一下叠加成三连击。第二次轻点后不抬起并滑动，则进入左键拖拽。
 */
export class TouchpadGesture {
  constructor(emit = () => {}, options = {}) {
    this.emit = emit;
    this.now = options.now || (() => Date.now());
    this.setTimer = options.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer || (id => clearTimeout(id));
    this.lastTapAt = -Infinity;
    this.lastTapX = null;
    this.lastTapY = null;
    this.gesture = null;
  }

  get active() { return !!this.gesture; }

  clearLongPress(g) {
    if (g?.timer != null) this.clearTimer(g.timer);
    if (g) g.timer = null;
  }

  down(pointerId, clientX, clientY) {
    if (this.gesture) return false;
    const now = this.now();
    const x = Number(clientX) || 0;
    const y = Number(clientY) || 0;
    const repeatedNearby = this.lastTapX != null && this.lastTapY != null &&
      Math.hypot(x - this.lastTapX, y - this.lastTapY) <= POINTER_REPEAT_SLOP_PX;
    const g = {
      pointerId,
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      at: now,
      armed: now - this.lastTapAt <= POINTER_DOUBLE_TAP_MS && repeatedNearby,
      moved: false,
      dragging: false,
      longFired: false,
      timer: null,
    };
    this.gesture = g;
    g.timer = this.setTimer(() => {
      if (this.gesture !== g || g.moved || g.dragging || g.longFired) return;
      g.longFired = true;
      this.emit('rightTap', { pointerId });
    }, POINTER_LONG_PRESS_MS);
    return true;
  }

  move(pointerId, clientX, clientY) {
    const g = this.gesture;
    if (!g || g.pointerId !== pointerId) return false;
    const x = Number(clientX);
    const y = Number(clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const dx = x - g.lastX;
    const dy = y - g.lastY;
    g.lastX = x;
    g.lastY = y;
    if (!g.moved && !g.longFired && Math.hypot(x - g.startX, y - g.startY) >= POINTER_DRAG_SLOP_PX) {
      g.moved = true;
      this.clearLongPress(g);
      if (g.armed) {
        g.dragging = true;
        this.emit('dragStart', { pointerId });
      } else {
        this.lastTapAt = -Infinity;
        this.lastTapX = null;
        this.lastTapY = null;
      }
    }
    if (dx || dy) this.emit('move', { pointerId, dx, dy, dragging: g.dragging });
    return true;
  }

  up(pointerId, cancelled = false) {
    const g = this.gesture;
    if (!g || g.pointerId !== pointerId) return false;
    this.clearLongPress(g);
    this.gesture = null;
    if (cancelled || g.longFired) {
      if (g.dragging) this.emit('dragEnd', { pointerId, cancelled: true });
      this.lastTapAt = -Infinity;
      this.lastTapX = null;
      this.lastTapY = null;
      return true;
    }
    if (g.dragging) {
      this.lastTapAt = -Infinity;
      this.lastTapX = null;
      this.lastTapY = null;
      this.emit('dragEnd', { pointerId, cancelled: false });
      return true;
    }
    if (g.moved) return true;
    if (this.now() - g.at >= POINTER_LONG_PRESS_MS) {
      this.lastTapAt = -Infinity;
      this.lastTapX = null;
      this.lastTapY = null;
      this.emit('rightTap', { pointerId });
      return true;
    }
    const double = g.armed;
    this.lastTapAt = this.now();
    this.lastTapX = g.startX;
    this.lastTapY = g.startY;
    this.emit('tap', { pointerId, double });
    return true;
  }

  cancel(pointerId = null) {
    if (!this.gesture || (pointerId != null && this.gesture.pointerId !== pointerId)) return false;
    return this.up(this.gesture.pointerId, true);
  }

  reset() {
    if (this.gesture) this.cancel();
    this.lastTapAt = -Infinity;
    this.lastTapX = null;
    this.lastTapY = null;
  }
}
