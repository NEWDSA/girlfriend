// 轻量 LCS 行差异：只用于本地提案预览，不依赖外部 diff 服务。
export function diffLines(before, after) {
  const a = String(before == null ? '' : before).replace(/\r\n/g, '\n').split('\n');
  const b = String(after == null ? '' : after).replace(/\r\n/g, '\n').split('\n');
  const n = a.length, m = b.length;
  // 大文件避免 O(n*m) 撑爆界面；退化为整段删除/新增。
  if (n * m > 2_000_000) {
    return [
      ...a.map((text, i) => ({ type: 'del', text, oldLine: i + 1, newLine: null })),
      ...b.map((text, i) => ({ type: 'add', text, oldLine: null, newLine: i + 1 })),
    ];
  }
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? dp[(i + 1) * width + j + 1] + 1
        : Math.max(dp[(i + 1) * width + j], dp[i * width + j + 1]);
    }
  }
  const rows = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: 'same', text: a[i], oldLine: i + 1, newLine: j + 1 });
      i++; j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) {
      rows.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null });
      i++;
    } else {
      rows.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 });
      j++;
    }
  }
  while (i < n) rows.push({ type: 'del', text: a[i], oldLine: i + 1, newLine: null }), i++;
  while (j < m) rows.push({ type: 'add', text: b[j], oldLine: null, newLine: j + 1 }), j++;
  return rows;
}

export function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function renderDiff(before, after) {
  const rows = diffLines(before, after);
  const changed = rows.filter(r => r.type !== 'same').length;
  if (!changed) return '<div class="cw-diff-empty">内容没有变化</div>';
  // 默认只展示变更附近的上下文，避免整文件 diff 过长。
  const keep = new Set();
  for (let k = 0; k < rows.length; k++) {
    if (rows[k].type === 'same') continue;
    for (let x = Math.max(0, k - 3); x <= Math.min(rows.length - 1, k + 3); x++) keep.add(x);
  }
  let html = '<div class="cw-diff"><div class="cw-diff-head"><span>行</span><span>改动</span></div>';
  let omitted = false;
  for (let k = 0; k < rows.length; k++) {
    if (!keep.has(k)) {
      if (!omitted) html += '<div class="cw-diff-skip">··· 省略未变化内容 ···</div>';
      omitted = true;
      continue;
    }
    omitted = false;
    const r = rows[k];
    const sign = r.type === 'add' ? '+' : r.type === 'del' ? '−' : ' ';
    html += `<div class="cw-diff-row ${r.type}"><span class="cw-line-no">${r.oldLine || ''}</span><span class="cw-line-no">${r.newLine || ''}</span><span class="cw-line-sign">${sign}</span><code>${escapeHtml(r.text) || ' '}</code></div>`;
  }
  return html + '</div>';
}
