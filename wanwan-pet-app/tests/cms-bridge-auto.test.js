'use strict';

// 回归测试：解析桥地址自动获取（不用人工填）。
//
// 覆盖：
//   ① 桌面端 announce/发现报文里中继 bridgeUrl，且不含 token / 公钥原文；
//   ② 手机端 Java 三处发现结果都透传 bridgeUrl；
//   ③ 前端真实 cms-bridge-ui.js：地址推导、/v1/health 校验、自动获取编排
//      （桌面状态 → 缓存 → 互联发现 → 默认端口，任何候选都要过校验）；
//   ④ main.js 接线：自动获取按钮、自动带出、互联发现结果联动。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    _map: map,
  };
}

/** 用 esbuild 加载真实 cms-bridge-ui.js（mock platform.js + localStorage）。 */
async function loadBridgeUi(storage) {
  const built = await esbuild.build({
    entryPoints: [path.join(root, 'wanwan-pet', 'src', 'cms-bridge-ui.js')],
    bundle: true, platform: 'node', format: 'cjs', write: false,
    plugins: [{
      name: 'mock-platform',
      setup(build) {
        build.onResolve({ filter: /platform\.js$/ }, args => ({ path: args.path, namespace: 'mock-platform' }));
        build.onLoad({ filter: /.*/, namespace: 'mock-platform' }, () => ({
          contents: 'export const isElectron = false;', loader: 'js',
        }));
      },
    }],
  });
  globalThis.localStorage = storage;
  globalThis.window = {};
  const mod = new Module('cms-bridge-ui.cjs');
  mod._compile(built.outputFiles[0].text, 'cms-bridge-ui.cjs');
  return mod.exports;
}

async function main() {
  // ============ ① 桌面端发现报文中继桥地址 ============
  const cmsBridge = require('../desktop/cms-bridge-manager');
  const { DeviceLinkServer } = require('../desktop/link-server');
  const tmpDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'wanwan-bridge-auto-'));
  const app = { getPath: () => tmpDir, getAppPath: () => tmpDir, isPackaged: false };
  const server = new DeviceLinkServer({ app, shell: null, Notification: null, showMain: () => {} });

  assert.equal(cmsBridge.announceUrl(), '', '桥未启动时 announceUrl 应为空');
  const idle = server.discoveryPayload('announce');
  assert.ok('bridgeUrl' in idle, '发现报文应带 bridgeUrl 字段');
  assert.equal(idle.bridgeUrl, '', '桥未启动时中继地址应为空');
  assert.equal(idle.kind, 'announce', '报文 kind 不变');
  assert.ok(!JSON.stringify(idle).includes('token'), '报文不得含 token 字样之外的敏感材料');

  const started = await cmsBridge.start(0); // 0 = 让系统分配空闲端口，避免占用 8899
  assert.equal(started.ok, true, '桥服务应能启动');
  const st = cmsBridge.status();
  const announced = cmsBridge.announceUrl();
  if ((st.urls || []).length) {
    assert.match(announced, /^http:\/\/[\d.]+:\d+$/, 'announceUrl 应是局域网 http 地址');
    assert.ok(announced.includes(':' + st.port), 'announceUrl 端口应与桥实际端口一致');
  }
  const payload = server.discoveryPayload('announce');
  assert.equal(payload.bridgeUrl, announced, 'announce 报文应中继当前桥地址');
  assert.equal(server.discoveryPayload('reply').bridgeUrl, announced, '被动发现回应也应中继桥地址');
  await cmsBridge.stop();
  assert.equal(cmsBridge.announceUrl(), '', '桥停止后 announceUrl 立即清空');
  fs.rmSync(tmpDir, { recursive: true, force: true });

  // ============ ② 手机端 Java 三处透传 ============
  const svc = read('android/app/src/main/java/com/dafeiyu/pet/DeviceLinkService.java');
  const relayCount = (svc.match(/row\.put\("bridgeUrl"/g) || []).length;
  assert.ok(relayCount >= 3, `广播发现/扫描/announce 监听三处都应透传 bridgeUrl（实测 ${relayCount}）`);
  assert.ok(/data\.optString\("bridgeUrl", ""\)/.test(svc), '应用 optString 安全读取中继地址');

  // ============ ③ 前端模块功能测试 ============
  const storage = makeStorage();
  const ui = await loadBridgeUi(storage);

  assert.equal(ui.DEFAULT_BRIDGE_PORT, 8899, '桥默认端口应固定 8899');

  // 地址推导：中继地址优先；没有中继时用 host + 默认端口，绝不用 row.port（互联 TCP 端口会顺延）
  assert.equal(
    ui.bridgeUrlFromRow({ host: '10.0.0.5', port: 47826, bridgeUrl: 'http://10.0.0.5:8899/' }),
    'http://10.0.0.5:8899', '中继地址应去掉尾斜杠并优先采用'
  );
  assert.equal(
    ui.bridgeUrlFromRow({ host: '10.0.0.5', port: 47826 }),
    'http://10.0.0.5:8899', '无中继时应拼 host + 默认端口，不能误用互联 TCP 端口'
  );
  assert.equal(ui.bridgeUrlFromRow({}), '', '无 host 时不应产出地址');

  // /v1/health 校验
  const okFetch = async () => ({ json: async () => ({ ok: true, sites: [{ key: 'a' }] }) });
  const badFetch = async () => ({ json: async () => ({ ok: false }) });
  assert.equal(await ui.checkBridgeUrl('http://10.0.0.5:8899/', 2000, okFetch), true, '健康响应应判定可用');
  assert.equal(await ui.checkBridgeUrl('http://10.0.0.5:8899', 2000, badFetch), false, '非 ok 响应应判定不可用');
  assert.equal(await ui.checkBridgeUrl('', 2000, okFetch), false, '空地址应判定不可用');
  assert.equal(await ui.checkBridgeUrl('ftp://x', 2000, okFetch), false, '非 http 地址应判定不可用');
  assert.equal(await ui.checkBridgeUrl('http://x', 2000, async () => { throw new Error('offline'); }), false, '请求异常应判定不可用');

  // 互联发现结果联动
  storage._map.clear();
  assert.equal(ui.saveDiscoveredBridge({ host: '10.0.0.5', bridgeUrl: 'http://10.0.0.5:8899' }), 'http://10.0.0.5:8899');
  assert.equal(ui.loadBridgeUrl(), 'http://10.0.0.5:8899', '中继地址应直接记为桥地址');
  assert.equal(ui.loadBridgePeer(), '10.0.0.5', '同时记住电脑 IP');
  storage._map.clear();
  assert.equal(ui.saveDiscoveredBridge({ host: '10.0.0.7' }), '', '无中继时不臆造地址');
  assert.equal(ui.loadBridgePeer(), '10.0.0.7', '无中继时也记住电脑 IP 作候选');
  assert.equal(ui.loadBridgeUrl(), '', '无中继时不写桥地址');

  // 自动获取编排：桌面端本机状态优先
  storage._map.clear();
  let r = await ui.autoDetectBridgeUrl({
    bridgeStatus: async () => ({ running: true, urls: ['http://127.0.0.1:8899', 'http://192.168.43.7:8899'] }),
    check: async u => u.includes('192.168.43.7'),
  });
  assert.equal(r.url, 'http://192.168.43.7:8899', '桌面端应优先取局域网地址而非 loopback');
  assert.equal(r.source, 'desktop');
  assert.equal(ui.loadBridgeUrl(), r.url, '自动获取成功应落盘');

  // 缓存有效时走快速路径，不触发发现
  storage._map.clear();
  ui.saveBridgeUrl('http://10.0.0.9:8899');
  let discovered = 0;
  r = await ui.autoDetectBridgeUrl({
    discoverWide: async () => { discovered++; return { devices: [] }; },
    check: async u => u === 'http://10.0.0.9:8899',
  });
  assert.equal(r.url, 'http://10.0.0.9:8899');
  assert.equal(r.source, 'cache');
  assert.equal(discovered, 0, '缓存可用时不应再跑发现');

  // force 跳过缓存、重新发现；中继地址优先于默认端口猜测
  const checked = [];
  r = await ui.autoDetectBridgeUrl({
    discoverWide: async () => ({ devices: [{ host: '10.0.0.9', port: 47826, bridgeUrl: 'http://10.0.0.9:9123' }] }),
    check: async u => { checked.push(u); return u === 'http://10.0.0.9:9123'; },
  }, { force: true });
  assert.equal(r.url, 'http://10.0.0.9:9123', 'force 应重新发现并采用中继的真实端口');
  assert.equal(r.source, 'discovery');
  assert.equal(checked[0], 'http://10.0.0.9:9123', '中继地址应排在候选最前');
  assert.equal(ui.loadBridgeUrl(), r.url);

  // wide 无结果时回落 scan；没有中继时按默认端口拼并校验
  storage._map.clear();
  let scanned = 0;
  r = await ui.autoDetectBridgeUrl({
    discoverWide: async () => ({ devices: [] }),
    scan: async () => { scanned++; return { devices: [{ host: '10.29.119.82' }] }; },
    check: async u => u === 'http://10.29.119.82:8899',
  }, { force: true });
  assert.equal(scanned, 1, 'announce 没结果时应跑 /24 扫描兜底');
  assert.equal(r.url, 'http://10.29.119.82:8899', '无中继时按默认端口拼出地址');
  assert.equal(ui.loadBridgePeer(), '10.29.119.82');

  // 原生层 lastPeerIp 也作候选，无需再广播
  storage._map.clear();
  r = await ui.autoDetectBridgeUrl({
    phoneStatus: () => ({ lastPeerIp: '192.168.43.1' }),
    check: async u => u === 'http://192.168.43.1:8899',
  }, { force: true });
  assert.equal(r.url, 'http://192.168.43.1:8899', 'lastPeerIp 应作为候选（热点网关场景）');

  // 全失败时给出明确原因，不写死地址
  storage._map.clear();
  r = await ui.autoDetectBridgeUrl({ check: async () => false }, { force: true });
  assert.equal(r.url, '', '找不到时不应写入死地址');
  assert.equal(r.reason, 'no-peer');
  storage._map.clear();
  ui.saveBridgePeer('10.0.0.3');
  r = await ui.autoDetectBridgeUrl({ check: async () => false }, { force: true });
  assert.equal(r.reason, 'bridge-unreachable', '有电脑但桥连不上应给出区分性原因');

  // ============ ④ main.js 接线 ============
  const mainSrc = read('wanwan-pet/src/main.js');
  assert.ok(/id="cmsBridgeAuto"/.test(mainSrc), '解析桥区块应有「自动获取」按钮');
  assert.ok(/cmsBridgeUi\.autoDetectBridgeUrl\(/.test(mainSrc), '应调用自动获取编排');
  assert.ok(/autoFillBridge\(/.test(mainSrc), '应有自动带出地址的流程');
  assert.ok(/phoneDiscoverWideAsync|phoneScanAsync/.test(mainSrc), '手机端应复用设备互联的异步发现桥');
  assert.ok(/cmsBridgeUi\.saveDiscoveredBridge\(/.test(mainSrc), '互联发现结果应联动保存桥地址');
  assert.ok(/bridgeUrl: String\(row\.bridgeUrl/.test(mainSrc), '发现结果合并应保留中继地址');
  const pkg = read('package.json');
  assert.ok(pkg.includes('tests/cms-bridge-auto.test.js'), '新测试应接入 npm test 门禁');

  console.log('cms-bridge-auto: 解析桥地址自动获取断言通过');
}

main().catch(e => { console.error(e); process.exit(1); });
