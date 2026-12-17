'use strict';

const { EventEmitter } = require('events');

const DEVICE_ID = /^dev_[a-f0-9]{8,32}$/;
const SESSION_ID = /^rtc_[A-Za-z0-9_-]{8,80}$/;
const DIRECTIONS = new Set(['phone-screen', 'pc-screen']);
const SIGNAL_TYPES = new Set(['offer', 'answer', 'ice', 'bye', 'error']);
const MAX_SDP = 180 * 1024;
const MAX_CANDIDATE = 4096;
const MAX_ERROR = 300;
const WINDOW_MS = 10000;
const MAX_MESSAGES_PER_WINDOW = 160;
const MAX_OFFERS_PER_MINUTE = 12;

function cleanText(value, max) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

/**
 * RTC 信令只负责会话路由，不解析或转发任意业务 JSON。
 * 每个设备、每个方向最多一个活动会话；Offer 可替换旧会话。
 */
class RtcSignaling extends EventEmitter {
  constructor({ sendToDevice = null, now = () => Date.now() } = {}) {
    super();
    this.sendToDevice = sendToDevice;
    this.now = now;
    this.sessions = new Map();
    this.rate = new Map();
  }

  key(deviceId, direction) {
    return `${deviceId}|${direction}`;
  }

  validEnvelope(deviceId, msg) {
    if (!DEVICE_ID.test(String(deviceId || '')) || !msg || typeof msg !== 'object') {
      return { error: 'bad-device-or-message' };
    }
    const direction = String(msg.direction || '');
    const sessionId = String(msg.sessionId || '');
    if (!DIRECTIONS.has(direction)) return { error: 'bad-direction' };
    if (!SESSION_ID.test(sessionId)) return { error: 'bad-session-id' };
    const signal = msg.signal;
    if (!signal || typeof signal !== 'object') return { error: 'bad-signal' };
    const type = String(signal.type || '');
    if (!SIGNAL_TYPES.has(type)) return { error: 'bad-signal-type' };
    if (type === 'offer' || type === 'answer') {
      const sdp = cleanText(signal.sdp, MAX_SDP + 1);
      if (!sdp || sdp.length > MAX_SDP) return { error: 'bad-sdp' };
      return { direction, sessionId, signal: { type, sdp } };
    }
    if (type === 'ice') {
      const candidate = cleanText(signal.candidate, MAX_CANDIDATE + 1);
      if (!candidate || candidate.length > MAX_CANDIDATE) return { error: 'bad-candidate' };
      const mid = signal.sdpMid == null ? '' : cleanText(signal.sdpMid, 64);
      if (signal.sdpMid != null && !mid) return { error: 'bad-sdp-mid' };
      const index = Number.isInteger(signal.sdpMLineIndex) ? signal.sdpMLineIndex : -1;
      if (index < 0 || index > 64) return { error: 'bad-sdp-index' };
      const usernameFragment = cleanText(signal.usernameFragment, 256);
      return {
        direction, sessionId,
        signal: {
          type, candidate, sdpMid: mid || null, sdpMLineIndex: index,
          ...(usernameFragment ? { usernameFragment } : {}),
        },
      };
    }
    if (type === 'error') {
      return { direction, sessionId, signal: { type, message: cleanText(signal.message, MAX_ERROR) } };
    }
    return { direction, sessionId, signal: { type } };
  }

  allowRate(deviceId, direction, type) {
    const now = this.now();
    const key = this.key(deviceId, direction);
    let row = this.rate.get(key);
    if (!row || now - row.startedAt >= WINDOW_MS) {
      row = { startedAt: now, count: 0, offerStartedAt: now, offers: 0 };
      this.rate.set(key, row);
    }
    row.count++;
    if (row.count > MAX_MESSAGES_PER_WINDOW) return false;
    if (type === 'offer') {
      if (now - row.offerStartedAt >= 60000) {
        row.offerStartedAt = now;
        row.offers = 0;
      }
      row.offers++;
      if (row.offers > MAX_OFFERS_PER_MINUTE) return false;
    }
    return true;
  }

  /**
   * origin=phone：来自已鉴权手机，投递给桌面。
   * origin=desktop：来自已校验 IPC 的桌面窗口，投递给手机。
   */
  receive(deviceId, msg, origin = 'phone') {
    const checked = this.validEnvelope(deviceId, msg);
    if (process.env.WW_RTC_DEBUG) {
      console.log('[rtc] receive', origin, deviceId, msg?.direction, msg?.sessionId, msg?.signal?.type, checked.error || 'ok');
    }
    if (checked.error) return checked;
    const { direction, sessionId, signal } = checked;
    if (!this.allowRate(deviceId, direction, signal.type)) return { error: 'rate-limited' };
    const key = this.key(deviceId, direction);
    let session = this.sessions.get(key);

    if (signal.type === 'offer') {
      if (session && session.sessionId !== sessionId) {
        this.emitClose(session, 'replaced');
      }
      session = {
        deviceId, direction, sessionId,
        startedAt: this.now(), lastAt: this.now(),
        offer: null, offerOrigin: '', ready: false,
      };
      this.sessions.set(key, session);
    } else if (!session || session.sessionId !== sessionId) {
      // ICE 可能紧随 Offer，但不允许凭随机 sessionId 向另一会话注入候选。
      if (signal.type === 'bye') return { ok: true, ignored: true };
      return { error: 'unknown-session' };
    } else {
      session.lastAt = this.now();
    }

    const envelope = { type: 'rtc-signal', sessionId, direction, signal };
    if (signal.type === 'offer') {
      // 手机可能还在系统录屏授权页；保留 Offer，等原生 publisher ready 后重发。
      session.offer = envelope;
      session.offerOrigin = origin;
    }
    if (signal.type === 'answer' && session) session.ready = true;
    this.emit('signal', { deviceId, origin, ...envelope });
    if (origin === 'desktop' && this.sendToDevice) {
      const sent = this.sendToDevice(deviceId, envelope);
      if (!sent && signal.type === 'offer') return { ok: true, queued: true, envelope };
      if (!sent) return { error: 'device-offline' };
    }
    // 上面的 signal 事件已把 bye 交给对端；这里只清理本地会话，不回环再发一次。
    if (signal.type === 'bye') this.closeSession(session, 'bye', false);
    return { ok: true, envelope };
  }

  emitClose(session, reason) {
    this.emit('close', {
      deviceId: session.deviceId,
      direction: session.direction,
      sessionId: session.sessionId,
      reason: String(reason || 'closed').slice(0, 80),
    });
  }

  closeSession(session, reason, emitSignal = true) {
    if (!session) return false;
    const key = this.key(session.deviceId, session.direction);
    if (this.sessions.get(key) !== session) return false;
    this.sessions.delete(key);
    this.rate.delete(key);
    if (emitSignal) {
      const envelope = {
        type: 'rtc-signal',
        sessionId: session.sessionId,
        direction: session.direction,
        signal: { type: 'bye' },
      };
      if (this.sendToDevice) {
        try { this.sendToDevice(session.deviceId, envelope); } catch {}
      }
      this.emit('signal', { deviceId: session.deviceId, origin: 'server', ...envelope });
    }
    this.emitClose(session, reason);
    return true;
  }

  ready(deviceId, direction, sendToDevice = null) {
    const session = this.get(deviceId, direction);
    if (!session?.offer || session.offerOrigin !== 'desktop') return { ok: false, error: 'no-pending-offer' };
    const send = sendToDevice || this.sendToDevice;
    if (!send) return { ok: false, error: 'no-sender' };
    const sent = send(deviceId, session.offer);
    return sent ? { ok: true, envelope: session.offer } : { ok: false, error: 'device-offline' };
  }

  end(deviceId, direction, reason = 'closed') {
    if (!DIRECTIONS.has(direction)) return false;
    const session = this.sessions.get(this.key(deviceId, direction));
    return this.closeSession(session, reason, true);
  }

  closeDevice(deviceId, reason = 'device-disconnected') {
    for (const session of [...this.sessions.values()]) {
      if (session.deviceId === deviceId) this.closeSession(session, reason, false);
    }
    for (const key of [...this.rate.keys()]) {
      if (key.startsWith(`${deviceId}|`)) this.rate.delete(key);
    }
  }

  get(deviceId, direction) {
    return this.sessions.get(this.key(deviceId, direction)) || null;
  }
}

module.exports = {
  RtcSignaling,
  DIRECTIONS,
  MAX_SDP,
  MAX_CANDIDATE,
};
