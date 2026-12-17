/**
 * 远控画面的轻量 WebRTC 观看端。只处理 video recvonly，不申请麦克风/摄像头。
 * 信令通过现有配对连接发送；本类不知道配对 token 或 HTTP 帧地址。
 */

const DIRECTIONS = new Set(['phone-screen', 'pc-screen']);

function sessionId() {
  const bytes = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return `rtc_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
}

function number(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

export class RtcVideoViewer {
  constructor(options = {}) {
    if (!DIRECTIONS.has(options.direction)) throw new Error('bad-rtc-direction');
    this.direction = options.direction;
    this.deviceId = String(options.deviceId || '');
    this.video = options.video || null;
    this.sendSignal = typeof options.sendSignal === 'function' ? options.sendSignal : null;
    this.onState = typeof options.onState === 'function' ? options.onState : () => {};
    this.onStats = typeof options.onStats === 'function' ? options.onStats : () => {};
    this.pc = null;
    this.id = sessionId();
    this.closed = false;
    this.remoteSet = false;
    this.pendingIce = [];
    this.statsTimer = null;
    this.timeoutTimer = null;
    this.startedAt = Date.now();
    this.lastStats = null;
    this.lastAt = 0;
    this.bytes = 0;
    this.frames = 0;
    this.connected = false;
    this.reconnectAttempts = 0;
    this.reconnectTimer = null;
    this.disposed = false;
    this.timeoutMs = Math.max(8000, Number(options.timeoutMs) || 20000);
    this.maxReconnects = Math.max(0, Number(options.maxReconnects ?? 2));
  }

  static supported() {
    return typeof RTCPeerConnection === 'function';
  }

  async start() {
    if (this.closed) return false;
    if (!RtcVideoViewer.supported() || !this.sendSignal) {
      this.fail('unsupported');
      return false;
    }
    try {
      this.onState('connecting', '正在建立实时画面…');
      this.pc = new RTCPeerConnection({
        iceServers: [],
        bundlePolicy: 'max-bundle',
        rtcpMuxPolicy: 'require',
      });
      const receiverTransceiver = this.pc.addTransceiver('video', { direction: 'recvonly' });
      try {
        if (receiverTransceiver?.receiver) receiverTransceiver.receiver.playoutDelayHint = 0;
      } catch {}
      this.pc.addEventListener('track', event => {
        if (this.closed) return;
        const stream = event.streams?.[0] || new MediaStream([event.track]);
        if (this.video) {
          this.video.srcObject = stream;
          this.video.muted = true;
          this.video.playsInline = true;
          const play = this.video.play?.();
          if (play?.catch) play.catch(() => {});
        }
        this.onState('track', '正在接收实时画面…');
      });
      this.pc.addEventListener('icecandidate', event => {
        if (!event.candidate) return;
        this.send({
          type: 'ice',
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid || '',
          sdpMLineIndex: event.candidate.sdpMLineIndex ?? 0,
          usernameFragment: event.candidate.usernameFragment || '',
        });
      });
      this.pc.addEventListener('connectionstatechange', () => {
        if (!this.pc || this.closed) return;
        const state = this.pc.connectionState;
        if (state === 'connected') {
          this.connected = true;
          this.reconnectAttempts = 0;
          clearTimeout(this.timeoutTimer);
          this.onState('connected', '');
          this.startStats();
        } else if (state === 'reconnecting' || state === 'disconnected') {
          this.onState('waiting', '实时画面连接中断，正在恢复…');
        } else if (state === 'failed' || state === 'closed') {
          if (!this.closed) this.fail(state === 'failed' ? 'connection-failed' : 'closed');
        }
      });
      this.pc.addEventListener('iceconnectionstatechange', () => {
        if (!this.pc || this.closed) return;
        if (this.pc.iceConnectionState === 'failed') this.fail('ice-failed');
      });
      const offer = await this.pc.createOffer({
        offerToReceiveVideo: true,
        offerToReceiveAudio: false,
      });
      if (this.closed) return false;
      await this.pc.setLocalDescription(offer);
      this.send({ type: 'offer', sdp: this.pc.localDescription.sdp });
      this.timeoutTimer = setTimeout(() => {
        if (!this.connected && !this.closed) this.fail('timeout');
      }, this.timeoutMs);
      return true;
    } catch (error) {
      this.fail('offer-failed');
      return false;
    }
  }

  send(signal) {
    if (!this.sendSignal || this.closed) return;
    try {
      this.sendSignal({
        type: 'rtc-signal',
        sessionId: this.id,
        direction: this.direction,
        signal,
      });
    } catch {}
  }

  async handle(envelope) {
    if (this.closed || !envelope || envelope.direction !== this.direction) return;
    if (envelope.sessionId && envelope.sessionId !== this.id) return;
    const signal = envelope.signal;
    if (!signal || !this.pc) return;
    try {
      if (signal.type === 'answer' && signal.sdp) {
        await this.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp });
        this.remoteSet = true;
        const pending = this.pendingIce.splice(0);
        for (const candidate of pending) await this.addIce(candidate);
      } else if (signal.type === 'ice' && signal.candidate) {
        const candidate = {
          candidate: signal.candidate,
          sdpMid: signal.sdpMid || '',
          sdpMLineIndex: signal.sdpMLineIndex ?? 0,
          ...(signal.usernameFragment ? { usernameFragment: signal.usernameFragment } : {}),
        };
        if (!this.remoteSet) {
          if (this.pendingIce.length < 80) this.pendingIce.push(candidate);
        } else await this.addIce(candidate);
      } else if (signal.type === 'bye') {
        this.fail('peer-closed', false);
      } else if (signal.type === 'error') {
        this.fail('signal-error', false);
      }
    } catch {
      // 单个坏候选不应中断整个会话；Answer 失败则交给超时/降级处理。
      if (signal.type === 'answer') this.fail('bad-answer');
    }
  }

  async addIce(candidate) {
    if (!this.pc || this.closed) return;
    try { await this.pc.addIceCandidate(candidate); } catch {}
  }

  startStats() {
    if (this.statsTimer) return;
    const tick = async () => {
      if (this.closed || !this.pc) return;
      try {
        const reports = await this.pc.getStats();
        let inbound = null;
        let candidatePair = null;
        reports.forEach(report => {
          if (report.type === 'inbound-rtp' && report.kind === 'video') inbound = report;
          if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') candidatePair = report;
        });
        if (inbound) {
          const now = Date.now();
          const dt = this.lastAt ? Math.max(200, now - this.lastAt) : 1000;
          const bytes = number(inbound.bytesReceived);
          const frames = number(inbound.framesDecoded);
          const dBytes = this.lastStats ? Math.max(0, bytes - this.bytes) : 0;
          const dFrames = this.lastStats ? Math.max(0, frames - this.frames) : 0;
          const jitterDelay = number(inbound.jitterBufferDelay);
          const jitterEmitted = number(inbound.jitterBufferEmittedCount);
          const stats = {
            fps: Math.round(dFrames * 10000 / dt) / 10,
            bitrateKbps: Math.round(dBytes * 8 * 10 / dt),
            rttMs: Math.round(number(candidatePair?.currentRoundTripTime) * 1000),
            packetsLost: number(inbound.packetsLost),
            jitterMs: Math.round(number(inbound.jitter) * 1000),
            dropped: number(inbound.framesDropped),
            decodeMs: Math.round(number(inbound.totalDecodeTime) * 1000),
            jitterBufferMs: jitterEmitted > 0 ? Math.round(jitterDelay * 1000 / jitterEmitted) : 0,
            width: number(inbound.frameWidth) || this.video?.videoWidth || 0,
            height: number(inbound.frameHeight) || this.video?.videoHeight || 0,
          };
          this.bytes = bytes;
          this.frames = frames;
          this.lastAt = now;
          this.lastStats = inbound;
          this.onStats(stats);
        }
      } catch {}
    };
    void tick();
    this.statsTimer = setInterval(tick, 1000);
  }

  fail(reason, notifyPeer = true) {
    if (this.disposed) return;
    if (this.connected && this.reconnectAttempts < this.maxReconnects) {
      this.reconnectAttempts++;
      this.onState('waiting', `实时画面中断，正在重连（${this.reconnectAttempts}/${this.maxReconnects}）…`);
      this.resetPeer(notifyPeer);
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => {
        this.reconnectTimer = null;
        if (!this.disposed) void this.restart();
      }, 900 * this.reconnectAttempts);
      return;
    }
    this.onState('error', reason);
    this.stop(notifyPeer);
  }

  async restart() {
    if (this.disposed) return false;
    this.resetPeer(false);
    this.closed = false;
    this.remoteSet = false;
    this.pendingIce = [];
    this.connected = false;
    this.id = sessionId();
    return this.start();
  }

  resetPeer(notifyPeer = false) {
    clearTimeout(this.timeoutTimer);
    clearInterval(this.statsTimer);
    this.statsTimer = null;
    if (notifyPeer) {
      try {
        this.sendSignal?.({
          type: 'rtc-signal', sessionId: this.id, direction: this.direction,
          signal: { type: 'bye' },
        });
      } catch {}
    }
    try { this.pc?.close(); } catch {}
    this.pc = null;
  }

  stop(notifyPeer = true) {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    clearTimeout(this.timeoutTimer);
    clearTimeout(this.reconnectTimer);
    clearInterval(this.statsTimer);
    this.statsTimer = null;
    if (notifyPeer) {
      try {
        this.sendSignal?.({
          type: 'rtc-signal', sessionId: this.id, direction: this.direction,
          signal: { type: 'bye' },
        });
      } catch {}
    }
    try {
      if (this.video && this.video.srcObject) {
        const tracks = this.video.srcObject.getTracks?.() || [];
        for (const track of tracks) { try { track.stop(); } catch {} }
        this.video.srcObject = null;
      }
    } catch {}
    try { this.pc?.close(); } catch {}
    this.pc = null;
  }
}
