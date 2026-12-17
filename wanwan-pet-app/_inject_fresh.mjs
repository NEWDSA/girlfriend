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

const KEY = 'process.env.GCP_API_KEY || ''';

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

// ① 清空旧档案(如果有),只留 Interactions 这一份
const profile = {
  id: 'ip_interactions_01',
  name: 'gemini-3.8-flash (Interactions API)',
  base: 'https://generativelanguage.googleapis.com',
  key: KEY,
  model: 'gemini-3.8-flash',
  local: false,
  provider: 'google-interactions',     // ← 显式指定 Interactions
  caps: { tools: true, image: true, video: true, file: true, memory: true },
  embedModel: '',
  compact: false,
  disableThinking: false,
  historyLimit: 0,
  maxTokens: 0,
};

const list = [profile];
await evalJS("localStorage.setItem('wwp-profiles', " + JSON.stringify(JSON.stringify(list)) + ")");
await evalJS("localStorage.setItem('wwp-activeProfile', 'ip_interactions_01')");

// ② 验证,不 reload — 让 App 自然读
const after = await evalJS("JSON.stringify({ profiles: JSON.parse(localStorage.getItem('wwp-profiles')), active: localStorage.getItem('wwp-activeProfile') })");
console.log('✅ 注入完成:');
const j = JSON.parse(after);
console.log('  active:', j.active);
for (const p of j.profiles) {
  console.log('  model:', p.model, '| provider:', p.provider, '| base:', p.base);
  console.log('  key:', p.key?.slice(0, 6) + '...' + p.key?.slice(-4));
}

// ③ 让 App 重新读取档案 — 不 reload,走 brain.getProfiles() 的 store 路径
// 通过 window 上可能暴露的全局来触发,或者就什么都不做,等用户下次打开对话时自然读
ws.close();

console.log('\n现在去手机 App 设置 → AI 模型,应该能看到这份 Interactions 档案。');
console.log('然后跟晚晚说"写个贪吃蛇小游戏"。');
console.log('我立刻 hook 抓请求,验证 URL 是否真的走 /v1beta/interactions。');
