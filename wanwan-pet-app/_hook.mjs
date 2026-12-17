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

// 找到 WebView PID,forward 9222
const wvPid = await adb(['shell', 'pidof', 'com.wanwan.pet']);
if (!wvPid) { console.log('App not running, launching...'); await adb(['shell', 'am', 'start', '-n', 'com.wanwan.pet/.MainActivity']); }
await adb(['forward', '--remove-all']);
await adb(['forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + (wvPid || (await adb(['shell', 'pidof', 'com.wanwan.pet'])))]);
console.log('CDP connected');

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
        ws.removeListener('message', h);
        ws.removeListener('error', eh);
        if (d.error) reject(new Error(JSON.stringify(d.error)));
        else resolve(d.result?.result?.value);
      } catch {}
    };
    const eh = err => { ws.removeListener('message', h); reject(err); };
    ws.on('message', h);
    ws.on('error', eh);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, timeout: 30000 } }));
  });
}

// 1) 先 dump 档案确认状态
const raw = await evalJS("localStorage.getItem('wwp-profiles')");
const active = await evalJS("localStorage.getItem('wwp-activeProfile')");
console.log('\n=== 当前档案 ===');
if (raw) {
  for (const p of JSON.parse(raw)) {
    console.log(`  [${active === p.id ? 'ACTIVE' : '     '}] ${p.model} | provider=${p.provider} | base=${p.base}`);
  }
} else console.log('  (无档案)');

// 2) hook fetch,抓所有发往 Google 的请求
// 这一段 JS 会被注入 WebView,所有 fetch 到 Google 的请求都会被 console.log 完整 body + response
const hookCode = `
(function(){
  if (window.__wanwanHooked) return 'already hooked';
  window.__wanwanHooked = true;

  const origFetch = window.fetch;
  window.fetch = async function(...args) {
    const url = typeof args[0] === 'string' ? args[0] : args[0]?.url;
    if (url && url.includes('generativelanguage.googleapis.com')) {
      const init = args[1] || {};
      const body = init.body;
      console.log('[HOOK fetch] URL:', url);
      try {
        console.log('[HOOK fetch] REQUEST BODY:', typeof body === 'string' ? body.slice(0, 1500) : body);
      } catch(e) {}
      const res = await origFetch.apply(this, args);
      const text = await res.clone().text();
      console.log('[HOOK fetch] STATUS:', res.status);
      console.log('[HOOK fetch] RESPONSE:', text.slice(0, 2000));
      return res;
    }
    return origFetch.apply(this, args);
  };

  // 也 hook XMLHttpRequest 兜底(某些老代码可能用 XHR)
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    this.__hook_url = url;
    this.__hook_method = method;
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function(body) {
    const url = this.__hook_url || '';
    if (url.includes('generativelanguage.googleapis.com')) {
      this.addEventListener('load', function(){
        console.log('[HOOK XHR] STATUS:', this.status);
        console.log('[HOOK XHR] RESPONSE:', String(this.responseText || '').slice(0, 2000));
      });
      console.log('[HOOK XHR] URL:', this.__hook_method, url);
      console.log('[HOOK XHR] BODY:', String(body || '').slice(0, 1500));
    }
    return origSend.call(this, body);
  };

  return 'hook installed OK';
})();
`;

const hookResult = await evalJS(hookCode);
console.log('\n=== Hook 安装 ===');
console.log(hookResult);

// 3) 开启 Runtime.consoleAPICalled 事件,把 WebView 里的 console.log 实时转过来
ws.send(JSON.stringify({ id: 999, method: 'Runtime.enable' }));

ws.on('message', msg => {
  try {
    const d = JSON.parse(msg);
    if (d.method === 'Runtime.consoleAPICalled') {
      const type = d.params.type;
      const args = d.params.args || [];
      const text = args.map(a => a?.value ?? '[undefined]').join(' ');
      const tag = type === 'error' ? '❌' : type === 'warning' ? '⚠️' : '📝';
      console.log(`  ${tag} [console.${type}]`, text.slice(0, 500));
    }
    // 忽略 CDP 自身的 id:999 响应
    if (d.id === 999) console.log('  Runtime.enable ✅');
  } catch {}
});

console.log('\n✅ Hook 就绪!现在去手机上跟晚晚说话(写个游戏/聊天都行),所有 Google API 请求和响应都会实时打印在这里。');
console.log('按 Ctrl+C 退出监听。\n');

// 保持连接
setInterval(() => {}, 1000);
