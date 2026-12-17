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

async function connectWS() {
  const wvPid = await adb(['shell', 'pidof', 'com.wanwan.pet']);
  await adb(['forward', '--remove-all']);
  await adb(['forward', 'tcp:9222', 'localabstract:webview_devtools_remote_' + wvPid]);
  const pages = await new Promise((r, j) => {
    http.get('http://127.0.0.1:9222/json', s => { let d = ''; s.on('data', c => d += c); s.on('end', () => r(JSON.parse(d))); }).on('error', j);
  });
  const page = pages.find(x => x.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.on('open', r));
  return ws;
}

function evalJS(ws, expression) {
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

// === Step 1: 杀掉 App ===
console.log('🛑 杀掉 App...');
await adb(['shell', 'am', 'force-stop', 'com.wanwan.pet']);
await new Promise(r => setTimeout(r, 500));

// === Step 2: 冷启动,注入后再让 normalizeProfile 跑 ===
console.log('🚀 冷启动 App...');
await adb(['shell', 'am', 'start', '-n', 'com.wanwan.pet/.MainActivity']);
await new Promise(r => setTimeout(r, 2500));

let ws = await connectWS();

// Step 2a: 先注入新档案(还没触发 normalizeProfile)
const raw = await evalJS(ws, "localStorage.getItem('wwp-profiles')");
let list = raw ? JSON.parse(raw) : [];
console.log('\n注入前 localStorage:');
for (const p of list) console.log(' ', p.id, p.model, 'provider='+p.provider);

// 强制重写:id=ip_mxqfcr18 那条 → provider=google-interactions,model=gemini-3.8-flash
const KEY = 'process.env.GCP_API_KEY || ''';
const newProfiles = [{
  id: 'ip_mxqfcr18',
  name: 'gemini-3.8-flash (Interactions API)',
  base: 'https://generativelanguage.googleapis.com',
  key: KEY,
  model: 'gemini-3.8-flash',       // ← 必须换!3.1-flash-lite 不支持 Interactions
  local: false,
  provider: 'google-interactions', // ← 关键!显式指定 Interactions
  caps: { tools: true, image: true, video: true, file: true, memory: true },
  embedModel: '',
  compact: false,
  disableThinking: false,
  historyLimit: 0,
  maxTokens: 0,
}];

await evalJS(ws, "localStorage.setItem('wwp-profiles', " + JSON.stringify(JSON.stringify(newProfiles)) + ")");
await evalJS(ws, "localStorage.setItem('wwp-activeProfile', 'ip_mxqfcr18')");

// 验证原始写入
const afterWrite = await evalJS(ws, "JSON.parse(localStorage.getItem('wwp-profiles'))[0]");
console.log('\n原始写入 localStorage 后:');
console.log('  provider:', afterWrite.provider);
console.log('  model:', afterWrite.model);

ws.close();

// === Step 3: reload,让 normalizeProfile 跑 ===
console.log('\n🔄 reload,让 normalizeProfile 校验...');
await adb(['shell', 'input', 'keyevent', 'KEYCODE_HOME']);
await new Promise(r => setTimeout(r, 300));
await adb(['shell', 'am', 'start', '-n', 'com.wanwan.pet/.MainActivity']);
await new Promise(r => setTimeout(r, 3000));

ws = await connectWS();

const afterReload = await evalJS(ws, "JSON.parse(localStorage.getItem('wwp-profiles'))[0]");
const activeAfter = await evalJS(ws, "localStorage.getItem('wwp-activeProfile')");
console.log('\nreload 后( normalizeProfile 已跑 ):');
console.log('  provider:', afterReload.provider, afterReload.provider === 'google-interactions' ? '✅' : '❌ 被覆盖!');
console.log('  model:', afterReload.model, afterReload.model === 'gemini-3.8-flash' ? '✅' : '❌ 被覆盖!');
console.log('  active:', activeAfter, activeAfter === 'ip_mxqfcr18' ? '✅' : '❌');

if (afterReload.provider !== 'google-interactions') {
  console.log('\n💥 normalizeProfile 又覆盖了!让我看 detectProvider 逻辑...');
}

ws.close();
console.log('\n完成!现在去手机说话看效果。');
