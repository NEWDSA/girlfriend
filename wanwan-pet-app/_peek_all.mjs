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
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }));
  });
}

const raw = await evalJS("localStorage.getItem('wwp-profiles')");
const active = await evalJS("localStorage.getItem('wwp-activeProfile')");
console.log('activeProfile:', active);
console.log('profiles count:', raw ? JSON.parse(raw).length : 0);
if (raw) {
  for (const p of JSON.parse(raw)) {
    console.log('\n---');
    console.log('id:       ', p.id, p.id === active ? '← ACTIVE' : '');
    console.log('model:    ', p.model);
    console.log('provider: ', p.provider, '(base auto-detect would be:', /generativelanguage/.test(p.base||'') ? 'google' : 'openai', ')');
    console.log('base:     ', p.base);
    console.log('key:      ', p.key ? p.key.slice(0,6)+'...'+p.key.slice(-4) : '(empty)');
    console.log('caps:     ', JSON.stringify(p.caps));
  }
}
ws.close();
