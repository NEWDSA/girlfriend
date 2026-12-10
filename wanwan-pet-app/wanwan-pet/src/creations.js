// creations.js —— 晚晚的"创作柜"：她自己写的小游戏/故事/小诗的持久化容器
// 完全自包含，不 import main.js 的任何东西，保持解耦。
// main.js 在 import 后会注册全局 postMessage 监听来接住游戏结果回传。

const LS_KEY = 'wwp-creations';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

// 按文件名/内容粗略猜类型，归档时用
export function guessType(filename, content) {
  const lower = String(filename || '').toLowerCase();
  if (lower.endsWith('.html') || lower.endsWith('.htm')) return 'html-game';
  if (lower.endsWith('.md') || lower.endsWith('.txt')) return 'story';
  return 'other';
}

// ========= 存储层 =========

export function addCreation(type, title, content, meta = {}) {
  const safeTitle = String(title || '未命名').slice(0, 40);
  const trimmed = String(content || '');
  if (!trimmed) return null;
  const entry = {
    id: uid(),
    type: type || guessType(title, trimmed),
    title: safeTitle,
    content: trimmed,
    meta,
    createdAt: Date.now(),
    playCount: 0,
  };
  const list = store.get(LS_KEY, []);
  list.unshift(entry);
  // 上限 20 条，超了丢最旧的
  while (list.length > 20) list.pop();
  store.set(LS_KEY, list);
  return entry;
}

export function listCreations() {
  return store.get(LS_KEY, []);
}

export function deleteCreation(id) {
  const list = store.get(LS_KEY, []).filter(c => c.id !== id);
  store.set(LS_KEY, list);
  return list.length;
}

export function bumpPlay(id) {
  const list = store.get(LS_KEY, []);
  const e = list.find(c => c.id === id);
  if (e) { e.playCount = (e.playCount || 0) + 1; store.set(LS_KEY, list); }
}

// ========= UI 层 =========

const TYPE_ICON = {
  'html-game': '🎮',
  'story': '📖',
  'other': '📄',
};

function timeAgo(ts) {
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60000);
  if (m < 1) return '刚刚';
  if (m < 60) return m + ' 分钟前';
  const h = Math.floor(m / 60);
  if (h < 24) return h + ' 小时前';
  const d = Math.floor(h / 24);
  if (d < 30) return d + ' 天前';
  return new Date(ts).toLocaleDateString('zh-CN');
}

// 打开柜子列表（复用 main.js 的 sheet 组件：openSheet 是全局挂在 window 上的）
export function openCreationsSheet() {
  const sheetTitle = '晚晚的柜子';
  const sheetBodyId = '__creations_body';

  // 用 DOM 创建，避免 innerHTML 拼出来的模板字符串太丑
  const wrap = document.createElement('div');
  wrap.id = sheetBodyId;

  const tip = document.createElement('p');
  tip.style.cssText = 'margin: 0 2px 14px; font-size: 12px; color: #8a6f5c;';
  tip.textContent = '她自己攒的小东西。点卡片上的 ▶ 就能打开玩。';
  wrap.appendChild(tip);

  const list = listCreations();
  if (!list.length) {
    const empty = document.createElement('p');
    empty.style.cssText = 'color: #a88573; text-align: center; padding: 40px 0;';
    empty.textContent = '柜子还空着。让她写点东西送给你吧~';
    wrap.appendChild(empty);
  } else {
    const cards = document.createElement('div');
    cards.className = 'creations-list';
    list.forEach(c => {
      const card = document.createElement('div');
      card.className = 'creation-card';

      const icon = document.createElement('span');
      icon.className = 'c-type';
      icon.textContent = TYPE_ICON[c.type] || '📄';
      card.appendChild(icon);

      const info = document.createElement('div');
      info.style.cssText = 'flex: 1; min-width: 0;';
      const title = document.createElement('div');
      title.className = 'c-title';
      title.textContent = c.title || c.meta?.filename || '未命名';
      const meta = document.createElement('div');
      meta.className = 'c-meta';
      meta.textContent = timeAgo(c.createdAt) + (c.playCount ? ` · 玩过 ${c.playCount} 次` : '');
      info.appendChild(title);
      info.appendChild(meta);
      card.appendChild(info);

      // 打开按钮（只有 html-game 类型能直接玩，其他类型预览内容）
      if (c.type === 'html-game') {
        const play = document.createElement('button');
        play.className = 'ghost';
        play.textContent = '▶ 玩';
        play.style.cssText = 'padding: 6px 12px; font-size: 13px;';
        play.onclick = ev => { ev.stopPropagation(); openHtmlGame(c); };
        card.appendChild(play);
      }

      const del = document.createElement('button');
      del.className = 'ghost';
      del.textContent = '删';
      del.style.cssText = 'padding: 6px 10px; font-size: 12px; color: #c86;';
      del.onclick = ev => {
        ev.stopPropagation();
        if (confirm(`把「${c.title}」从柜子里移走？`)) {
          deleteCreation(c.id);
          // 重新渲染列表：找到 sheet 元素直接改 innerHTML 为新的 wrap
          const sheetBody = document.getElementById('sheetBody');
          if (sheetBody) {
            openCreationsSheet(); // 递归刷新
          }
        }
      };
      card.appendChild(del);

      cards.appendChild(card);
    });
    wrap.appendChild(cards);
  }

  // 复用 main.js 的 openSheet（从 window.__wwDebug 取，避免依赖 main.js 内部函数）
  const debug = window.__wwDebug;
  if (debug && typeof debug.openSheet === 'function') {
    // openSheet 签名：openSheet(title, htmlString, cls)
    const sheetBody = document.getElementById('sheetBody');
    if (sheetBody) {
      // 已经在 sheet 里了，直接替换内容
      sheetBody.innerHTML = '';
      sheetBody.appendChild(wrap);
      document.getElementById('sheetTitle').textContent = sheetTitle;
      document.getElementById('sheet').className = 'sheet more-sheet';
      document.getElementById('sheet').hidden = false;
      document.getElementById('sheetBackdrop').hidden = false;
      requestAnimationFrame(() => {
        document.getElementById('sheet').classList.add('on');
        document.getElementById('sheetBackdrop').classList.add('on');
      });
    } else {
      // 第一次打开，用 openSheet
      debug.openSheet(sheetTitle, wrap.outerHTML, 'more-sheet');
    }
  } else {
    // 兜底：简单 alert
    alert('（柜子暂时打不开，请稍后再试）');
  }
}

// ========= HTML 游戏 iframe 预览 =========
// postMessage 协议：
// - 游戏 → parent: { type: 'game-result', score: number, name: string, msg?: string }
// - 游戏 → parent: { type: 'game-log', text: string }   （可选，调试用）
// 关闭游戏：先把焦点从游戏 iframe 交还给主页面再移除节点，同时收掉安卓返回键 / Esc 的监听和压栈的历史
let gameHistoryPushed = false;
export function closeHtmlGame() {
  const mask = document.querySelector('.game-preview-mask');
  if (!mask) return;
  try { mask.querySelector('iframe').contentWindow.blur(); } catch {}
  window.focus();
  mask.remove();
  window.removeEventListener('keydown', onGameEsc);
  if (gameHistoryPushed) {
    // 先摘监听再后退，popstate 触发时不会再次进入这里
    gameHistoryPushed = false;
    window.removeEventListener('popstate', closeHtmlGame);
    history.back();
  }
}
function onGameEsc(e) { if (e.key === 'Escape') closeHtmlGame(); }

export function openHtmlGame(entry) {
  // 已经有游戏在跑就不再叠一层
  if (document.querySelector('.game-preview-mask')) return;
  const mask = document.createElement('div');
  mask.className = 'game-preview-mask';

  // 顶栏放在状态栏下方（留出 safe-area），退出按钮做大一点，保证好点
  const bar = document.createElement('div');
  bar.className = 'game-preview-bar';
  const title = document.createElement('div');
  title.className = 'gp-title';
  title.textContent = entry.title || '小游戏';
  bar.appendChild(title);
  const close = document.createElement('button');
  close.className = 'gp-exit';
  close.textContent = '退出游戏';
  close.onclick = closeHtmlGame;
  bar.appendChild(close);
  mask.appendChild(bar);

  const iframe = document.createElement('iframe');
  iframe.sandbox = 'allow-scripts allow-pointer-lock allow-forms allow-popups';
  iframe.style.cssText = 'width: 100%; border: 0; display: block; min-height: 0;';
  // 游戏 iframe 没开 allow-same-origin（保持隔离），此时读写 localStorage 会抛 SecurityError，
  // 很多小游戏一启动就读"最高分"，异常会让后面的初始化和绘制全部不执行（表现为一片空白）。
  // 所以在游戏脚本之前垫一个内存版 localStorage，只在内容确实用到时才注入。
  const SHIM = '<script>(function(){try{window.localStorage.length}catch(e){var m=new Map();Object.defineProperty(window,"localStorage",{configurable:true,value:{getItem:function(k){return m.has(k)?m.get(k):null},setItem:function(k,v){m.set(k,String(v))},removeItem:function(k){m.delete(k)},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}}})}})();</script>';
  let html = String(entry.content || '');
  if (/localStorage/.test(html)) {
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, m => m + SHIM);
    else html = SHIM + html;
  }
  // srcdoc 加载本地内容，避免 CORS 问题
  iframe.srcdoc = html;
  mask.appendChild(iframe);

  document.body.appendChild(mask);
  bumpPlay(entry.id);

  // 安卓返回键 / 浏览器后退：压入一条历史，返回时先退游戏而不是退出 App；Esc 同样退出
  if (!gameHistoryPushed) {
    gameHistoryPushed = true;
    history.pushState({ wwGame: 1 }, '');
    window.addEventListener('popstate', closeHtmlGame);
  }
  window.addEventListener('keydown', onGameEsc);
}
