import WebSocket from 'ws';
import http from 'node:http';
import { spawn } from 'node:child_process';

async function adb(args) {
  return new Promise((resolve, reject) => {
    const a = spawn('E:\\girlfriend\\toolchain\\sdk\\platform-tools\\adb.exe', args);
    let out = '', err = '';
    a.stdout.on('data', c => out += c);
    a.stderr.on('data', c => err += c);
    a.on('close', c => c === 0 ? resolve(out.trim()) : reject(new Error(err)));
  });
}

const wvPid = await adb(['shell', 'pidof', 'com.wanwan.pet']);
await adb(['forward', '--remove-all']);
await adb(['forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + wvPid]);
console.log('PID:', wvPid);

const pages = await new Promise((r, j) => {
  http.get('http://127.0.0.1:9222/json', s => { let d = ''; s.on('data', c => d += c); s.on('end', () => r(JSON.parse(d))); }).on('error', j);
});
const page = pages.find(x => x.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r => ws.on('open', r));

function evalJS(expression) {
  return new Promise((resolve, reject) => {
    const id = 1 + Math.floor(Math.random() * 1e9);
    const h = msg => {
      try {
        const d = JSON.parse(msg);
        if (d.id !== id) return;
        ws.removeListener('message', h); ws.removeListener('error', eh);
        if (d.error) reject(new Error(JSON.stringify(d.error)));
        else resolve(d.result?.result?.value);
      } catch {}
    };
    const eh = err => { ws.removeListener('message', h); reject(err); };
    ws.on('message', h); ws.on('error', eh);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, timeout: 5000 } }));
  });
}

// 开 Runtime
ws.send(JSON.stringify({ id: 100, method: 'Runtime.enable' }));

// ① 先探测有哪些全局对象可用
const globals = await evalJS("Object.keys(window).filter(k => k.includes('brain') || k.includes('store') || k.includes('Wanwan') || k.includes('wwp')).join(', ')");
console.log('\n=== Window globals ===');
console.log(globals || '(none found)');

// ② 检查有没有 brain 模块暴露
const brainCheck = await evalJS("typeof window.wwp_brain !== 'undefined' ? 'wwp_brain exists' : (typeof window.brain !== 'undefined' ? 'brain exists' : 'no brain global - bundled as IIFE')");
console.log('\nBrain module:', brainCheck);

// ③ 再 dump 一次 localStorage 确认档案
const raw = await evalJS("localStorage.getItem('wwp-profiles')");
const active = await evalJS("localStorage.getItem('wwp-activeProfile')");
console.log('\n=== Profiles ===');
console.log('active:', active);
if (raw) {
  for (const p of JSON.parse(raw)) {
    console.log(' ', JSON.stringify({ id: p.id, model: p.model, provider: p.provider, active: p.id === active }));
  }
} else console.log('  (EMPTY)');

// ④ Hook CapacitorHttp.request —— 这是 JS 层的请求入口,能拿到 URL 和 body
const hookCapHttp = `
(function(){
  if (window.__capHooked) return 'already';
  window.__capHooked = true;

  // Hook CapacitorHttp.request (JS side)
  try {
    const CapHttp = window.Capacitor?.Plugins?.Http || window.CapacitorHttp;
    if (CapHttp && CapHttp.request) {
      const origReq = CapHttp.request.bind(CapHttp);
      CapHttp.request = function(opts) {
        console.log('🎣 [CapHttp] url:', opts?.url);
        console.log('🎣 [CapHttp] method:', opts?.method);
        console.log('🎣 [CapHttp] body:', (typeof opts?.data === 'string' ? opts.data : JSON.stringify(opts?.data)).slice(0, 2000));
        return origReq(opts).then(r => {
          console.log('🎣 [CapHttp] response status:', r?.status);
          console.log('🎣 [CapHttp] response:', String(r?.data || '').slice(0, 1500));
          return r;
        }).catch(e => {
          console.log('🎣 [CapHttp] ERROR:', e?.message || e);
          throw e;
        });
      };
      console.log('✅ CapacitorHttp.request hooked');
      return 'CapHttp hooked';
    }
  } catch(e) { console.log('hook err:', e.message); }
  return 'CapHttp not found';
})();
`;
const hookResult = await evalJS(hookCapHttp);
console.log('\nHook result:', hookResult);

// ⑤ 也 hook 原生 fetch 兜底
const hookFetch = `
(function(){
  if (window.__fetchHooked) return;
  window.__fetchHooked = true;
  const orig = window.fetch;
  window.fetch = async function(...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    if (url && url.includes('generativelanguage.googleapis.com')) {
      const init = args[1] || {};
      console.log('🎣 [fetch] URL:', url);
      console.log('🎣 [fetch] method:', init.method || 'GET');
      const body = init.body;
      console.log('🎣 [fetch] body:', (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 2000));
      const res = await orig.apply(this, args);
      const clone = res.clone();
      console.log('🎣 [fetch] STATUS:', res.status);
      try { console.log('🎣 [fetch] resp:', (await clone.text()).slice(0, 1500)); } catch {}
      return res;
    }
    return orig.apply(this, args);
  };
})();
`;
await evalJS(hookFetch);
console.log('✅ fetch hooked too');

// ⑥ 实时监听 console
ws.on('message', msg => {
  try {
    const d = JSON.parse(msg);
    if (d.method === 'Runtime.consoleAPICalled') {
      const type = d.params.type;
      const args = d.params.args || [];
      const text = args.map(a => a?.value ?? '[undef]').join(' ');
      if (text.includes('🎣') || text.includes('HOOK') || type === 'error') {
        const tag = type === 'error' ? '❌' : type === 'warning' ? '⚠️' : '📡';
        console.log(`  ${tag} [${type}]`, text.slice(0, 800));
      }
    }
  } catch {}
});

console.log('\n🎣 Hooks 全装好!现在去手机跟晚晚说"你好"或"写个贪吃蛇",我等请求飞过来...');
setInterval(() => {}, 1000);
