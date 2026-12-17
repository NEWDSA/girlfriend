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
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, timeout: 10000 } }));
  });
}

// ① 读、改、写回
const raw = await evalJS("localStorage.getItem('wwp-profiles')");
let list = raw ? JSON.parse(raw) : [];
console.log('Before:', list.length, 'profiles');
for (const p of list) console.log(' ', p.id, p.model, 'provider='+p.provider);

// 把所有 provider=google 且 base 指向 generativelanguage 的档案 → provider=google-interactions
let changed = 0;
for (const p of list) {
  if (p.base && p.base.includes('generativelanguage.googleapis.com')) {
    p.provider = 'google-interactions';
    // 如果 model 不支持 Interactions,升级到 gemini-3.8-flash
    // gemini-3.1-flash-lite 是老模型,Interactions 需要 3.x 系列
    if (p.model.includes('3.1') || p.model.includes('1.5') || p.model.includes('2.5')) {
      console.log('  ↑ 升级 model:', p.model, '→ gemini-3.8-flash');
      p.model = 'gemini-3.8-flash';
    }
    p.name = 'gemini-3.8-flash (Interactions API)';
    changed++;
  }
}
console.log('\nChanged', changed, 'profiles → google-interactions');

await evalJS("localStorage.setItem('wwp-profiles', " + JSON.stringify(JSON.stringify(list)) + ")");
await evalJS("location.reload()");
await new Promise(r => setTimeout(r, 2500));

// ② 确认 reload 后 provider 保留
const verify = await evalJS("JSON.stringify(JSON.parse(localStorage.getItem('wwp-profiles')).map(p => ({id:p.id, model:p.model, provider:p.provider, active:p.id===localStorage.getItem('wwp-activeProfile')})))");
console.log('\nAfter reload:');
for (const p of JSON.parse(verify)) console.log(' ', JSON.stringify(p));

ws.close();
console.log('\n✅ 完成。现在去手机跟晚晚说"写个贪吃蛇",我等下查日志看请求是否走 /v1beta/interactions');
