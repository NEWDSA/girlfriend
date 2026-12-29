import { CodeEditor } from './code-editor.js';
import { renderDiff, escapeHtml } from './code-diff.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const S = {
  root: null,
  visible: false,
  host: null,
  state: null,
  projectId: null,
  tabs: new Map(),
  activePath: null,
  expanded: new Set(['']),
  dirs: new Map(),
  loadingDirs: new Set(),
  search: { query: '', results: [], scannedFiles: 0, truncated: false },
  proposals: new Map(),
  proposalOrder: [],
  selectedProposalId: null,
  diffFileIndex: 0,
  showDiff: false,
  autoApply: false,
  commands: [],
  busy: false,
  modalResolve: null,
  unsub: null,
};

function api(op, args = {}) {
  if (!window.wanwanDesktop || !window.wanwanDesktop.code) {
    return Promise.reject(Object.assign(new Error('当前版本没有桌面代码工作区能力'), { code: 'not-desktop' }));
  }
  return Promise.resolve(window.wanwanDesktop.code(op, args)).then(r => {
    if (!r) throw Object.assign(new Error('桌面代码服务没有返回结果'), { code: 'empty-response' });
    if (r.ok === false) {
      const err = Object.assign(new Error(r.error || r.code || '代码操作失败'), { code: r.code, data: r });
      throw err;
    }
    return r;
  });
}

function errorText(err) {
  const map = {
    'project-not-found': '项目未授权或已被移除，请重新添加。',
    'invalid-path': '路径无效或试图访问项目之外。',
    'sensitive-path': '这个文件属于密钥、凭据或环境配置，已禁止访问。',
    'binary-file': '这不是可读取的 UTF-8 文本文件。',
    'file-too-large': '文件超过 1MB，第一版不能在工作区打开。',
    conflict: '文件已在外部或编辑器中发生变化，未覆盖。请重新读取后再试。',
    'no-match': '要替换的原文没有找到，文件可能已经变化。',
    'multiple-matches': '要替换的片段出现了多次，已停止。请提供更长、唯一的上下文。',
    'editor-dirty': '目标文件有未保存的手动修改，请先保存或放弃修改。',
    'user-denied': '用户拒绝了这次操作。',
    'command-not-confirmed': '命令还没有获得用户确认。',
    'blocked-command': '这条危险命令已被拦截。',
  };
  return map[err && err.code] || (err && err.message) || String(err);
}

function notify(message) {
  try { S.host && S.host.notify ? S.host.notify(message) : console.info('[code]', message); } catch {}
}

function currentProject() {
  return S.state && S.state.projects ? S.state.projects.find(p => p.id === S.projectId) : null;
}

function projectName(id) {
  const p = S.state && S.state.projects && S.state.projects.find(x => x.id === id);
  return p ? p.name : '未选择项目';
}

function fileIcon(name) {
  if (/\.(js|jsx|mjs|cjs|ts|tsx)$/i.test(name)) return 'JS';
  if (/\.json.?$/i.test(name)) return '{}';
  if (/\.(html?|xml|svg|vue)$/i.test(name)) return '<>';
  if (/\.(css|scss|less)$/i.test(name)) return '#';
  if (/\.mdx?$/i.test(name)) return 'M';
  if (/\.py$/i.test(name)) return 'PY';
  if (/\.java$/i.test(name)) return 'J';
  if (/\.(gradle|kt)$/i.test(name)) return 'G';
  return '·';
}

function ensureRoot() {
  if (S.root) return S.root;
  const root = document.createElement('section');
  root.className = 'cw-root';
  root.hidden = true;
  root.setAttribute('aria-label', '大肥鱼的代码工作区');
  root.innerHTML = `
    <header class="cw-topbar">
      <div class="cw-top-left">
        <button class="cw-icon-btn" id="cwBack" title="返回大肥鱼" aria-label="返回">←</button>
        <div class="cw-brand"><b>代码工作区</b><span>大肥鱼和你一起改项目</span></div>
        <select id="cwProject" class="cw-project-select" title="当前授权项目"></select>
        <button class="cw-btn" id="cwAddProject" title="添加授权项目">添加项目</button>
        <button class="cw-icon-btn" id="cwRemoveProject" title="取消授权当前项目（不删除文件）">移除</button>
      </div>
      <div class="cw-top-right">
        <button class="cw-icon-btn" id="cwRefresh" title="刷新文件树">刷新</button>
        <select id="cwIde" class="cw-ide-select" title="选择 IDE"></select>
        <button class="cw-btn" id="cwOpenIde">在 IDE 打开</button>
        <button class="cw-btn subtle" id="cwOpenFolder">所在文件夹</button>
        <label class="cw-auto" title="仅本次打开期间有效；命令仍需单独确认"><input type="checkbox" id="cwAutoApply"> 自动应用提案</label>
      </div>
    </header>
    <div class="cw-body">
      <aside class="cw-sidebar">
        <div class="cw-side-tabs">
          <button class="on" data-side="files">文件</button>
          <button data-side="search">搜索</button>
        </div>
        <div class="cw-side-pane" id="cwFilesPane">
          <div class="cw-tree" id="cwTree"></div>
        </div>
        <div class="cw-side-pane" id="cwSearchPane" hidden>
          <div class="cw-search-box">
            <input id="cwSearchInput" type="search" placeholder="搜索当前项目" autocomplete="off">
            <button class="cw-btn" id="cwSearchBtn">搜索</button>
          </div>
          <label class="cw-regex"><input type="checkbox" id="cwSearchRegex"> 使用正则表达式</label>
          <div class="cw-search-results" id="cwSearchResults"></div>
        </div>
        <div class="cw-side-foot" id="cwProjectPath">尚未选择项目</div>
      </aside>
      <main class="cw-main">
        <div class="cw-tabs" id="cwTabs"></div>
        <div class="cw-editor-stack" id="cwEditorStack"></div>
        <div class="cw-diff-view" id="cwDiffView" hidden></div>
        <div class="cw-welcome" id="cwWelcome">
          <div class="cw-welcome-mark">&lt;/&gt;</div>
          <h2>大肥鱼的代码桌</h2>
          <p>从左侧打开文件，或让大肥鱼先读代码、找问题。</p>
          <p class="cw-welcome-tip">Ctrl+S 保存 · Ctrl+F 查找 · AI 修改先看差异，接受后才写入</p>
        </div>
        <footer class="cw-statusbar">
          <span id="cwStatus">就绪</span>
          <span id="cwCursor">行 1，列 1</span>
          <span id="cwLanguage">TEXT</span>
        </footer>
      </main>
      <aside class="cw-assistant">
        <div class="cw-assistant-head"><b>大肥鱼的改动</b><span id="cwProposalCount">0 待确认</span></div>
        <div class="cw-assistant-scroll" id="cwAssistant"></div>
      </aside>
    </div>
    <div class="cw-modal-mask" id="cwModal" hidden><div class="cw-modal" id="cwModalCard"></div></div>
  `;
  document.body.appendChild(root);
  S.root = root;
  bindRoot();
  return root;
}

function setStatus(text) {
  const el = S.root && $('#cwStatus');
  if (el) el.textContent = text || '就绪';
}

function bindRoot() {
  const root = S.root;
  $('#cwBack', root).onclick = () => close();
  $('#cwAddProject', root).onclick = addProject;
  $('#cwRemoveProject', root).onclick = removeProject;
  $('#cwRefresh', root).onclick = refreshTree;
  $('#cwProject', root).onchange = e => switchProject(e.target.value);
  $('#cwIde', root).onchange = e => api('ide-choice', { ide: e.target.value }).catch(err => notify(errorText(err)));
  $('#cwOpenIde', root).onclick = () => openIde(false);
  $('#cwOpenFolder', root).onclick = () => api('open-folder', { projectId: S.projectId }).catch(err => notify(errorText(err)));
  $('#cwAutoApply', root).onchange = e => {
    S.autoApply = e.target.checked;
    notify(S.autoApply ? '本次打开期间，新提案将自动应用；命令仍会确认' : '新提案恢复为逐项确认');
  };
  $$('.cw-side-tabs button', root).forEach(btn => {
    btn.onclick = () => {
      $$('.cw-side-tabs button', root).forEach(x => x.classList.toggle('on', x === btn));
      const search = btn.dataset.side === 'search';
      $('#cwFilesPane', root).hidden = search;
      $('#cwSearchPane', root).hidden = !search;
      if (search) setTimeout(() => $('#cwSearchInput', root).focus(), 30);
    };
  });
  $('#cwSearchBtn', root).onclick = runSearch;
  $('#cwSearchInput', root).onkeydown = e => { if (e.key === 'Enter') runSearch(); };
  $('#cwTree', root).onclick = onTreeClick;
  $('#cwSearchResults', root).onclick = onSearchClick;
  $('#cwTabs', root).onclick = onTabsClick;
  $('#cwAssistant', root).onclick = onAssistantClick;
  $('#cwDiffView', root).onclick = onDiffClick;
  window.addEventListener('keydown', e => {
    if (!S.visible) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      const tab = S.tabs.get(S.activePath);
      if (tab) { e.preventDefault(); e.stopPropagation(); saveTab(tab); }
    }
  }, true);
  if (window.wanwanDesktop.onCodeUpdate) {
    S.unsub = window.wanwanDesktop.onCodeUpdate(update => {
      if (!update || !S.visible) return;
      if (update.type === 'command-start') {
        S.commands.unshift({ command: update.command, pending: true, at: update.at });
        renderAssistant();
      } else if (update.type === 'command') {
        const item = S.commands.find(x => x.pending && x.command === update.command);
        if (item) { item.pending = false; item.result = update.result; }
        else S.commands.unshift({ command: update.command, pending: false, result: update.result, at: update.at });
        renderAssistant();
      } else if (update.type === 'undo') {
        refreshAfterUndo(update.batchId);
      }
    });
  }
}

function askModal({ title, message, buttons }) {
  return new Promise(resolve => {
    const modal = $('#cwModal', S.root);
    const card = $('#cwModalCard', S.root);
    card.innerHTML = `<b>${escapeHtml(title)}</b><p>${escapeHtml(message)}</p><div class="cw-modal-actions"></div>`;
    const row = $('.cw-modal-actions', card);
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.className = `cw-btn ${b.primary ? 'primary' : ''} ${b.danger ? 'danger' : ''}`;
      btn.textContent = b.label;
      btn.onclick = () => { modal.hidden = true; S.modalResolve = null; resolve(b.value); };
      row.appendChild(btn);
    }
    S.modalResolve = resolve;
    modal.hidden = false;
  });
}

async function loadState(force = false) {
  if (!force && S.state) return S.state;
  const state = await api('state');
  S.state = state;
  S.projectId = state.activeId || (state.projects[0] && state.projects[0].id) || null;
  renderProjectOptions();
  renderIdeOptions();
  renderBatches(state.batches || []);
  if (S.projectId) await loadDir('', true);
  else renderEmptyProject();
  const p = await api('proposals').catch(() => ({ proposals: [] }));
  for (const item of p.proposals || []) {
    if (item.status === 'pending' || item.status === 'applied') {
      S.proposals.set(item.id, item);
      if (!S.proposalOrder.includes(item.id)) S.proposalOrder.unshift(item.id);
    }
  }
  renderAssistant();
  return state;
}

function renderProjectOptions() {
  const select = $('#cwProject', S.root);
  select.innerHTML = (S.state.projects || []).map(p => `<option value="${escapeHtml(p.id)}" ${p.id === S.projectId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`).join('');
  select.disabled = !(S.state.projects || []).length;
  $('#cwRemoveProject', S.root).disabled = !S.projectId;
  const p = currentProject();
  $('#cwProjectPath', S.root).textContent = p ? p.path : '尚未授权项目';
  $('#cwProjectPath', S.root).title = p ? p.path : '';
}

function renderIdeOptions() {
  const ides = S.state.ides || [];
  const choice = S.state.ideChoice || 'auto';
  const select = $('#cwIde', S.root);
  const auto = ides.find(x => x.id !== 'system');
  select.innerHTML = `<option value="auto">自动${auto ? ` · ${escapeHtml(auto.name)}` : ''}</option>` +
    ides.map(x => `<option value="${escapeHtml(x.id)}" ${x.id === choice ? 'selected' : ''}>${escapeHtml(x.name)}</option>`).join('');
}

function renderEmptyProject() {
  $('#cwTree', S.root).innerHTML = '<div class="cw-empty">还没有授权项目。<br>点上方“添加项目”，选择大肥鱼可以读写的文件夹。</div>';
  setStatus('等待选择项目');
}

async function addProject() {
  try {
    if (S.tabs.size && !(await ensureTabsSaved())) return;
    const r = await api('pick-directory');
    if (r.canceled) return;
    S.state = { ...S.state, projects: r.projects, activeId: r.activeId, ides: S.state.ides, ideChoice: S.state.ideChoice };
    S.projectId = r.activeId;
    await discardAllTabs();
    resetProjectViews();
    renderProjectOptions();
    await loadDir('', true);
    notify(`已授权项目：${r.project.name}`);
  } catch (err) { notify(errorText(err)); }
}

async function removeProject() {
  const p = currentProject();
  if (!p) return;
  const answer = await askModal({
    title: '取消这个项目的授权？',
    message: `只是不再允许大肥鱼通过代码工作区访问“${p.name}”，不会删除磁盘上的任何文件。`,
    buttons: [
      { label: '取消', value: 'cancel' },
      { label: '取消授权', value: 'remove', danger: true },
    ],
  });
  if (answer !== 'remove') return;
  try {
    if (!(await ensureTabsSaved())) return;
    const r = await api('remove-project', { projectId: p.id });
    // 只有主进程确认移除成功后才丢弃标签，IPC 失败时草稿仍在。
    await discardAllTabs();
    S.state = { ...S.state, projects: r.projects, activeId: r.activeId };
    S.projectId = r.activeId;
    resetProjectViews();
    renderProjectOptions();
    if (S.projectId) await loadDir('', true); else renderEmptyProject();
  } catch (err) { notify(errorText(err)); }
}

async function switchProject(id) {
  if (!id || id === S.projectId) { renderProjectOptions(); return; }
  try {
    if (!(await ensureTabsSaved())) { renderProjectOptions(); return; }
    await api('set-active', { projectId: id });
    await discardAllTabs();
    S.projectId = id;
    resetProjectViews();
    renderProjectOptions();
    await loadDir('', true);
  } catch (err) { notify(errorText(err)); renderProjectOptions(); }
}

function resetProjectViews() {
  S.expanded = new Set(['']);
  S.dirs.clear();
  S.search = { query: '', results: [], scannedFiles: 0, truncated: false };
  $('#cwSearchInput', S.root).value = '';
  $('#cwSearchResults', S.root).innerHTML = '';
  S.showDiff = false;
  S.selectedProposalId = null;
  renderMain();
}

async function refreshTree() {
  S.dirs.clear();
  await loadDir('', true);
  for (const rel of [...S.expanded]) {
    if (rel) await loadDir(rel, true).catch(() => {});
  }
  for (const path of S.tabs.keys()) {
    const tab = S.tabs.get(path);
    if (!tab.dirty) await reloadTab(path, { quiet: true }).catch(() => {});
  }
  setStatus('已刷新');
}

async function loadDir(rel = '', force = false) {
  if (!S.projectId) return;
  if (!force && S.dirs.has(rel)) { renderTree(); return; }
  if (S.loadingDirs.has(rel)) return;
  S.loadingDirs.add(rel);
  try {
    const r = await api('tree', { projectId: S.projectId, path: rel });
    S.dirs.set(rel, r.entries || []);
    renderTree();
  } catch (err) {
    if (!rel) {
      $('#cwTree', S.root).innerHTML = `<div class="cw-empty">${escapeHtml(errorText(err))}</div>`;
    } else notify(errorText(err));
  } finally { S.loadingDirs.delete(rel); }
}

function renderTree() {
  const tree = $('#cwTree', S.root);
  if (!S.projectId) return renderEmptyProject();
  const renderDir = (rel, depth) => {
    const entries = S.dirs.get(rel);
    if (!entries) return '';
    return entries.map(entry => {
      const pad = 8 + depth * 13;
      if (entry.dir) {
        const open = S.expanded.has(entry.rel);
        return `<div class="cw-tree-row dir" data-path="${escapeHtml(entry.rel)}" data-dir="1" style="padding-left:${pad}px">
          <span class="cw-tree-arrow">${open ? '▾' : '▸'}</span><span class="cw-file-icon dir">D</span><span class="cw-tree-name">${escapeHtml(entry.name)}</span>
        </div>${open ? renderDir(entry.rel, depth + 1) : ''}`;
      }
      return `<div class="cw-tree-row file ${S.activePath === entry.rel ? 'active' : ''}" data-path="${escapeHtml(entry.rel)}" style="padding-left:${pad + 14}px">
        <span class="cw-file-icon">${escapeHtml(fileIcon(entry.name))}</span><span class="cw-tree-name" title="${escapeHtml(entry.rel)}">${escapeHtml(entry.name)}</span>
      </div>`;
    }).join('');
  };
  tree.innerHTML = renderDir('', 0) || '<div class="cw-empty">这个文件夹里没有可显示的内容。</div>';
}

async function onTreeClick(e) {
  const row = e.target.closest('.cw-tree-row');
  if (!row) return;
  const rel = row.dataset.path;
  if (row.dataset.dir) {
    if (S.expanded.has(rel)) S.expanded.delete(rel);
    else { S.expanded.add(rel); await loadDir(rel); }
    renderTree();
  } else {
    openFile(rel).catch(err => notify(errorText(err)));
  }
}

async function runSearch() {
  if (!S.projectId) return;
  const query = $('#cwSearchInput', S.root).value;
  if (!query) return;
  const regex = $('#cwSearchRegex', S.root).checked;
  setStatus('正在搜索…');
  try {
    const r = await api('search', { projectId: S.projectId, query, regex });
    S.search = { query, results: r.results || [], scannedFiles: r.scannedFiles || 0, truncated: !!r.truncated };
    renderSearchResults();
    setStatus(`搜索完成 · ${S.search.results.length} 条`);
  } catch (err) { notify(errorText(err)); setStatus('搜索失败'); }
}

function renderSearchResults() {
  const box = $('#cwSearchResults', S.root);
  if (!S.search.results.length) { box.innerHTML = '<div class="cw-empty">没有找到匹配内容。</div>'; return; }
  box.innerHTML = `<div class="cw-search-summary">${S.search.results.length} 条 · 扫描 ${S.search.scannedFiles} 个文件${S.search.truncated ? ' · 已截断' : ''}</div>` +
    S.search.results.map((r, i) => `<button class="cw-search-result" data-index="${i}">
      <span class="cw-search-path">${escapeHtml(r.path)}:${r.line}</span>
      <code>${escapeHtml(r.text.trim().slice(0, 180))}</code>
    </button>`).join('');
}

function onSearchClick(e) {
  const btn = e.target.closest('.cw-search-result');
  if (!btn) return;
  const r = S.search.results[Number(btn.dataset.index)];
  if (r) openFile(r.path, r.line).catch(err => notify(errorText(err)));
}

async function openFile(path, line = 0) {
  if (!S.projectId) throw new Error('请先选择项目');
  let tab = S.tabs.get(path);
  if (!tab) {
    setStatus(`读取 ${path}`);
    const r = await api('read', { projectId: S.projectId, path });
    tab = {
      path, name: path.split('/').pop(), content: r.content, original: r.content,
      hash: r.hash, language: r.language || 'text', view: null, pane: null,
      dirty: false, revision: 0, saving: null, revealLine: line,
    };
    S.tabs.set(path, tab);
  } else if (line) {
    tab.revealLine = line;
  }
  S.activePath = path;
  S.showDiff = false;
  renderTabs();
  renderMain();
  if (!tab.view) {
    // 关闭工作区会销毁 CodeMirror 并移除 pane，但保留标签；重新打开时必须重建。
    tab.content = tab.dirty ? tab.content : tab.original;
    createEditorForTab(tab);
  }
  activateEditor(tab);
  if (line && tab.view) tab.view.revealLine(line);
  else if (tab.view) setTimeout(() => { try { tab.view.view.requestMeasure(); } catch {} }, 30);
  renderTree();
  setStatus(path);
}

function createEditorForTab(tab) {
  const pane = document.createElement('div');
  pane.className = 'cw-editor-pane';
  $('#cwEditorStack', S.root).appendChild(pane);
  tab.pane = pane;
  tab.view = new CodeEditor(pane, {
    value: tab.content,
    language: tab.language,
    onSave: () => saveTab(tab).catch(err => notify(errorText(err))),
    onChange: value => {
      tab.content = value;
      if (!tab.suspendChange) {
        tab.revision = (tab.revision || 0) + 1;
        tab.dirty = value !== tab.original;
        updateTabDirty(tab);
      }
      const pos = tab.view && tab.view.view.state.selection.main.head;
      if (pos != null) updateCursor(tab, pos);
    },
  });
  if (tab.revealLine) {
    setTimeout(() => tab.view && tab.view.revealLine(tab.revealLine), 30);
    tab.revealLine = 0;
  }
  tab.view.view.dispatch({
    selection: { anchor: 0 },
  });
  tab.view.view.dom.addEventListener('keyup', () => {
    const pos = tab.view.view.state.selection.main.head;
    updateCursor(tab, pos);
  });
  tab.view.view.dom.addEventListener('click', () => {
    const pos = tab.view.view.state.selection.main.head;
    updateCursor(tab, pos);
  });
}

function updateCursor(tab, pos) {
  try {
    const line = tab.view.view.state.doc.lineAt(pos);
    $('#cwCursor', S.root).textContent = `行 ${line.number}，列 ${pos - line.from + 1}`;
  } catch {}
}

function activateEditor(tab) {
  for (const t of S.tabs.values()) if (t.pane) t.pane.hidden = t !== tab;
  $('#cwEditorStack', S.root).hidden = false;
  $('#cwDiffView', S.root).hidden = true;
  $('#cwWelcome', S.root).hidden = true;
  $('#cwLanguage', S.root).textContent = String(tab.language || 'text').toUpperCase();
  setTimeout(() => { try { tab.view && tab.view.view.requestMeasure(); } catch {} }, 20);
}

function renderTabs() {
  const box = $('#cwTabs', S.root);
  const fileTabs = [...S.tabs.values()].map(tab => `<button class="cw-tab ${!S.showDiff && S.activePath === tab.path ? 'active' : ''}" data-path="${escapeHtml(tab.path)}" title="${escapeHtml(tab.path)}">
    <span class="cw-tab-dot ${tab.dirty ? 'dirty' : ''}"></span><span>${escapeHtml(tab.name)}</span><i data-close="${escapeHtml(tab.path)}">×</i>
  </button>`).join('');
  const diffTab = S.selectedProposalId ? `<button class="cw-tab diff ${S.showDiff ? 'active' : ''}" data-diff="1"><span class="cw-tab-dot"></span><span>改动预览</span></button>` : '';
  box.innerHTML = fileTabs + diffTab;
}

function updateTabDirty(tab) {
  const btn = $('#cwTabs', S.root).querySelector(`.cw-tab[data-path="${cssEscape(tab.path)}"] .cw-tab-dot`);
  if (btn) btn.classList.toggle('dirty', tab.dirty);
}

function cssEscape(value) {
  if (window.CSS && CSS.escape) return CSS.escape(value);
  return String(value).replace(/["\\]/g, '\\$&');
}

function onTabsClick(e) {
  const close = e.target.closest('[data-close]');
  if (close) {
    e.stopPropagation();
    requestCloseTab(close.dataset.close).catch(err => notify(errorText(err)));
    return;
  }
  const diff = e.target.closest('[data-diff]');
  if (diff) { S.showDiff = true; renderTabs(); renderMain(); return; }
  const tab = e.target.closest('.cw-tab[data-path]');
  if (tab) openFile(tab.dataset.path).catch(err => notify(errorText(err)));
}

async function requestCloseTab(path) {
  const tab = S.tabs.get(path);
  if (!tab) return;
  if (tab.dirty) {
    const answer = await askModal({
      title: `保存 ${tab.name}？`,
      message: '这个文件有还没保存的修改。关闭前要保存吗？',
      buttons: [
        { label: '取消', value: 'cancel' },
        { label: '不保存', value: 'discard', danger: true },
        { label: '保存', value: 'save', primary: true },
      ],
    });
    if (answer === 'cancel') return;
    if (answer === 'save') {
      await saveTab(tab);
      if (tab.dirty) {
        notify('保存期间又有新的输入，标签保持打开，请再次保存或选择不保存');
        return;
      }
    }
  } else if (tab.saving) {
    // 保存请求仍在途中时不能直接销毁编辑器；等待结果后重新检查版本。
    await tab.saving;
    if (tab.dirty) {
      const again = await askModal({
        title: '还有刚输入的修改',
        message: '保存过程中你又输入了新内容。要放弃这些新修改并关闭吗？',
        buttons: [
          { label: '继续编辑', value: 'cancel' },
          { label: '放弃新修改并关闭', value: 'discard', danger: true },
        ],
      });
      if (again !== 'discard') return;
    }
  }
  closeTab(path);
}

function closeTab(path) {
  const tab = S.tabs.get(path);
  if (!tab) return;
  try { tab.view && tab.view.destroy(); } catch {}
  try { tab.pane && tab.pane.remove(); } catch {}
  S.tabs.delete(path);
  if (S.activePath === path) {
    S.activePath = null;
    const next = [...S.tabs.keys()].pop();
    if (next) openFile(next).catch(() => {});
  }
  renderTabs();
  renderMain();
}

async function saveTab(tab) {
  if (!tab) return;
  if (tab.saving) return tab.saving;
  if (!tab.dirty && tab.hash) return;
  tab.saving = (async () => {
    setStatus(`保存 ${tab.path}`);
    const savedValue = tab.view ? tab.view.value : tab.content;
    const savedRevision = tab.revision || 0;
    try {
      const r = await api('write', { projectId: S.projectId, path: tab.path, content: savedValue, expectedHash: tab.hash });
      // 磁盘已经是本次 savedValue；若等待 IPC 期间又有输入，只能更新基线 hash，
      // 不能把后续新内容也标记为已保存。
      const currentValue = tab.view ? tab.view.value : tab.content;
      const changedWhileSaving = (tab.revision || 0) !== savedRevision || currentValue !== savedValue;
      tab.hash = r.hash;
      tab.original = savedValue;
      tab.content = currentValue;
      tab.dirty = changedWhileSaving;
      updateTabDirty(tab);
      setStatus(changedWhileSaving ? `已保存旧快照，新的修改仍未保存 · ${tab.path}` : `已保存 · ${tab.path}`);
      return r;
    } catch (err) {
      setStatus('保存失败');
      throw err;
    }
  })();
  try { return await tab.saving; } finally { tab.saving = null; }
}

async function reloadTab(path, { quiet = false } = {}) {
  const tab = S.tabs.get(path);
  if (tab && tab.dirty) throw Object.assign(new Error('编辑器有未保存修改'), { code: 'editor-dirty' });
  const projectId = S.projectId;
  const revision = tab ? (tab.revision || 0) : 0;
  const r = await api('read', { projectId, path });
  if (tab && S.tabs.get(path) === tab && S.projectId === projectId) {
    // 读取 IPC 期间用户可能刚开始输入；版本变化时不得用旧快照覆盖编辑器。
    if ((tab.revision || 0) !== revision || tab.dirty) {
      throw Object.assign(new Error('读取期间编辑器有了新修改，已取消重载'), { code: 'editor-changed-during-reload' });
    }
    tab.hash = r.hash;
    tab.original = r.content;
    tab.content = r.content;
    tab.language = r.language || tab.language;
    if (tab.view) {
      tab.suspendChange = true;
      try { tab.view.setValue(r.content); } finally { tab.suspendChange = false; }
    }
    tab.dirty = false;
    updateTabDirty(tab);
  }
  return r;
}

async function ensureTabsSaved(paths = null) {
  const dirty = [...S.tabs.values()].filter(t => t.dirty && (!paths || paths.includes(t.path)));
  if (!dirty.length) return true;
  const answer = await askModal({
    title: '先保存手动修改？',
    message: `有 ${dirty.length} 个文件尚未保存。继续前要先保存吗？\n选择“不保存”会丢弃这些标签里的修改。`,
    buttons: [
      { label: '取消', value: 'cancel' },
      { label: '不保存', value: 'discard', danger: true },
      { label: '全部保存', value: 'save', primary: true },
    ],
  });
  if (answer === 'cancel') return false;
  if (answer === 'save') {
    for (const tab of dirty) await saveTab(tab);
    if ([...S.tabs.values()].some(t => t.dirty)) {
      notify('保存期间又有新的修改，请确认后再关闭或切换');
      return false;
    }
  } else {
    for (const tab of dirty) {
      tab.dirty = false;
      tab.content = tab.original;
      if (tab.view) {
        tab.suspendChange = true;
        try { tab.view.setValue(tab.original); } finally { tab.suspendChange = false; }
      }
      updateTabDirty(tab);
    }
  }
  return true;
}

async function discardAllTabs() {
  for (const tab of S.tabs.values()) {
    try { tab.view && tab.view.destroy(); } catch {}
    try { tab.pane && tab.pane.remove(); } catch {}
  }
  S.tabs.clear();
  S.activePath = null;
  renderTabs();
  renderMain();
}

function renderMain() {
  const hasFile = S.activePath && S.tabs.has(S.activePath) && !S.showDiff;
  const hasDiff = S.showDiff && S.selectedProposalId && S.proposals.has(S.selectedProposalId);
  $('#cwEditorStack', S.root).hidden = !hasFile;
  $('#cwDiffView', S.root).hidden = !hasDiff;
  $('#cwWelcome', S.root).hidden = !!(hasFile || hasDiff);
  if (hasDiff) renderDiffMain();
  if (!hasFile && !hasDiff) {
    $('#cwLanguage', S.root).textContent = 'TEXT';
    $('#cwCursor', S.root).textContent = '行 1，列 1';
  }
}

function selectedProposal() {
  return S.selectedProposalId ? S.proposals.get(S.selectedProposalId) : null;
}

function renderDiffMain() {
  const p = selectedProposal();
  const box = $('#cwDiffView', S.root);
  if (!p) { box.hidden = true; return; }
  const files = p.files || [];
  const file = files[Math.min(S.diffFileIndex, Math.max(0, files.length - 1))];
  const status = proposalStatusText(p);
  box.innerHTML = `
    <div class="cw-diff-toolbar">
      <div><b>${escapeHtml(p.summary || '大肥鱼的代码修改')}</b><span class="cw-status-pill ${escapeHtml(p.status)}">${status}</span></div>
      <div class="cw-diff-actions">
        ${p.status === 'pending' ? `<button class="cw-btn" data-diff-action="reject">拒绝</button><button class="cw-btn primary" data-diff-action="accept">接受并写入</button>` : ''}
      </div>
    </div>
    <div class="cw-diff-files">${files.map((f, i) => `<button class="${i === S.diffFileIndex ? 'on' : ''}" data-diff-file="${i}">${escapeHtml(f.path)}</button>`).join('')}</div>
    ${file ? renderDiff(file.before, file.after) : '<div class="cw-empty">没有文件改动</div>'}
    <div class="cw-diff-note">${p.status === 'pending' ? '接受前会再次检查磁盘和未保存编辑；有冲突时整批都不会写入。' : '这是本次提案的内容记录。可在右侧“撤销上次改动”恢复。'}</div>
  `;
}

function proposalStatusText(p) {
  return ({ pending: '待你确认', applied: '已写入', rejected: '已拒绝', undone: '已撤销' })[p.status] || p.status;
}

function receiveProposal(p) {
  if (!p || !p.id) return;
  S.proposals.set(p.id, p);
  if (!S.proposalOrder.includes(p.id)) S.proposalOrder.unshift(p.id);
  S.selectedProposalId = p.id;
  S.diffFileIndex = 0;
  S.showDiff = true;
  renderAssistant();
  renderTabs();
  renderMain();
}

function renderAssistant() {
  if (!S.root) return;
  const pending = [...S.proposals.values()].filter(p => p.status === 'pending').length;
  $('#cwProposalCount', S.root).textContent = `${pending} 待确认`;
  const proposals = S.proposalOrder.slice(0, 12).map(id => S.proposals.get(id)).filter(Boolean).map(p => `
    <div class="cw-proposal ${p.id === S.selectedProposalId ? 'selected' : ''}">
      <button class="cw-proposal-main" data-action="view-proposal" data-id="${escapeHtml(p.id)}">
        <span class="cw-proposal-top"><b>${escapeHtml(projectName(p.projectId))}</b><em class="cw-status-pill ${escapeHtml(p.status)}">${proposalStatusText(p)}</em></span>
        <span class="cw-proposal-summary">${escapeHtml(p.summary || '修改了 ' + (p.files || []).map(f => f.path).join('、'))}</span>
        <span class="cw-proposal-files">${(p.files || []).length} 个文件 · ${(p.files || []).map(f => escapeHtml(f.path.split('/').pop())).join(', ')}</span>
      </button>
      ${p.status === 'pending' ? `<div class="cw-proposal-actions">
        <button class="cw-btn" data-action="reject-proposal" data-id="${escapeHtml(p.id)}">拒绝</button>
        <button class="cw-btn primary" data-action="accept-proposal" data-id="${escapeHtml(p.id)}">接受</button>
      </div>` : ''}
    </div>`).join('');
  const commands = S.commands.slice(0, 5).map((c, i) => {
    const r = c.result;
    return `<div class="cw-command">
      <div class="cw-command-head"><span>${c.pending ? '等待/执行中' : (r && r.ok ? '执行成功' : `退出码 ${r && r.code}`)}</span>${r && r.timedOut ? '<em>超时</em>' : ''}</div>
      <code>${escapeHtml(c.command)}</code>
      ${r ? `<pre>${escapeHtml([r.stdout, r.stderr].filter(Boolean).join('\n').slice(0, 5000) || '(没有输出)')}</pre>
        <button class="cw-link-btn" data-action="command-followup" data-index="${i}">把结果带回聊天，让大肥鱼继续处理</button>` : ''}
    </div>`;
  }).join('');
  const batches = (S.state && S.state.batches || []).filter(b => b.status === 'applied').slice(0, 5).map(b => `
    <div class="cw-batch"><span title="${escapeHtml(b.summary || b.id)}">${escapeHtml(b.summary || '大肥鱼的一次修改')}</span><button class="cw-link-btn" data-action="undo-batch" data-id="${escapeHtml(b.id)}">撤销</button></div>
  `).join('');
  const p = currentProject();
  const active = S.activePath && S.tabs.get(S.activePath);
  $('#cwAssistant', S.root).innerHTML = `
    <div class="cw-context-card">
      <span>当前项目</span><b>${escapeHtml(p ? p.name : '未选择')}</b>
      <p>${escapeHtml(active ? active.path : '没有打开文件')}</p>
      <small>${active && active.dirty ? '有未保存修改' : '文件状态已同步'}</small>
    </div>
    ${proposals || '<p class="cw-assistant-empty">她提出的代码修改会出现在这里。默认先给你看差异，不会直接写入。</p>'}
    ${batches ? `<section class="cw-side-section"><h3>最近可撤销改动</h3>${batches}</section>` : ''}
    ${commands ? `<section class="cw-side-section"><h3>最近命令</h3>${commands}</section>` : ''}
  `;
}

function renderBatches(batches) {
  if (S.state) S.state.batches = batches;
  renderAssistant();
}

async function ensureProposalTabsClean(proposal) {
  for (const f of proposal.files || []) {
    const tab = S.tabs.get(f.path);
    if (tab && tab.dirty) {
      const err = Object.assign(new Error(`${f.path} 有未保存的手动修改`), { code: 'editor-dirty' });
      throw err;
    }
  }
}

async function acceptProposal(id) {
  const p = S.proposals.get(id);
  if (!p || p.status !== 'pending') return;
  try {
    await ensureProposalTabsClean(p);
    setStatus('正在写入修改…');
    const r = await api('apply-proposal', { id });
    p.status = 'applied';
    p.appliedAt = Date.now();
    if (r.batches && S.state) S.state.batches = r.batches;
    for (const f of r.files || []) {
      if (S.tabs.has(f.path) || f.existed === false) {
        await reloadTab(f.path).catch(() => {});
      }
      if (!S.dirs.has(f.path.split('/').slice(0, -1).join('/'))) {
        // 新文件所在目录尚未展开也没关系，刷新根树即可在下次展开时重新读取。
      }
    }
    await refreshTreeQuiet();
    renderAssistant();
    renderTabs();
    renderMain();
    setStatus(`已写入 ${r.files.length} 个文件，可撤销`);
    notify('修改已写入，并保存了撤销备份');
    return r;
  } catch (err) {
    p.status = 'pending';
    renderAssistant();
    renderDiffMain();
    notify(errorText(err));
    setStatus('应用失败：' + errorText(err));
    throw err;
  }
}

async function refreshTreeQuiet() {
  S.dirs.clear();
  await loadDir('', true).catch(() => {});
  for (const rel of S.expanded) if (rel) await loadDir(rel, true).catch(() => {});
}

async function rejectProposal(id) {
  const p = S.proposals.get(id);
  if (!p) return;
  try {
    const r = await api('reject-proposal', { id });
    p.status = r.proposal.status;
    renderAssistant();
    renderMain();
    setStatus('已拒绝提案，文件没有变化');
  } catch (err) { notify(errorText(err)); }
}

async function undoBatch(id) {
  const answer = await askModal({
    title: '撤销大肥鱼这次修改？',
    message: '会恢复这批改动前的内容；如果文件之后又被你或 IDE 改过，系统会拒绝撤销，不会强行覆盖。',
    buttons: [
      { label: '取消', value: 'cancel' },
      { label: '撤销这次修改', value: 'undo', primary: true },
    ],
  });
  if (answer !== 'undo') return;
  try {
    const r = await api('undo', { batchId: id });
    if (S.state) {
      const b = (S.state.batches || []).find(x => x.id === id);
      if (b) b.status = 'undone';
    }
    await refreshAfterUndo(id, r);
    notify('已撤销这批 AI 修改');
  } catch (err) { notify(errorText(err)); }
}

async function refreshAfterUndo(batchId, result = null) {
  const r = result || { files: [] };
  for (const f of r.files || []) {
    if (f.deleted) {
      const tab = S.tabs.get(f.path);
      if (tab && !tab.dirty) closeTab(f.path);
    } else if (S.tabs.has(f.path)) {
      await reloadTab(f.path, { quiet: true }).catch(err => notify(errorText(err)));
    }
  }
  await refreshTreeQuiet();
  renderAssistant();
  renderMain();
}

function onAssistantClick(e) {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  if (btn.dataset.action === 'view-proposal') {
    S.selectedProposalId = id;
    S.diffFileIndex = 0;
    S.showDiff = true;
    renderAssistant(); renderTabs(); renderMain();
  } else if (btn.dataset.action === 'accept-proposal') {
    acceptProposal(id).catch(() => {});
  } else if (btn.dataset.action === 'reject-proposal') {
    rejectProposal(id);
  } else if (btn.dataset.action === 'undo-batch') {
    undoBatch(id);
  } else if (btn.dataset.action === 'command-followup') {
    const c = S.commands[Number(btn.dataset.index)];
    if (!c || !c.result) return;
    const r = c.result;
    const text = `我在代码工作区执行了项目命令：\n${c.command}\n工作目录：${r.cwd || ''}\n退出码：${r.code}${r.timedOut ? '（超时）' : ''}\n输出：\n${[r.stdout, r.stderr].filter(Boolean).join('\n').slice(0, 9000) || '(无输出)'}\n请根据这些真实结果继续，如果需要改代码，先读相关文件再提出精确修改。`;
    if (S.host && S.host.sendToHer) S.host.sendToHer(text);
    notify('命令结果已带回聊天；关闭工作区后可以看到她的回复');
  }
}

function onDiffClick(e) {
  const fileBtn = e.target.closest('[data-diff-file]');
  if (fileBtn) {
    S.diffFileIndex = Number(fileBtn.dataset.diffFile) || 0;
    renderDiffMain();
    return;
  }
  const btn = e.target.closest('[data-diff-action]');
  const p = selectedProposal();
  if (!btn || !p) return;
  if (btn.dataset.diffAction === 'accept') acceptProposal(p.id).catch(() => {});
  if (btn.dataset.diffAction === 'reject') rejectProposal(p.id);
}

async function openIde(fileOnly = false) {
  if (!S.projectId) return;
  const tab = S.tabs.get(S.activePath);
  try {
    const r = await api('open-ide', {
      projectId: S.projectId,
      filePath: fileOnly && tab ? tab.path : '',
      line: 1,
    });
    notify(r.requested ? `已请求用 ${r.ide || 'IDE'} 打开项目` : '已打开');
  } catch (err) { notify(errorText(err)); }
}

async function show(host = {}) {
  S.host = host || S.host;
  ensureRoot();
  S.root.hidden = false;
  S.visible = true;
  document.body.classList.add('code-workspace-open');
  try {
    await loadState();
    renderProjectOptions();
    renderAssistant();
    if (S.activePath && S.tabs.has(S.activePath) && !S.showDiff) {
      await openFile(S.activePath);
    } else {
      renderMain();
    }
  } catch (err) {
    notify(errorText(err));
    setStatus(errorText(err));
  }
}

async function close(forceDiscard = false) {
  if (!S.root || !S.visible) return true;
  // 即使点击时 dirty=false，也可能已有保存请求在途；先等它结束再决定是否需要确认。
  await Promise.all([...S.tabs.values()].map(t => t.saving).filter(Boolean).map(p => p.catch(() => {})));
  if (!forceDiscard && [...S.tabs.values()].some(t => t.dirty)) {
    const answer = await askModal({
      title: '还有未保存的代码',
      message: '关闭代码工作区前，要保存这些修改吗？',
      buttons: [
        { label: '取消', value: 'cancel' },
        { label: '不保存', value: 'discard', danger: true },
        { label: '全部保存', value: 'save', primary: true },
      ],
    });
    if (answer === 'cancel') return false;
    if (answer === 'save') {
      try {
        for (const tab of [...S.tabs.values()]) if (tab.dirty) await saveTab(tab);
        if ([...S.tabs.values()].some(t => t.dirty)) {
          notify('保存期间又有新的修改，工作区保持打开；请再次检查未保存标签');
          return false;
        }
      } catch (err) { notify(errorText(err)); return false; }
    } else if (answer === 'discard') {
      for (const tab of S.tabs.values()) if (tab.dirty) {
        tab.dirty = false;
        tab.content = tab.original;
      }
    }
  }
  for (const tab of S.tabs.values()) {
    try { tab.view && tab.view.destroy(); } catch {}
    tab.view = null;
    if (tab.pane) tab.pane.remove();
    tab.pane = null;
  }
  S.visible = false;
  S.autoApply = false;
  const auto = $('#cwAutoApply', S.root);
  if (auto) auto.checked = false;
  S.root.hidden = true;
  document.body.classList.remove('code-workspace-open');
  return true;
}

function isOpen() { return S.visible; }

function contextBlock() {
  if (!S.visible || !S.projectId) return '';
  const p = currentProject();
  const active = S.activePath && S.tabs.get(S.activePath);
  const pending = [...S.proposals.values()].filter(x => x.status === 'pending');
  const lastCommand = S.commands.find(x => x.result);
  const recentProposals = [...S.proposals.values()].slice(0, 5).map(p =>
    `- proposalId=${p.id}；${p.status}；${(p.files || []).map(f => f.path).join(', ')}；${p.summary || ''}`
  ).join('\n');
  return `【代码工作区上下文】
当前授权项目：${p.name}（projectId=${p.id}，路径 ${p.path}）
当前打开文件：${active ? active.path : '无'}${active && active.dirty ? '，有未保存手动修改' : ''}
待确认提案：${pending.length} 个。提案只有 status=applied 才表示已写入；pending 表示还在等用户接受。
${lastCommand ? `最近命令：${lastCommand.command}\n退出码：${lastCommand.result.code}；stdout/stderr 已通过工具结果返回。` : ''}
${recentProposals ? `最近提案真实状态：\n${recentProposals}` : ''}
使用 code_list_dir / code_read_file / code_search 前优先省略 projectId 使用当前项目；修改前必须先读相关文件，oldText 要足够长且唯一。不要访问未授权路径、密钥或 .env。`;
}

async function ensureForTool() {
  ensureRoot();
  if (!S.visible) await show(S.host || {});
  else if (!S.state) await loadState();
}

function toolResult(value) {
  return JSON.stringify(value);
}

async function handleTool(name, args = {}, host = {}) {
  try {
    if (host) S.host = host;
    if (name === 'code_list_projects') {
      const state = await api('state');
      return toolResult({
        ok: true, activeId: state.activeId,
        projects: state.projects.map(p => ({ id: p.id, name: p.name, path: p.path })),
        note: state.projects.length ? '读文件/搜索/修改时优先省略 projectId 使用 activeId；只能访问这些已授权项目。' : '还没有授权项目，请让用户在代码工作区添加项目。',
      });
    }
    await ensureForTool();
    if (args.projectId && args.projectId !== S.projectId && name !== 'code_open_ide') {
      if ([...S.tabs.values()].some(t => t.dirty)) {
        return toolResult({ ok: false, code: 'editor-dirty', error: '切换项目前有未保存的手动修改', note: '请用户先保存或放弃当前标签修改，不要强行切换。' });
      }
      await api('set-active', { projectId: args.projectId });
      await discardAllTabs();
      S.projectId = args.projectId;
      resetProjectViews();
      renderProjectOptions();
      await loadDir('', true);
    }
    const projectId = S.projectId;
    if (!projectId) return toolResult({ ok: false, code: 'no-project', error: '还没有授权项目', note: '请用户在代码工作区点“添加项目”并选择目录。' });

    if (name === 'code_list_dir') {
      const r = await api('tree', { projectId, path: args.path || '' });
      return toolResult({ ok: true, project: r.project, path: r.path, entries: r.entries, note: 'dir=true 是目录；继续用它的 rel 调用。node_modules、构建产物和敏感文件已隐藏。' });
    }
    if (name === 'code_read_file') {
      const path = String(args.path || '');
      const r = await api('read', { projectId, path });
      await openFile(r.path, Number(args.line) || 1).catch(() => {});
      const allLines = r.content.split('\n');
      const totalLines = allLines.length;
      const startLine = Math.max(1, Math.min(totalLines, Number(args.startLine) || 1));
      const requestedEnd = Number(args.endLine) || 0;
      const maxLines = Math.max(1, Math.min(800, Number(args.maxLines) || 400));
      const endLine = Math.max(startLine, Math.min(totalLines, requestedEnd || (startLine + maxLines - 1)));
      const visible = allLines.slice(startLine - 1, endLine).join('\n');
      return toolResult({
        ok: true, path: r.path, language: r.language, hash: r.hash,
        totalLines, startLine, endLine, hasMore: endLine < totalLines,
        content: visible,
        note: `这里显示第 ${startLine}-${endLine} 行（共 ${totalLines} 行）。oldText 只需包含本段内的唯一连续代码；若目标在后面，先用 startLine 继续读。expectedHash 对完整文件有效，可原样传回 hash。`,
      });
    }
    if (name === 'code_search') {
      const r = await api('search', { projectId, query: String(args.query || ''), regex: !!args.regex, maxResults: args.maxResults });
      S.search = { query: String(args.query || ''), results: r.results || [], scannedFiles: r.scannedFiles || 0, truncated: !!r.truncated };
      renderSearchResults();
      $$('.cw-side-tabs button', S.root).forEach(x => x.classList.toggle('on', x.dataset.side === 'search'));
      $('#cwFilesPane', S.root).hidden = true;
      $('#cwSearchPane', S.root).hidden = false;
      return toolResult({ ok: true, ...r, note: '点击界面结果可定位；用 code_read_file 读取完整上下文后再修改。' });
    }
    if (name === 'code_propose_change') {
      const changes = Array.isArray(args.changes) ? args.changes : [];
      if (!changes.length) return toolResult({ ok: false, code: 'bad-request', error: 'changes 不能为空' });
      for (const change of changes) {
        const tab = S.tabs.get(change.path);
        if (tab && tab.dirty) {
          const err = { code: 'editor-dirty', message: `${change.path} 有未保存手动修改` };
          return toolResult({ ok: false, ...err, note: '请用户先保存，或让用户放弃该标签的手动修改；不要尝试覆盖。' });
        }
      }
      const r = await api('propose', { projectId, changes, summary: String(args.summary || '') });
      receiveProposal(r.proposal);
      if (S.autoApply) {
        try {
          const applied = await acceptProposal(r.proposal.id);
          return toolResult({ ok: true, status: 'applied', proposalId: r.proposal.id, batchId: applied.batchId, files: applied.files, note: '用户开启了本次会话自动应用，修改已写入并备份，可撤销。' });
        } catch (err) {
          return toolResult({ ok: false, code: err.code || 'apply-conflict', error: errorText(err), proposalId: r.proposal.id, note: '提案已保留但没有写入；请重新读取文件并生成基于最新内容的提案。' });
        }
      }
      return toolResult({ ok: true, status: 'pending', pending: true, proposalId: r.proposal.id, files: r.proposal.files.map(f => ({ path: f.path, existed: f.existed })), note: '差异已显示，正在等用户接受；此刻尚未写入磁盘，不能说已经修改完成。用户接受后工具结果不会自动更新，可在下次 code_list_projects/界面状态或聊天确认中得知。' });
    }
    if (name === 'code_run_command') {
      const command = String(args.command || '').trim();
      if (!command) return toolResult({ ok: false, code: 'empty-command', error: 'command 不能为空' });
      const item = { command, pending: true, at: Date.now() };
      S.commands.unshift(item);
      renderAssistant();
      // 命令非零退出/超时时 ok=false 但仍携带 stdout/stderr，不能走 api() 的异常分支把它们丢掉。
      const r = await Promise.resolve(window.wanwanDesktop.code('run-command', { projectId, command, timeoutMs: args.timeoutMs }));
      item.pending = false;
      item.result = r;
      renderAssistant();
      return toolResult({ ...r, note: r.denied ? '用户拒绝执行，不要重试或换命令绕过。' : '命令已在项目目录执行；根据真实 stdout/stderr 和退出码判断，不要编造结果。' });
    }
    if (name === 'code_open_ide') {
      const r = await api('open-ide', { projectId, filePath: args.path || '', line: args.line || 1 });
      return toolResult({ ...r, note: '已请求启动 IDE；这不代表项目已经完成加载。' });
    }
    return toolResult({ ok: false, code: 'unknown-code-tool', error: name });
  } catch (err) {
    return toolResult({ ok: false, code: err.code || 'code-tool-failed', error: errorText(err), note: '按错误信息修正参数或请用户处理；不要声称操作成功。' });
  }
}

window.WanwanCodeWorkspace = { show, close, isOpen, contextBlock, handleTool, saveActive: () => { const tab = S.tabs.get(S.activePath); return tab ? saveTab(tab) : Promise.resolve(null); } };
