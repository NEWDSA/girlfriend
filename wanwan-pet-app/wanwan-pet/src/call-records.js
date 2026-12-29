// App 内通话记录：列表、完整文字、原生录音播放/分享/删除。
// 所有页面样式均使用 cr-* 新类名，复用现有 sheet 容器，不改动其他面板。
import * as nvoice from './native-voice.js';

let session = null;
let previousPlaybackHandler = null;
let playbackHandlerInstalled = false;

function localEsc(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch { return []; }
  }
  return [];
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function normalizeTime(value) {
  let n = num(value, 0);
  if (n > 0 && n < 100000000000) n *= 1000;
  return n;
}

function formatDuration(value) {
  const sec = Math.max(0, Math.round(num(value)));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m}分${String(s).padStart(2, '0')}秒` : `${s}秒`;
}

function formatSize(value) {
  const bytes = Math.max(0, num(value));
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`;
  return bytes > 0 ? `${Math.round(bytes)}B` : '无录音文件';
}

function formatDate(value) {
  const at = normalizeTime(value);
  if (!at) return '时间未知';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '时间未知';
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const hm = d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `今天 ${hm}`;
  return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' }) + ` ${hm}`;
}

function formatLineTime(value) {
  const at = normalizeTime(value);
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function errorMessage(result, fallback) {
  const error = result && result.error;
  if (error === 'call-record-unavailable') return '当前版本不支持通话记录';
  if (error === 'audio-not-found') return '录音文件不存在';
  if (error === 'not-found') return '这条记录已不存在';
  if (error === 'bad-id') return '记录编号无效';
  return error ? `${fallback}：${String(error)}` : fallback;
}

function rootEl() { return document.getElementById('crRoot'); }

function setTitle(text) {
  const title = document.getElementById('sheetTitle');
  if (title) title.textContent = text;
}

function ensureBackButton() {
  const head = document.querySelector('#sheet .sheet-head');
  if (!head) return null;
  head.classList.add('cr-head');
  let btn = document.getElementById('crBack');
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'crBack';
    btn.className = 'cr-back';
    btn.type = 'button';
    btn.setAttribute('aria-label', '返回');
    btn.textContent = '‹';
    head.insertBefore(btn, head.firstChild);
  }
  return btn;
}

function transcriptLines(detail) {
  const lines = asArray(detail && detail.lines).filter(line => line && String(line.text || '').trim());
  if (lines.length) {
    return lines.map(line => ({
      who: line.who === 'me' ? 'me' : 'her',
      text: String(line.text || '').trim(),
      at: line.at,
    }));
  }
  // 兼容旧记录：没有逐句 lines 时，按 q/a 轮次展开。
  const result = [];
  for (const item of asArray(detail && detail.transcript)) {
    if (!item) continue;
    const q = item.q && item.q !== 'null' ? String(item.q).trim() : '';
    const a = item.a && item.a !== 'null' ? String(item.a).trim() : '';
    if (q) result.push({ who: 'me', text: q, at: item.qAt || item.at });
    if (a) result.push({ who: 'her', text: a, at: item.aAt });
  }
  return result;
}

function updatePlayButton() {
  const btn = document.getElementById('crPlayBtn');
  if (!btn || !session || !session.detail) return;
  const playing = session.playingId === session.detail.id;
  btn.textContent = playing ? '停止播放' : '播放录音';
  btn.classList.toggle('cr-playing', playing);
  btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
}

function renderList() {
  const root = rootEl();
  const s = session;
  if (!root || !s) return;
  setTitle('通话记录');
  const items = s.items;
  const totalBytes = items.reduce((sum, item) => sum + Math.max(0, num(item.sizeBytes)), 0);
  const count = num(s.count, items.length) || items.length;
  const esc = s.esc;
  root.innerHTML = `
    <div class="cr-list-head">
      <span>共 ${esc(count)} 通${s.totalBytes || totalBytes ? ` · 录音 ${esc(formatSize(s.totalBytes || totalBytes))}` : ''}</span>
      <button type="button" class="cr-text-btn" id="crRefresh">刷新</button>
    </div>
    ${items.length ? `<div class="cr-list">${items.map(item => {
      const id = String(item.id || '');
      const turns = Math.max(0, num(item.turns));
      return `
        <button type="button" class="cr-item" data-cr-id="${esc(id)}">
          <span class="cr-item-main">
            <b>${esc(formatDate(item.startedAt))}</b>
            <small>${esc(formatDuration(item.durationSec))} · ${esc(turns)} 轮 · ${esc(formatSize(item.sizeBytes))}</small>
          </span>
          <span class="cr-item-side">${item.audioAvailable ? '有录音' : '仅文字'}<i>›</i></span>
        </button>`;
    }).join('')}</div>` : `
      <div class="cr-empty">
        <b>还没有通话记录</b>
        <span>接通后的通话会保存在这里，包含录音和完整文字。</span>
      </div>`}
  `;
  const refresh = document.getElementById('crRefresh');
  if (refresh) refresh.onclick = () => loadList();
  root.querySelectorAll('[data-cr-id]').forEach(btn => {
    btn.onclick = () => openDetail(btn.getAttribute('data-cr-id') || '');
  });
}

function renderListError(result) {
  const root = rootEl();
  if (!root || !session) return;
  setTitle('通话记录');
  root.innerHTML = `
    <div class="cr-empty cr-error">
      <b>读取失败</b>
      <span>${session.esc(errorMessage(result, '读取通话记录失败'))}</span>
      <button type="button" class="cr-btn cr-primary" id="crRetry">重新读取</button>
    </div>`;
  const retry = document.getElementById('crRetry');
  if (retry) retry.onclick = () => loadList();
}

function renderDetail() {
  const root = rootEl();
  const s = session;
  const detail = s && s.detail;
  if (!root || !s || !detail) return;
  setTitle('通话详情');
  const esc = s.esc;
  const lines = transcriptLines(detail);
  const turns = asArray(detail.transcript).length;
  const audio = !!detail.audioAvailable;
  root.innerHTML = `
    <div class="cr-detail">
      <div class="cr-summary">
        <b>${esc(formatDate(detail.startedAt))}</b>
        <span>${esc(formatDuration(detail.durationSec))} · ${esc(turns)} 轮 · ${esc(formatSize(detail.sizeBytes))}</span>
      </div>
      <div class="cr-actions">
        <button type="button" class="cr-btn cr-primary" id="crPlayBtn" ${audio ? '' : 'disabled'}>${s.playingId === detail.id ? '停止播放' : '播放录音'}</button>
        <button type="button" class="cr-btn" id="crShareAudio" ${audio ? '' : 'disabled'}>分享录音</button>
        <button type="button" class="cr-btn" id="crShareText">分享文字</button>
        <button type="button" class="cr-btn cr-danger" id="crDelete">删除</button>
      </div>
      <div class="cr-transcript">
        ${lines.length ? lines.map(line => `
          <div class="cr-line cr-${line.who}">
            <span class="cr-who">${line.who === 'me' ? '我' : '大肥鱼'}</span>
            <p>${esc(line.text)}</p>
            ${formatLineTime(line.at) ? `<time>${esc(formatLineTime(line.at))}</time>` : ''}
          </div>`).join('') : `
          <div class="cr-empty cr-inline-empty"><span>这通电话没有留下文字内容。</span></div>`}
      </div>
    </div>`;

  const play = document.getElementById('crPlayBtn');
  if (play) play.onclick = togglePlayback;
  const shareAudio = document.getElementById('crShareAudio');
  if (shareAudio) shareAudio.onclick = () => shareRecord('shareAudio');
  const shareText = document.getElementById('crShareText');
  if (shareText) shareText.onclick = () => shareRecord('shareText');
  const del = document.getElementById('crDelete');
  if (del) del.onclick = deleteCurrent;
  updatePlayButton();
}

function renderDetailLoading() {
  const root = rootEl();
  if (!root || !session) return;
  setTitle('通话详情');
  root.innerHTML = '<div class="cr-loading">正在读取完整文字…</div>';
}

async function loadList() {
  const s = session;
  if (!s) return;
  const request = ++s.requestSeq;
  s.view = 'list';
  s.detail = null;
  s.listLoaded = false;
  s.playingId = '';
  setTitle('通话记录');
  const root = rootEl();
  if (root) root.innerHTML = '<div class="cr-loading">正在读取通话记录…</div>';
  const result = nvoice.callRecordOp('list');
  if (!session || session !== s || request !== s.requestSeq || s.view !== 'list') return;
  if (!result || !result.ok) {
    renderListError(result);
    return;
  }
  s.items = asArray(result.items);
  s.count = num(result.count, s.items.length);
  s.totalBytes = num(result.totalBytes, 0);
  s.listLoaded = true;
  renderList();
}

async function openDetail(id) {
  const s = session;
  if (!s || !id) return;
  const request = ++s.requestSeq;
  stopNativePlayback();
  s.view = 'detail';
  s.detail = null;
  s.playingId = '';
  s.currentId = id;
  renderDetailLoading();
  const result = nvoice.callRecordOp('get', id);
  if (!session || session !== s || request !== s.requestSeq || s.view !== 'detail') return;
  if (!result || !result.ok || !result.id) {
    s.view = 'list';
    if (s.listLoaded) renderList();
    else loadList();
    s.toast(errorMessage(result, '读取通话详情失败'));
    return;
  }
  s.detail = result;
  renderDetail();
}

function stopNativePlayback() {
  if (session && session.playingId) nvoice.callRecordOp('stop');
  if (session) session.playingId = '';
  updatePlayButton();
}

function togglePlayback() {
  const s = session;
  if (!s || !s.detail) return;
  const id = String(s.detail.id || '');
  if (s.playingId === id) {
    nvoice.callRecordOp('stop');
    s.playingId = '';
    updatePlayButton();
    return;
  }
  const result = nvoice.callRecordOp('play', id);
  if (!s || !session || s.view !== 'detail') return;
  if (!result || !result.ok) {
    s.playingId = '';
    updatePlayButton();
    s.toast(errorMessage(result, '播放录音失败'));
    return;
  }
  s.playingId = id;
  updatePlayButton();
}

function shareRecord(op) {
  const s = session;
  if (!s || !s.detail) return;
  const result = nvoice.callRecordOp(op, String(s.detail.id || ''));
  if (!result || !result.ok) {
    s.toast(errorMessage(result, op === 'shareAudio' ? '分享录音失败' : '分享文字失败'));
    return;
  }
  s.toast('已打开系统分享');
}

async function deleteCurrent() {
  const s = session;
  if (!s || !s.detail || s.deleting) return;
  const id = String(s.detail.id || '');
  const confirmFn = typeof s.confirm === 'function' ? s.confirm : window.confirm;
  if (!confirmFn('确定删除这通通话的录音和完整文字？删除后不能恢复。')) return;
  s.deleting = true;
  const result = nvoice.callRecordOp('delete', id);
  s.deleting = false;
  if (!session || session !== s) return;
  if (!result || !result.ok) {
    s.toast(errorMessage(result, '删除失败'));
    return;
  }
  s.playingId = '';
  s.detail = null;
  s.listLoaded = false;
  s.toast('已删除');
  await loadList();
}

function onPlaybackEvent(event) {
  if (typeof previousPlaybackHandler === 'function') {
    try { previousPlaybackHandler(event); } catch {}
  }
  const s = session;
  if (!s || !event) return;
  if (event.id && s.playingId && String(event.id) !== s.playingId) return;
  if (event.state === 'ended' || event.state === 'error') {
    const failed = event.state === 'error';
    s.playingId = '';
    updatePlayButton();
    if (failed) s.toast('录音播放失败');
  }
}

function destroy() {
  const s = session;
  session = null;
  if (s && s.playingId) {
    try { nvoice.callRecordOp('stop'); } catch {}
  }
  if (playbackHandlerInstalled && window.__wanwanCallRecordPlayback === onPlaybackEvent) {
    window.__wanwanCallRecordPlayback = previousPlaybackHandler;
  }
  playbackHandlerInstalled = false;
  previousPlaybackHandler = null;
  const back = document.getElementById('crBack');
  if (back) back.remove();
  const head = document.querySelector('#sheet .sheet-head');
  if (head) head.classList.remove('cr-head');
}

function back() {
  const s = session;
  if (!s) return false;
  if (s.view === 'detail') {
    s.requestSeq++;
    s.view = 'list';
    s.detail = null;
    s.playingId = '';
    nvoice.callRecordOp('stop');
    if (s.listLoaded) renderList();
    else loadList();
    return true;
  }
  const exit = s.onExit;
  destroy();
  if (typeof exit === 'function') {
    try { exit(); } catch {}
  } else if (typeof s.closeSheet === 'function') {
    s.closeSheet();
  }
  return true;
}

/**
 * 打开通话记录页。id 非空时直接进入详情。
 * deps：openSheet/closeSheet/esc/toast，另可传 onExit、confirm。
 * 返回 { back, destroy }，供 main.js 接入 _sheetBackHandler 与关闭清理。
 */
export function openCallRecordsPage(deps = {}, id = '') {
  if (session) destroy();
  const esc = typeof deps.esc === 'function' ? value => deps.esc(value) : localEsc;
  session = {
    openSheet: deps.openSheet,
    closeSheet: deps.closeSheet,
    toast: typeof deps.toast === 'function' ? deps.toast : () => {},
    confirm: deps.confirm,
    onExit: deps.onExit,
    esc,
    view: id ? 'detail' : 'list',
    items: [],
    count: 0,
    totalBytes: 0,
    detail: null,
    listLoaded: false,
    currentId: String(id || ''),
    playingId: '',
    requestSeq: 0,
    deleting: false,
  };
  if (!playbackHandlerInstalled) {
    previousPlaybackHandler = window.__wanwanCallRecordPlayback;
    window.__wanwanCallRecordPlayback = onPlaybackEvent;
    playbackHandlerInstalled = true;
  }
  if (typeof deps.openSheet === 'function') {
    deps.openSheet('通话记录', '<div class="cr-root" id="crRoot"><div class="cr-loading">正在读取…</div></div>', 'cr-sheet full-sheet');
  }
  const backBtn = ensureBackButton();
  if (backBtn) backBtn.onclick = () => back();
  if (id) openDetail(String(id));
  else loadList();
  return { back, destroy };
}
