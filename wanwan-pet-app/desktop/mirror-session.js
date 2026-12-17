'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');

const MAX_FRAME_SIZE = 3 * 1024 * 1024;
const GRANT_TTL_MS = 2 * 60 * 60 * 1000;
const STALL_MS = 12000;

function safeDeviceId(value) {
  const id = String(value || '');
  return /^dev_[a-f0-9]{8,32}$/.test(id) ? id : '';
}

function timingEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}

/**
 * 手机投屏会话：手机端用 POST 上报 JPEG 帧，电脑端用 multipart/x-mixed-replace
 * 或单帧快照观看。每个会话有独立的上传令牌和观看 grant，不复用配对 token。
 * 帧只保存在内存中，不落盘。
 */
class MirrorHub extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
  }

  create(deviceId, base = '') {
    deviceId = safeDeviceId(deviceId);
    if (!deviceId) return null;
    const old = this.sessions.get(deviceId);
    if (old && (old.state === 'waiting' || old.state === 'streaming')) {
      // 重复点击/超时重试不是新一轮投屏：保留同一上传令牌和观看 grant，
      // 避免旧上传请求因令牌轮换收到 403，也避免正在播放的查看器失效。
      if (base) old.base = String(base);
      this.emitUpdate(old);
      return old;
    }
    if (old) this.destroyViewers(old, 'replaced');
    const session = {
      deviceId,
      base: String(base || ''),
      uploadToken: crypto.randomBytes(24).toString('base64url'),
      grant: crypto.randomBytes(24).toString('base64url'),
      frame: null,
      seq: 0,
      width: 0,
      height: 0,
      state: 'waiting',
      error: '',
      startedAt: Date.now(),
      lastFrameAt: 0,
      frames: 0,
      bytes: 0,
      lastFrameBytes: 0,
      actualFps: 0,
      fpsStartedAt: Date.now(),
      fpsFrames: 0,
      viewers: new Set(),
      grantExpiresAt: Date.now() + GRANT_TTL_MS,
    };
    this.sessions.set(deviceId, session);
    this.emitUpdate(session);
    return session;
  }

  get(deviceId) {
    return this.sessions.get(safeDeviceId(deviceId)) || null;
  }

  remove(deviceId, reason = 'stopped') {
    const session = this.get(deviceId);
    if (!session) return false;
    this.destroyViewers(session, reason);
    this.sessions.delete(session.deviceId);
    this.emitUpdate(session, { removed: true, reason });
    return true;
  }

  removeAll() {
    this.closeAll('shutdown');
  }

  closeAll(reason = 'stopped') {
    for (const id of [...this.sessions.keys()]) this.remove(id, reason);
  }

  destroyViewers(session, reason) {
    for (const res of session.viewers) {
      try {
        if (!res.writableEnded) {
          res.end(`\r\n--frame\r\nContent-Type: text/plain\r\n\r\n${reason}\r\n`);
        }
      } catch {}
      try { res.destroy(); } catch {}
    }
    session.viewers.clear();
  }

  /** 手机通过 relay 上报尺寸、授权失败或主动停止等状态。 */
  noteStatus(deviceId, state, error = '', extra = {}) {
    const session = this.get(deviceId);
    if (!session) return;
    const allowed = ['waiting', 'streaming', 'error', 'stopped'];
    if (allowed.includes(state)) session.state = state;
    session.error = state === 'error' || state === 'stopped' ? String(error || '').slice(0, 300) : '';
    const width = Math.max(0, Math.min(10000, Number(extra.width) || 0));
    const height = Math.max(0, Math.min(10000, Number(extra.height) || 0));
    if (width && height) {
      session.width = width;
      session.height = height;
    } else if (state === 'streaming' && /^\d{2,5}x\d{2,5}$/.test(String(error || ''))) {
      // 兼容旧 APK 把 "960x2132" 放在 message 中的上报方式，且不得把它当错误文案。
      const [w, h] = String(error).split('x').map(Number);
      session.width = w;
      session.height = h;
    }
    if (state === 'error' || state === 'stopped') this.destroyViewers(session, state);
    this.emitUpdate(session);
  }

  noteStats(deviceId, extra = {}) {
    const session = this.get(deviceId);
    if (!session) return;
    const fps = Number(extra.actualFps);
    const bytes = Number(extra.lastFrameBytes);
    if (Number.isFinite(fps) && fps >= 0 && fps <= 60) session.actualFps = Math.round(fps * 10) / 10;
    if (Number.isFinite(bytes) && bytes > 0) session.lastFrameBytes = Math.round(bytes);
    this.emitUpdate(session);
  }

  public(session, base = '') {
    if (!session) return null;
    const root = session.base || base;
    return {
      deviceId: session.deviceId,
      state: session.state,
      error: session.error,
      width: session.width,
      height: session.height,
      frames: session.frames,
      bytes: session.bytes,
      lastFrameBytes: session.lastFrameBytes,
      actualFps: session.actualFps,
      startedAt: session.startedAt,
      lastFrameAt: session.lastFrameAt,
      streamUrl: root ? `${root}/v1/mirror/${session.deviceId}/stream?grant=${encodeURIComponent(session.grant)}` : '',
      snapshotUrl: root ? `${root}/v1/mirror/${session.deviceId}/snapshot?grant=${encodeURIComponent(session.grant)}` : '',
    };
  }

  publicAll(base = '') {
    return [...this.sessions.values()].map(s => this.public(s, base));
  }

  emitUpdate(session, extra = {}) {
    try { this.emit('update', { ...this.public(session), ...extra }); } catch {}
  }

  authorizeView(url, deviceId) {
    const session = this.get(deviceId);
    if (!session) return null;
    if (session.grantExpiresAt < Date.now()) return null;
    if (!timingEqual(url.searchParams.get('grant'), session.grant)) return null;
    return session;
  }

  /** HTTP 入口；返回 true 表示路径属于投屏接口。 */
  async handle(req, res, url, deviceId, action) {
    if (!['frame', 'stream', 'snapshot'].includes(action)) return false;
    const session = this.get(deviceId);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');

    if (action === 'frame') {
      if (req.method !== 'POST') return this.json(res, 405, { ok: false, error: 'method-not-allowed' });
      if (!session || !timingEqual(req.headers['x-ww-mirror-token'], session.uploadToken)) {
        return this.json(res, 403, { ok: false, error: 'bad-mirror-token' });
      }
      await this.receiveFrame(req, res, session, url);
      return true;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return this.json(res, 405, { ok: false, error: 'method-not-allowed' });
    }
    const authed = this.authorizeView(url, deviceId);
    if (!authed) return this.json(res, 403, { ok: false, error: 'invalid-or-expired-grant' });

    if (action === 'snapshot') {
      if (!session.frame) return this.json(res, 404, { ok: false, error: 'no-frame-yet' });
      res.writeHead(200, {
        'Content-Type': 'image/jpeg',
        'Content-Length': session.frame.length,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(session.frame);
      return true;
    }

    this.stream(req, res, session);
    return true;
  }

  json(res, code, value) {
    const data = Buffer.from(JSON.stringify(value));
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
    res.end(data);
  }

  receiveFrame(req, res, session, url) {
    return new Promise(resolve => {
      const chunks = [];
      let size = 0;
      let done = false;
      const finish = (code, value) => {
        if (done) return;
        done = true;
        this.json(res, code, value);
        resolve();
      };
      req.on('data', chunk => {
        if (done) return;
        size += chunk.length;
        if (size > MAX_FRAME_SIZE) {
          finish(413, { ok: false, error: 'frame-too-large' });
          try { req.destroy(); } catch {}
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        if (done) return;
        const buf = Buffer.concat(chunks, size);
        if (buf.length < 64 || buf[0] !== 0xff || buf[1] !== 0xd8) {
          finish(400, { ok: false, error: 'not-jpeg' });
          return;
        }
        const w = Math.max(0, Math.min(10000, Number(url.searchParams.get('w')) || 0));
        const h = Math.max(0, Math.min(10000, Number(url.searchParams.get('h')) || 0));
        session.frame = buf;
        session.seq++;
        session.width = w || session.width;
        session.height = h || session.height;
        session.frames++;
        session.fpsFrames++;
        session.bytes += buf.length;
        session.lastFrameBytes = buf.length;
        const fpsElapsed = Date.now() - session.fpsStartedAt;
        if (fpsElapsed >= 1000) {
          session.actualFps = Math.round(session.fpsFrames * 10000 / fpsElapsed) / 10;
          session.fpsFrames = 0;
          session.fpsStartedAt = Date.now();
        }
        session.lastFrameAt = Date.now();
        session.grantExpiresAt = Date.now() + GRANT_TTL_MS;
        if (session.state !== 'streaming') {
          session.state = 'streaming';
          this.emitUpdate(session);
        } else if (session.frames % 30 === 0) {
          // 约每秒一次的统计推送，前端据此显示帧率/流量，不逐帧刷 IPC。
          this.emitUpdate(session);
        }
        this.broadcast(session);
        finish(200, { ok: true, seq: session.seq });
      });
      req.on('aborted', () => { if (!done) { done = true; resolve(); } });
      req.on('error', () => { if (!done) { done = true; resolve(); } });
    });
  }

  broadcast(session) {
    if (!session.viewers.size) return;
    const header = Buffer.from(
      `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${session.frame.length}\r\n` +
      `X-WW-Seq: ${session.seq}\r\n\r\n`
    );
    for (const res of [...session.viewers]) {
      if (res.writableEnded || res.destroyed) { session.viewers.delete(res); continue; }
      // 慢客户端不无限积压帧；超过约 4MB 缓冲就断开，电脑端可重新打开画面。
      if (res.writableLength > 4 * 1024 * 1024) {
        session.viewers.delete(res);
        try { res.destroy(); } catch {}
        continue;
      }
      try {
        res.write(header);
        res.write(session.frame);
        res.write('\r\n');
      } catch {
        session.viewers.delete(res);
        try { res.destroy(); } catch {}
      }
    }
  }

  stream(req, res, session) {
    res.writeHead(200, {
      'Content-Type': 'multipart/x-mixed-replace; boundary=frame',
      'Cache-Control': 'no-store, no-cache',
      Connection: 'close',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders?.();
    session.viewers.add(res);
    if (session.frame) {
      try {
        res.write(Buffer.from(
          `--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${session.frame.length}\r\n\r\n`
        ));
        res.write(session.frame);
        res.write('\r\n');
      } catch {}
    } else {
      try { res.write(': waiting for phone frame\r\n\r\n'); } catch {}
    }
    const remove = () => {
      session.viewers.delete(res);
      clearInterval(keepAlive);
    };
    const keepAlive = setInterval(() => {
      if (res.writableEnded || res.destroyed) return remove();
      // 注释行保活，不破坏 multipart 边界。
      try { res.write(': keepalive\r\n\r\n'); } catch { remove(); }
    }, 15000);
    if (keepAlive.unref) keepAlive.unref();
    req.on('close', remove);
    res.on('close', remove);
  }
}

module.exports = { MirrorHub, MAX_FRAME_SIZE, safeDeviceId };
