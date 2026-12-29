'use strict';
// 大肥鱼 · 片源解析桥管理器（桌面端）
//
// 在桌面端进程内托管 bridge 服务，供手机端通过「电脑局域网 IP + 端口」取源。
// 服务本身在 desktop/cms-bridge.js，这里只做生命周期与地址计算。
const os = require('os');
const { createServer, loadSites } = require('./cms-bridge.js');

const DEFAULT_PORT = 8899;

let handle = null;          // createServer() 返回的句柄
let running = false;
let lastError = '';

/** 本机可用的局域网 IPv4 地址（手机能连到的那些）。 */
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family !== 'IPv4' || item.internal) continue;
      // 169.254.x.x 是链路本地地址，没有路由器分配，别的设备连不上 —— 排除
      if (String(item.address || '').startsWith('169.254.')) continue;
      out.push({ name, address: item.address });
    }
  }
  return out.sort((a, b) => {
    // 物理网卡优先；虚拟网卡（Tailscale / zerotier / VMware）排后面
    const va = /tailscale|zerotier|wireguard|tun|vmware|vbox|virtual/i.test(a.name) ? 1 : 0;
    const vb = /tailscale|zerotier|wireguard|tun|vmware|vbox|virtual/i.test(b.name) ? 1 : 0;
    if (va !== vb) return va - vb;
    // 同类里，10.x / 192.168.x 的私网段优先
    const pa = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address) ? 0 : 1;
    const pb = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(b.address) ? 0 : 1;
    return pa - pb;
  });
}

async function start(port = DEFAULT_PORT) {
  if (running) return status();
  try {
    handle = createServer();
    await handle.start(port, '0.0.0.0');
    running = true;
    lastError = '';
  } catch (e) {
    running = false;
    handle = null;
    lastError = e && (e.code || e.message) || 'start-failed';
    return { ok: false, running: false, error: lastError };
  }
  return status();
}

async function stop() {
  if (!handle) { running = false; return { ok: true, running: false }; }
  try { await handle.stop(); } catch {}
  handle = null;
  running = false;
  return { ok: true, running: false };
}

/**
 * 供设备互联 announce 报文中继的桥地址（未启动则为空）。
 * announce 每 2.5s 一轮，这里做 5 秒缓存，避免每次都枚举网卡 + 读站点表。
 */
let announceCache = { at: 0, url: '' };
function announceUrl() {
  if (!running) { announceCache = { at: 0, url: '' }; return ''; }
  const now = Date.now();
  if (now - announceCache.at < 5000) return announceCache.url;
  const st = status();
  const urls = st.urls || [];
  const url = urls.find(u => !/127\.0\.0\.1|localhost/.test(u)) || urls[0] || '';
  announceCache = { at: now, url };
  return url;
}

function status() {
  const addrs = lanAddresses();
  // 未启动时也要能报出站点数与清单（从站点表直接读，不依赖运行中的句柄）
  const sites = handle
    ? handle.sites.map(s => ({ key: s.key, name: s.name, api: s.api }))
    : loadSites().map(s => ({ key: s.key, name: s.name, api: s.api }));
  const port = handle && handle.server && handle.server.address ? handle.server.address().port : DEFAULT_PORT;
  return {
    ok: true,
    running,
    port,
    error: lastError,
    addresses: addrs,
    // 手机端要填的地址：<电脑IP>:<端口>，不带 /site/<key>/，由客户端自己拼
    urls: addrs.map(a => `http://${a.address}:${port}`),
    siteCount: sites.length,
    sites,
  };
}

module.exports = { start, stop, status, announceUrl, lanAddresses, DEFAULT_PORT };
