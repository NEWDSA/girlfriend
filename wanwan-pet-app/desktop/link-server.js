'use strict';

const http = require('http');
const crypto = require('crypto');
const os = require('os');
const path = require('path');
const fs = require('fs');
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { WebSocketServer, WebSocket } = require('ws');
const { LinkFileStore, MAX_FILE_SIZE } = require('./link-files');
const { LinkDiscovery } = require('./link-discovery');
const { announceUrl: cmsBridgeAnnounceUrl } = require('./cms-bridge-manager');
const { MirrorHub } = require('./mirror-session');
const { PcControlHub } = require('./pc-control');
const { RtcSignaling } = require('./rtc-signaling');

const PROTOCOL = 1;
const DEFAULT_PORT = 47820;
const PAIR_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 25000;
const MAX_BODY = 32 * 1024;
const HISTORY_LIMIT = 40;
// 可信设备：配对时交换设备公钥，之后用“私钥签挑战”换短时 token，不再需要 6 位码。
const TRUSTED_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 短时 token 24 小时有效，过期后客户端无感重签
const TRUSTED_CHALLENGE_TTL_MS = 60 * 1000;         // 挑战值 60 秒内有效且一次性使用
const DISCOVERY_PROTOCOL = 'DAFEIYU_DISCOVER_v1';
const DISCOVERY_PORT = DEFAULT_PORT;
const DISCOVERY_RATE_LIMIT = 30;                    // 每分钟每 IP 最多回应多少次发现请求

const DEFAULT_PERMISSIONS = { tasks: true, mcp: true, files: true, control: true };

function defaultPermissions() {
  return { ...DEFAULT_PERMISSIONS };
}

function normalizePermissions(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_PERMISSIONS)) {
    out[key] = src[key] === undefined ? DEFAULT_PERMISSIONS[key] : !!src[key];
  }
  return out;
}

/** 公钥指纹：用于界面展示与发现包匹配，不泄露公钥原文。 */
function keyFingerprint(publicKey) {
  try {
    return crypto.createHash('sha256').update(String(publicKey || '')).digest('hex').slice(0, 16);
  } catch {
    return '';
  }
}

/** 解析 SPKI base64 公钥；解析失败返回 null（视为不可信）。 */
function parsePublicKey(publicKey) {
  try {
    const raw = Buffer.from(String(publicKey || '').trim(), 'base64');
    if (raw.length < 32) return null;
    return crypto.createPublicKey({ key: raw, format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** 校验 ECDSA(P-256/SHA-256, DER) 签名。签名内容就是挑战字符串本身。 */
function verifySignature(publicKey, payload, signature) {
  const key = parsePublicKey(publicKey);
  if (!key) return false;
  try {
    const sig = Buffer.from(String(signature || '').trim(), 'base64');
    if (!sig.length) return false;
    return crypto.verify('sha256', Buffer.from(String(payload || ''), 'utf8'), { key, dsaEncoding: 'der' }, sig);
  } catch {
    return false;
  }
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a == null ? '' : a), 'utf8');
  const bb = Buffer.from(String(b == null ? '' : b), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function text(value, max = 500) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function safeUrl(value) {
  try {
    const u = new URL(text(value, 4000));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    if (!u.hostname) return '';
    return u.href;
  } catch {
    return '';
  }
}

function digest(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function cleanArgs(action, args) {
  const a = args && typeof args === 'object' ? args : {};
  if (action === 'phone.openUrl' || action === 'desktop.openUrl' || action === 'desktop.openBrowser') {
    return { url: text(a.url, 4000) };
  }
  if (action === 'phone.speak' || action === 'phone.forwardToWanwan') {
    return { text: text(a.text, 4000) };
  }
  if (action === 'phone.mirrorStart') {
    const fps = Math.max(4, Math.min(30, Math.round(Number(a.fps) || 15)));
    const maxWidth = Math.max(360, Math.min(1920, Math.round(Number(a.maxWidth) || 1280)));
    const quality = Math.max(35, Math.min(90, Math.round(Number(a.quality) || 68)));
    const transport = ['auto', 'rtc', 'jpeg'].includes(a.transport) ? a.transport : 'auto';
    return { fps, maxWidth, quality, transport };
  }
  if (action === 'desktop.pcControlStart') {
    const fps = Math.max(2, Math.min(30, Math.round(Number(a.fps) || 15)));
    const maxWidth = Math.max(640, Math.min(2560, Math.round(Number(a.maxWidth) || 1280)));
    const quality = Math.max(35, Math.min(92, Math.round(Number(a.quality) || 72)));
    const transport = ['auto', 'rtc', 'jpeg'].includes(a.transport) ? a.transport : 'auto';
    return { fps, maxWidth, quality, transport };
  }
  if (action.endsWith('.notify')) {
    return { title: text(a.title, 80), body: text(a.body, 1000) };
  }
  return {};
}

class DeviceLinkServer extends EventEmitter {
  constructor({ app, shell, Notification, showMain, captureScreen = null, pcInput = null, mcp = null, discoveryPort = null }) {
    super();
    this.app = app;
    this.shell = shell;
    this.Notification = Notification;
    this.showMain = showMain;
    this.mcp = mcp; // McpManager 引用，用于 /v1/mcp/* endpoint 和 desktop.mcpCall task
    this.discoveryPort = Number(discoveryPort) > 0 ? Number(discoveryPort) : DISCOVERY_PORT;
    this.pc = new PcControlHub({ captureScreen, input: pcInput });
    this.pc.on('update', session => {
      this.emit('pc-update', session);
      if (session && session.removed && this.rtc) {
        this.rtc.end(session.deviceId, 'pc-screen', 'pc-session-stopped');
      }
      if (session && session.deviceId) {
        this.sendEvent(session.deviceId, 'pc-screen', { state: session });
      }
    });
    this.mediaController = null;
    this.file = path.join(app.getPath('userData'), 'device-link.json');
    this.files = new LinkFileStore(app, rec => this.emit('file-uploaded', {
      fileId: rec.id, name: rec.name, size: rec.size, path: rec.path, deviceId: rec.deviceId,
    }));
    this.rtc = new RtcSignaling({
      sendToDevice: (deviceId, envelope) => this.sendEvent(deviceId, 'rtc-signal', envelope),
    });
    this.rtc.on('signal', event => this.emit('rtc-signal', event));
    this.rtc.on('close', event => this.emit('rtc-close', event));
    this.mirror = new MirrorHub();
    this.mirror.on('update', session => {
      this.emit('mirror-update', session);
      // 复用现有 link update 通道，让面板上的按钮/统计同步刷新。
      this.emitStatus();
    });
    this.state = {
      enabled: false,
      port: DEFAULT_PORT,
      devices: [],
      history: [],
      // 安全开关：配对成功后默认开启免码，可一键关闭回退到 6 位码。
      trustedAutoConnect: true,
      lanOnly: true,
      highRiskConfirm: false,
    };
    this.server = null;
    this.wss = null;
    this.sockets = new Map();
    this.pending = new Map();
    this.controlPending = new Map();
    this.pcPendingCounts = new Map();
    this.controlStatus = new Map();
    this.seenTasks = new Map();
    this.pairCode = null;
    this.pairExpiresAt = 0;
    this.pairAttempts = new Map();
    this.heartbeat = null;
    // 免码通道的内存态：短时 token 会话与一次性挑战值。
    this.sessions = new Map();
    this.challenges = new Map();
    this.discovery = null;
    this.discoveryHits = new Map();
    this.announcer = null;
    this.load();
  }

  load() {
    try {
      const s = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (s && Array.isArray(s.devices)) {
        this.state.enabled = !!s.enabled;
        this.state.port = Number(s.port) || DEFAULT_PORT;
        // 注意：这里必须显式列出所有字段，新增字段漏写会在重启后静默丢失。
        this.state.devices = s.devices.filter(d => d && d.id && d.tokenHash).map(d => ({
          id: String(d.id),
          tokenHash: String(d.tokenHash),
          name: text(d.name, 80) || '安卓手机',
          model: text(d.model, 120),
          platform: text(d.platform, 20) || 'phone',
          trustId: text(d.trustId, 80),
          publicKey: text(d.publicKey, 1200),
          publicKeyFingerprint: text(d.publicKeyFingerprint, 40) || keyFingerprint(d.publicKey),
          permissions: normalizePermissions(d.permissions),
          revoked: !!d.revoked,
          tokenVersion: Number(d.tokenVersion) || 1,
          pairedAt: Number(d.pairedAt) || Date.now(),
          lastSeen: Number(d.lastSeen) || 0,
        }));
        this.state.history = Array.isArray(s.history) ? s.history.slice(0, HISTORY_LIMIT) : [];
        this.state.trustedAutoConnect = s.trustedAutoConnect === undefined ? true : !!s.trustedAutoConnect;
        this.state.lanOnly = s.lanOnly === undefined ? true : !!s.lanOnly;
        this.state.highRiskConfirm = s.highRiskConfirm === undefined ? false : !!s.highRiskConfirm;
      }
    } catch {}
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.state));
      fs.renameSync(tmp, this.file);
    } catch {
      // 状态落盘失败不影响本次内存中的连接；界面可通过刷新看到当前在线状态。
    }
  }

  addresses() {
    const rows = [];
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const item of list || []) {
        if (item.family !== 'IPv4' || item.internal) continue;
        rows.push({ name, address: item.address });
      }
    }
    return rows.sort((a, b) => {
      const ta = /tailscale|zerotier|wireguard|tun/i.test(a.name) ? 0 : 1;
      const tb = /tailscale|zerotier|wireguard|tun/i.test(b.name) ? 0 : 1;
      return ta - tb;
    });
  }

  /**
   * 局域网发现：UDP 广播 DAFEIYU_DISCOVER_v1，回应设备名与公钥指纹。
   * 回应里不含 token，也不含公钥原文，客户端仍要靠签名挑战换取凭据。
   */
  discoveryPayload(kind = 'reply') {
    return {
      ok: true,
      protocol: 'dafeiyu-link-discovery',
      version: PROTOCOL,
      // kind: 'reply' = 回应手机端的发现请求；'announce' = 电脑端主动宣告。
      kind,
      desktopName: os.hostname(),
      tcpPort: this.state.port,
      // 解析桥地址随发现报文中继：手机端片源面板据此自动带出地址，不用人工填。
      // 桥未启动时为空字符串，不含 token / 公钥原文等敏感材料。
      bridgeUrl: cmsBridgeAnnounceUrl(),
      devices: (this.state.devices || [])
        .filter(d => !d.revoked)
        .map(d => ({
          id: d.id,
          name: d.name,
          platform: d.platform,
          trusted: !!d.publicKey,
          publicKeyFingerprint: d.publicKeyFingerprint || '',
        })),
    };
  }

  /**
   * 主动宣告（announce）：手机开热点时手机是网关，广播不可用，
   * 改成电脑端定时把报文单播给默认网关（即手机）+ 各网段广播地址。
   */
  startAnnounce() {
    if (this.announcer) return;
    this.announcer = new LinkDiscovery({
      port: this.discoveryPort,
      buildPayload: () => this.discoveryPayload('announce'),
      logger: (...args) => this.emit('discovery-log', args),
    });
    this.announcer.start();
  }

  stopAnnounce() {
    if (!this.announcer) return;
    try { this.announcer.stop(); } catch {}
    this.announcer = null;
  }

  startDiscovery() {
    if (this.discovery) return;
    let sock;
    try {
      sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    } catch {
      return;
    }
    sock.on('error', () => {
      try { sock.close(); } catch {}
      if (this.discovery === sock) this.discovery = null;
    });
    sock.on('message', (msg, rinfo) => {
      let raw = '';
      try { raw = String(msg || '').trim(); } catch { return; }
      if (raw !== DISCOVERY_PROTOCOL) return;
      const now = Date.now();
      const key = String(rinfo?.address || '');
      let hit = this.discoveryHits.get(key);
      if (!hit || hit.resetAt < now) hit = { count: 0, resetAt: now + 60 * 1000 };
      hit.count++;
      this.discoveryHits.set(key, hit);
      if (hit.count > DISCOVERY_RATE_LIMIT) return;
      const payload = Buffer.from(JSON.stringify(this.discoveryPayload()));
      try { sock.send(payload, rinfo.port, rinfo.address); } catch {}
    });
    try {
      sock.bind(this.discoveryPort, () => {
        try { sock.setBroadcast(true); } catch {}
      });
      this.discovery = sock;
    } catch {
      try { sock.close(); } catch {}
      this.discovery = null;
    }
  }

  stopDiscovery() {
    const sock = this.discovery;
    this.discovery = null;
    this.discoveryHits.clear();
    if (!sock) return;
    try { sock.close(); } catch {}
  }

  publicDevice(d) {
    const entry = this.sockets.get(d.id);
    return {
      id: d.id,
      name: d.name,
      model: d.model,
      platform: d.platform,
      // sockets 的值是 { socket, device }，不能直接读 entry.link。
      online: !!(entry && entry.socket && entry.socket.link && entry.socket.link.authed),
      control: this.controlStatus.get(d.id) || { enabled: false, connected: false },
      // 只暴露指纹与权限，不暴露公钥原文 / tokenHash。
      trusted: !!d.publicKey,
      publicKeyFingerprint: d.publicKeyFingerprint || '',
      permissions: normalizePermissions(d.permissions),
      revoked: !!d.revoked,
      pairedAt: d.pairedAt,
      lastSeen: d.lastSeen,
    };
  }

  status() {
    const pairing = this.pairCode && Date.now() < this.pairExpiresAt ? {
      code: this.pairCode,
      expiresAt: this.pairExpiresAt,
    } : null;
    return {
      ok: true,
      protocol: PROTOCOL,
      enabled: !!this.state.enabled,
      running: !!this.server,
      port: this.state.port,
      addresses: this.addresses(),
      pairing,
      devices: this.state.devices.map(d => this.publicDevice(d)),
      history: this.state.history.slice(0, 20),
      mirrors: this.mirror.publicAll(this.publicBase()),
      pcScreens: this.pc.publicAll(this.publicBase()),
      trust: {
        autoConnect: this.state.trustedAutoConnect !== false,
        lanOnly: this.state.lanOnly !== false,
        highRiskConfirm: !!this.state.highRiskConfirm,
        sessionTtlMs: TRUSTED_SESSION_TTL_MS,
        discoveryPort: this.discoveryPort,
        announce: this.announcer ? this.announcer.status() : null,
      },
    };
  }

  publicBase() {
    const address = this.addresses()[0]?.address || '127.0.0.1';
    return this.server ? `http://${address}:${this.state.port}` : '';
  }

  emitStatus() {
    this.emit('update', this.status());
  }

  async start() {
    if (this.server) return { ok: true, ...this.status() };
    let lastError = null;
    const basePort = Math.max(1024, Math.min(65535, Number(this.state.port) || DEFAULT_PORT));
    for (let attempt = 0; attempt < 5; attempt++) {
      const port = basePort + attempt;
      try {
        await this.listen(port);
        this.state.port = port;
        this.state.enabled = true;
        this.save();
        this.startHeartbeat();
        this.startDiscovery();
        this.startAnnounce();
        this.emitStatus();
        return { ok: true, ...this.status() };
      } catch (err) {
        lastError = err;
        if (!err || err.code !== 'EADDRINUSE') break;
      }
    }
    this.state.enabled = false;
    this.save();
    return { ok: false, error: lastError && lastError.code === 'EADDRINUSE' ? 'port-in-use' : 'listen-failed' };
  }

  listen(port) {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleHttp(req, res));
      const wss = new WebSocketServer({ server, maxPayload: 32 * 1024, perMessageDeflate: false });
      let settled = false;
      const onError = err => {
        if (settled) return;
        settled = true;
        try { wss.close(); } catch {}
        try { server.close(); } catch {}
        reject(err);
      };
      server.once('error', onError);
      wss.on('error', onError);
      wss.on('connection', (socket, req) => this.handleConnection(socket, req));
      server.listen(port, '0.0.0.0', () => {
        if (settled) return;
        settled = true;
        server.removeListener('error', onError);
        server.on('error', () => {});
        this.server = server;
        this.wss = wss;
        resolve();
      });
    });
  }

  async stop() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.stopDiscovery();
    this.stopAnnounce();
    // 短时 token 与挑战值只在内存里，服务停止即作废。
    this.sessions.clear();
    this.challenges.clear();
    this.mirror.closeAll('link-stopped');
    this.pc.closeAll('link-stopped');
    this.failControlsForDevice('', '设备互联已停止');
    for (const { socket } of this.sockets.values()) {
      try { socket.close(1000, 'server-stop'); } catch {}
    }
    this.sockets.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'link-stopped' });
    }
    this.pending.clear();
    const wss = this.wss;
    const server = this.server;
    this.wss = null;
    this.server = null;
    if (wss) {
      for (const client of wss.clients) {
        try { client.terminate(); } catch {}
      }
      try { wss.close(); } catch {}
    }
    if (server) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 1500);
        try {
          server.close(() => { clearTimeout(timer); resolve(); });
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        } catch { clearTimeout(timer); resolve(); }
      });
    }
    this.emitStatus();
  }

  async setEnabled(on) {
    if (on) return this.start();
    this.state.enabled = false;
    this.pairCode = null;
    this.save();
    await this.stop();
    return { ok: true, ...this.status() };
  }

  async shutdown() {
    await this.stop();
  }

  newPairCode() {
    if (!this.server) {
      return this.start().then(r => r.ok ? this.newPairCode() : r);
    }
    this.pairCode = crypto.randomInt(0, 1000000).toString().padStart(6, '0');
    this.pairExpiresAt = Date.now() + PAIR_TTL_MS;
    this.pairAttempts.clear();
    this.emitStatus();
    return { ok: true, ...this.status() };
  }

  handleHttp(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && url.pathname === '/v1/health') {
        // 可选 deviceId 参数：只回答「这个已知 deviceId 是否已配对且未被撤销」。
        // 不泄露设备列表、不泄露公钥，调用方必须本来就知道这个 id 才能问。
        // 手机端 /24 扫描兜底用它一步确认「这台电脑是不是我配对过的那台」。
        const askedId = text(url.searchParams.get('deviceId'), 80);
        let paired = false;
        if (askedId) {
          const dev = (this.state.devices || []).find(d => d.id === askedId && !d.revoked);
          paired = !!dev && !!dev.publicKey;
        }
        const base = {
          ok: true,
          app: 'dafeiyu-link',
          protocol: PROTOCOL,
          paired,
        };
        // 扩展：如果 mcp 已注册，额外返回可用的 MCP 工具列表（公开，无敏感信息）
        let mcpTools = [];
        if (this.mcp) {
          // 异步获取，但 /v1/health 是同步响应；用空列表兜底，后台再刷新
          Promise.resolve(this.mcp.listAllTools()).then(tools => {
            mcpTools = tools || [];
          }).catch(() => {});
          // 同步发送空列表 + 标记 mcp 可用（手机端会单独请求 /v1/mcp/tools 来刷新）
          this.sendJson(res, 200, { ...base, mcpAvailable: true, mcpToolsCount: 0 });
          // 下一次请求就能拿到完整列表——但先等异步完成再发一次？不行，handleHttp 必须同步响应。
          // 解决方案：让手机端独立请求 /v1/mcp/tools。这里只标记 mcpAvailable。
          return;
        }
        this.sendJson(res, 200, { ...base, mcpAvailable: false });
        return;
      }
      // MCP 工具列表（手机端用来刷新 getTools 缓存）
      if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/v1/mcp/tools') {
        // 先鉴权再看服务是否可用：不给未授权调用方泄露状态。
        if (!this.authorizeDevice(req, url, { requireToken: true, permission: 'mcp' })) { this.sendJson(res, 401, { ok: false, error: 'unauthorized' }); return; }
        if (!this.mcp) { this.sendJson(res, 503, { ok: false, error: 'mcp-unavailable' }); return; }
        this.mcp.listAllTools().then(tools => {
          this.sendJson(res, 200, { ok: true, tools: tools || [] });
        }).catch(err => {
          this.sendJson(res, 500, { ok: false, error: String(err?.message || err) });
        });
        return;
      }
      // MCP 工具调用（手机端执行 Excel 等）
      if (req.method === 'POST' && url.pathname === '/v1/mcp/call') {
        if (!this.authorizeDevice(req, url, { requireToken: true, permission: 'mcp' })) { this.sendJson(res, 401, { ok: false, error: 'unauthorized' }); return; }
        if (!this.mcp) { this.sendJson(res, 503, { ok: false, error: 'mcp-unavailable' }); return; }
        this.readJson(req, res, async body => {
          const tool = text(body.tool || body.toolName, 80);
          const serverId = text(body.serverId, 120);
          if (!tool) { this.sendJson(res, 400, { ok: false, error: 'need-tool' }); return; }
          try {
            const r = await this.mcp.callTool(serverId || '', tool, body.args || body.arguments || {});
            this.sendJson(res, 200, r);
          } catch (err) {
            this.sendJson(res, 500, { ok: false, error: String(err?.message || err) });
          }
        });
        return;
      }
      // 手机端上传文件到桌面（用于 Excel 处理等）
      if (req.method === 'POST' && url.pathname === '/v1/mcp/upload') {
        if (!this.authorizeDevice(req, url, { requireToken: true, permission: 'mcp' })) { this.sendJson(res, 401, { ok: false, error: 'unauthorized' }); return; }
        // 允许大文件（默认 MAX_BODY 是 32KB，Excel xlsx 可能到 20MB）
        const origLimit = MAX_BODY;
        // 临时放宽到 25MB
        this.readJsonWithLimit(req, res, 25 * 1024 * 1024, body => {
          const filename = text(body.filename, 200) || 'file';
          const data = text(body.data, 25 * 1024 * 1024 * 2) || '';
          if (!data) { this.sendJson(res, 400, { ok: false, error: 'no-data' }); return; }
          try {
            const safeName = filename.replace(/[\\/:*?"<>|]/g, '_');
            const tmpDir = path.join(this.app.getPath('temp'), 'dafeiyu-mcp-upload');
            fs.mkdirSync(tmpDir, { recursive: true });
            const outPath = path.join(tmpDir, `${Date.now()}_${crypto.randomBytes(4).toString('hex')}_${safeName}`);
            const buf = Buffer.from(data, body.encoding === 'base64' ? 'base64' : 'binary');
            fs.writeFileSync(outPath, buf);
            this.sendJson(res, 200, { ok: true, path: outPath, size: buf.length });
          } catch (err) {
            this.sendJson(res, 500, { ok: false, error: String(err?.message || err) });
          }
        });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/pair') {
        this.readJson(req, res, body => this.pair(req, res, body));
        return;
      }
      // 可信设备免码通道：挑战 → 签名 → 换短时 token
      if (req.method === 'POST' && url.pathname === '/v1/trusted-challenge') {
        this.readJson(req, res, body => this.trustedChallenge(req, res, body));
        return;
      }
      if (req.method === 'POST' && url.pathname === '/v1/trusted-connect') {
        this.readJson(req, res, body => this.trustedConnect(req, res, body));
        return;
      }
      if (url.pathname.startsWith('/v1/files/')) {
        this.files.handle(req, res, url).catch(() => { try { res.destroy(); } catch {} });
        return;
      }
      const mirror = /^\/v1\/mirror\/(dev_[a-f0-9]+)\/(frame|stream|snapshot)$/.exec(url.pathname);
      if (mirror) {
        this.mirror.handle(req, res, url, mirror[1], mirror[2]).catch(() => { try { res.destroy(); } catch {} });
        return;
      }
      const pcScreen = /^\/v1\/pc-control\/(dev_[a-f0-9]+)\/(stream|snapshot)$/.exec(url.pathname);
      if (pcScreen) {
        this.pc.handle(req, res, url, pcScreen[1], pcScreen[2]).catch(() => { try { res.destroy(); } catch {} });
        return;
      }
      this.sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch {
      try { this.sendJson(res, 400, { ok: false, error: 'bad-request' }); } catch {}
    }
  }

  readJson(req, res, done) {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY) {
        this.sendJson(res, 413, { ok: false, error: 'body-too-large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { this.sendJson(res, 400, { ok: false, error: 'bad-json' }); }
    });
    req.on('error', () => {});
  }

  sendJson(res, code, value) {
    const data = Buffer.from(JSON.stringify(value));
    res.writeHead(code, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
    });
    res.end(data);
  }

  clientIp(req) {
    return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  }

  /**
   * 设备鉴权：token 支持 query.token 与 Authorization: Bearer <token>。
   * 敏感接口（MCP 工具列表/调用/文件上传）传 requireToken:true，必须提供有效 token；
   * 普通状态接口仍保留“服务已开启”兜底，避免破坏无需配对的状态探测。
   *
   * 有效 token 有两种：
   *  1. 配对时下发的长期 token（设备记录里的 tokenHash）；
   *  2. 可信设备用私钥签挑战换来的短时 token（sessions，24 小时有效）。
   * 两种都会被撤销操作立即作废。
   */
  authorizeDevice(req, url, options = {}) {
    const requireToken = !!options.requireToken;
    let token = url.searchParams.get('token') || '';
    if (!token && req && req.headers) {
      const header = req.headers.authorization || req.headers.Authorization || '';
      const match = /^Bearer\s+(.+)$/i.exec(String(header).trim());
      if (match) token = match[1].trim();
    }
    if (token) {
      const hit = this.verifyToken(token);
      if (!hit) return false;
      if (options.permission) {
        const perms = this.devicePermissions(hit.deviceId);
        if (!perms[options.permission]) return false;
      }
      return true;
    }
    if (requireToken) return false;
    return !!this.state.enabled;
  }

  /** 校验 token 并返回命中的身份信息；无效返回 null。 */
  verifyToken(token) {
    const raw = String(token || '');
    if (!raw) return null;
    const h = digest(raw);
    const device = (this.state.devices || []).find(d => d.tokenHash === h && !d.revoked);
    if (device) return { deviceId: device.id, scope: 'device' };
    const session = this.sessions.get(h);
    if (!session) return null;
    if (session.expiresAt < Date.now()) { this.sessions.delete(h); return null; }
    const owner = (this.state.devices || []).find(d => d.id === session.deviceId);
    if (!owner || owner.revoked) { this.sessions.delete(h); return null; }
    return { deviceId: session.deviceId, scope: 'session' };
  }

  /** WebSocket 鉴权用：token 必须属于指定设备。 */
  verifyTokenForDevice(token, deviceId) {
    const raw = String(token || '');
    if (!raw) return false;
    const h = digest(raw);
    const device = (this.state.devices || []).find(d => d.id === deviceId);
    if (device && !device.revoked && safeEqual(device.tokenHash, h)) return true;
    const session = this.sessions.get(h);
    if (!session) return false;
    if (session.expiresAt < Date.now()) { this.sessions.delete(h); return false; }
    if (session.deviceId !== deviceId) return false;
    const owner = (this.state.devices || []).find(d => d.id === deviceId);
    return !!(owner && !owner.revoked);
  }

  devicePermissions(deviceId) {
    const device = (this.state.devices || []).find(d => d.id === deviceId);
    return normalizePermissions(device && device.permissions);
  }

  /** 任务动作 → 权限项。用来做每台设备的细粒度开关。 */
  actionPermission(action) {
    const a = text(action, 80);
    if (a === 'phone.mirrorStart' || a === 'desktop.pcControlStart' || a === 'phone.openControlSettings') return 'control';
    if (a === 'file.transfer' || a === 'presentation.sync') return 'files';
    return 'tasks';
  }

  /** readJson 的大文件变体（给 /v1/mcp/upload 用） */
  readJsonWithLimit(req, res, limit, done) {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        this.sendJson(res, 413, { ok: false, error: 'body-too-large', limit });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try { done(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); }
      catch { this.sendJson(res, 400, { ok: false, error: 'bad-json' }); }
    });
    req.on('error', () => {});
  }

  pair(req, res, body) {
    const ip = this.clientIp(req);
    const now = Date.now();
    let attempt = this.pairAttempts.get(ip);
    if (!attempt || attempt.resetAt < now) attempt = { count: 0, resetAt: now + 10 * 60 * 1000 };
    attempt.count++;
    this.pairAttempts.set(ip, attempt);
    if (attempt.count > 8) {
      this.sendJson(res, 429, { ok: false, error: 'too-many-attempts' });
      return;
    }
    const code = text(body.code, 6);
    const expected = this.pairCode || '';
    const valid = expected.length === 6 && now < this.pairExpiresAt
      && code.length === 6
      && crypto.timingSafeEqual(Buffer.from(code), Buffer.from(expected));
    if (!valid) {
      this.sendJson(res, 403, { ok: false, error: 'bad-or-expired-code' });
      return;
    }
    attempt.count = 0;
    const token = crypto.randomBytes(32).toString('base64url');
    const id = 'dev_' + crypto.randomBytes(8).toString('hex');
    const platform = ['phone', 'desktop'].includes(text(body.platform, 20)) ? text(body.platform, 20) : 'phone';
    const publicKey = text(body.publicKey, 1200);
    const trusted = !!publicKey && !!parsePublicKey(publicKey);
    const device = {
      id,
      tokenHash: digest(token),
      name: text(body.name, 80) || (platform === 'desktop' ? '另一台电脑' : '安卓手机'),
      model: text(body.model, 120),
      platform,
      // 交换公钥即建立长期信任；之后同网段可免 6 位码连接。
      trustId: trusted ? id : '',
      publicKey: trusted ? publicKey : '',
      publicKeyFingerprint: trusted ? keyFingerprint(publicKey) : '',
      permissions: defaultPermissions(),
      revoked: false,
      tokenVersion: 1,
      pairedAt: now,
      lastSeen: now,
    };
    this.state.devices = this.state.devices.filter(d => d.id !== id);
    this.state.devices.push(device);
    if (this.state.devices.length > 8) this.state.devices = this.state.devices.slice(-8);
    this.pairCode = null;
    this.pairExpiresAt = 0;
    this.save();
    this.emitStatus();
    this.sendJson(res, 200, {
      ok: true,
      protocol: PROTOCOL,
      deviceId: id,
      token,
      port: this.state.port,
      desktopName: os.hostname(),
      trusted,
      publicKeyFingerprint: device.publicKeyFingerprint,
    });
  }

  /**
   * 可信设备挑战：已配对且带公钥的设备，先取一个一次性 nonce。
   * 未开启免码总开关、找不到设备或设备未交换公钥时一律拒绝。
   */
  trustedChallenge(req, res, body) {
    const now = Date.now();
    if (this.state.trustedAutoConnect === false) {
      this.sendJson(res, 403, { ok: false, error: 'trusted-disabled' });
      return;
    }
    const id = text(body.deviceId, 80);
    const device = (this.state.devices || []).find(d => d.id === id);
    if (!device || device.revoked) {
      this.sendJson(res, 404, { ok: false, error: 'unknown-device' });
      return;
    }
    if (!device.publicKey) {
      this.sendJson(res, 403, { ok: false, error: 'not-trusted' });
      return;
    }
    this.pruneChallenges();
    const nonce = crypto.randomBytes(24).toString('base64url');
    const expiresAt = now + TRUSTED_CHALLENGE_TTL_MS;
    this.challenges.set(nonce, { deviceId: id, expiresAt });
    this.sendJson(res, 200, { ok: true, deviceId: id, nonce, expiresAt, serverTime: now });
  }

  /**
   * 可信设备免码连接：用私钥对 nonce 签名，验签通过后签发 24 小时短时 token。
   * nonce 一次性使用，验签失败也作废，避免暴力试探。
   */
  trustedConnect(req, res, body) {
    const now = Date.now();
    if (this.state.trustedAutoConnect === false) {
      this.sendJson(res, 403, { ok: false, error: 'trusted-disabled' });
      return;
    }
    const id = text(body.deviceId, 80);
    const nonce = text(body.nonce, 200);
    const signature = text(body.signature, 800);
    const device = (this.state.devices || []).find(d => d.id === id);
    if (!device || device.revoked) {
      this.sendJson(res, 404, { ok: false, error: 'unknown-device' });
      return;
    }
    if (!device.publicKey) {
      this.sendJson(res, 403, { ok: false, error: 'not-trusted' });
      return;
    }
    const challenge = this.challenges.get(nonce);
    if (!challenge || challenge.deviceId !== id || challenge.expiresAt < now) {
      this.challenges.delete(nonce);
      this.sendJson(res, 401, { ok: false, error: 'bad-or-expired-nonce' });
      return;
    }
    this.challenges.delete(nonce);
    if (!verifySignature(device.publicKey, nonce, signature)) {
      this.sendJson(res, 401, { ok: false, error: 'bad-signature' });
      return;
    }
    const token = crypto.randomBytes(32).toString('base64url');
    const expiresAt = now + TRUSTED_SESSION_TTL_MS;
    this.sessions.set(digest(token), {
      deviceId: id,
      expiresAt,
      permissions: normalizePermissions(device.permissions),
    });
    device.lastSeen = now;
    this.save();
    this.emitStatus();
    this.sendJson(res, 200, {
      ok: true,
      protocol: PROTOCOL,
      deviceId: id,
      token,
      expiresAt,
      port: this.state.port,
      desktopName: os.hostname(),
    });
  }

  /** 清理过期的挑战值，避免内存堆积。 */
  pruneChallenges() {
    const now = Date.now();
    for (const [nonce, row] of this.challenges.entries()) {
      if (!row || row.expiresAt < now) this.challenges.delete(nonce);
    }
  }

  /** 设置安全开关与每台设备的权限。 */
  setTrustOptions(options = {}) {
    if (options.autoConnect !== undefined) this.state.trustedAutoConnect = !!options.autoConnect;
    if (options.lanOnly !== undefined) this.state.lanOnly = !!options.lanOnly;
    if (options.highRiskConfirm !== undefined) this.state.highRiskConfirm = !!options.highRiskConfirm;
    const permissions = options.permissions;
    if (permissions && typeof permissions === 'object') {
      for (const device of this.state.devices) {
        const patch = permissions[device.id];
        if (!patch) continue;
        device.permissions = normalizePermissions({ ...normalizePermissions(device.permissions), ...patch });
      }
    }
    this.save();
    this.emitStatus();
    return { ok: true, ...this.status() };
  }

  handleConnection(socket, req) {
    const ip = this.clientIp(req);
    socket.link = { authed: false, deviceId: null, alive: true, ip };
    const authTimer = setTimeout(() => {
      if (!socket.link.authed) { try { socket.close(4001, 'auth-timeout'); } catch {} }
    }, 15000);
    socket.link.authTimer = authTimer;
    socket.on('pong', () => { socket.link.alive = true; });
    socket.on('message', raw => {
      let msg;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (!msg || typeof msg !== 'object') return;
      if (!socket.link.authed) {
        if (msg.type !== 'auth') return;
        this.authenticate(socket, msg);
        return;
      }
      if (msg.type === 'ping') {
        this.send(socket, { type: 'pong', at: Date.now() });
      } else if (msg.type === 'task') {
        this.acceptIncomingTask(socket, msg);
      } else if (msg.type === 'task-result') {
        this.acceptTaskResult(socket, msg);
      } else if (msg.type === 'control-result') {
        this.acceptControlResult(socket, msg);
      } else if (msg.type === 'pc-control') {
        this.acceptPcControl(socket, msg);
      } else if (msg.type === 'rtc-signal') {
        const result = this.rtc.receive(socket.link.deviceId, msg, 'phone');
        if (result.error) this.send(socket, { type: 'rtc-signal-error', error: result.error });
      } else if (msg.type === 'rtc-ready') {
        const direction = text(msg.direction, 20);
        if (direction === 'phone-screen') this.rtc.ready(socket.link.deviceId, direction);
      } else if (msg.type === 'media-command') {
        this.handleMediaCommand(socket, msg);
      } else if (msg.type === 'file-offer') {
        this.handleFileOffer(socket, msg);
      } else if (msg.type === 'file-accept' || msg.type === 'file-reject') {
        this.handleFileDecision(socket, msg);
      } else if (msg.type === 'relay') {
        this.handleRelay(socket, msg);
      }
    });
    socket.on('close', () => {
      clearTimeout(authTimer);
      const deviceId = socket.link.deviceId;
      if (deviceId && this.sockets.get(deviceId)?.socket === socket) {
        this.sockets.delete(deviceId);
        this.failControlsForDevice(deviceId);
        this.rtc.closeDevice(deviceId, 'device-disconnected');
        this.pcPendingCounts.delete(deviceId);
        const control = this.controlStatus.get(deviceId);
        if (control) this.controlStatus.set(deviceId, { ...control, connected: false });
        this.mirror.noteStatus(deviceId, 'error', '手机连接已断开，等待重连');
        // pc.stop 会 cancel 输入助手，cancel 先发送 releaseAll 再终止进程。
        this.pc.stop(deviceId, 'phone-disconnected');
        const device = this.state.devices.find(d => d.id === deviceId);
        if (device) device.lastSeen = Date.now();
        this.save();
        this.emitStatus();
      }
    });
    socket.on('error', () => {});
  }

  authenticate(socket, msg) {
    const id = text(msg.deviceId, 80);
    const token = text(msg.token, 300);
    const device = this.state.devices.find(d => d.id === id);
    if (!device || device.revoked || !token) {
      try { socket.close(4003, 'unauthorized'); } catch {}
      return;
    }
    // 长期 token 与免码换来的短时 token 都允许建立长连接。
    if (!this.verifyTokenForDevice(token, id)) {
      try { socket.close(4003, 'unauthorized'); } catch {}
      return;
    }
    const old = this.sockets.get(id);
    if (old && old.socket !== socket) {
      try { old.socket.close(4002, 'replaced'); } catch {}
    }
    clearTimeout(socket.link.authTimer);
    socket.link.authed = true;
    socket.link.deviceId = id;
    device.lastSeen = Date.now();
    this.sockets.set(id, { socket, device });
    this.save();
    this.send(socket, {
      type: 'ready',
      protocol: PROTOCOL,
      deviceId: id,
      desktopName: os.hostname(),
      actions: ['desktop.openUrl', 'desktop.openBrowser', 'desktop.notify', 'desktop.ping', 'desktop.media', 'desktop.pcControl', 'file.transfer', 'presentation.sync', 'phone.mirror', 'phone.remoteControl'],
      maxFileSize: MAX_FILE_SIZE,
    });
    for (const session of this.pc.sessions.values()) {
      if (session.deviceId === id) this.send(socket, { type: 'pc-screen', state: this.pc.public(session) });
    }
    this.emitStatus();
  }

  startHeartbeat() {
    this.heartbeat = setInterval(() => {
      for (const [id, entry] of this.sockets.entries()) {
        const { socket } = entry;
        if (!socket.link.alive) {
          try { socket.terminate(); } catch {}
          this.sockets.delete(id);
          continue;
        }
        socket.link.alive = false;
        try { socket.ping(); } catch {}
      }
    }, 20000);
    if (this.heartbeat.unref) this.heartbeat.unref();
  }

  send(socket, value) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify(value)); return true; } catch { return false; }
  }

  rememberTask(entry) {
    this.state.history.unshift(entry);
    this.state.history = this.state.history.slice(0, HISTORY_LIMIT);
    this.save();
    this.emitStatus();
  }

  updateHistory(id, patch) {
    const row = this.state.history.find(h => h.id === id);
    if (row) Object.assign(row, patch);
    this.save();
    this.emitStatus();
  }

  seenBefore(id) {
    const now = Date.now();
    for (const [key, at] of this.seenTasks) if (now - at > 24 * 60 * 60 * 1000) this.seenTasks.delete(key);
    if (this.seenTasks.has(id)) return true;
    this.seenTasks.set(id, now);
    if (this.seenTasks.size > 1000) this.seenTasks.delete(this.seenTasks.keys().next().value);
    return false;
  }

  async acceptIncomingTask(socket, msg) {
    const id = text(msg.id, 100);
    const action = text(msg.action, 80);
    const args = cleanArgs(action, msg.args);
    const deviceId = socket.link.deviceId;
    const device = this.state.devices.find(d => d.id === deviceId);
    if (!id || !action) return;
    if (this.seenBefore(id)) {
      this.send(socket, { type: 'task-result', id, ok: true, message: 'duplicate-ignored', duplicate: true });
      return;
    }
    const supported = ['desktop.openUrl', 'desktop.openBrowser', 'desktop.notify', 'desktop.ping', 'desktop.pcControlStart', 'desktop.pcControlStop'];
    if (!supported.includes(action)) {
      this.send(socket, { type: 'task-result', id, ok: false, message: 'unsupported-action' });
      return;
    }
    const perms = this.devicePermissions(deviceId);
    if (!perms[this.actionPermission(action)]) {
      this.send(socket, { type: 'task-result', id, ok: false, message: '这台设备的权限开关已关闭' });
      return;
    }
    if (action === 'desktop.pcControlStart') {
      const base = this.requestBase(socket);
      const session = this.pc.start(deviceId, { ...args, base });
      if (!session) {
        this.send(socket, { type: 'task-result', id, ok: false, message: '无法创建电脑画面会话' });
        return;
      }
      this.send(socket, {
        type: 'pc-screen',
        state: this.pc.public(session, base),
      });
    } else if (action === 'desktop.pcControlStop') {
      this.pc.stop(deviceId, 'phone-stop-requested');
    }
    this.rememberTask({
      id,
      direction: 'in',
      deviceId,
      deviceName: device ? device.name : '安卓手机',
      action,
      args,
      status: 'running',
      createdAt: Date.now(),
    });
    const result = await this.executeDesktop(action, args);
    this.updateHistory(id, { status: result.ok ? 'completed' : 'failed', message: result.message || '' });
    this.send(socket, { type: 'task-result', id, ok: !!result.ok, message: result.message || '' });
  }

  async executeDesktop(action, args) {
    try {
      if (action === 'desktop.ping') return { ok: true, message: '电脑在线' };
      if (action === 'desktop.openUrl' || action === 'desktop.openBrowser') {
        if (action === 'desktop.openUrl' && !text(args.url, 4000)) {
          return { ok: false, message: '网址不能为空' };
        }
        const url = safeUrl(args.url || 'https://www.bing.com/');
        if (!url) return { ok: false, message: '只允许打开 HTTP/HTTPS 网址' };
        await this.shell.openExternal(url);
        return { ok: true, message: '已在默认浏览器打开' };
      }
      if (action === 'desktop.notify') {
        const title = text(args.title, 80) || '来自手机的任务';
        const body = text(args.body, 1000);
        if (!body) return { ok: false, message: '通知内容为空' };
        if (!this.Notification || !this.Notification.isSupported()) {
          return { ok: false, message: '电脑系统通知不可用' };
        }
        const n = new this.Notification({ title, body, silent: false });
        if (typeof n.on === 'function') n.on('click', () => { try { this.showMain(); } catch {} });
        n.show();
        return { ok: true, message: '电脑已显示通知' };
      }
      if (action === 'desktop.pcControlStart') {
        return { ok: true, message: '电脑画面控制已开启' };
      }
      if (action === 'desktop.pcControlStop') {
        return { ok: true, message: '电脑画面控制已停止' };
      }
      // 手机端调桌面端 MCP 工具（WebSocket 通道）
      if (action === 'desktop.mcpCall') {
        if (!this.mcp) return { ok: false, message: 'MCP 未注册' };
        const tool = text(args.tool || args.toolName, 80);
        if (!tool) return { ok: false, message: '缺少 tool 参数' };
        const r = await this.mcp.callTool(text(args.serverId, 120), tool, args.args || args.arguments || {});
        return r && r.ok ? { ok: true, message: r.text || JSON.stringify(r.other || '') } : { ok: false, message: r?.error || 'mcp-call-failed' };
      }
      if (action === 'desktop.mcpTools') {
        if (!this.mcp) return { ok: false, message: 'MCP 未注册' };
        const tools = await this.mcp.listAllTools();
        return { ok: true, message: JSON.stringify(tools || []) };
      }
      return { ok: false, message: '不支持的电脑任务' };
    } catch (err) {
      return { ok: false, message: text(err && err.message, 300) || '执行失败' };
    }
  }

  acceptTaskResult(socket, msg) {
    const id = text(msg.id, 100);
    const pending = this.pending.get(id);
    if (!pending || pending.deviceId !== socket.link.deviceId) return;
    clearTimeout(pending.timer);
    this.pending.delete(id);
    const result = { ok: msg.ok !== false, message: text(msg.message, 1000) };
    if (!result.ok && pending.action === 'phone.mirrorStart') this.mirror.remove(pending.deviceId, 'start-failed');
    this.updateHistory(id, { status: result.ok ? 'completed' : 'failed', message: result.message });
    pending.resolve(result);
  }

  sendTask(deviceId, action, args) {
    // 停止投屏是本地清理动作：即使手机已离线，也要立刻关掉桌面观看会话。
    if (text(action, 80) === 'phone.mirrorStop') {
      this.rtc.end(deviceId, 'phone-screen', 'mirror-stopped');
      this.mirror.remove(deviceId, 'stop-requested');
    }
    if (text(action, 80) === 'desktop.pcControlStop') {
      this.rtc.end(deviceId, 'pc-screen', 'pc-control-stopped');
    }
    const device = this.state.devices.find(d => d.id === deviceId);
    const entry = device && this.sockets.get(deviceId);
    if (!device || !entry || !entry.socket.link.authed) {
      return Promise.resolve({ ok: false, error: 'device-offline', message: '手机不在线，请确认大肥鱼已开启设备连接' });
    }
    const allowed = ['phone.openUrl', 'phone.notify', 'phone.speak', 'phone.forwardToWanwan', 'phone.ping', 'phone.mirrorStart', 'phone.mirrorStop', 'phone.openControlSettings'];
    action = text(action, 80);
    if (!allowed.includes(action)) return Promise.resolve({ ok: false, error: 'unsupported-action' });
    const perms = this.devicePermissions(deviceId);
    if (!perms[this.actionPermission(action)]) {
      return Promise.resolve({ ok: false, error: 'permission-denied', message: '这台设备的权限开关已关闭' });
    }
    const clean = cleanArgs(action, args);
    if ((action === 'phone.openUrl') && !safeUrl(clean.url)) {
      return Promise.resolve({ ok: false, error: 'bad-url', message: '只允许 HTTP/HTTPS 网址' });
    }
    if (action !== 'phone.openUrl' && action !== 'phone.ping' && action !== 'phone.mirrorStart'
      && action !== 'phone.mirrorStop' && action !== 'phone.openControlSettings' && !clean.text && !clean.body) {
      return Promise.resolve({ ok: false, error: 'empty-content', message: '内容不能为空' });
    }
    if (action === 'phone.mirrorStart') {
      const base = `http://${this.localAddressForSocket(entry.socket)}:${this.state.port}`;
      const session = this.mirror.create(deviceId, base);
      if (!session) return Promise.resolve({ ok: false, error: 'mirror-create-failed' });
      clean.uploadUrl = `${base}/v1/mirror/${deviceId}/frame`;
      clean.uploadToken = session.uploadToken;
      clean.rtcDirection = 'phone-screen';
    }
    const id = 'task_' + crypto.randomBytes(10).toString('hex');
    // 上传令牌只随任务下发，不进入历史/持久化记录。
    const historyArgs = action === 'phone.mirrorStart'
      ? { fps: clean.fps, maxWidth: clean.maxWidth, quality: clean.quality, transport: clean.transport }
      : clean;
    this.rememberTask({
      id,
      direction: 'out',
      deviceId,
      deviceName: device.name,
      action,
      args: historyArgs,
      status: 'sent',
      createdAt: Date.now(),
    });
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        // 授权弹窗可能超过 25 秒。保留会话：用户随后允许授权时仍可推流，
        // 面板会继续显示“等待授权/打开画面”，用户也可以手动停止。
        if (action === 'phone.mirrorStart') this.mirror.noteStatus(deviceId, 'waiting', '');
        this.updateHistory(id, { status: 'timeout', message: '手机超过 25 秒未响应；若随后授权，画面仍会接入' });
        resolve({ ok: false, error: 'timeout', message: '手机暂未响应；若已在手机上看到授权弹窗，允许后画面会自动接入' });
      }, REQUEST_TIMEOUT_MS);
      this.pending.set(id, { resolve, timer, deviceId, action });
      const sent = this.send(entry.socket, { type: 'task', id, action, args: clean });
      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(id);
        if (action === 'phone.mirrorStart') this.mirror.remove(deviceId, 'send-failed');
        this.updateHistory(id, { status: 'failed', message: '连接已断开' });
        resolve({ ok: false, error: 'send-failed', message: '连接已断开' });
      }
    });
  }

  normalizeControl(action, args) {
    const a = args && typeof args === 'object' ? args : {};
    const point = (...keys) => {
      const out = {};
      for (const k of keys) {
        const v = Number(a[k]);
        if (!Number.isFinite(v) || v < 0 || v > 1) return null;
        out[k] = Math.round(v * 100000) / 100000;
      }
      return out;
    };
    if (action === 'tap' || action === 'longPress') {
      const p = point('x', 'y');
      if (!p) return null;
      if (action === 'longPress') p.duration = Math.max(400, Math.min(2500, Math.round(Number(a.duration) || 650)));
      return p;
    }
    if (action === 'swipe') {
      const p = point('x1', 'y1', 'x2', 'y2');
      if (!p) return null;
      p.duration = Math.max(80, Math.min(3000, Math.round(Number(a.duration) || 350)));
      return p;
    }
    if (action === 'key') {
      const key = text(a.key, 20);
      if (!['back', 'home', 'recents', 'notifications', 'quickSettings', 'enter', 'backspace',
        'up', 'down', 'left', 'right'].includes(key)) return null;
      return { key };
    }
    if (action === 'text') {
      const value = typeof a.text === 'string' ? a.text.slice(0, 4000) : '';
      const mode = a.mode === 'replace' ? 'replace' : 'append';
      if (!value && mode !== 'replace') return null;
      return { text: value, mode, submit: a.submit === true };
    }
    return null;
  }

  /** 高频远程指令不走任务历史、不做 25 秒任务去重；每条独立等待系统手势结果。 */
  sendControl(deviceId, action, args) {
    action = text(action, 30);
    const clean = this.normalizeControl(action, args);
    if (!clean) return Promise.resolve({ ok: false, error: 'bad-control-args', message: '远程操作参数无效' });
    const entry = this.sockets.get(deviceId);
    if (!entry || !entry.socket.link.authed) {
      return Promise.resolve({ ok: false, error: 'device-offline', message: '手机连接已断开' });
    }
    const status = this.controlStatus.get(deviceId);
    if (!status?.connected) {
      return Promise.resolve({
        ok: false, error: 'accessibility-disabled',
        message: '请先在手机上开启“大肥鱼远程触控”无障碍服务',
      });
    }
    const mirror = this.mirror.get(deviceId);
    const rtcReady = !!this.rtc.get(deviceId, 'phone-screen')?.ready;
    if ((!mirror || mirror.state !== 'streaming') && !rtcReady) {
      return Promise.resolve({
        ok: false, error: 'mirror-inactive',
        message: '请先开始投屏，看到手机画面后再远程操作',
      });
    }
    const pendingForDevice = [...this.controlPending.values()].filter(p => p.deviceId === deviceId).length;
    if (pendingForDevice >= 20) return Promise.resolve({ ok: false, error: 'busy', message: '操作过快，请稍候' });
    const requestId = 'ctl_' + crypto.randomBytes(9).toString('hex');
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const p = this.controlPending.get(requestId);
        if (!p) return;
        this.controlPending.delete(requestId);
        resolve({ ok: false, error: 'timeout', message: '手机未响应远程操作' });
      }, 9000);
      this.controlPending.set(requestId, { resolve, timer, deviceId });
      const sent = this.send(entry.socket, { type: 'control', requestId, action, args: clean });
      if (!sent) {
        clearTimeout(timer);
        this.controlPending.delete(requestId);
        resolve({ ok: false, error: 'send-failed', message: '手机连接已断开' });
      }
    });
  }

  acceptControlResult(socket, msg) {
    const requestId = text(msg.requestId, 100);
    const pending = this.controlPending.get(requestId);
    if (!pending || pending.deviceId !== socket.link.deviceId) return;
    clearTimeout(pending.timer);
    this.controlPending.delete(requestId);
    pending.resolve({ ok: msg.ok === true, message: text(msg.message, 300) });
  }

  async acceptPcControl(socket, msg) {
    const deviceId = socket.link.deviceId;
    const requestId = text(msg.requestId, 100);
    const action = text(msg.action, 30);
    if (!action) return;
    const isMove = action === 'move' || action === 'relativeMove';
    const noAck = isMove && msg.noAck === true;
    if (!noAck && !requestId) return;
    if (isMove && Number.isInteger(msg.seq) && msg.seq > 0) {
      const seq = msg.seq;
      if (socket.link.pcSeq && seq <= socket.link.pcSeq) return;
      socket.link.pcSeq = seq;
    }
    const count = this.pcPendingCounts.get(deviceId) || 0;
    // 无回执移动在输入执行器内合并，不占可靠指令并发额度；releaseAll 永远优先。
    if (!noAck && action !== 'releaseAll' && action !== 'reset' && count >= 24) {
      this.send(socket, { type: 'pc-control-result', requestId, ok: false, message: '操作过快，请稍候' });
      return;
    }
    if (!noAck && action !== 'releaseAll' && action !== 'reset') {
      this.pcPendingCounts.set(deviceId, count + 1);
    }
    let result;
    try { result = await this.pc.perform(deviceId, action, msg.args || {}); }
    catch { result = { ok: false, message: '电脑操作执行失败' }; }
    if (!noAck && action !== 'releaseAll' && action !== 'reset') {
      this.pcPendingCounts.set(deviceId, Math.max(0, (this.pcPendingCounts.get(deviceId) || 1) - 1));
    }
    if (noAck) return;
    this.send(socket, {
      type: 'pc-control-result', requestId,
      ok: result.ok === true,
      message: text(result.message || result.error, 300),
      superseded: result.superseded === true,
      ...(result.cursor && Number.isFinite(Number(result.cursor.x)) && Number.isFinite(Number(result.cursor.y))
        ? { cursor: { x: result.cursor.x, y: result.cursor.y } }
        : {}),
      at: Date.now(),
    });
  }

  failControlsForDevice(deviceId, message = '手机连接已断开') {
    for (const [id, p] of [...this.controlPending.entries()]) {
      if (deviceId && p.deviceId !== deviceId) continue;
      clearTimeout(p.timer);
      this.controlPending.delete(id);
      p.resolve({ ok: false, error: 'device-offline', message });
    }
  }

  receiveDesktopRtcSignal(deviceId, msg) {
    const device = this.state.devices.find(d => d.id === deviceId);
    if (!device) return { error: 'unpaired-device' };
    return this.rtc.receive(deviceId, msg, 'desktop');
  }

  endRtcSession(deviceId, direction, reason = 'closed') {
    return this.rtc.end(deviceId, direction, reason);
  }

  sendEvent(deviceId, type, payload = {}) {
    const entry = this.sockets.get(deviceId);
    if (!entry || !entry.socket.link.authed) return false;
    return this.send(entry.socket, { type, ...payload });
  }

  async handleMediaCommand(socket, msg) {
    const action = text(msg.action, 40);
    const requestId = text(msg.requestId, 100);
    const allowed = ['status', 'play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
    let result = { ok: false, error: 'unsupported-media-command' };
    if (allowed.includes(action) && typeof this.mediaController === 'function') {
      try { result = await this.mediaController(action, msg.args || {}); }
      catch { result = { ok: false, error: 'media-control-failed' }; }
    } else if (allowed.includes(action)) {
      result = { ok: false, error: 'media-unavailable', message: '桌面媒体控制未就绪' };
    }
    if (requestId) this.send(socket, { type: 'media-result', requestId, ...result });
    if (result.state) this.send(socket, { type: 'media-state', state: result.state });
  }

  handleFileOffer(socket, msg) {
    const offerId = text(msg.offerId, 100);
    const meta = msg.file && typeof msg.file === 'object' ? msg.file : {};
    const name = text(meta.name, 180);
    const size = Number(meta.size);
    if (!this.devicePermissions(socket.link.deviceId).files) {
      this.send(socket, { type: 'file-rejected', offerId, reason: 'permission-denied' });
      return;
    }
    if (!offerId || !name || !Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) {
      this.send(socket, { type: 'file-result', offerId, accepted: false, error: 'bad-file' });
      return;
    }
    const origin = text(msg.origin, 30) || 'phone';
    if (!this.pendingOffers) this.pendingOffers = new Map();
    const timer = setTimeout(() => {
      this.pendingOffers.delete(offerId);
      this.sendEvent(socket.link.deviceId, 'file-decision', { offerId, accepted: false, error: 'offer-timeout' });
    }, 60000);
    this.pendingOffers.set(offerId, {
      deviceId: socket.link.deviceId,
      meta: { name, size, mime: text(meta.mime, 120), origin },
      timer,
    });
    this.emit('file-offer', {
      offerId,
      deviceId: socket.link.deviceId,
      deviceName: this.state.devices.find(d => d.id === socket.link.deviceId)?.name || '安卓手机',
      direction: 'in',
      name, size, mime: text(meta.mime, 120), origin,
    });
    this.send(socket, { type: 'file-offer-received', offerId });
  }

  async handleFileDecision(socket, msg) {
    // 手机回应电脑发出的邀约；具体等待由 createFileOffer 的 Promise 处理。
    const offerId = text(msg.offerId, 100);
    const pending = this.fileOffers && this.fileOffers.get(offerId);
    if (!pending || pending.deviceId !== socket.link.deviceId) return;
    clearTimeout(pending.timer);
    this.fileOffers.delete(offerId);
    if (msg.type === 'file-reject') {
      pending.resolve({ ok: false, error: 'rejected', message: '对方拒绝接收文件' });
      return;
    }
    try {
      const file = msg.upload
        ? this.files.createUpload(socket.link.deviceId, pending.meta)
        : this.files.createDownload(socket.link.deviceId, pending.meta.filePath, pending.meta);
      const base = this.requestBase(socket);
      const payload = { ...file, url: base + file.url, uploadUrl: file.uploadUrl ? base + file.uploadUrl : '' };
      this.send(socket, { type: 'file-decision', offerId: msg.offerId, accepted: true, file: payload });
      pending.resolve({ ok: true, file: payload });
    } catch (err) {
      pending.resolve({ ok: false, error: String(err && err.message || err) });
    }
  }

  requestBase(socket) {
    const port = this.state.port;
    return `http://${this.localAddressForSocket(socket)}:${port}`;
  }

  localAddressForSocket(socket) {
    try {
      const local = socket._socket && socket._socket.localAddress;
      if (local) {
        if (/^(::1|127\.|::ffff:127\.)/.test(local)) return '127.0.0.1';
        return local.replace(/^::ffff:/, '');
      }
    } catch {}
    return this.addresses()[0]?.address || '127.0.0.1';
  }

  async prepareDesktopDownload(meta) {
    if (meta.filePath) return this.files.createDownload(meta.deviceId || '', meta.filePath, meta);
    throw new Error('missing-file-path');
  }

  offerFile(deviceId, meta = {}) {
    const entry = this.sockets.get(deviceId);
    if (!entry) return Promise.resolve({ ok: false, error: 'device-offline' });
    meta = { ...meta, filePath: path.resolve(String(meta.filePath || meta.path || '')) };
    if (typeof this.allowFilePath === 'function' && !this.allowFilePath(meta.filePath)) {
      return Promise.resolve({ ok: false, error: 'path-not-allowed' });
    }
    const offerId = 'offer_' + crypto.randomBytes(9).toString('hex');
    if (!this.fileOffers) this.fileOffers = new Map();
    const name = text(meta.name || (meta.filePath && path.basename(meta.filePath)), 180);
    const size = Number(meta.size || (meta.filePath && fs.statSync(meta.filePath).size));
    if (!name || !Number.isFinite(size) || size <= 0 || size > MAX_FILE_SIZE) {
      return Promise.resolve({ ok: false, error: 'bad-file' });
    }
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.fileOffers.delete(offerId);
        resolve({ ok: false, error: 'offer-timeout', message: '手机未在 60 秒内确认接收' });
      }, 60000);
      this.fileOffers.set(offerId, { resolve, timer, deviceId, meta: { ...meta, name, size } });
      this.send(entry.socket, {
        type: 'file-offer', offerId, direction: 'out',
        file: { name, size, mime: text(meta.mime, 120), origin: text(meta.origin, 30) },
      });
    });
  }

  async acceptIncomingFile(offerId, accepted) {
    const pending = this.pendingOffers && this.pendingOffers.get(offerId);
    if (!pending) return { ok: false, error: 'offer-expired' };
    clearTimeout(pending.timer);
    this.pendingOffers.delete(offerId);
    if (!accepted) {
      this.sendEvent(pending.deviceId, 'file-decision', { offerId, accepted: false });
      return { ok: true };
    }
    try {
      const file = this.files.createUpload(pending.deviceId, pending.meta);
      const entry = this.sockets.get(pending.deviceId);
      const base = entry ? this.requestBase(entry.socket) : '';
      const payload = { ...file, url: base + file.url, uploadUrl: base + file.uploadUrl };
      this.sendEvent(pending.deviceId, 'file-decision', { offerId, accepted: true, file: payload });
      return { ok: true, file: payload };
    } catch (err) {
      this.sendEvent(pending.deviceId, 'file-decision', { offerId, accepted: false, error: 'create-upload-failed' });
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  handleRelay(socket, msg) {
    const kind = text(msg.kind, 40);
    if (!['media-sync', 'presentation-sync', 'chat-event', 'mirror-status', 'mirror-stats', 'control-status'].includes(kind)) return;
    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : {};
    if (kind === 'mirror-status') {
      this.mirror.noteStatus(socket.link.deviceId, text(payload.state, 20), text(payload.message, 300), payload);
    }
    if (kind === 'mirror-stats') {
      this.mirror.noteStats(socket.link.deviceId, payload);
    }
    if (kind === 'control-status') {
      this.controlStatus.set(socket.link.deviceId, {
        enabled: payload.enabled === true,
        connected: payload.connected === true,
      });
      this.emitStatus();
    }
    this.emit('relay', { deviceId: socket.link.deviceId, kind, payload });
    if (kind === 'presentation-sync') {
      const page = Math.max(1, Math.min(10000, Number(payload.page) || 1));
      this.emit('presentation-sync', { deviceId: socket.link.deviceId, ...payload, page });
    } else if (kind === 'media-sync') {
      this.emit('media-sync', { deviceId: socket.link.deviceId, ...payload });
    }
    this.send(socket, { type: 'relay-ack', kind, at: Date.now() });
  }

  removeDevice(id) {
    const entry = this.sockets.get(id);
    this.rtc.closeDevice(id, 'unpaired');
    this.mirror.remove(id, 'unpaired');
    this.pc.stop(id, 'unpaired');
    this.controlStatus.delete(id);
    this.failControlsForDevice(id, '配对已移除');
    if (entry) {
      try { entry.socket.close(4004, 'unpaired'); } catch {}
      this.sockets.delete(id);
    }
    // 撤销后该设备的免码通道与长期 token 同时作废。
    for (const [hash, session] of this.sessions.entries()) {
      if (session.deviceId === id) this.sessions.delete(hash);
    }
    for (const [nonce, row] of this.challenges.entries()) {
      if (row && row.deviceId === id) this.challenges.delete(nonce);
    }
    this.state.devices = this.state.devices.filter(d => d.id !== id);
    this.save();
    this.emitStatus();
    return { ok: true, ...this.status() };
  }

  clearHistory() {
    this.state.history = [];
    this.save();
    this.emitStatus();
    return { ok: true, ...this.status() };
  }
}

module.exports = { DeviceLinkServer, safeUrl, PROTOCOL, DEFAULT_PORT };
