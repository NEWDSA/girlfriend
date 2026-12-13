// 2D 立绘形象：与 wanwan-phone.html 一致的肖像系统
// 呼吸 + 摇曳 CSS 动画、眨眼叠层、换装扫光，图片为原版 webp 立绘
export const OUTFITS2D = [
  { id: 'casual', name: '奶白针织', tag: '日常' },
  { id: 'date',   name: '黑色缎面裙', tag: '约会' },
  { id: 'sport',  name: '浅灰卫衣', tag: '运动' },
  { id: 'home',   name: '茱萸粉睡衣', tag: '居家' },
  { id: 'winter', name: '燕麦色大衣', tag: '冬日' },
  { id: 'summer', name: '白棉布裙', tag: '夏日' },
  { id: 'robe',   name: '白浴袍', tag: '私房' },
  { id: 'slip',   name: '香槟真丝', tag: '私房' },
];

export const CUSTOM2D = [];

const BUILTIN = new Set(OUTFITS2D.map(o => o.id));
// 内置立绘有离线抠好的透明版（assets2d/cut），自定义导入的没有，走原来的四边渐隐
const srcOf = id => { const c = CUSTOM2D.find(x => x.id === id); if (c) return c.src; return BUILTIN.has(id) ? `assets2d/cut/${id}.webp` : `assets2d/${id}.webp`; };
// 眨眼图本身只是眼睛那一小块透明补丁，直接叠在抠好的立绘上
const blinkOf = id => { const c = CUSTOM2D.find(x => x.id === id); return c ? c.src : `assets2d/${id}-blink.webp`; };
const isCut = id => BUILTIN.has(id) && !CUSTOM2D.some(x => x.id === id);
export function registerCustom2D(item) {
  const i = CUSTOM2D.findIndex(c => c.id === item.id);
  if (i >= 0) CUSTOM2D[i] = item; else CUSTOM2D.push(item);
}
const rand = (a, b) => a + Math.random() * (b - a);

export function createAvatar2D(mount) {
  const wrap = document.createElement('div');
  wrap.className = 'a2d';
  wrap.innerHTML =
    '<div class="a2d-breathe"><div class="a2d-sway">' +
    '<img class="a2d-portrait" alt="晚晚的 2D 形象" draggable="false">' +
    '<img class="a2d-portrait a2d-blink" alt="" aria-hidden="true" draggable="false">' +
    '</div></div>';
  mount.appendChild(wrap);

  const img = wrap.querySelector('.a2d-portrait');
  const blinkImg = wrap.querySelector('.a2d-blink');

  // 容器高度跟随当前立绘比例，避免窄高容器用 cover 裁掉肩膀和手臂；
  // 自定义立绘比例可能不同，所以必须在图片加载后更新，而不是写死 900/1286。
  img.addEventListener('load', () => {
    if (disposed || !img.naturalWidth || !img.naturalHeight) return;
    mount.style.setProperty('--a2d-ratio', String(img.naturalHeight / img.naturalWidth));
    mount.dispatchEvent(new CustomEvent('a2d-layout', { bubbles: true }));
  }, { passive: true });

  let outfit = 'casual';
  let swapToken = 0;
  let blinkTimer = 0, blinkHideTimer = 0, blushTimer = 0;
  let visible = true;
  let disposed = false;

  function applyOutfit(id, animate) {
    if (!OUTFITS2D.some(o => o.id === id) && !CUSTOM2D.some(o => o.id === id)) id = 'casual';
    outfit = id;
    wrap.classList.toggle('cut', isCut(id));
    const token = ++swapToken;
    blinkImg.classList.remove('blinking');
    const doSwap = () => {
      img.src = srcOf(id);
      blinkImg.src = blinkOf(id);
    };
    if (animate) {
      wrap.classList.add('swapping', 'changing');
      setTimeout(() => {
        if (token !== swapToken || disposed) return;
        doSwap();
        wrap.classList.remove('swapping');
      }, 190);
      setTimeout(() => {
        if (token !== swapToken || disposed) return;
        wrap.classList.remove('changing');
      }, 640);
    } else {
      doSwap();
      wrap.classList.remove('swapping', 'changing');
    }
  }

  function blinkOnce() {
    if (disposed || !visible || document.hidden) return;
    if (wrap.classList.contains('swapping')) return;
    if (!blinkImg.getAttribute('src')) return;
    blinkImg.classList.add('blinking');
    clearTimeout(blinkHideTimer);
    blinkHideTimer = setTimeout(() => blinkImg.classList.remove('blinking'), 120);
  }

  function scheduleBlink() {
    clearTimeout(blinkTimer);
    blinkTimer = setTimeout(() => {
      blinkOnce();
      if (Math.random() < 0.16) setTimeout(blinkOnce, 250);
      scheduleBlink();
    }, rand(2800, 6200));
  }

  const onVis = () => {
    if (document.hidden) {
      clearTimeout(blinkTimer);
      blinkImg.classList.remove('blinking');
    } else if (visible && !disposed) {
      scheduleBlink();
    }
  };
  document.addEventListener('visibilitychange', onVis);

  applyOutfit(outfit, false);
  scheduleBlink();
  setTimeout(blinkOnce, 1400);

  return {
    setOutfit(id, animate = true) { applyOutfit(id, animate); },
    getOutfit() { return outfit; },
    setExpression(name) {
      if (disposed || !visible) return;
      if (name === 'shy' || name === 'happy') {
        wrap.classList.add('blushing');
        clearTimeout(blushTimer);
        blushTimer = setTimeout(() => wrap.classList.remove('blushing'), 1500);
      }
    },
    setVisible(on) {
      visible = on;
      wrap.style.display = on ? '' : 'none';
      if (on) scheduleBlink();
      else {
        clearTimeout(blinkTimer);
        blinkImg.classList.remove('blinking');
      }
    },
    dispose() {
      disposed = true;
      clearTimeout(blinkTimer); clearTimeout(blinkHideTimer); clearTimeout(blushTimer);
      document.removeEventListener('visibilitychange', onVis);
      wrap.remove();
    },
  };
}