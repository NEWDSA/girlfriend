'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'wanwan-pet/src/main.js'), 'utf8');

// 回归：片源列表缓存 key 必须包含「当前启用源集合指纹」。
// Bug：原 key 只有 site|category|af，用户批量添加源后 10 分钟内返回看片仍命中旧缓存，
// 新加的源完全不参与加载 —— 这正是「添加完源后看片列表」场景。
// 修复：cacheKey 末尾带 |src=${_sourcesFingerprint()}，源集合变化即 key 变化、旧缓存自然失效。

// 1) 指纹函数存在，且基于启用源（enabled !== false）的 id
assert.ok(
  /function _sourcesFingerprint\s*\(/.test(main),
  '应定义 _sourcesFingerprint()'
);
const fpStart = main.indexOf('function _sourcesFingerprint');
const fpEnd = main.indexOf('function _hallCacheGet', fpStart);
assert.ok(fpStart > -1 && fpEnd > fpStart, '应能定位指纹函数体');
const fpBody = main.slice(fpStart, fpEnd);
assert.ok(
  /enabled\s*!==\s*false/.test(fpBody),
  '指纹只应计入启用中的源（过滤 enabled===false）'
);
assert.ok(
  /\.map\(s\s*=>\s*String\(s\.id/.test(fpBody) && /\.sort\(\)/.test(fpBody),
  '指纹应基于源 id 排序拼接，保证与添加顺序无关、源集合变化即变化'
);
assert.ok(
  /loadSources\(\)/.test(fpBody),
  '指纹应读取实时源列表，而非面板打开时的旧快照'
);

// 2) 发现页缓存 key 带上指纹
assert.ok(
  /const cacheKey = `\$\{state\.siteKey\}\|\$\{state\.categoryKey\}\|af=\$\{state\.adultFilter \? 1 : 0\}\|src=\$\{_sourcesFingerprint\(\)\}`/.test(main),
  'cacheKey 必须包含 |src=${_sourcesFingerprint()}'
);

// 3) 写入缓存用的必须是同一个带指纹的 key（避免读用新 key、写用旧 key 的错配）
const loadStart = main.indexOf('async function loadDiscoverList');
const loadEnd = main.indexOf('function renderGrid', loadStart);
const loadBody = main.slice(loadStart, loadEnd);
assert.ok(
  (loadBody.match(/\|src=\$\{_sourcesFingerprint\(\)\}/g) || []).length >= 1,
  'loadDiscoverList 内应使用带指纹的 cacheKey'
);
assert.ok(
  /_hallCacheSet\(cacheKey,/.test(loadBody),
  '缓存写入应使用同一个 cacheKey'
);

// 4) 超时不能吞掉提示：超时回调里禁止 loadToken++（曾导致 loading 永久挂着），
//    改由 onBatch/flush 里的 timedOut 判断丢弃迟到结果。
const timeouts = [...main.matchAll(/timer = setTimeout\(\(\) => \{[\s\S]*?\}, 18000\)/g)].map(m => m[0]);
assert.ok(timeouts.length >= 2, '应有多处 18s 超时逻辑（列表 + 搜索）');
for (const tb of timeouts) {
  const codeOnly = tb.split('\n').map(l => l.replace(/\/\/.*$/, '')).join('\n');  // 去掉注释，避免注释文字误判
  assert.ok(!/loadToken\+\+/.test(codeOnly), '超时回调里不能 loadToken++，否则超时提示被吞、loading 永久挂起');
  assert.ok(/timedOut = true/.test(codeOnly), '超时回调应设置 timedOut 标记');
}
assert.ok(
  (main.match(/myToken !== loadToken \|\| timedOut/g) || []).length >= 3,
  'onBatch/flush 应检查 timedOut 以丢弃迟到结果'
);

console.log('hall-cache-source-key.test.js: 5 组断言通过');
