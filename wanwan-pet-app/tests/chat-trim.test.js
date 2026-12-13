'use strict';
// 聊天裁剪索引回归：node tests/chat-trim.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// 防止有人把 addMsg 的索引重新挪回 persistChat 之前。
const source = fs.readFileSync(path.join(__dirname, '../wanwan-pet/src/main.js'), 'utf8');
assert(/chatLog\.push\(entry\);\s*persistChat\(\);\s*\/\/ persistChat[^\n]*\n\s*_idx = chatLog\.length - 1;/.test(source),
  'addMsg must refresh _idx after persistChat trims chatLog');

function makeNode(idx) { return { dataset: { idx: String(idx) }, removed: false, remove() { this.removed = true; } }; }

// 按真实 DOM 顺序：persistChat/reindex 只处理已存在的旧节点，之后 addMsg 才创建并追加新节点。
function appendRecord(log, nodes, text) {
  const indexBeforePersist = log.length; // 旧实现会错误地让新节点沿用这个值
  log.push({ text });
  let trimmed = 0;
  if (log.length > 200) {
    trimmed = log.length - 160;
    log.splice(0, trimmed);
  }
  const removedNodes = trimmed > 0 ? nodes.splice(0, trimmed) : [];
  removedNodes.forEach(n => n.remove());
  nodes.forEach((n, i) => { n.dataset.idx = String(i); });

  // main.js 修复后的实际行为：persistChat 后重新取索引，再创建新节点。
  const finalIndex = log.length - 1;
  if (trimmed > 0) assert.notStrictEqual(finalIndex, indexBeforePersist, 'trim must refresh stale pre-persist index');
  const node = makeNode(finalIndex);
  nodes.push(node);
  return { indexBeforePersist, finalIndex, node, removedNodes };
}

const log = [];
const nodes = [];
for (let i = 0; i < 200; i++) {
  log.push({ text: 'm' + i });
  const n = makeNode(i);
  nodes.push(n);
}
const result = appendRecord(log, nodes, 'new');
assert.strictEqual(result.indexBeforePersist, 200);
assert.strictEqual(result.finalIndex, 159);
assert.strictEqual(log.length, 160);
assert.strictEqual(nodes.length, 160);
assert.strictEqual(result.removedNodes.length, 41);
assert(result.removedNodes.every(n => n.removed), '41 stale DOM nodes should be removed');
assert.strictEqual(nodes[0].dataset.idx, '0');
assert.strictEqual(nodes[159].dataset.idx, '159');
assert.strictEqual(log[159].text, 'new');
assert(nodes.every((n, i) => Number(n.dataset.idx) === i && i < log.length));

// 裁剪后的下一条不再触发 trim，新节点应得到 160。
const next = appendRecord(log, nodes, 'next');
assert.strictEqual(next.finalIndex, 160);
assert.strictEqual(nodes[160].dataset.idx, '160');
console.log('PASS chat trim: real persist -> remove/reindex -> append order; 200+1 -> 160, latest idx=159, next idx=160');
