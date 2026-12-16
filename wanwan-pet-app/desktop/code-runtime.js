'use strict';

const { spawn, exec } = require('child_process');
const fs = require('fs');
const path = require('path');

const OUTPUT_LIMIT = 12000;

function clipOutput(value, limit = OUTPUT_LIMIT) {
  const text = String(value == null ? '' : value);
  return text.length > limit ? `${text.slice(0, limit)}\n…（输出已截断）` : text;
}

function runCodeCommand(command, options = {}) {
  const cwd = path.resolve(String(options.cwd || ''));
  const timeoutMs = Math.max(1000, Math.min(300000, Number(options.timeoutMs) || 120000));
  return new Promise(resolve => {
    let settled = false;
    let timedOut = false;
    const child = exec(
      command,
      {
        cwd,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        shell: process.platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
        env: { ...process.env, CI: process.env.CI || '1' },
      },
      (error, stdout, stderr) => {
        if (settled) return;
        settled = true;
        const timedOutResult = timedOut || !!(error && (error.killed || error.signal === 'SIGTERM') && error.code == null);
        resolve({
          ok: !error,
          code: error && typeof error.code === 'number' ? error.code : (error ? 1 : 0),
          signal: error && error.signal ? error.signal : null,
          timedOut: timedOutResult,
          stdout: clipOutput(stdout),
          stderr: clipOutput(stderr),
          cwd,
          timeoutMs,
        });
      }
    );
    child.on('timeout', () => { timedOut = true; });
    child.on('error', error => {
      if (settled) return;
      settled = true;
      resolve({
        ok: false, code: 1, signal: null, timedOut,
        stdout: '', stderr: clipOutput(error.message), cwd, timeoutMs,
      });
    });
  });
}

function existingFile(file) {
  try {
    return file && fs.statSync(file).isFile() ? file : null;
  } catch {
    return null;
  }
}

function findIdePath(id) {
  for (const item of ideDefinitions()) {
    if (item.id !== id) continue;
    const exe = existingFile(item.exe);
    if (exe) return exe;
  }
  return null;
}

function programFiles() {
  return [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs') : '',
    process.env.ProgramFiles || 'C:\\Program Files',
    process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
    'D:\\Program Files',
    'E:\\Program Files',
  ].filter(Boolean);
}

function ideDefinitions() {
  const roots = programFiles();
  const candidates = [];
  for (const root of roots) {
    candidates.push(
      { id: 'trae-cn', name: 'Trae CN', exe: path.join(root, 'Trae CN', 'bin', 'trae-cn.cmd') },
      { id: 'trae-cn', name: 'Trae CN', exe: path.join(root, 'Trae CN', 'Trae CN.exe') },
      { id: 'trae', name: 'Trae', exe: path.join(root, 'Trae', 'bin', 'trae.cmd') },
      { id: 'trae', name: 'Trae', exe: path.join(root, 'Trae', 'Trae.exe') },
      { id: 'vscode', name: 'VS Code', exe: path.join(root, 'Microsoft VS Code', 'bin', 'code.cmd') },
      { id: 'vscode', name: 'VS Code', exe: path.join(root, 'Microsoft VS Code', 'Code.exe') },
      { id: 'cursor', name: 'Cursor', exe: path.join(root, 'Cursor', 'bin', 'cursor.cmd') },
      { id: 'cursor', name: 'Cursor', exe: path.join(root, 'Cursor', 'Cursor.exe') },
    );
  }
  candidates.push(
    { id: 'trae-cn', name: 'Trae CN', exe: 'C:\\Program Files\\Trae CN\\bin\\trae-cn.cmd' },
    { id: 'trae-cn', name: 'Trae CN', exe: 'C:\\Program Files\\Trae CN\\Trae CN.exe' },
  );
  return candidates;
}

function detectIdes() {
  const found = [];
  for (const id of ['trae-cn', 'trae', 'vscode', 'cursor']) {
    const exe = findIdePath(id);
    if (!exe) continue;
    const name = ideDefinitions().find(x => x.id === id).name;
    found.push({ id, name, exe });
  }
  found.push({ id: 'system', name: '系统默认编辑器', exe: '' });
  return found;
}

function findIde(id) {
  const all = detectIdes();
  if (!id || id === 'auto') return all.find(x => x.id === 'trae-cn') || all.find(x => x.id === 'vscode') || all.find(x => x.id !== 'system') || all[all.length - 1];
  return all.find(x => x.id === id) || null;
}

function quoteWindowsArg(value) {
  const text = String(value || '');
  if (!/[\s"]/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

function launchIde(ide, projectPath, filePath = '', line = 1) {
  if (!ide || ide.id === 'system' || !ide.exe) {
    return { ok: false, code: 'ide-not-found', error: '没有找到可启动的 IDE' };
  }
  let args;
  if (ide.id === 'vscode' || ide.id === 'trae-cn' || ide.id === 'trae' || ide.id === 'cursor') {
    // 不替换用户当前 IDE 窗口里的工作区；每次请求由 IDE 新开一个项目窗口。
    args = ['--new-window', projectPath];
    if (filePath) args.push('-g', `${filePath}:${Math.max(1, Number(line) || 1)}`);
  } else {
    args = filePath ? [filePath] : [projectPath];
  }

  return new Promise(resolve => {
    let child;
    try {
      if (process.platform === 'win32' && /\.cmd$/i.test(ide.exe)) {
        // 正常情况下 detectIdes 已找到 Code.exe；保留 CMD 分支时显式引用参数，避免路径空格和 & 改变命令。
        const command = [quoteWindowsArg(ide.exe), ...args.map(quoteWindowsArg)].join(' ');
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        });
      } else {
        child = spawn(ide.exe, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        });
      }
    } catch (error) {
      resolve({ ok: false, code: 'ide-launch-failed', error: error.message });
      return;
    }
    let done = false;
    child.once('error', error => {
      if (done) return;
      done = true;
      resolve({ ok: false, code: 'ide-launch-failed', error: error.message });
    });
    // spawn 成功只代表进程已创建，不代表项目窗口已完成加载；UI 如实显示“已请求启动”。
    child.once('spawn', () => {
      if (done) return;
      done = true;
      try { child.unref(); } catch {}
      resolve({ ok: true, requested: true, ide: ide.name, args });
    });
  });
}

module.exports = {
  runCodeCommand,
  detectIdes,
  findIde,
  launchIde,
  clipOutput,
};
