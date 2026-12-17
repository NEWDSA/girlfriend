/** 电脑查看安卓手机时的鼠标/键盘语义；纯函数便于测试，不执行输入。 */

export function androidWheelToSwipe(dy, height = 0) {
  const notches = Math.max(-10, Math.min(10, Number(dy) || 0));
  if (!notches) return null;
  // 滚轮向上（dy>0）查看上方内容，手指从上向下滑；方向相反则向上滑。
  const distance = Math.max(0.08, Math.min(0.72, Math.abs(notches) * 0.075));
  const center = 0.5;
  if (notches > 0) {
    return { x1: 0.5, y1: center - distance / 2, x2: 0.5, y2: center + distance / 2, duration: 260 };
  }
  return { x1: 0.5, y1: center + distance / 2, x2: 0.5, y2: center - distance / 2, duration: 260 };
}

const SUPPORTED_KEYS = new Map([
  ['Escape', { key: 'back' }],
  ['Backspace', { action: 'backspace' }],
  ['Enter', { action: 'enter' }],
  ['NumpadEnter', { action: 'enter' }],
  ['ArrowUp', { action: 'nav', key: 'up' }],
  ['ArrowDown', { action: 'nav', key: 'down' }],
  ['ArrowLeft', { action: 'nav', key: 'left' }],
  ['ArrowRight', { action: 'nav', key: 'right' }],
  ['Home', { key: 'home' }],
  ['ContextMenu', { key: 'recents' }],
]);

export function androidKeyEvent(event = {}) {
  if (event.ctrlKey || event.metaKey || event.altKey) {
    return { supported: false, reason: '安卓暂不支持该组合键，请使用文本输入或导航按钮' };
  }
  const code = event.code || '';
  if (SUPPORTED_KEYS.has(code)) return { supported: true, ...SUPPORTED_KEYS.get(code) };
  if (/^Key[A-Z]$/.test(code) || /^Digit\d$/.test(code) || code === 'Space' || code === 'Tab') {
    return { supported: false, reason: '请先点选手机输入框，再用“发送文字”输入；安卓不能注入任意物理按键' };
  }
  return { supported: false, reason: '当前安卓系统不支持这个按键' };
}

export function shouldUseRightAsBack(event) {
  return event.button === 2 && !event.ctrlKey && !event.metaKey;
}
