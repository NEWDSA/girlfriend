'use strict';

// 桌面端主动发现（announce）。
//
// 背景：手机开热点时，手机是网关、电脑是客户端，两者在同一热点网段。
// 旧流程是「手机主动发 UDP 广播 → 电脑回应」，但手机开热点后广播默认走
// 蜂窝网卡，热点客户端根本收不到；而且多数 Android 热点栈不会把客户端的
// 广播帧投递给 App 的 UDP socket，双向都断。
//
// 新流程：电脑端主动 announce（定时 UDP 单播 + 广播），手机端改成被动监听。
//   - 单播到「本机默认网关」：手机开热点时，网关就是手机自己（192.168.43.1），
//     这个包目标是手机自身 IP，属于本机投递，Android 一定会交给 socket。
//   - 广播到「各网段广播地址 + 255.255.255.255」：覆盖手机作为普通 Wi-Fi
//     客户端、与电脑同在路由器后面的常规场景。
//
// 报文与「响应手机发现请求」保持同一形状，多一个 kind 字段便于手机端区分。

const { execFile } = require('child_process');
const dgram = require('dgram');

const DEFAULT_ANNOUNCE_INTERVAL_MS = 2500;
const ROUTE_REFRESH_MS = 15000;
const DISCOVERY_PORT = 47820;

function isIPv4(value) {
  const parts = String(value || '').split('.');
  if (parts.length !== 4) return false;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    if (n < 0 || n > 255) return false;
  }
  return true;
}

function ipToInt(ip) {
  const p = String(ip).split('.').map(Number);
  return ((p[0] << 24) >>> 0) + (p[1] << 16) + (p[2] << 8) + p[3];
}

function intToIp(value) {
  const n = value >>> 0;
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** 由网络地址 + 掩码算广播地址；掩码非法时返回空串。 */
function broadcastAddress(network, mask) {
  if (!isIPv4(network) || !isIPv4(mask)) return '';
  const net = ipToInt(network);
  const m = ipToInt(mask);
  if (m === 0) return '';
  return intToIp((net | (~m >>> 0)) >>> 0);
}

/**
 * 解析 Windows `route print -4` 的活动路由表。
 * 列顺序固定：网络目标 网络掩码 网关 接口 跃点数；「在链路上 / On-link」
 * 在网关列占一个 token，所以接口 IP 始终是第 4 个 token。
 */
function parseWindowsRoutePrint(text) {
  const out = { defaultGateways: [], subnets: [] };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const t = raw.trim().split(/\s+/);
    if (t.length < 4) continue;
    const [dest, mask, gw, iface] = t;
    if (!isIPv4(dest) || !isIPv4(mask) || !isIPv4(iface)) continue;
    if (dest === '0.0.0.0' && mask === '0.0.0.0') {
      if (isIPv4(gw)) out.defaultGateways.push({ gateway: gw, interfaceAddress: iface });
      continue;
    }
    // 只认「在链路上」的直连网段，用于算子网广播地址；mask 全 1 是主机路由，跳过。
    if (!isIPv4(gw) && mask !== '255.255.255.255') {
      out.subnets.push({ network: dest, mask, interfaceAddress: iface });
    }
  }
  return out;
}

/** 解析 Linux `ip route` 输出。 */
function parseLinuxRoutes(text) {
  const out = { defaultGateways: [], subnets: [] };
  const sources = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const dev = (line.match(/\bdev\s+(\S+)/) || [])[1];
    const src = (line.match(/\bsrc\s+(\S+)/) || [])[1];
    if (dev && src) sources[dev] = src;
    const def = line.match(/^default\s+via\s+(\S+)/);
    if (def && isIPv4(def[1])) {
      out.defaultGateways.push({ gateway: def[1], interfaceAddress: src || '' });
      continue;
    }
    const link = line.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)\b/);
    if (link && dev && sources[dev]) {
      const mask = maskFromPrefix(Number(link[2]));
      if (mask) out.subnets.push({ network: link[1], mask, interfaceAddress: sources[dev] });
    }
  }
  return out;
}

function maskFromPrefix(prefix) {
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) return '';
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return intToIp(mask);
}

/**
 * 解析 macOS `netstat -rn -f inet` 输出。
 * 注意 macOS 的网段列是缩写形式（192.168.43 表示 192.168.43.0），要补全。
 */
function parseNetstatInet(text) {
  const out = { defaultGateways: [], subnets: [] };
  for (const raw of String(text || '').split(/\r?\n/)) {
    const t = raw.trim().split(/\s+/);
    if (t.length < 3) continue;
    if (t[0] === 'default') {
      if (isIPv4(t[1])) out.defaultGateways.push({ gateway: t[1], interfaceAddress: '' });
      continue;
    }
    const network = normalizeAbbreviatedIp(t[0]);
    const mask = normalizeAbbreviatedIp(t[1]);
    if (!isIPv4(network) || !isIPv4(mask)) continue;
    if (mask === '255.255.255.255') continue;
    out.subnets.push({ network, mask, interfaceAddress: '' });
  }
  return out;
}

/** 把 192.168.43 / 10.0 这类缩写补成完整四段；已经是四段则原样返回。 */
function normalizeAbbreviatedIp(value) {
  const raw = String(value || '');
  if (!/^\d{1,3}(\.\d{1,3}){0,3}$/.test(raw)) return '';
  const parts = raw.split('.');
  while (parts.length < 4) parts.push('0');
  return parts.join('.');
}

/** 多播 224.0.0.0/4、回环 127.0.0.0/8、链路本地 169.254.0.0/16 都不该作为发现目标。 */
function isRoutableTarget(address) {
  if (!isIPv4(address)) return false;
  const first = Number(String(address).split('.')[0]);
  if (first === 127) return false;      // 回环
  if (first >= 224 && first <= 239) return false; // 多播 224.0.0.0/4（含其广播 239.255.255.255）
  if (first === 169 && String(address).startsWith('169.254.')) return false; // 链路本地
  if (address === '0.0.0.0') return false;
  return true;
}

/**
 * 由路由信息推出 announce 目标集合：
 *   - 每个默认网关（单播，手机开热点时网关就是手机）
 *   - 每个直连网段的广播地址（常规 Wi-Fi 场景）
 *   - 255.255.255.255 全局广播
 */
function announceTargets(routeInfo) {
  const info = routeInfo || { defaultGateways: [], subnets: [] };
  const targets = [];
  const seen = new Set();
  const push = (address, kind) => {
    if (!isRoutableTarget(address)) return;
    if (kind === 'subnet-broadcast' && address === '255.255.255.255') return;
    const key = address + '|' + kind;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ address, kind });
  };
  for (const g of info.defaultGateways || []) push(g.gateway, 'gateway');
  for (const s of info.subnets || []) push(broadcastAddress(s.network, s.mask), 'subnet-broadcast');
  push('255.255.255.255', 'global-broadcast');
  return targets;
}

/**
 * 桌面端发现器：定时发 announce，并响应手机端的发现请求（复用既有 responder）。
 * 只负责「发」，响应逻辑仍在 link-server 里，保持职责单一。
 */
class LinkDiscovery {
  constructor({
    port = DISCOVERY_PORT,
    intervalMs = DEFAULT_ANNOUNCE_INTERVAL_MS,
    routeRefreshMs = ROUTE_REFRESH_MS,
    buildPayload = () => null,
    runCommand = null,
    createSocket = null,
    logger = null,
  } = {}) {
    this.port = Number(port) > 0 ? Number(port) : DISCOVERY_PORT;
    this.intervalMs = Number(intervalMs) > 0 ? Number(intervalMs) : DEFAULT_ANNOUNCE_INTERVAL_MS;
    this.routeRefreshMs = Number(routeRefreshMs) > 0 ? Number(routeRefreshMs) : ROUTE_REFRESH_MS;
    this.buildPayload = buildPayload;
    this.runCommand = runCommand || defaultRunCommand;
    this.createSocket = createSocket || (() => dgram.createSocket({ type: 'udp4', reuseAddr: true }));
    this.logger = logger;
    this.socket = null;
    this.timer = null;
    this.routeTimer = null;
    this.routeInfo = { defaultGateways: [], subnets: [] };
    this.targets = [];
    this.lastError = '';
    this.announcedOnce = false;
    this.stats = { sent: 0, ok: 0, failures: 0, lastTargets: [] };
  }

  log(...args) {
    if (typeof this.logger === 'function') {
      try { this.logger(...args); } catch {}
    }
  }

  start() {
    if (this.timer) return;
    // 首轮 announce 放在路由回调里发：路由是异步的，先发只会命中兜底目标，
    // 拿不到网关单播（手机开热点时网关就是手机，正是最关键的那个目标）。
    this.refreshRoutes(true);
    this.timer = setInterval(() => this.announce(), this.intervalMs);
    if (this.timer.unref) this.timer.unref();
    this.routeTimer = setInterval(() => this.refreshRoutes(false), this.routeRefreshMs);
    if (this.routeTimer.unref) this.routeTimer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.routeTimer) clearInterval(this.routeTimer);
    this.timer = null;
    this.routeTimer = null;
    this.closeSocket();
  }

  closeSocket() {
    const sock = this.socket;
    this.socket = null;
    if (!sock) return;
    try { sock.close(); } catch {}
  }

  ensureSocket() {
    if (this.socket) return this.socket;
    let sock;
    try {
      sock = this.createSocket();
    } catch (err) {
      this.lastError = String(err && err.message ? err.message : err);
      return null;
    }
    try { sock.setBroadcast(true); } catch {}
    sock.on('error', err => {
      this.lastError = String(err && err.message ? err.message : err);
      this.closeSocket();
    });
    this.socket = sock;
    return sock;
  }

  /** 读取系统路由表，解析出默认网关与直连网段。失败时保留上次结果。 */
  refreshRoutes(announceWhenReady = false) {
    const { command, args } = routeCommand();
    this.runCommand(command, args, (err, stdout) => {
      if (err) {
        this.lastError = String(err && err.message ? err.message : err);
        // 路由读不到也要能被发现：至少发全局广播。
        if (announceWhenReady) this.announce();
        return;
      }
      try {
        const before = this.targets.map(t => t.address).join(',');
        this.routeInfo = parseRouteOutput(command, stdout);
        this.targets = announceTargets(this.routeInfo);
        this.log('discovery-routes', JSON.stringify(this.routeInfo), JSON.stringify(this.targets));
        const after = this.targets.map(t => t.address).join(',');
        // 目标集变化（换网段/换网关）时立刻补发一轮，不必等下一个周期。
        if (announceWhenReady || before !== after) this.announce();
      } catch (e) {
        this.lastError = String(e && e.message ? e.message : e);
        if (announceWhenReady) this.announce();
      }
    });
  }

  /** 发一轮 announce：所有目标各发一份同一报文。 */
  announce() {
    const payload = this.buildPayload();
    if (!payload) return 0;
    const buf = Buffer.from(JSON.stringify(payload), 'utf8');
    const sock = this.ensureSocket();
    if (!sock) return 0;
    const targets = this.targets.length ? this.targets : announceTargets(null);
    let sent = 0;
    for (const t of targets) {
      try {
        sock.send(buf, 0, buf.length, this.port, t.address, (err) => {
          this.stats.sent++;
          if (err) {
            this.stats.failures++;
            this.lastError = String(err && err.message ? err.message : err);
          } else {
            this.stats.ok++;
          }
        });
        sent++;
      } catch (err) {
        this.stats.failures++;
        this.lastError = String(err && err.message ? err.message : err);
      }
    }
    this.stats.lastTargets = targets.map(t => t.address + ':' + this.port + ' (' + t.kind + ')');
    this.announcedOnce = true;
    return sent;
  }

  status() {
    return {
      ok: true,
      port: this.port,
      intervalMs: this.intervalMs,
      running: !!this.timer,
      targets: this.targets.map(t => ({ address: t.address, kind: t.kind })),
      routes: this.routeInfo,
      stats: { ...this.stats },
      lastError: this.lastError,
    };
  }
}

function routeCommand() {
  if (process.platform === 'win32') return { command: 'route', args: ['print', '-4'] };
  if (process.platform === 'darwin') return { command: 'netstat', args: ['-rn', '-f', 'inet'] };
  return { command: 'ip', args: ['route', 'show', 'table', 'main'] };
}

function parseRouteOutput(command, stdout) {
  if (command === 'route') return parseWindowsRoutePrint(stdout);
  if (command === 'netstat') return parseNetstatInet(stdout);
  return parseLinuxRoutes(stdout);
}

function defaultRunCommand(command, args, done) {
  try {
    execFile(command, args, { timeout: 5000, windowsHide: true }, (err, stdout) => done(err, stdout));
  } catch (err) {
    done(err, '');
  }
}

module.exports = {
  LinkDiscovery,
  announceTargets,
  broadcastAddress,
  parseWindowsRoutePrint,
  parseLinuxRoutes,
  parseNetstatInet,
  isIPv4,
  DEFAULT_ANNOUNCE_INTERVAL_MS,
  DISCOVERY_PORT,
};
