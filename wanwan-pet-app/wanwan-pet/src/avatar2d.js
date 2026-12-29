// Q 版大肥鱼形象：VP9-alpha WebM 透明底动画
// 素材来源：PC2005-cloud/dsh-pet（dsh-pet/assets/webm/），https://github.com/PC2005-cloud/dsh-pet
// 许可：CC BY-NC-SA 4.0（禁商用）；非 DeepSeek 官方形象。署名见 wanwan-pet/CREDITS.md。
// 清单与 assetsq/actions.json 保持一致；此处内联为字面量，避免异步加载依赖。

export const Q_ACTIONS = {
  idle: 'idle.webm',
  sleep: 'sleep.webm',
  wake: 'wake.webm',
  happy: 'happy.webm',
  wave: 'wave.webm',
  shy: 'shy.webm',
  angry: 'angry.webm',
  laugh: 'laugh.webm',
  drag: 'drag.webm',
  dizzy: 'dizzy.webm',
  rice: 'rice.webm',
  token: 'token.webm',
  wantfood: 'wantfood.webm',
  coding: 'coding.webm',
  thinking: 'thinking.webm',
  busy: 'busy.webm',
  celebrate: 'celebrate.webm',
  deepthink: 'deepthink.webm',
  mutter: 'mutter.webm',
  knock: 'knock.webm',
  tail: 'tail.webm',
  bubble: 'bubble.webm',
  greet: 'greet.webm',
  run: 'run.webm',
};

const DEFAULT_ACTION = 'idle';
const ASSET_DIR = 'assetsq/';

export function createAvatar2D(mount) {
  const wrap = document.createElement('div');
  wrap.className = 'a2d';
  wrap.innerHTML = '<div class="a2d-breathe"><div class="a2d-sway"></div></div>';

  const sway = wrap.querySelector('.a2d-sway');
  const video = document.createElement('video');
  video.className = 'a2d-video';
  video.style.width = '100%';
  video.style.height = '100%';
  video.muted = true;
  video.autoplay = true;
  video.loop = true;
  video.playsInline = true;
  video.setAttribute('muted', '');
  video.setAttribute('autoplay', '');
  video.setAttribute('loop', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('webkit-playsinline', '');
  video.setAttribute('preload', 'auto');
  video.setAttribute('aria-label', '大肥鱼的 Q 版形象');
  video.setAttribute('draggable', 'false');
  sway.appendChild(video);
  mount.appendChild(wrap);

  let action = DEFAULT_ACTION;   // 当前（目标）动作名
  let swapToken = 0;             // 递增 token：拦截旧 src 的异步事件与 play() 竞态
  let visible = true;
  let disposed = false;
  let playTimer = 0;

  function canPlay() {
    return !disposed && visible && !document.hidden;
  }

  function tryPlay(token) {
    clearTimeout(playTimer);
    if (!canPlay() || token !== swapToken) return;
    try {
      const p = video.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          // 自动播放被拦截（多见于首次交互前）：稍后重试一次，且只对最新 token 生效
          if (token !== swapToken || !canPlay()) return;
          playTimer = setTimeout(() => {
            if (token !== swapToken || !canPlay()) return;
            try { video.play()?.catch?.(() => {}); } catch {}
          }, 260);
        });
      }
    } catch {}
  }

  function applyAction(name, token) {
    video.src = ASSET_DIR + Q_ACTIONS[name];
    try { video.load(); } catch {}
    tryPlay(token);
  }

  function setExpression(name) {
    if (disposed) return;
    const next = Object.prototype.hasOwnProperty.call(Q_ACTIONS, name) ? name : DEFAULT_ACTION;
    if (next === action) {
      // 同一动作重复触发：从头重播，避免重载 src 造成闪屏
      const token = ++swapToken;
      try { video.currentTime = 0; } catch {}
      tryPlay(token);
      return;
    }
    action = next;
    applyAction(action, ++swapToken);
  }

  video.addEventListener('loadedmetadata', () => {
    if (disposed || !video.videoWidth || !video.videoHeight) return;
    // 容器按当前视频比例自适应；main.js 读取该变量做舞台测量
    mount.style.setProperty('--a2d-ratio', String(video.videoHeight / video.videoWidth));
    mount.dispatchEvent(new CustomEvent('a2d-layout', { bubbles: true }));
  }, { passive: true });

  video.addEventListener('canplay', () => { tryPlay(swapToken); }, { passive: true });

  video.addEventListener('error', () => {
    // 素材缺失 / 解码失败：回退 idle；idle 本身出错时不再递归
    if (disposed || action === DEFAULT_ACTION) return;
    action = DEFAULT_ACTION;
    applyAction(action, ++swapToken);
  }, { passive: true });

  const onVis = () => {
    if (disposed) return;
    if (document.hidden) {
      clearTimeout(playTimer);
      try { video.pause(); } catch {}
    } else if (visible) {
      tryPlay(swapToken);
    }
  };
  document.addEventListener('visibilitychange', onVis);

  applyAction(action, ++swapToken);

  return {
    setExpression,
    setOutfit() {},
    getOutfit() { return 'default'; },
    getAction() { return action; },
    setVisible(on) {
      if (disposed) return;
      visible = !!on;
      wrap.style.display = visible ? '' : 'none';
      if (visible) tryPlay(swapToken);
      else {
        clearTimeout(playTimer);
        try { video.pause(); } catch {}
      }
    },
    snapshot() {
      // 用离屏 canvas 从 video 抽帧；视频未就绪或画布被污染时返回 null
      if (disposed || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
      } catch { return null; }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clearTimeout(playTimer);
      document.removeEventListener('visibilitychange', onVis);
      try { video.pause(); } catch {}
      video.removeAttribute('src');
      try { video.load(); } catch {}
      wrap.remove();
    },
  };
}
