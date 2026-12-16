'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WebSocket } = require('ws');
const { DeviceLinkServer } = require('../desktop/link-server');

function waitFor(socket, predicate, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('waitFor timeout')), timeout);
    const onMessage = raw => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (!predicate(msg)) return;
      clearTimeout(timer);
      socket.off('message', onMessage);
      resolve(msg);
    };
    socket.on('message', onMessage);
  });
}

function openSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function jpegFrame() {
  const buf = Buffer.alloc(128, 0x5a);
  buf[0] = 0xff;
  buf[1] = 0xd8;
  return buf;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wanwan-link-test-'));
  const opened = [];
  const notifications = [];
  const pcCommands = [];
  const pcInput = {
    send: async command => { pcCommands.push(command); return { ok: true, message: 'ok' }; },
    releaseAll: async () => { pcCommands.push({ action: 'releaseAll' }); return { ok: true }; },
    cancel() {},
    stop() {},
  };
  const server = new DeviceLinkServer({
    app: { getPath: () => dir },
    shell: { openExternal: async url => { opened.push(url); } },
    Notification: class {
      static isSupported() { return true; }
      constructor(opts) { this.opts = opts; }
      show() { notifications.push(this.opts); }
    },
    showMain() {},
    pcInput,
    captureScreen: async () => ({ buffer: jpegFrame(), width: 1280, height: 720 }),
  });
  await server.listen(0);
  const port = server.server.address().port;
  server.state.port = port;
  const base = `http://127.0.0.1:${port}`;

  let code = await server.newPairCode();
  const bad = await fetch(base + '/v1/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: '000000', name: '测试手机' }),
  });
  assert.equal(bad.status, 403, '错误配对码必须拒绝');
  code = await server.newPairCode();
  assert.match(code.pairing.code, /^\d{6}$/);

  const pairRes = await fetch(base + '/v1/pair', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: code.pairing.code, name: '测试手机', model: 'Test Model' }),
  });
  const pair = await pairRes.json();
  assert.equal(pairRes.status, 200);
  assert.equal(pair.ok, true);
  assert.ok(pair.token.length >= 40);

  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'device-link.json'), 'utf8'));
  assert.ok(saved.devices[0].tokenHash);
  assert.ok(!JSON.stringify(saved).includes(pair.token), '令牌不得明文保存');

  const ws = await openSocket(`ws://127.0.0.1:${port}/v1/ws`);
  const readyPromise = waitFor(ws, m => m.type === 'ready');
  ws.send(JSON.stringify({ type: 'auth', deviceId: pair.deviceId, token: pair.token }));
  await readyPromise;
  assert.equal(server.status().devices[0].online, true, '鉴权后设备必须显示在线');

  const incomingTask = waitFor(ws, m => m.type === 'task' && m.action === 'phone.openUrl');
  const outbound = server.sendTask(pair.deviceId, 'phone.openUrl', { url: 'https://example.com/' });
  const task = await incomingTask;
  assert.equal(task.args.url, 'https://example.com/');
  ws.send(JSON.stringify({ type: 'task-result', id: task.id, ok: true, message: '已打开' }));
  assert.deepEqual(await outbound, { ok: true, message: '已打开' });

  const resultPromise = waitFor(ws, m => m.type === 'task-result' && m.id === 'incoming-1');
  ws.send(JSON.stringify({
    type: 'task', id: 'incoming-1', action: 'desktop.openUrl',
    args: { url: 'https://www.bilibili.com/' },
  }));
  const result = await resultPromise;
  assert.equal(result.ok, true);
  assert.equal(opened[0], 'https://www.bilibili.com/');

  const duplicatePromise = waitFor(ws, m => m.type === 'task-result' && m.id === 'incoming-1');
  ws.send(JSON.stringify({
    type: 'task', id: 'incoming-1', action: 'desktop.openUrl',
    args: { url: 'https://www.bilibili.com/' },
  }));
  const duplicate = await duplicatePromise;
  assert.equal(duplicate.duplicate, true);
  assert.equal(opened.length, 1, '重复任务不能再次打开网页');

  const notifyResult = waitFor(ws, m => m.type === 'task-result' && m.id === 'notify-1');
  ws.send(JSON.stringify({
    type: 'task', id: 'notify-1', action: 'desktop.notify',
    args: { title: '来自手机', body: '测试通知' },
  }));
  const notifyTaskResult = await notifyResult;
  assert.equal(notifyTaskResult.ok, true, JSON.stringify(notifyTaskResult));
  assert.equal(notifications.length, 1);

  const invalid = await server.sendTask(pair.deviceId, 'phone.openUrl', { url: 'javascript:alert(1)' });
  assert.equal(invalid.ok, false);
  const unsupported = await server.sendTask(pair.deviceId, 'desktop.run', { command: 'whoami' });
  assert.equal(unsupported.ok, false);

  const sourceFile = path.join(dir, 'small video.mp4');
  fs.writeFileSync(sourceFile, Buffer.alloc(4096, 7));
  const grant = server.files.createDownload(pair.deviceId, sourceFile, { name: 'small video.mp4' });
  const fileBase = `${base}${grant.url}`;
  const denied = await fetch(`${base}/v1/files/${grant.fileId}?grant=wrong`);
  assert.equal(denied.status, 403, '错误文件令牌必须拒绝');
  const rangeRes = await fetch(fileBase, { headers: { Range: 'bytes=0-99' } });
  assert.equal(rangeRes.status, 206);
  assert.equal((await rangeRes.arrayBuffer()).byteLength, 100);
  assert.match(rangeRes.headers.get('content-range'), /^bytes 0-99\/4096$/);
  const fullRes = await fetch(fileBase);
  assert.equal(fullRes.status, 200);
  assert.equal((await fullRes.arrayBuffer()).byteLength, 4096);

  const upload = server.files.createUpload(pair.deviceId, { name: '../../evil.mp4', size: 128, mime: 'video/mp4' });
  const putRes = await fetch(`${base}${upload.uploadUrl}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.alloc(128, 9),
  });
  assert.equal(putRes.status, 200);
  const uploaded = JSON.parse(await putRes.text());
  assert.equal(uploaded.ok, true);
  assert.ok(!uploaded.file.path, 'HTTP 响应不得泄露电脑绝对路径');
  assert.equal(path.basename(server.files.openPath(upload.fileId)).includes('..'), false);

  const badUpload = server.files.createUpload(pair.deviceId, { name: 'bad.bin', size: 128 });
  const badPut = await fetch(`${base}${badUpload.uploadUrl}`, {
    method: 'PUT', body: Buffer.alloc(64),
  });
  assert.equal(badPut.status, 400, '上传字节数与声明不符必须失败');

  const relayPage = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'presentation-sync');
  ws.send(JSON.stringify({ type: 'relay', kind: 'presentation-sync', payload: { page: 3 } }));
  await relayPage;

  // ---- 手机投屏：会话下发、帧鉴权、快照/MJPEG、状态与停止 ----
  const mirrorTaskPromise = waitFor(ws, m => m.type === 'task' && m.action === 'phone.mirrorStart');
  const mirrorStartPromise = server.sendTask(pair.deviceId, 'phone.mirrorStart', { fps: 10, maxWidth: 540 });
  const mirrorTask = await mirrorTaskPromise;
  assert.ok(mirrorTask.args.uploadToken.length >= 20, '必须下发独立推流令牌');
  assert.match(mirrorTask.args.uploadUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1\/mirror\/dev_[a-f0-9]+\/frame$/);
  const startHistory = server.status().history.find(h => h.id === mirrorTask.id);
  assert.ok(startHistory, '任务历史应记录投屏开始');
  assert.equal(startHistory.args.uploadToken, undefined, '推流令牌不得写入历史');
  assert.equal(startHistory.args.uploadUrl, undefined, '上报地址也不必持久化');
  ws.send(JSON.stringify({ type: 'task-result', id: mirrorTask.id, ok: true, message: '等待授权' }));
  assert.equal((await mirrorStartPromise).ok, true);

  let mirrors = server.status().mirrors;
  assert.equal(mirrors.length, 1);
  assert.equal(mirrors[0].state, 'waiting');
  assert.match(mirrors[0].streamUrl, /\/stream\?grant=/);

  const reused = server.mirror.create(pair.deviceId, 'http://127.0.0.1:' + port);
  assert.equal(reused.uploadToken, mirrorTask.args.uploadToken, '等待授权期间重复开始必须复用推流令牌');
  assert.equal(reused.grant, server.mirror.get(pair.deviceId).grant, '重复开始不得使正在播放的观看地址失效');

  const jpeg = Buffer.alloc(256, 0x5a);
  jpeg[0] = 0xff; jpeg[1] = 0xd8;
  const badFrame = await fetch(mirrorTask.args.uploadUrl, {
    method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-WW-Mirror-Token': 'wrong' }, body: jpeg,
  });
  assert.equal(badFrame.status, 403, '错误推流令牌必须拒绝');

  const frameRes = await fetch(`${mirrorTask.args.uploadUrl}?w=540&h=960`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', 'X-WW-Mirror-Token': mirrorTask.args.uploadToken },
    body: jpeg,
  });
  assert.equal(frameRes.status, 200);
  assert.equal((await frameRes.json()).ok, true);
  mirrors = server.status().mirrors;
  assert.equal(mirrors[0].state, 'streaming');
  assert.equal(mirrors[0].width, 540);
  assert.equal(mirrors[0].height, 960);
  assert.equal(mirrors[0].frames, 1);

  const snapUrl = mirrors[0].snapshotUrl;
  const snap = await fetch(snapUrl);
  assert.equal(snap.status, 200);
  assert.equal(snap.headers.get('content-type'), 'image/jpeg');
  assert.equal((await snap.arrayBuffer()).byteLength, jpeg.length);
  const snapDenied = await fetch(snapUrl.replace(/grant=[^&]+/, 'grant=wrong'));
  assert.equal(snapDenied.status, 403, '错误观看 grant 必须拒绝');

  const streamController = new AbortController();
  const streamRes = await fetch(mirrors[0].streamUrl, { signal: streamController.signal });
  assert.match(streamRes.headers.get('content-type'), /multipart\/x-mixed-replace/);
  const reader = streamRes.body.getReader();
  const firstChunk = await reader.read();
  const textChunk = Buffer.from(firstChunk.value).toString('latin1');
  assert.match(textChunk, /image\/jpeg/);
  streamController.abort();

  // ---- 远程触控：未授权拒绝、状态同步、坐标校验、真实指令与回执 ----
  const controlDenied = await server.sendControl(pair.deviceId, 'tap', { x: 0.5, y: 0.5 });
  assert.equal(controlDenied.ok, false);
  assert.equal(controlDenied.error, 'accessibility-disabled');

  const controlAck = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'control-status');
  ws.send(JSON.stringify({
    type: 'relay', kind: 'control-status', payload: { enabled: true, connected: true },
  }));
  await controlAck;
  assert.deepEqual(server.status().devices[0].control, { enabled: true, connected: true });

  server.mirror.noteStatus(pair.deviceId, 'waiting', '');
  const mirrorInactive = await server.sendControl(pair.deviceId, 'tap', { x: 0.5, y: 0.5 });
  assert.equal(mirrorInactive.error, 'mirror-inactive', '没有实时画面时禁止盲操作');

  // 模拟手机上报首帧后进入可触控状态。
  const controlFrame = await fetch(`${mirrorTask.args.uploadUrl}?w=540&h=960`, {
    method: 'POST',
    headers: { 'Content-Type': 'image/jpeg', 'X-WW-Mirror-Token': mirrorTask.args.uploadToken },
    body: jpeg,
  });
  assert.equal(controlFrame.status, 200);

  const badPoint = await server.sendControl(pair.deviceId, 'tap', { x: 1.4, y: 0.5 });
  assert.equal(badPoint.error, 'bad-control-args');
  const badKey = await server.sendControl(pair.deviceId, 'key', { key: 'home;rm' });
  assert.equal(badKey.error, 'bad-control-args');

  const tapPromise = waitFor(ws, m => m.type === 'control' && m.action === 'tap');
  const tapResultPromise = server.sendControl(pair.deviceId, 'tap', { x: 0.1234567, y: 0.8 });
  const tapMsg = await tapPromise;
  assert.equal(tapMsg.args.x, 0.12346, '坐标应归一化并限制精度');
  ws.send(JSON.stringify({ type: 'control-result', requestId: tapMsg.requestId, ok: true, message: '操作已执行' }));
  assert.equal((await tapResultPromise).ok, true);

  const swipePromise = waitFor(ws, m => m.type === 'control' && m.action === 'swipe');
  const swipeResultPromise = server.sendControl(pair.deviceId, 'swipe', {
    x1: 0.5, y1: 0.7, x2: 0.5, y2: 0.2, duration: 5000,
  });
  const swipeMsg = await swipePromise;
  assert.equal(swipeMsg.args.duration, 3000, '滑动时长必须限制');
  ws.send(JSON.stringify({ type: 'control-result', requestId: swipeMsg.requestId, ok: false, message: '手势被系统取消' }));
  const swipeResult = await swipeResultPromise;
  assert.equal(swipeResult.ok, false);
  assert.match(swipeResult.message, /取消/);

  const textPromise = waitFor(ws, m => m.type === 'control' && m.action === 'text');
  const textResultPromise = server.sendControl(pair.deviceId, 'text', { text: '你好，晚晚', submit: true });
  const textMsg = await textPromise;
  assert.equal(textMsg.args.text, '你好，晚晚');
  assert.equal(textMsg.args.submit, true);
  ws.send(JSON.stringify({ type: 'control-result', requestId: textMsg.requestId, ok: true }));
  assert.equal((await textResultPromise).ok, true);

  const replacePromise = waitFor(ws, m => m.type === 'control' && m.action === 'text');
  const replaceResultPromise = server.sendControl(pair.deviceId, 'text', { text: '', mode: 'replace' });
  const replaceMsg = await replacePromise;
  assert.equal(replaceMsg.args.mode, 'replace');
  assert.equal(replaceMsg.args.text, '');
  ws.send(JSON.stringify({ type: 'control-result', requestId: replaceMsg.requestId, ok: true }));
  assert.equal((await replaceResultPromise).ok, true, '替换模式允许清空输入框');

  const navPromise = waitFor(ws, m => m.type === 'control' && m.action === 'key' && m.args.key === 'down');
  const navResultPromise = server.sendControl(pair.deviceId, 'key', { key: 'down' });
  const navMsg = await navPromise;
  ws.send(JSON.stringify({ type: 'control-result', requestId: navMsg.requestId, ok: false, message: '当前焦点不支持方向导航' }));
  assert.equal((await navResultPromise).ok, false, '方向键不被系统接受时必须如实返回失败');

  const statsAck = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'mirror-stats');
  ws.send(JSON.stringify({ type: 'relay', kind: 'mirror-stats', payload: { actualFps: 14.2, lastFrameBytes: 12345 } }));
  await statsAck;
  assert.equal(server.mirror.get(pair.deviceId).actualFps, 14.2);
  assert.equal(server.mirror.get(pair.deviceId).lastFrameBytes, 12345);

  const settingsTaskPromise = waitFor(ws, m => m.type === 'task' && m.action === 'phone.openControlSettings');
  const settingsPromise = server.sendTask(pair.deviceId, 'phone.openControlSettings', {});
  const settingsTask = await settingsTaskPromise;
  ws.send(JSON.stringify({ type: 'task-result', id: settingsTask.id, ok: true }));
  assert.equal((await settingsPromise).ok, true);

  const mirrorSizeAck = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'mirror-status');
  ws.send(JSON.stringify({
    type: 'relay', kind: 'mirror-status',
    payload: { state: 'streaming', message: '', width: 720, height: 1280 },
  }));
  await mirrorSizeAck;
  assert.equal(server.status().mirrors[0].width, 720);
  assert.equal(server.status().mirrors[0].height, 1280);
  assert.equal(server.status().mirrors[0].error, '', '正常推流尺寸不得进入错误字段');

  const legacySizeAck = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'mirror-status');
  ws.send(JSON.stringify({
    type: 'relay', kind: 'mirror-status', payload: { state: 'streaming', message: '960x2132' },
  }));
  await legacySizeAck;
  assert.equal(server.status().mirrors[0].width, 960, '旧 APK 的尺寸文本仍应兼容');
  assert.equal(server.status().mirrors[0].height, 2132);
  assert.equal(server.status().mirrors[0].error, '');

  const mirrorStatusAck = waitFor(ws, m => m.type === 'relay-ack' && m.kind === 'mirror-status');
  ws.send(JSON.stringify({
    type: 'relay', kind: 'mirror-status', payload: { state: 'error', message: 'user-denied' },
  }));
  await mirrorStatusAck;
  assert.equal(server.status().mirrors[0].state, 'error');
  assert.equal(server.status().mirrors[0].error, 'user-denied');

  const stopTaskPromise = waitFor(ws, m => m.type === 'task' && m.action === 'phone.mirrorStop');
  const stopPromise = server.sendTask(pair.deviceId, 'phone.mirrorStop', {});
  const stopTask = await stopTaskPromise;
  assert.equal(server.status().mirrors.length, 0, '停止后会话必须立即移除');
  ws.send(JSON.stringify({ type: 'task-result', id: stopTask.id, ok: true }));
  assert.equal((await stopPromise).ok, true);

  // ---- 手机反向控制电脑：画面授权、参数校验、键鼠回执与停止 ----
  const pcInactive = await new Promise(resolve => {
    const requestId = 'pc-inactive';
    const onMessage = raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== 'pc-control-result' || msg.requestId !== requestId) return;
      ws.off('message', onMessage);
      resolve(msg);
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ type: 'pc-control', requestId, action: 'click', args: { x: 0.5, y: 0.5 } }));
  });
  assert.equal(pcInactive.ok, false, '没有电脑画面时禁止盲操作');
  const releaseInactivePromise = waitFor(ws, m => m.type === 'pc-control-result' && m.requestId === 'pc-release-inactive');
  ws.send(JSON.stringify({ type: 'pc-control', requestId: 'pc-release-inactive', action: 'releaseAll', args: {} }));
  assert.equal((await releaseInactivePromise).ok, true, '画面未就绪时仍必须允许释放按键');

  const pcScreenPromise = waitFor(ws, m => m.type === 'pc-screen' && m.state?.streamUrl);
  const pcStartTaskResult = waitFor(ws, m => m.type === 'task-result' && m.id === 'pc-start-1');
  ws.send(JSON.stringify({
    type: 'task', id: 'pc-start-1', action: 'desktop.pcControlStart', args: { fps: 8, maxWidth: 1280 },
  }));
  const pcScreenMsg = await pcScreenPromise;
  assert.match(pcScreenMsg.state.streamUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1\/pc-control\/dev_[a-f0-9]+\/stream\?grant=/);
  assert.equal((await pcStartTaskResult).ok, true, '开始控制任务必须由电脑执行成功');
  await new Promise(resolve => setTimeout(resolve, 120));
  let pcScreens = server.status().pcScreens;
  assert.equal(pcScreens.length, 1);
  assert.equal(pcScreens[0].state, 'streaming');
  assert.equal(pcScreens[0].width, 1280);
  assert.equal(pcScreens[0].height, 720);
  const originalPcGrant = server.pc.get(pair.deviceId).grant;
  server.pc.start(pair.deviceId, { fps: 20, maxWidth: 1600, quality: 80 });
  assert.equal(server.pc.get(pair.deviceId).fps, 20, '会话中应能调整目标帧率');
  assert.equal(server.pc.get(pair.deviceId).maxWidth, 1600, '会话中应能调整采集宽度');
  assert.equal(server.pc.get(pair.deviceId).grant, originalPcGrant, '调档不得更换观看 grant');

  const pcSnap = await fetch(pcScreens[0].snapshotUrl);
  assert.equal(pcSnap.status, 200);
  const pcDenied = await fetch(pcScreens[0].snapshotUrl.replace(/grant=[^&]+/, 'grant=wrong'));
  assert.equal(pcDenied.status, 403);

  const badPc = await new Promise(resolve => {
    const requestId = 'pc-bad';
    const onMessage = raw => {
      const msg = JSON.parse(raw.toString());
      if (msg.type !== 'pc-control-result' || msg.requestId !== requestId) return;
      ws.off('message', onMessage);
      resolve(msg);
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ type: 'pc-control', requestId, action: 'run-command', args: { command: 'whoami' } }));
  });
  assert.equal(badPc.ok, false, '非白名单电脑指令必须拒绝');

  const pcClickPromise = waitFor(ws, m => m.type === 'pc-control-result' && m.requestId === 'pc-click-1');
  ws.send(JSON.stringify({
    type: 'pc-control', requestId: 'pc-click-1', action: 'click',
    args: { x: 0.25, y: 0.75, button: 'left', double: true },
  }));
  const pcClick = await pcClickPromise;
  assert.equal(pcClick.ok, true, JSON.stringify(pcClick));
  const clickIndex = pcCommands.findIndex(c => c.action === 'click');
  assert.ok(clickIndex >= 0);
  assert.deepEqual(pcCommands[clickIndex], { action: 'click', x: 0.25, y: 0.75, button: 'left', count: 2 });

  const pcTextPromise = waitFor(ws, m => m.type === 'pc-control-result' && m.requestId === 'pc-text-1');
  ws.send(JSON.stringify({
    type: 'pc-control', requestId: 'pc-text-1', action: 'text', args: { text: '你好，晚晚' },
  }));
  assert.equal((await pcTextPromise).ok, true);
  assert.ok(pcCommands.some(c => c.action === 'text' && c.text === '你好，晚晚'));

  const pcKeyPromise = waitFor(ws, m => m.type === 'pc-control-result' && m.requestId === 'pc-key-1');
  ws.send(JSON.stringify({
    type: 'pc-control', requestId: 'pc-key-1', action: 'key', args: { key: 'c', modifiers: ['ctrl'] },
  }));
  assert.equal((await pcKeyPromise).ok, true);
  const ctrlC = pcCommands.find(c => c.action === 'key' && c.vk === 0x43);
  assert.deepEqual(ctrlC.mods, [0x11]);

  ws.send(JSON.stringify({ type: 'pc-control', requestId: 'move-new', action: 'move', noAck: true, seq: 2, args: { x: 0.4, y: 0.6 } }));
  ws.send(JSON.stringify({ type: 'pc-control', requestId: 'move-old', action: 'move', noAck: true, seq: 1, args: { x: 0.1, y: 0.1 } }));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(pcCommands.some(c => c.action === 'move' && c.x === 0.4), '最新移动必须执行');
  assert.ok(!pcCommands.some(c => c.action === 'move' && c.x === 0.1), '旧序号移动必须丢弃');

  const pcStopTaskResult = waitFor(ws, m => m.type === 'task-result' && m.id === 'pc-stop-1');
  ws.send(JSON.stringify({ type: 'task', id: 'pc-stop-1', action: 'desktop.pcControlStop', args: {} }));
  const pcRemoved = await waitFor(ws, m => m.type === 'pc-screen' && m.state?.removed === true);
  assert.equal(pcRemoved.state.deviceId, pair.deviceId);
  assert.equal((await pcStopTaskResult).ok, true, '停止控制任务必须成功');
  assert.equal(server.status().pcScreens.length, 0, '手机停止后电脑画面会话必须移除');
  ws.send(JSON.stringify({ type: 'task-result', id: 'pc-stop-1', ok: true }));

  const unauthed = new WebSocket(`ws://127.0.0.1:${port}/v1/ws`);
  await new Promise(resolve => unauthed.once('open', resolve));
  const closed = new Promise(resolve => unauthed.once('close', (code) => resolve(code)));
  unauthed.send(JSON.stringify({ type: 'auth', deviceId: pair.deviceId, token: 'wrong' }));
  assert.equal(await closed, 4003);

  ws.close();
  await server.shutdown();
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('device-link protocol: PASS (pair/auth/tasks/dedup/validation/mirror/phone-control-pc)');
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
