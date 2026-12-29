'use strict';

// 可信设备免配对码（一期）回归测试。
// 覆盖：挑战 → 签名 → 换短时 token、错签拒绝、nonce 重放拒绝、撤销立即失效、
//       token 过期拒绝、免码总开关关闭回退、权限开关生效、状态持久化不丢字段。

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { DeviceLinkServer } = require('../desktop/link-server');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wanwan-trusted-'));
const app = {
  getPath: () => tmpDir,
  getAppPath: () => tmpDir,
  isPackaged: false,
};

const server = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });

// 与安卓端一致的算法：EC P-256 + SHA256withECDSA，签名 DER 编码。
const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', {
  namedCurve: 'prime256v1',
});
const publicKeyB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const sign = payload => crypto.sign('sha256', Buffer.from(payload, 'utf8'), { key: privateKey, dsaEncoding: 'der' }).toString('base64');

const digest = token => crypto.createHash('sha256').update(String(token)).digest('hex');

// 直接调用内部方法更稳定：绕过 readJson 的异步与 socket 依赖。
function call(method, body) {
  let out = null;
  const res = { writeHead() {}, end(chunk) { out = chunk ? JSON.parse(chunk.toString('utf8')) : null; } };
  server[method]({ socket: { remoteAddress: '127.0.0.1' } }, res, body || {});
  return out;
}

(async () => {
  // ---- 1. 配对时交换公钥 → 设备成为可信设备 ----
  server.state.enabled = true;
  server.pairCode = '123456';
  server.pairExpiresAt = Date.now() + 60_000;
  const paired = call('pair', { code: '123456', name: '测试手机', model: 'Pixel', platform: 'phone', publicKey: publicKeyB64 });
  assert.equal(paired.ok, true, '配对应成功');
  assert.equal(paired.trusted, true, '交换公钥后应标记为可信设备');
  assert.ok(paired.publicKeyFingerprint && paired.publicKeyFingerprint.length === 16, '应返回公钥指纹');
  const deviceId = paired.deviceId;
  const longToken = paired.token;

  const device = server.state.devices.find(d => d.id === deviceId);
  assert.equal(device.platform, 'phone', 'platform 不应再写死成 android');
  assert.equal(device.publicKey, publicKeyB64, '公钥应被登记');

  // ---- 2. 挑战 → 签名 → 换短时 token ----
  const challenge = call('trustedChallenge', { deviceId });
  assert.equal(challenge.ok, true, '可信设备应能取到挑战值');
  assert.ok(challenge.nonce, '挑战值非空');

  const connect = call('trustedConnect', { deviceId, nonce: challenge.nonce, signature: sign(challenge.nonce) });
  assert.equal(connect.ok, true, '签名正确应换到短时 token');
  assert.ok(connect.token, '应返回短时 token');
  assert.ok(connect.expiresAt > Date.now(), '短时 token 有效期在未来');

  // 短时 token 能通过敏感接口鉴权
  const url = new URL('http://127.0.0.1:47820/v1/mcp/call');
  const req = headers => ({ headers });
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer ' + connect.token }), url, { requireToken: true }),
    true,
    '短时 token 应能通过 MCP 鉴权',
  );
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer ' + longToken }), url, { requireToken: true }),
    true,
    '长期 token 仍然有效',
  );
  assert.equal(
    server.authorizeDevice(req({}), url, { requireToken: true }),
    false,
    '无 token 仍必须 401',
  );

  // ---- 3. 错签拒绝 ----
  const ch2 = call('trustedChallenge', { deviceId });
  const badSign = call('trustedConnect', { deviceId, nonce: ch2.nonce, signature: sign('something-else') });
  assert.equal(badSign.ok, false, '错误签名必须拒绝');
  assert.equal(badSign.error, 'bad-signature', '错误签名应返回 bad-signature');

  // ---- 4. nonce 重放拒绝 ----
  const ch3 = call('trustedChallenge', { deviceId });
  const first = call('trustedConnect', { deviceId, nonce: ch3.nonce, signature: sign(ch3.nonce) });
  assert.equal(first.ok, true, '第一次使用 nonce 应成功');
  const replay = call('trustedConnect', { deviceId, nonce: ch3.nonce, signature: sign(ch3.nonce) });
  assert.equal(replay.ok, false, 'nonce 不能重放');
  assert.equal(replay.error, 'bad-or-expired-nonce', '重放应返回 bad-or-expired-nonce');

  // ---- 5. 过期 token 拒绝 ----
  const sessionHash = digest(first.token);
  const session = server.sessions.get(sessionHash);
  assert.ok(session, '短时 token 应进入会话表');
  session.expiresAt = Date.now() - 1000;
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer ' + first.token }), url, { requireToken: true }),
    false,
    '过期短时 token 必须拒绝',
  );

  // ---- 6. 撤销后立即失效 ----
  const ch4 = call('trustedChallenge', { deviceId });
  const before = call('trustedConnect', { deviceId, nonce: ch4.nonce, signature: sign(ch4.nonce) });
  assert.equal(before.ok, true, '撤销前应能换到 token');
  server.removeDevice(deviceId);
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer ' + before.token }), url, { requireToken: true }),
    false,
    '撤销后短时 token 必须失效',
  );
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer ' + longToken }), url, { requireToken: true }),
    false,
    '撤销后长期 token 也必须失效',
  );
  const afterRemove = call('trustedChallenge', { deviceId });
  assert.equal(afterRemove.ok, false, '撤销后不能再取挑战值');

  // ---- 7. 免码总开关关闭 → 回退到 6 位码 ----
  server.state.devices.push({
    id: 'dev_switch',
    tokenHash: digest('tok-switch'),
    name: '开关测试机',
    model: '',
    platform: 'phone',
    trustId: 'dev_switch',
    publicKey: publicKeyB64,
    publicKeyFingerprint: 'abc',
    permissions: { tasks: true, mcp: true, files: true, control: true },
    revoked: false,
    tokenVersion: 1,
    pairedAt: Date.now(),
    lastSeen: 0,
  });
  server.setTrustOptions({ autoConnect: false });
  const blocked = call('trustedChallenge', { deviceId: 'dev_switch' });
  assert.equal(blocked.ok, false, '关闭免码开关后不能再取挑战值');
  assert.equal(blocked.error, 'trusted-disabled', '应返回 trusted-disabled');
  server.setTrustOptions({ autoConnect: true });

  // ---- 8. 权限开关生效 ----
  const devSwitch = server.state.devices.find(d => d.id === 'dev_switch');
  server.setTrustOptions({ permissions: { dev_switch: { mcp: false } } });
  assert.equal(devSwitch.permissions.mcp, false, 'MCP 权限应被关闭');
  assert.equal(devSwitch.permissions.tasks, true, '其他权限不受影响');
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer tok-switch' }), url, { requireToken: true, permission: 'mcp' }),
    false,
    '关闭 MCP 权限后 MCP 接口必须拒绝',
  );
  assert.equal(
    server.authorizeDevice(req({ authorization: 'Bearer tok-switch' }), url, { requireToken: true, permission: 'tasks' }),
    true,
    '任务权限仍然放行',
  );

  // ---- 9. 状态持久化不丢字段 ----
  server.save();
  const saved = JSON.parse(fs.readFileSync(server.file, 'utf8'));
  const savedSwitch = saved.devices.find(d => d.id === 'dev_switch');
  assert.ok(savedSwitch.publicKey, '公钥必须被持久化');
  assert.ok(savedSwitch.publicKeyFingerprint, '指纹必须被持久化');
  assert.ok(savedSwitch.permissions, '权限必须被持久化');
  assert.equal(savedSwitch.platform, 'phone', 'platform 必须被持久化');
  assert.equal(saved.trustedAutoConnect, true, '免码开关必须被持久化');

  const reloaded = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });
  const back = reloaded.state.devices.find(d => d.id === 'dev_switch');
  assert.ok(back && back.publicKey, '重启后公钥不能丢');
  assert.equal(back.permissions.mcp, false, '重启后权限不能丢');
  assert.equal(back.tokenVersion, 1, '重启后 tokenVersion 不能丢');

  // ---- 10. 未登记公钥的设备不能走免码 ----
  server.pairCode = '654321';
  server.pairExpiresAt = Date.now() + 60_000;
  const legacy = call('pair', { code: '654321', name: '老设备', platform: 'phone' });
  assert.equal(legacy.ok, true, '不带公钥也应能配对（回退旧流程）');
  assert.equal(legacy.trusted, false, '不带公钥的设备不是可信设备');
  const legacyChallenge = call('trustedChallenge', { deviceId: legacy.deviceId });
  assert.equal(legacyChallenge.ok, false, '没有公钥的设备不能免码');
  assert.equal(legacyChallenge.error, 'not-trusted', '应返回 not-trusted');

  // ---- 11. 真实 HTTP 链路：路由、请求体、响应体 ----
  const httpServer = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });
  await httpServer.listen(0);
  const httpPort = httpServer.server.address().port;
  httpServer.state.port = httpPort;
  const httpBase = `http://127.0.0.1:${httpPort}`;
  const postJson = async (p, body) => {
    const res = await fetch(httpBase + p, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    });
    return { status: res.status, data: await res.json() };
  };

  const httpCode = await httpServer.newPairCode();
  const httpPair = await postJson('/v1/pair', {
    code: httpCode.pairing.code, name: 'HTTP手机', platform: 'phone', publicKey: publicKeyB64,
  });
  assert.equal(httpPair.status, 200, 'HTTP 配对应成功');
  assert.equal(httpPair.data.trusted, true, 'HTTP 配对后应为可信设备');

  const httpChallenge = await postJson('/v1/trusted-challenge', { deviceId: httpPair.data.deviceId });
  assert.equal(httpChallenge.status, 200, 'HTTP 挑战接口应返回 200');
  assert.ok(httpChallenge.data.nonce, 'HTTP 挑战接口应返回 nonce');

  const httpConnect = await postJson('/v1/trusted-connect', {
    deviceId: httpPair.data.deviceId,
    nonce: httpChallenge.data.nonce,
    signature: sign(httpChallenge.data.nonce),
  });
  assert.equal(httpConnect.status, 200, 'HTTP 免码连接应返回 200');
  assert.ok(httpConnect.data.token, 'HTTP 免码连接应返回 token');

  // 短时 token 能打开 MCP 接口（这里只验鉴权，不要求 MCP 已注册）
  const mcpRes = await fetch(`${httpBase}/v1/mcp/tools?token=${encodeURIComponent(httpConnect.data.token)}`);
  assert.notEqual(mcpRes.status, 401, '短时 token 访问 MCP 不应被 401');

  const noToken = await fetch(`${httpBase}/v1/mcp/tools`);
  assert.equal(noToken.status, 401, '无 token 访问 MCP 仍必须 401');

  // 撤销后立刻失效
  httpServer.removeDevice(httpPair.data.deviceId);
  const afterRevoke = await fetch(`${httpBase}/v1/mcp/tools?token=${encodeURIComponent(httpConnect.data.token)}`);
  assert.equal(afterRevoke.status, 401, '撤销后短时 token 必须 401');

  await httpServer.stop();

  // ---- 12. 局域网发现（UDP 广播） ----
  const dgram = require('node:dgram');
  const probe = dgram.createSocket('udp4');
  const discoveryPort = await new Promise(resolve => {
    probe.bind(0, '127.0.0.1', () => {
      const p = probe.address().port;
      probe.close(() => resolve(p));
    });
  });
  const disc = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {}, discoveryPort });
  disc.state.port = 47820;
  disc.startDiscovery();
  await new Promise(r => setTimeout(r, 120));

  const client = dgram.createSocket('udp4');
  const reply = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 2500);
    client.on('message', msg => { clearTimeout(timer); resolve(JSON.parse(msg.toString('utf8'))); });
    client.send(Buffer.from('DAFEIYU_DISCOVER_v1'), discoveryPort, '127.0.0.1');
  });
  client.close();
  disc.stopDiscovery();

  assert.ok(reply, '发现请求应收到回应');
  assert.equal(reply.ok, true, '发现回应应标记成功');
  assert.equal(reply.protocol, 'dafeiyu-link-discovery', '发现回应协议名不正确');
  assert.equal(typeof reply.tcpPort, 'number', '发现回应应带上 TCP 端口');
  assert.ok(Array.isArray(reply.devices), '发现回应应带设备列表');
  assert.ok(!JSON.stringify(reply).includes(publicKeyB64), '发现回应不得包含公钥原文');
  assert.ok(!JSON.stringify(reply).includes(longToken), '发现回应不得包含 token');

  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log('trusted-connect: 51 assertions passed');
})().catch(err => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.error(err);
  process.exit(1);
});
