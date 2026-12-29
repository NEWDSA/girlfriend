'use strict';

// 手机端 /24 网段扫描兜底 + 桌面端配对确认端点 回归测试。
//
// 覆盖：
//   ① 桌面端 /v1/health 支持 deviceId 参数，只回答「这个已知 id 是否已配对」；
//      不配对/撤销/非可信设备都答 false；不泄露设备列表与公钥。
//   ② 手机端扫描：读本机 IPv4 展开 /24 候选、并发 TCP 探 47820、
//      用 /v1/health?deviceId 确认配对关系。
//   ③ 扫描必须跳过蜂窝/虚拟网卡，避免白扫；候选数有上限。
//   ④ 前端接线：发现流程优先 announce，没有再扫 /24；扫描结果带 matched。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { DeviceLinkServer } = require('../desktop/link-server');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

(async () => {
  // ================= ① 桌面端 /v1/health?deviceId 确认配对关系 =================
  const tmpDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wanwan-scan-'));
  const app = { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: false };
  const server = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });
  server.state.enabled = true;
  server.pairCode = '123456';
  server.pairExpiresAt = Date.now() + 60_000;
  const { publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  let pairedOut = null;
  {
    const res = { writeHead() {}, end(c) { pairedOut = c ? JSON.parse(c.toString('utf8')) : null; } };
    server.pair({ socket: { remoteAddress: '127.0.0.1' } }, res, { code: '123456', name: '手机', platform: 'phone', publicKey: pubB64 });
  }
  const deviceId = pairedOut.deviceId;
  assert.ok(deviceId, '配对应返回 deviceId');

  await server.start();
  const port = server.state.port;
  const get = async (pathStr) => {
    const res = await new Promise((resolve, reject) => {
      http.get({ host: '127.0.0.1', port, path: pathStr }, r => {
        let b = '';
        r.on('data', c => { b += c; });
        r.on('end', () => resolve({ status: r.statusCode, body: b ? JSON.parse(b) : {} }));
      }).on('error', reject);
    });
    return res;
  };

  // 不带 deviceId：老行为不变，且不泄露任何设备信息
  const h0 = await get('/v1/health');
  assert.equal(h0.status, 200);
  assert.equal(h0.body.app, 'dafeiyu-link');
  assert.equal(h0.body.paired, false, '不带 deviceId 时 paired 应为 false');
  assert.ok(!('devices' in h0.body), 'health 不应泄露设备列表');
  assert.ok(!JSON.stringify(h0.body).includes(pubB64), 'health 不应包含公钥原文');
  assert.ok(!JSON.stringify(h0.body).includes(deviceId), 'health 不应包含设备 id');

  // 带已配对 deviceId：答 true
  const h1 = await get('/v1/health?deviceId=' + encodeURIComponent(deviceId));
  assert.equal(h1.body.paired, true, '已配对且可信的 deviceId 应确认成功');

  // 带陌生 deviceId：答 false
  const h2 = await get('/v1/health?deviceId=dev_deadbeef');
  assert.equal(h2.body.paired, false, '陌生 deviceId 不应被认领');
  assert.ok(!JSON.stringify(h2.body).includes(pubB64), '确认失败时也不应泄露公钥');

  // 撤销后立即失效
  server.removeDevice(deviceId);
  const h3 = await get('/v1/health?deviceId=' + encodeURIComponent(deviceId));
  assert.equal(h3.body.paired, false, '设备撤销后 paired 应立即为 false');

  await server.stop();
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // ================= ② ③ 手机端扫描的静态结构 =================
  const svc = read('android/app/src/main/java/com/dafeiyu/pet/DeviceLinkService.java');
  assert.ok(/public static JSONObject scanSubnet\(/.test(svc), '应有 scanSubnet 扫描方法');
  assert.ok(/public static JSONObject discoverWide\(/.test(svc), '应有 discoverWide 综合发现方法');
  assert.ok(/public static JSONArray listenAnnounce\(/.test(svc), '应有 listenAnnounce 被动监听方法');

  // 扫描必须用 UDP 发现确认服务身份，不能只看 TCP 端口开着
  // （桌面端 TCP 端口可能被占用顺延到 47821/47826…，UDP 发现端口恒为 47820）
  assert.ok(/probeByUdpDiscover\(/.test(svc), '扫描应通过 UDP 发现确认服务身份');
  assert.ok(/\/v1\/health/.test(svc), '扫描应用 /v1/health 确认配对关系');
  assert.ok(/deviceId=.*URLEncoder\.encode/.test(svc), '扫描应带 deviceId 参数确认配对关系');
  assert.ok(/optBoolean\("paired"\)/.test(svc), '扫描应读取 paired 字段');
  // 扫描回应里带的是真实 tcpPort，不能写死 47820
  assert.ok(/optInt\("tcpPort"/.test(svc), '扫描必须取回应里的真实 tcpPort');
  assert.ok(/row\.put\("port", tcpPort\)/.test(svc), '扫描结果应使用回应中的 tcpPort');

  // 必须跳过蜂窝/虚拟网卡，否则会白扫一堆地址
  for (const skip of ['rmnet', 'cc0', 'pdp', 'tun', 'ppp', 'veth']) {
    assert.ok(new RegExp('"' + skip + '"').test(svc), `应跳过 ${skip} 网卡`);
  }
  // 候选地址数要有上限
  assert.ok(/out\.size\(\) >= \d+/.test(svc), '扫描候选地址数应有上限');

  // 监听 announce 必须绑定 47820 且解析 announce 报文
  assert.ok(/socket\.bind\(new InetSocketAddress\("0\.0\.0\.0", DISCOVERY_PORT\)\)/.test(svc), 'announce 监听应绑定发现端口');
  assert.ok(/dafeiyu-link-discovery/.test(svc), 'announce 监听应校验协议标识');

  // ================= ④ 前端接线 =================
  const linkSrc = read('wanwan-pet/src/link.js');
  assert.ok(/export function phoneDiscoverWideAsync\(\)/.test(linkSrc), '应导出 phoneDiscoverWideAsync');
  assert.ok(/export function phoneScanAsync\(\)/.test(linkSrc), '应导出 phoneScanAsync');
  assert.ok(/window\.__wanwanDiscoverWideResult = settle/.test(linkSrc), '应注册 announce 结果回推 hook');
  assert.ok(/window\.__wanwanScanResult = settle/.test(linkSrc), '应注册扫描结果回推 hook');
  assert.ok(/linkDiscoverWideAsync/.test(linkSrc), 'wide 发现应走原生异步桥');
  assert.ok(/linkScanAsync/.test(linkSrc), '扫描应走原生异步桥');

  const nativeSrc = read('android/app/src/main/java/com/dafeiyu/pet/WanwanNative.java');
  for (const m of ['linkDiscoverWideAsync', 'linkScanAsync', 'linkDiscoverWide']) {
    assert.ok(new RegExp('public (void|String) ' + m + '\\(').test(nativeSrc), `WanwanNative 应有 ${m}`);
  }
  assert.ok(/__wanwanDiscoverWideResult/.test(nativeSrc), 'Java 应回推 announce 结果');
  assert.ok(/__wanwanScanResult/.test(nativeSrc), 'Java 应回推扫描结果');

  const mainSrc = read('wanwan-pet/src/main.js');
  assert.ok(/await link\.phoneDiscoverWideAsync\(\)/.test(mainSrc), '发现流程必须先走 announce');
  assert.ok(/await link\.phoneScanAsync\(\)/.test(mainSrc), 'announce 无结果时必须回退到 /24 扫描');
  assert.ok(/!!row\.matched/.test(mainSrc), '前端应直接读取扫描给出的 matched 标记');
  // announce 每 2.5s 一轮、扫描也会命中同一台电脑，同一 host:port 必须合并，否则列表出现重复条目
  assert.ok(/new Map\(\)/.test(mainSrc), '发现结果应按 host:port 聚合去重');
  assert.ok(/merged\.set\(key/.test(mainSrc), '发现结果去重应使用 host:port 作为唯一键');
  assert.ok(/known\.matched = known\.matched \|\| matched/.test(mainSrc), '合并时应保留配对标记');

  console.log('phone-scan: 桌面端配对确认 + 手机端 /24 扫描兜底断言通过');
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
