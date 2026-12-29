// creations.js —— 大肥鱼的"创作柜"：她自己写的小游戏/故事/小诗的持久化容器
// 完全自包含，不 import main.js 的任何东西，保持解耦。
// main.js 在 import 后会注册全局 postMessage 监听来接住游戏结果回传。

import { injectRuntime, verifyGame, formatGameErrors } from './game-verify.js';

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

export function getCreation(id) {
  const list = store.get(LS_KEY, []);
  return list.find(c => c.id === id) || null;
}

// 覆盖更新某条创作的内容（不新增、不改 id/createdAt）。用于"改柜子里已有的游戏"：
// 无论是大肥鱼用工具改，还是用户手动编辑，都走这里，保证不产生重复条目。
export function updateCreation(id, content, meta = {}) {
  const trimmed = String(content || '');
  if (!trimmed) return null;
  const list = store.get(LS_KEY, []);
  const idx = list.findIndex(c => c.id === id);
  if (idx < 0) return null;
  const old = list[idx];
  list[idx] = {
    ...old,
    content: trimmed,
    // 只有传入的 meta 字段才覆盖，避免误删 filename/type 等既有信息
    meta: { ...(old.meta || {}), ...meta },
    updatedAt: Date.now(),
  };
  store.set(LS_KEY, list);
  return list[idx];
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

// 打开柜子列表；弹层组件由 main.js 显式传入，避免依赖调试全局对象。
export function openCreationsSheet(showSheet) {
  const sheetTitle = '大肥鱼的柜子';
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

      // 编辑按钮：任何类型都能改文本（游戏是 HTML，故事是 md/txt）
      const edit = document.createElement('button');
      edit.className = 'ghost';
      edit.textContent = '✎ 改';
      edit.style.cssText = 'padding: 6px 10px; font-size: 12px;';
      edit.onclick = ev => { ev.stopPropagation(); openCreationEditor(c, () => openCreationsSheet(showSheet)); };
      card.appendChild(edit);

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
            openCreationsSheet(showSheet); // 递归刷新
          }
        }
      };
      card.appendChild(del);

      cards.appendChild(card);
    });
    wrap.appendChild(cards);
  }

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
  } else if (typeof showSheet === 'function') {
    showSheet(sheetTitle, wrap.outerHTML, 'more-sheet');
  }
}

// ========= 手动编辑某条创作 =========
// 用轻量 textarea 全屏层，跨端可用（不依赖桌面端 CodeMirror 工作区）。
// 游戏（.html）保存前先跑一次启动校验，失败则保留编辑内容并提示，不覆盖原条目。
let editorMask = null;
export function closeCreationEditor() {
  if (!editorMask) return;
  editorMask.remove();
  editorMask = null;
}
function openCreationEditor(entry, onSaved) {
  if (editorMask) return;
  const mask = document.createElement('div');
  mask.className = 'creation-edit-mask';
  mask.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(40,30,24,.55);display:flex;flex-direction:column;padding:16px;box-sizing:border-box;';

  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;align-items:center;gap:10px;margin-bottom:10px;color:#fff7ef;';
  const title = document.createElement('strong');
  title.textContent = '改「' + (entry.title || entry.meta?.filename || '未命名') + '」';
  title.style.cssText = 'flex:1;font-size:15px;';
  bar.appendChild(title);

  const save = document.createElement('button');
  save.className = 'ghost';
  save.textContent = '保存';
  save.style.cssText = 'padding:8px 18px;font-size:14px;background:#ffe9d6;color:#7a4a2f;';
  const cancel = document.createElement('button');
  cancel.className = 'ghost';
  cancel.textContent = '取消';
  cancel.style.cssText = 'padding:8px 14px;font-size:14px;color:#fff7ef;';
  bar.appendChild(save);
  bar.appendChild(cancel);
  mask.appendChild(bar);

  const status = document.createElement('div');
  status.style.cssText = 'font-size:12px;color:#ffd9b0;min-height:18px;margin-bottom:6px;';
  status.textContent = isGame(entry) ? '这是小游戏，保存前会先检查能不能跑起来。' : '改完点保存即可。';
  mask.appendChild(status);

  const area = document.createElement('textarea');
  area.value = String(entry.content || '');
  area.spellcheck = false;
  area.style.cssText = 'flex:1;width:100%;box-sizing:border-box;resize:none;border:0;border-radius:10px;padding:14px;font-family:Cascadia Code,Consolas,monospace;font-size:12.5px;line-height:1.6;background:#fffdf9;color:#3f3935;';
  mask.appendChild(area);

  const close = () => { try { area.blur(); } catch {} closeCreationEditor(); };
  cancel.onclick = ev => { ev.stopPropagation(); close(); };
  mask.addEventListener('click', ev => { if (ev.target === mask) close(); });

  save.onclick = async ev => {
    ev.stopPropagation();
    const text = area.value;
    if (!text.trim()) { status.textContent = '内容不能为空。'; return; }
    const isHtml = isGame(entry);
    if (isHtml) {
      save.disabled = true; save.textContent = '检查中…';
      status.textContent = '正在检查游戏能不能跑起来…';
      let verdict;
      try { verdict = await verifyGame(text); }
      catch (e) { verdict = { ok: false, errors: ['校验出错：' + String(e && e.message || e)] }; }
      save.disabled = false; save.textContent = '保存';
      if (!verdict.ok) {
        status.textContent = '还没通过启动检查，没覆盖原来的：' + formatGameErrors(verdict.errors, 3);
        return;
      }
    }
    const updated = updateCreation(entry.id, text, { filename: entry.meta?.filename, caption: entry.meta?.caption });
    if (!updated) { status.textContent = '保存失败，原来的没动。'; return; }
    close();
    try { window.__wwCreationToast && window.__wwCreationToast('已保存，柜子里那条更新了'); } catch {}
    if (typeof onSaved === 'function') onSaved();
  };

  editorMask = mask;
  document.body.appendChild(mask);
  setTimeout(() => { try { area.focus(); } catch {} }, 30);
}
function isGame(entry) {
  return entry?.type === 'html-game' || /\.html?$/i.test(String(entry?.meta?.filename || ''));
}

// ========= HTML 游戏 iframe 预览 =========
// postMessage 协议：
// - 游戏 → parent: { type: 'game-result', score: number, name: string, msg?: string }
// 关闭游戏：先把焦点从游戏 iframe 交还给主页面再移除节点，同时收掉安卓返回键 / Esc 的监听和压栈的历史
let gameHistoryPushed = false;
let gameHistoryAdded = false;
let gamePreviousState = null;
let gameFullscreen = false;
// 当前这一局的启动/运行报告：父窗口在关闭前可以判定这局到底有没有跑起来
let activeGame = null;
export function getGameReport() {
  if (!activeGame) return null;
  return {
    startedAt: activeGame.startedAt,
    ok: activeGame.ok,
    boot: activeGame.boot,
    errors: activeGame.errors.slice(),
  };
}
// 旧版本可能留下 wwGame 标记但没有对应的 popstate 监听；首屏先清掉，避免污染返回键。
try {
  if (history.state && history.state.wwGame && !document.querySelector('.game-preview-mask')) {
    history.replaceState(null, '');
  }
} catch {}
function setGameFullscreen(on, opts = {}) {
  const mask = document.querySelector('.game-preview-mask');
  if (!mask) return;
  const next = !!on;
  gameFullscreen = next;
  mask.classList.toggle('is-fullscreen', next);
  const btn = mask.querySelector('.gp-fullscreen');
  if (btn) {
    btn.textContent = next ? '退出全屏' : '全屏';
    btn.setAttribute('aria-pressed', next ? 'true' : 'false');
    btn.title = next ? '退出全屏，回到带标题栏的游戏页' : '让游戏画面铺满屏幕';
  }
  // 游戏内部调用 requestFullscreen 时，把它的 Promise 当作已经成功处理；
  // 真正的布局由外层接管，避免进入系统全屏后盖住退出按钮。
  if (opts.notifyFrame !== false) {
    const frame = mask.querySelector('iframe');
    try {
      frame?.contentWindow?.postMessage({ type: 'ww-game-fullscreen', fullscreen: next }, '*');
    } catch {}
  }
}

export function closeHtmlGame() {
  const mask = document.querySelector('.game-preview-mask');
  if (!mask) return;
  // 关闭前留下这一局的启动/运行报告，父窗口可据此判断是否真的跑起来了
  const report = getGameReport();
  if (report) window.__wwLastGameReport = report;
  if (report && report.ok === false) {
    console.warn('[game] 本局没有通过启动检查', (report.errors || []).slice(0, 3));
  }
  activeGame = null;
  gameFullscreen = false;
  try {
    const frame = mask.querySelector('iframe');
    if (frame) {
      try { frame.contentWindow.blur(); } catch {}
      // 先断开 srcdoc 并移除节点，避免游戏在关闭瞬间继续抢焦点/发声。
      frame.srcdoc = 'about:blank';
      frame.remove();
    }
  } catch {}
  window.focus();
  mask.remove();
  window.removeEventListener('keydown', onGameEsc);
  window.removeEventListener('popstate', onGamePop);
  if (gameHistoryPushed) {
    const shouldBack = gameHistoryAdded;
    const previousState = gamePreviousState;
    gameHistoryPushed = false;
    gameHistoryAdded = false;
    // 先立刻清掉 wwGame：某些 Android WebView 的 pushState 只替换当前记录，
    // history.back() 没有上一条可去；先 replace 可保证即使 back 无操作也不残留。
    try {
      if (history.state && history.state.wwGame) history.replaceState(previousState, '');
    } catch {}
    if (shouldBack) history.back();
    // back/popstate 是异步的，完成后再兜底校验一次，但绝不重复 back。
    setTimeout(() => {
      try {
        if (history.state && history.state.wwGame) history.replaceState(previousState, '');
      } catch {}
    }, 350);
  }
  // 清掉主页面残留焦点，并让原生重建 InputConnection（部分 MIUI 上为 null）。
  const active = document.activeElement;
  if (active instanceof HTMLElement && active !== document.body) {
    try { active.blur(); } catch {}
  }
  // 即使退出游戏时聊天页还关着，也要重置；下一次重新打开聊天才能正常建立 InputConnection。
  if (window.WanwanNative && typeof window.WanwanNative.restoreWebInput === 'function') {
    try { window.WanwanNative.restoreWebInput(); } catch {}
  }
}
function onGameEsc(e) { if (e.key === 'Escape') closeHtmlGame(); }
function onGamePop() {
  // 系统返回已经完成了 history 导航，closeHtmlGame 里不要再 back 第二次。
  gameHistoryAdded = false;
  closeHtmlGame();
}

// 安卓 App 是 edge-to-edge（状态栏透明悬浮在 WebView 之上），而 WebView 里的
// env(safe-area-inset-top) 在没有刘海时返回 0，顶栏按钮会正好落进状态栏的触摸区域，
// 点下去被系统吃掉 → 退出按钮点不动。这里改成向原生要状态栏高度（dp 等于 WebView 的 CSS px）兜底。
function statusBarInset() {
  try {
    const nb = window.WanwanNative;
    if (nb && typeof nb.statusBarHeightDp === 'function') {
      const h = Number(nb.statusBarHeightDp());
      if (Number.isFinite(h) && h > 0) return h;
    }
  } catch {}
  return 0;
}

// 真机 WebView 上 click 有时会被触摸层吞掉（main.js 的 bindGlobalControls 也做了同样兜底），
// 退出按钮同时绑 touchend + click，并按 600ms 去重，保证一次点击只关一次。
function bindTap(el, fn) {
  let last = 0;
  const fire = ev => {
    const now = Date.now();
    if (now - last < 600) { if (ev && ev.type === 'touchend' && ev.cancelable) ev.preventDefault(); return; }
    last = now;
    if (ev && ev.type === 'touchend' && ev.cancelable) ev.preventDefault();
    try { fn(ev); } catch (err) { console.error('[game-tap]', err); }
  };
  el.onclick = fire;
  el.addEventListener('touchend', fire, { passive: false });
}

// 接收游戏 iframe 的运行时消息：全屏请求、启动报告、运行错误。
// 只接受当前游戏 iframe 的消息，避免其他 postMessage 误改状态。
function activeGameFrame() {
  const mask = document.querySelector('.game-preview-mask');
  return mask ? mask.querySelector('iframe') : null;
}
window.addEventListener('message', ev => {
  const data = ev.data;
  if (!data || typeof data !== 'object') return;
  const frame = activeGameFrame();
  if (!frame || ev.source !== frame.contentWindow) return;
  if (data.type === 'ww-game-request-fullscreen') {
    setGameFullscreen(data.fullscreen !== false);
    return;
  }
  if (data.type === 'ww-game-error') {
    if (activeGame) {
      activeGame.errors.push(data);
      if (activeGame.errors.length > 20) activeGame.errors.shift();
    }
    console.warn('[game-runtime]', data.message, data.line ? `@${data.line}` : '');
    return;
  }
  if (data.type === 'ww-game-boot') {
    if (!activeGame) return;
    activeGame.boot = data;
    activeGame.ok = !!data.ok;
    window.__wwLastGameReport = getGameReport();
    if (!data.ok) console.warn('[game-boot] failed', data);
  }
});

export function openHtmlGame(entry) {
  // 已经有游戏在跑就不再叠一层
  if (document.querySelector('.game-preview-mask')) return;
  const mask = document.createElement('div');
  mask.className = 'game-preview-mask';

  // 顶栏放在状态栏下方（留出 safe-area），退出按钮做大一点，保证好点
  const bar = document.createElement('div');
  bar.className = 'game-preview-bar';
  // Android 15/16 edge-to-edge 下 WebView 的 env(safe-area-inset-top) 未必等于状态栏高度，
  // 状态栏又悬浮在 WebView 上层独占顶部触摸区域，按钮会被它吃掉点不动 → 用原生状态栏高度兜底
  const sbInset = statusBarInset();
  if (sbInset > 0) bar.style.paddingTop = `calc(max(env(safe-area-inset-top, 0px), ${sbInset}px) + 8px)`;
  const title = document.createElement('div');
  title.className = 'gp-title';
  title.textContent = entry.title || '小游戏';
  bar.appendChild(title);
  const actions = document.createElement('div');
  actions.className = 'gp-actions';
  const fullscreenBtn = document.createElement('button');
  fullscreenBtn.className = 'gp-fullscreen';
  fullscreenBtn.textContent = '全屏';
  fullscreenBtn.setAttribute('aria-pressed', 'false');
  fullscreenBtn.title = '让游戏画面铺满屏幕';
  bindTap(fullscreenBtn, ev => {
    ev?.stopPropagation?.();
    setGameFullscreen(!gameFullscreen);
  });
  const close = document.createElement('button');
  close.className = 'gp-exit';
  close.textContent = '退出游戏';
  // 标题区空白处可以退出；按钮区单独处理，避免点“全屏”时误关游戏。
  bindTap(title, closeHtmlGame);
  bindTap(close, ev => { ev?.stopPropagation?.(); closeHtmlGame(); });
  actions.appendChild(fullscreenBtn);
  actions.appendChild(close);
  bar.appendChild(actions);
  mask.appendChild(bar);

  const iframe = document.createElement('iframe');
  iframe.sandbox = 'allow-scripts allow-pointer-lock allow-forms allow-popups';
  iframe.setAttribute('allowfullscreen', 'true');
  iframe.setAttribute('allow', 'fullscreen; autoplay; gamepad; pointer-lock');
  iframe.style.cssText = 'width: 100%; border: 0; display: block; min-height: 0;';
  // 统一注入运行时补丁：错误桥、localStorage 垫片、伪全屏、启动报告。
  // 启动后约 1.5s 父窗口会收到 ww-game-boot，可据此判定这局有没有跑起来。
  let html = injectRuntime(String(entry.content || ''), { bootMs: 1500 });
  // srcdoc 加载本地内容，避免 CORS 问题
  activeGame = { startedAt: Date.now(), errors: [], boot: null, ok: null };
  iframe.srcdoc = html;
  mask.appendChild(iframe);

  document.body.appendChild(mask);
  bumpPlay(entry.id);

  // 安卓返回键 / 浏览器后退：记录打开前状态；只有真正新增历史项时才允许 close 时 back。
  if (!gameHistoryPushed) {
    gameHistoryPushed = true;
    gamePreviousState = history.state;
    const beforeLen = history.length;
    try { history.pushState({ wwGame: 1 }, ''); } catch {}
    gameHistoryAdded = history.length > beforeLen;
    window.addEventListener('popstate', onGamePop);
  }
  window.addEventListener('keydown', onGameEsc);
}
