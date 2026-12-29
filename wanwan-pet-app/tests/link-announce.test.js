'use strict';

// 桌面端主动发现（announce）回归测试。
// 覆盖：Windows/Linux/macOS 路由表解析、announce 目标推导与噪音过滤、
//       实际发包行为（单播网关 + 广播）、报文内容与生命周期。

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  LinkDiscovery,
  announceTargets,
  broadcastAddress,
  parseWindowsRoutePrint,
  parseLinuxRoutes,
  parseNetstatInet,
  isIPv4,
} = require('../desktop/link-discovery');
const { DeviceLinkServer } = require('../desktop/link-server');

(async () => {
  // ---- 1. Windows route print -4 解析 ----
  const winRoute = `
===========================================================================
接口列表
 12...b0 47 e9 54 5f c0 ......Intel(R) Wi-Fi 6E AX211 160MHz
  1...........................Software Loopback Interface 1
===========================================================================

IPv4 路由表
===========================================================================
活动路由:
网络目标        网络掩码          网关       接口   跃点数
          0.0.0.0          0.0.0.0     192.168.43.1     192.168.43.128     35
      192.168.43.0    255.255.255.0            在链路上      192.168.43.128    291
     192.168.43.128    255.255.255.255            在链路上      192.168.43.128    291
     192.168.43.255    255.255.255.255            在链路上      192.168.43.128    291
        127.0.0.0        255.0.0.0            在链路上         127.0.0.1    331
      169.254.0.0    255.255.0.0            在链路上      169.254.195.156    291
      224.0.0.0        240.0.0.0            在链路上      192.168.43.128    291
===========================================================================
`;
  const win = parseWindowsRoutePrint(winRoute);
  assert.equal(win.defaultGateways.length, 1, '应解析出 1 个默认网关');
  assert.equal(win.defaultGateways[0].gateway, '192.168.43.1', '默认网关应是热点手机地址');
  assert.equal(win.defaultGateways[0].interfaceAddress, '192.168.43.128', '应记录网关所在接口地址');
  const winSubnet = win.subnets.find(s => s.network === '192.168.43.0');
  assert.ok(winSubnet, '应解析出热点网段 192.168.43.0/24');
  assert.equal(winSubnet.mask, '255.255.255.0');
  assert.ok(!win.subnets.some(s => s.mask === '255.255.255.255'), '主机路由不应算进子网');

  // ---- 2. announce 目标推导 + 噪音过滤 ----
  const targets = announceTargets(win);
  const addr = t => t.address;
  assert.ok(targets.some(t => addr(t) === '192.168.43.1' && t.kind === 'gateway'), '必须包含网关单播目标');
  assert.ok(targets.some(t => addr(t) === '192.168.43.255' && t.kind === 'subnet-broadcast'), '必须包含子网广播目标');
  assert.ok(targets.some(t => addr(t) === '255.255.255.255' && t.kind === 'global-broadcast'), '必须包含全局广播目标');
  assert.ok(!targets.some(t => addr(t).startsWith('127.')), '回环网段不应作为目标');
  assert.ok(!targets.some(t => addr(t).startsWith('169.254.')), '链路本地不应作为目标');
  assert.ok(!targets.some(t => addr(t).startsWith('224.')), '多播网段不应作为目标');
  assert.ok(!targets.some(t => addr(t).startsWith('239.')), '多播段广播地址 239.255.255.255 不应作为目标');

  // 网关缺失时仍有兜底目标
  const noGw = announceTargets({ defaultGateways: [], subnets: [] });
  assert.equal(noGw.length, 1, '无路由信息时至少有全局广播兜底');
  assert.equal(noGw[0].address, '255.255.255.255');

  // ---- 3. 广播地址计算 ----
  assert.equal(broadcastAddress('192.168.43.0', '255.255.255.0'), '192.168.43.255');
  assert.equal(broadcastAddress('10.29.119.0', '255.255.255.0'), '10.29.119.255');
  assert.equal(broadcastAddress('192.168.1.0', '255.255.255.128'), '192.168.1.127');
  assert.equal(broadcastAddress('bad', '255.255.255.0'), '');

  // ---- 4. Linux / macOS 路由解析 ----
  const linux = parseLinuxRoutes(`
default via 192.168.43.1 dev wlan0 proto dhcp metric 600
192.168.43.0/24 dev wlan0 proto kernel scope link src 192.168.43.128
`);
  assert.equal(linux.defaultGateways.length, 1, 'Linux 应解析出默认网关');
  assert.equal(linux.defaultGateways[0].gateway, '192.168.43.1');
  const linuxTargets = announceTargets(linux);
  assert.ok(linuxTargets.some(t => t.address === '192.168.43.255'), 'Linux 应算出子网广播 192.168.43.255');

  const mac = parseNetstatInet(`
default            192.168.43.1        UGScg             en0
192.168.43         255.255.255.0     UGS             en0
`);
  assert.equal(mac.defaultGateways[0].gateway, '192.168.43.1', 'macOS 应解析出默认网关');
  assert.ok(announceTargets(mac).some(t => t.address === '192.168.43.255'), 'macOS 应算出子网广播');

  // ---- 5. 实际发包行为 ----
  const sent = [];
  class FakeSocket extends EventEmitter {
    constructor() { super(); this.broadcast = false; }
    setBroadcast(v) { this.broadcast = v; }
    send(buf, offset, length, port, address, cb) {
      sent.push({ port, address, text: buf.toString('utf8') });
      if (typeof cb === 'function') cb(null);
    }
    close() {}
  }
  let fakeSocket = null;
  const discovery = new LinkDiscovery({
    port: 47820,
    buildPayload: () => ({ ok: true, protocol: 'dafeiyu-link-discovery', kind: 'announce', desktopName: 'PC', tcpPort: 47820, devices: [] }),
    // 真实 execFile 是异步的，这里必须同样异步，否则测不到「路由未就绪」这个状态。
    runCommand: (cmd, args, done) => setTimeout(() => done(null, winRoute), 5),
    createSocket: () => { fakeSocket = new FakeSocket(); return fakeSocket; },
  });
  discovery.start();
  assert.ok(discovery.timer, 'start 后应有定时器');
  assert.equal(sent.length, 0, '路由还没就绪时不应发包');

  // 等待路由刷新回调
  await new Promise(r => setTimeout(r, 30));
  assert.ok(discovery.targets.length > 0, '应解析出 announce 目标');
  assert.ok(sent.length > 0, '路由就绪后应补发一轮');
  assert.ok(sent.some(s => s.address === '192.168.43.1'), '补发那轮必须单播给默认网关（手机热点地址）');

  const count = discovery.announce();
  assert.ok(count > 0, 'announce 应发出至少一个包');
  assert.ok(sent.some(s => s.address === '192.168.43.1'), '必须单播给默认网关（手机热点地址）');
  assert.ok(sent.some(s => s.address === '192.168.43.255'), '必须广播到子网广播地址');
  assert.ok(sent.every(s => s.port === 47820), '所有包都用发现端口');
  const payload = JSON.parse(sent[0].text);
  assert.equal(payload.kind, 'announce', 'announce 报文应带 kind=announce');
  assert.equal(payload.protocol, 'dafeiyu-link-discovery', '协议标识保持不变');
  assert.equal(payload.tcpPort, 47820, '报文应带 TCP 端口供手机连接');
  assert.ok(fakeSocket.broadcast, 'socket 必须开启广播');

  discovery.stop();
  assert.equal(discovery.timer, null, 'stop 后定时器应清掉');
  assert.equal(discovery.socket, null, 'stop 后 socket 应关闭');

  // ---- 6. 与 link-server 集成：服务启动后 announce 自动开启，且带上已配对设备 ----
  const fs = require('node:fs');
  const path = require('node:path');
  const os = require('node:os');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wanwan-announce-'));
  const app = { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: false };
  const server = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });
  server.state.enabled = true;
  server.pairCode = '123456';
  server.pairExpiresAt = Date.now() + 60_000;
  const crypto = require('node:crypto');
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  const paired = (() => {
    let out = null;
    const res = { writeHead() {}, end(c) { out = c ? JSON.parse(c.toString('utf8')) : null; } };
    server.pair({ socket: { remoteAddress: '127.0.0.1' } }, res, { code: '123456', name: '手机', platform: 'phone', publicKey: pubB64 });
    return out;
  })();
  assert.equal(paired.ok, true, '配对应成功');

  const payload2 = server.discoveryPayload('announce');
  assert.equal(payload2.kind, 'announce');
  assert.equal(payload2.devices.length, 1, 'announce 报文应包含已配对设备');
  assert.equal(payload2.devices[0].id, paired.deviceId, '设备 id 应一致');
  assert.ok(payload2.devices[0].publicKeyFingerprint, '应带公钥指纹但不泄露原文');
  assert.ok(!JSON.stringify(payload2).includes(pubB64), 'announce 报文不得包含公钥原文');

  // 报文不得包含 token
  assert.ok(!JSON.stringify(payload2).includes(paired.token), 'announce 报文不得包含 token');

  await server.start();
  assert.ok(server.announcer, '服务启动后应有 announcer');
  const st = server.status();
  assert.ok(st.trust.announce, 'status 应暴露 announce 状态');
  assert.equal(st.trust.announce.port, 47820);
  await server.stop();
  assert.equal(server.announcer, null, '服务停止后 announcer 应清理');

  console.log('link-announce: 桌面端主动发现（announce）断言通过');
  // link-server.start() 起了 HTTP 服务与心跳定时器，测试结束必须显式退出。
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
