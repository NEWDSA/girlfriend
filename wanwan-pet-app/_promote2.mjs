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
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true, timeout: 15000 } }));
  });
}

// 等 App 加载完
await new Promise(r => setTimeout(r, 2000));

const raw = await evalJS("localStorage.getItem('wwp-profiles')");
const active = await evalJS("localStorage.getItem('wwp-activeProfile')");
console.log('activeProfile:', active);
if (!raw) {
  console.log('profiles: EMPTY!');
  ws.close();
  process.exit(1);
}
let list = JSON.parse(raw);
console.log('profiles count:', list.length);
for (const p of list) {
  console.log('\nid:', p.id, p.id === active ? '← ACTIVE' : '');
  console.log('  model:', p.model);
  console.log('  provider:', p.provider);
  console.log('  base:', p.base);
  console.log('  key:', p.key ? p.key.slice(0,6)+'...'+p.key.slice(-4) : '(empty)');
}

// 自动升级:generativelanguage.googleapis.com 的档案 → provider=google-interactions + gemini-3.8-flash
let changed = false;
for (const p of list) {
  if (p.base && p.base.includes('generativelanguage.googleapis.com')) {
    if (p.provider !== 'google-interactions') {
      console.log('\n→ provider 从', p.provider, '升级为 google-interactions');
      p.provider = 'google-interactions';
      changed = true;
    }
    if (!p.model.includes('3.8') && !p.model.includes('3-flash-preview')) {
      console.log('→ model 从', p.model, '升级为 gemini-3.8-flash');
      p.model = 'gemini-3.8-flash';
      changed = true;
    }
    p.name = 'gemini-3.8-flash (Interactions API)';
  }
}

if (changed) {
  console.log('\n写入 localStorage...');
  await evalJS("localStorage.setItem('wwp-profiles', " + JSON.stringify(JSON.stringify(list)) + ")");
  // 确保 active 是这份
  const firstId = list.find(p => p.base?.includes('generativelanguage.googleapis.com'))?.id;
  if (firstId) {
    await evalJS("localStorage.setItem('wwp-activeProfile', '" + firstId + "')");
    console.log('→ active 设为:', firstId);
  }
  console.log('reload...');
  await evalJS("location.reload()");
  await new Promise(r => setTimeout(r, 3000));

  // reload 后验证
  const verifyRaw = await evalJS("localStorage.getItem('wwp-profiles')");
  const verifyActive = await evalJS("localStorage.getItem('wwp-activeProfile')");
  const vlist = verifyRaw ? JSON.parse(verifyRaw) : [];
  console.log('\n=== reload 后验证 ===');
  console.log('active:', verifyActive);
  for (const p of vlist) console.log(' ', p.id, '|', p.model, '| provider=' + p.provider);
}

ws.close();
console.log('\n✅ 完成!现在去手机跟晚晚说"写个贪吃蛇",我立刻 hook 抓请求。');
