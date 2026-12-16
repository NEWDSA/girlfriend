'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { RtcSignaling, MAX_SDP } = require('../desktop/rtc-signaling');

const DEV = 'dev_61c602a7b867ac31';
const S1 = 'rtc_0123456789abcdef';
const S2 = 'rtc_fedcba9876543210';

function offer(sessionId = S1, sdp = 'v=0\r\n') {
  return { type: 'rtc-signal', sessionId, direction: 'phone-screen', signal: { type: 'offer', sdp } };
}

test('RTC 信令：只接受合法设备、方向、会话和 SDP/ICE', () => {
  const rtc = new RtcSignaling();
  assert.equal(rtc.receive(DEV, offer()).ok, true);
  assert.equal(rtc.receive(DEV, { ...offer(), direction: 'audio' }).error, 'bad-direction');
  assert.equal(rtc.receive(DEV, { ...offer(), sessionId: '../../x' }).error, 'bad-session-id');
  assert.equal(rtc.receive(DEV, offer(S1, '')).error, 'bad-sdp');
  assert.equal(rtc.receive(DEV, offer(S1, 'x'.repeat(MAX_SDP + 1))).error, 'bad-sdp');
  assert.equal(rtc.receive(DEV, {
    ...offer(), signal: { type: 'ice', candidate: '', sdpMLineIndex: 0, sdpMid: '0' },
  }).error, 'bad-candidate');
  assert.equal(rtc.receive(DEV, {
    ...offer(), signal: { type: 'ice', candidate: 'candidate:1', sdpMLineIndex: 99, sdpMid: '0' },
  }).error, 'bad-sdp-index');
});

test('RTC 信令：应答和候选必须属于当前会话，bye 后拒绝迟到 ICE', () => {
  const sent = [];
  const rtc = new RtcSignaling({ sendToDevice: (id, msg) => { sent.push({ id, msg }); return true; } });
  rtc.receive(DEV, offer());
  const answer = {
    type: 'rtc-signal', sessionId: S1, direction: 'phone-screen',
    signal: { type: 'answer', sdp: 'v=0\r\na=answer\r\n' },
  };
  assert.equal(rtc.receive(DEV, answer, 'desktop').ok, true);
  assert.equal(sent.at(-1).msg.signal.type, 'answer');
  const ice = {
    type: 'rtc-signal', sessionId: S1, direction: 'phone-screen',
    signal: { type: 'ice', candidate: 'candidate:1 1 udp 1 127.0.0.1 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 },
  };
  assert.equal(rtc.receive(DEV, ice).ok, true);
  assert.equal(rtc.receive(DEV, { ...ice, sessionId: S2 }).error, 'unknown-session');
  assert.equal(rtc.receive(DEV, { ...ice, signal: { type: 'bye' } }).ok, true);
  assert.equal(rtc.get(DEV, 'phone-screen'), null);
  assert.equal(rtc.receive(DEV, ice).error, 'unknown-session');
});

test('RTC 信令：新 Offer 替换旧会话并通知清理，设备断线不回发 bye', () => {
  const closes = [];
  const sent = [];
  const rtc = new RtcSignaling({ sendToDevice: (id, msg) => { sent.push(msg); return true; } });
  rtc.on('close', e => closes.push(e));
  rtc.receive(DEV, offer());
  rtc.receive(DEV, offer(S2));
  assert.deepEqual(closes[0], {
    deviceId: DEV, direction: 'phone-screen', sessionId: S1, reason: 'replaced',
  });
  rtc.closeDevice(DEV);
  assert.equal(closes.at(-1).sessionId, S2);
  assert.equal(closes.at(-1).reason, 'device-disconnected');
  assert.equal(sent.length, 0);
});

test('RTC 信令：频率限制阻止候选洪泛，两个方向互不串话', () => {
  let now = 100000;
  const rtc = new RtcSignaling({ now: () => now });
  rtc.receive(DEV, offer());
  const ice = {
    ...offer(),
    signal: { type: 'ice', candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 },
  };
  for (let i = 0; i < 159; i++) assert.equal(rtc.receive(DEV, ice).ok, true);
  assert.equal(rtc.receive(DEV, ice).error, 'rate-limited');
  const other = { ...offer(), direction: 'pc-screen' };
  assert.equal(rtc.receive(DEV, other).ok, true);
});
