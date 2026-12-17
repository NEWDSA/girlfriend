// game-verify.js —— 小游戏生成后的静态校验 + 隐藏 iframe 启动探测 + 运行时错误桥。
// 只做“能不能启动”这一件事：语法/截断/沙箱不兼容的静态检查，再在离屏 iframe 里真跑一遍。
// 不依赖 main.js / creations.js，也不依赖任何第三方库。

const MAX_ERRORS = 8;

function newId() {
  return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function clipText(v, n) {
  const s = String(v == null ? '' : v);
  return s.length > n ? s.slice(0, n) : s;
}

// ---------- 注入到游戏 iframe 里的运行时补丁 ----------

function errorBridgeScript() {
  return `<script>(function(){
  var G = window.__WW_GAME || (window.__WW_GAME = {});
  G.errors = [];
  var lastKey = '';
  var lastAt = 0;
  function benign(text) {
    return /play\(\)|NotAllowedError|autoplay|AudioContext|permissions policy|fullscreen|ResizeObserver loop|Script error/i.test(text);
  }
  function send(kind, data) {
    data = data || {};
    var msg = String(data.message || '未知错误');
    if (kind === 'fatal' && benign(msg)) return;
    var key = kind + '|' + msg + '|' + (data.line || 0);
    var now = Date.now();
    if (key === lastKey && now - lastAt < 600) return;
    lastKey = key; lastAt = now;
    var item = {
      type: 'ww-game-error',
      id: G.id,
      kind: kind,
      message: msg,
      source: String(data.source || ''),
      line: Number(data.line || 0),
      col: Number(data.col || 0),
      stack: clip(data.stack || '', 1200)
    };
    G.errors.push(item);
    if (G.errors.length > 20) G.errors.shift();
    try { parent.postMessage(item, '*'); } catch (e) {}
  }
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) : s; }
  G.send = send;
  window.addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== window && t.tagName) {
      send('resource', { message: '资源加载失败：' + t.tagName, source: t.src || t.href || '' });
      return;
    }
    send('fatal', { message: e.message || '脚本错误', source: e.filename, line: e.lineno, col: e.colno, stack: e.error && e.error.stack });
  }, true);
  // 兼容只依赖 window.onerror 的场景（addEventListener 已经能捕获绝大多数错误）
  window.onerror = function (m, s, l, c, err) {
    send('fatal', { message: m, source: s, line: l, col: c, stack: err && err.stack });
  };
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason || {};
    send('fatal', { message: '未处理的 Promise 拒绝：' + (r.message || r || '未知原因'), stack: r.stack });
  });
})();<\/script>`;
}

function storageShimScript() {
  return `<script>(function(){try{window.localStorage.length}catch(e){var m=new Map();Object.defineProperty(window,"localStorage",{configurable:true,value:{getItem:function(k){return m.has(k)?m.get(k):null},setItem:function(k,v){m.set(k,String(v))},removeItem:function(k){m.delete(k)},clear:function(){m.clear()},key:function(i){return Array.from(m.keys())[i]||null},get length(){return m.size}}})}})();<\/script>`;
}

function fullscreenShimScript() {
  return `<script>(function(){try{var doc=document,fs=false;function apply(v){v=!!v;if(fs===v)return;fs=v;try{doc.dispatchEvent(new Event("fullscreenchange"))}catch(e){}try{doc.dispatchEvent(new Event("webkitfullscreenchange"))}catch(e){}}function request(v){return function(){try{parent.postMessage({type:"ww-game-request-fullscreen",fullscreen:v},"*")}catch(e){}apply(v);return Promise.resolve()}}function define(obj,key,value){try{Object.defineProperty(obj,key,{configurable:true,get:value})}catch(e){}}if(window.Element&&Element.prototype){Element.prototype.requestFullscreen=request(true);Element.prototype.webkitRequestFullscreen=request(true);Element.prototype.webkitRequestFullScreen=request(true)}if(doc){doc.exitFullscreen=request(false);doc.webkitExitFullscreen=request(false);doc.webkitCancelFullScreen=request(false);define(doc,"fullscreenElement",function(){return fs?doc.documentElement:null});define(doc,"webkitFullscreenElement",function(){return fs?doc.documentElement:null});define(doc,"webkitCurrentFullScreenElement",function(){return fs?doc.documentElement:null});define(doc,"webkitIsFullScreen",function(){return fs});define(doc,"fullscreenEnabled",function(){return true});define(doc,"webkitFullscreenEnabled",function(){return true})}addEventListener("message",function(e){if(e.source!==parent||!e.data||e.data.type!=="ww-game-fullscreen")return;apply(e.data.fullscreen)})}catch(e){}})();<\/script>`;
}

function probeMuteScript() {
  // 离屏探测不该发出声音：媒体播放直接吞掉，AudioContext 创建后挂起（真实打开游戏时不受影响）。
  return `<script>(function(){try{HTMLMediaElement.prototype.play=function(){return Promise.resolve()}}catch(e){}try{var O=window.AudioContext||window.webkitAudioContext;if(O){var S=function(){var c=new O();try{c.suspend&&c.suspend()}catch(e){}return c};S.prototype=O.prototype;window.AudioContext=S;if(window.webkitAudioContext)window.webkitAudioContext=S}}catch(e){}})();<\/script>`;
}

function bootReporterScript() {
  return `<script>(function(){
  var G = window.__WW_GAME || (window.__WW_GAME = {});
  function report() {
    var fatal = (G.errors || []).filter(function (e) { return e.kind === 'fatal'; });
    var canvas = document.querySelector('canvas');
    var hasCanvas = !!canvas;
    var painted = false;
    if (canvas) {
      try {
        var cw = canvas.width | 0, ch = canvas.height | 0;
        if (cw > 0 && ch > 0) {
          var ctx2 = canvas.getContext && canvas.getContext('2d');
          if (ctx2) {
            var data = ctx2.getImageData(0, 0, cw, ch).data;
            var step = Math.max(4, Math.floor(data.length / 4 / 1200) * 4);
            for (var i = 3; i < data.length; i += step) {
              if (data[i] > 8) { painted = true; break; }
            }
          } else {
            var gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
            painted = !!gl && !gl.isContextLost();
          }
        }
      } catch (e) {
        // getImageData 因跨域贴图抛错，说明画布上确实画过东西
        painted = true;
      }
    }
    var dom = false;
    try {
      var body = document.body;
      if (body) {
        var els = body.querySelectorAll('*');
        var visible = 0;
        for (var k = 0; k < els.length && k < 400; k++) {
          var r = els[k].getBoundingClientRect();
          if (r.width > 4 && r.height > 4) { visible++; if (visible >= 2) { dom = true; break; } }
        }
        if (!dom && String(body.innerText || '').trim().length >= 8) dom = true;
      }
    } catch (e) {}
    var ok = fatal.length === 0 && (painted || dom || !hasCanvas && dom);
    var payload = {
      type: 'ww-game-boot',
      id: G.id,
      ok: ok,
      hasCanvas: hasCanvas,
      painted: painted,
      dom: dom,
      errors: fatal.slice(0, 5)
    };
    G.booted = true;
    G.boot = payload;
    try { parent.postMessage(payload, '*'); } catch (e) {}
  }
  var delay = Number(G.bootMs) || 1400;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { setTimeout(report, delay); });
  } else {
    setTimeout(report, delay);
  }
})();<\/script>`;
}

/** 把小游戏运行时补丁插到 HTML 里（错误桥 + localStorage 垫片 + 伪全屏 + 启动探测）。 */
export function injectRuntime(html, opts = {}) {
  let out = String(html == null ? '' : html);
  const id = clipText(opts.id || newId(), 32);
  const bootMs = Math.max(600, Math.min(6000, Number(opts.bootMs) || 1400));
  const parts = [
    `<script>window.__WW_GAME=${JSON.stringify({ id, bootMs, probe: opts.probe === true })};<\/script>`,
    errorBridgeScript(),
  ];
  if (opts.probe === true) parts.push(probeMuteScript());
  if (/localStorage/.test(out)) parts.push(storageShimScript());
  parts.push(fullscreenShimScript());
  parts.push(bootReporterScript());
  const shim = parts.join('');
  if (/<meta[^>]+charset\s*=[^>]*>/i.test(out)) {
    out = out.replace(/<meta[^>]+charset\s*=[^>]*>/i, m => m + shim);
  } else if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head[^>]*>/i, m => m + '<meta charset="utf-8">' + shim);
  } else if (/<html[^>]*>/i.test(out)) {
    out = out.replace(/<html[^>]*>/i, m => m + '<head><meta charset="utf-8">' + shim + '</head>');
  } else if (/<!doctype[^>]*>/i.test(out)) {
    out = out.replace(/<!doctype[^>]*>/i, m => m + '<meta charset="utf-8">' + shim);
  } else {
    out = '<meta charset="utf-8">' + shim + out;
  }
  return out;
}

// ---------- 静态检查 ----------

/** 只做不会误跑代码的检查：截断、标签闭合、内联脚本语法、沙箱不兼容 API。 */
export function staticCheckGame(html) {
  const errors = [];
  const warnings = [];
  const src = String(html == null ? '' : html);
  if (src.trim().length < 40) errors.push('内容过短，不是一份完整的 HTML');

  const open = (src.match(/<script\b/gi) || []).length;
  const close = (src.match(/<\/script\s*>/gi) || []).length;
  if (open > close) errors.push(`<script> 标签没有闭合（${open} 个开始 / ${close} 个结束），文件很可能被截断`);

  const tail = src.trimEnd();
  if (tail && !/>$/.test(tail) && !/<\/html\s*>$/i.test(tail)) {
    const last = tail.slice(-1);
    if (!/[})\];"'`]/.test(last)) errors.push('文件结尾不完整，疑似生成时被截断');
  }

  let scripts = 0;
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(src))) {
    const attrs = m[1] || '';
    const code = m[2] || '';
    if (!code.trim()) continue;
    if (/\bsrc\s*=/i.test(attrs)) {
      if (/(?:https?:)?\/\//i.test(attrs)) warnings.push('引用了外部脚本，离线时加载不了（提示词要求不用 CDN）');
      continue;
    }
    scripts++;
    if (/sessionStorage/.test(code)) errors.push('使用了 sessionStorage：沙箱里会抛 SecurityError，整个游戏白屏');
    if (/indexedDB/.test(code)) errors.push('使用了 IndexedDB：沙箱里会抛 SecurityError，整个游戏白屏');
    const isModule = /\btype\s*=\s*["']?module/i.test(attrs);
    const hasModuleSyntax = /(^|\n)\s*(?:import|export)\s+/.test(code);
    if (isModule && hasModuleSyntax) {
      warnings.push('module 脚本里有 import/export，未做语法检查（沙箱里也无法加载外部模块）');
      continue;
    }
    try {
      // 只解析不执行，用来抓明显的语法错误
      new Function(code);
    } catch (e) {
      errors.push('内联脚本语法错误：' + clipText(e && e.message, 160));
    }
  }
  if (!scripts) errors.push('没有任何可执行的内联脚本，游戏不会动');

  if (/<(?:script|link|img|audio|video|source|iframe)\b[^>]*\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i.test(src)) {
    warnings.push('引用了外部网络资源，离线时会加载失败');
  }
  return { ok: errors.length === 0, errors, warnings };
}

// ---------- 隐藏 iframe 启动探测 ----------

function dedupeErrors(list) {
  const out = [];
  const seen = new Set();
  for (const e of list || []) {
    if (!e) continue;
    const msg = typeof e === 'string' ? e : String(e.message || '');
    if (!msg) continue;
    const line = typeof e === 'object' && e.line ? `#${e.line}:${e.col || 0}` : '';
    const key = msg + '|' + line;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(e);
  }
  return out;
}

/** 在离屏 iframe 里真实启动一次，等启动报告或运行时 fatal error。 */
export function probeGame(html, opts = {}) {
  if (typeof document === 'undefined') return Promise.resolve({ ok: true, skipped: true, errors: [], boot: null });
  const bootMs = Math.max(600, Math.min(6000, Number(opts.bootMs) || 1200));
  const timeoutMs = Math.max(bootMs + 1500, Number(opts.timeout) || 4500);
  const id = clipText(opts.id || newId(), 32);
  return new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-forms');
    frame.setAttribute('allow', 'fullscreen; gamepad; pointer-lock');
    frame.setAttribute('aria-hidden', 'true');
    // 不用 display:none / visibility:hidden：那会让 iframe 不排版，canvas 尺寸为 0，探测失真
    frame.style.cssText = 'position:fixed;left:0;top:0;width:390px;height:780px;opacity:0.01;pointer-events:none;border:0;z-index:-1;';
    let settled = false;
    let boot = null;
    let errors = [];
    let timer = 0;
    let fatalTimer = 0;
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(fatalTimer);
      window.removeEventListener('message', onMessage);
      try { frame.srcdoc = 'about:blank'; } catch (e) {}
      try { frame.remove(); } catch (e) {}
    };
    const finish = reason => {
      if (settled) return;
      settled = true;
      cleanup();
      if (boot) {
        resolve({ ok: !!boot.ok, boot, errors: dedupeErrors(errors), timedOut: false });
      } else {
        const extra = reason ? [{ message: reason, line: 0, col: 0 }] : [];
        resolve({ ok: false, boot: null, errors: dedupeErrors(errors.concat(extra)), timedOut: true });
      }
    };
    function onMessage(ev) {
      if (ev.source !== frame.contentWindow) return;
      const d = ev.data;
      if (!d || typeof d !== 'object' || d.id !== id) return;
      if (d.type === 'ww-game-error') {
        errors.push(d);
        if (d.kind === 'fatal' && !fatalTimer) fatalTimer = setTimeout(() => finish('运行时错误'), 420);
      } else if (d.type === 'ww-game-boot') {
        boot = d;
        errors = errors.concat(d.errors || []);
        finish();
      }
    }
    window.addEventListener('message', onMessage);
    timer = setTimeout(() => finish('启动探测超时：脚本没有在限定时间内完成初始化'), timeoutMs);
    (document.body || document.documentElement).appendChild(frame);
    frame.srcdoc = injectRuntime(html, { id, bootMs, probe: true });
  });
}

/** 校验一份生成的小游戏：先静态检查，通过后再离屏启动一次。 */
export async function verifyGame(html, opts = {}) {
  const st = staticCheckGame(html);
  if (!st.ok) return { ok: false, stage: 'static', errors: st.errors, warnings: st.warnings };
  const boot = await probeGame(html, opts);
  if (boot.skipped) return { ok: true, stage: '', errors: [], warnings: st.warnings, boot: null };
  const errors = boot.errors.length
    ? boot.errors
    : (boot.ok ? [] : [{ message: '启动后没有绘制任何内容，也没有可交互的 DOM', line: 0 }]);
  return {
    ok: !!boot.ok,
    stage: boot.ok ? '' : 'boot',
    errors,
    warnings: st.warnings,
    boot: boot.boot,
  };
}

/** 把错误整理成可以直接回给模型的多行文本。 */
export function formatGameErrors(errors, max = MAX_ERRORS) {
  const out = [];
  const seen = new Set();
  for (const e of errors || []) {
    const msg = typeof e === 'string' ? e : String(e && e.message || '');
    if (!msg) continue;
    const line = typeof e === 'object' && e.line ? `（第 ${e.line} 行${e.col ? ':' + e.col : ''}）` : '';
    const key = msg + line;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(msg + line);
    if (out.length >= max) break;
  }
  return out;
}
