'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DeviceLinkServer } = require('../desktop/link-server');

const digest = token => crypto.createHash('sha256').update(String(token)).digest('hex');
const server = Object.create(DeviceLinkServer.prototype);
server.state = {
  enabled: true,
  devices: [{ id: 'dev_test', tokenHash: digest('valid-token'), revoked: false, permissions: { tasks: true, mcp: true, files: true, control: true } }],
};
// 免码通道签发的短时 token 会话（key 为 token 哈希）。
server.sessions = new Map();

const url = new URL('http://127.0.0.1:47820/v1/mcp/call');
const req = headers => ({ headers });

assert.equal(server.authorizeDevice(req({}), url), true, '普通接口保留服务开启兜底');
assert.equal(server.authorizeDevice(req({}), url, { requireToken: true }), false, '敏感接口无 token 必须拒绝');
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer valid-token' }), url, { requireToken: true }), true, 'Bearer 头有效 token 应通过');
assert.equal(server.authorizeDevice(req({ Authorization: 'Bearer valid-token' }), url, { requireToken: true }), true, '大小写不同的头也应通过');
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer wrong-token' }), url, { requireToken: true }), false, '错误 token 必须拒绝');
const withQuery = new URL('http://127.0.0.1:47820/v1/mcp/call?token=valid-token');
assert.equal(server.authorizeDevice(req({}), withQuery, { requireToken: true }), true, 'query token 仍兼容');

// 免码通道签发的短时 token 同样能通过敏感接口
const sessionHash = digest('session-token');
server.sessions.set(sessionHash, { deviceId: 'dev_test', expiresAt: Date.now() + 60_000 });
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer session-token' }), url, { requireToken: true }), true, '短时 token 应能通过 MCP 鉴权');
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer session-token' }), url, { requireToken: true, permission: 'mcp' }), true, '短时 token 在有 MCP 权限时应放行');

// 过期短时 token 必须拒绝
server.sessions.get(sessionHash).expiresAt = Date.now() - 1;
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer session-token' }), url, { requireToken: true }), false, '过期短时 token 必须拒绝');

// 撤销设备后，短时 token 立即失效
server.sessions.set(sessionHash, { deviceId: 'dev_test', expiresAt: Date.now() + 60_000 });
server.state.devices[0].revoked = true;
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer session-token' }), url, { requireToken: true }), false, '撤销后短时 token 必须失效');
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer valid-token' }), url, { requireToken: true }), false, '撤销后长期 token 必须失效');
server.state.devices[0].revoked = false;

// 权限开关：关闭 MCP 后 MCP 接口拒绝，任务接口照常
server.state.devices[0].permissions = { tasks: true, mcp: false, files: true, control: true };
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer valid-token' }), url, { requireToken: true, permission: 'mcp' }), false, '关闭 MCP 权限后必须拒绝');
assert.equal(server.authorizeDevice(req({ authorization: 'Bearer valid-token' }), url, { requireToken: true, permission: 'tasks' }), true, '其他权限不受影响');

server.state.enabled = false;
assert.equal(server.authorizeDevice(req({}), url), false, '服务关闭后兜底也必须拒绝');
server.state.enabled = true;

console.log('link-auth: 16 assertions passed');
