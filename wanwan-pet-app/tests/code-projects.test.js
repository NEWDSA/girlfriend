'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  CodeProjectStore,
  isSensitiveRelativePath,
  isIgnoredDirName,
  isBlockedCodeCommand,
} = require('../desktop/code-projects');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function makeSandbox(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-code-projects-'));
  const project = path.join(base, 'project');
  const otherProject = path.join(base, 'project-two');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(otherProject, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  const configFile = path.join(base, 'app-config', 'code-projects.json');
  const backupRoot = path.join(base, 'code-backups');
  const store = new CodeProjectStore({ configFile, backupRoot });

  t.after(() => {
    try { fs.rmSync(base, { recursive: true, force: true }); } catch (err) {
      t.diagnostic(`临时目录清理失败 ${base}: ${err.message}`);
    }
  });

  return { base, project, otherProject, outside, configFile, backupRoot, store };
}

function writeText(root, rel, content) {
  const target = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return target;
}

function readText(root, rel) {
  return fs.readFileSync(path.join(root, ...rel.split('/')), 'utf8');
}

function errorCode(fn, expected) {
  let thrown = null;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown, '预期抛出错误，但调用成功');
  const expectedCodes = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    expectedCodes.includes(thrown.code),
    `预期错误码 ${expectedCodes.join('/')}，实际 ${thrown.code}: ${thrown.message}`
  );
  assert.equal(typeof thrown.message, 'string');
  return thrown;
}

test('项目配置：损坏回退、持久化、去重、切换与移除不删文件', (t) => {
  const env = makeSandbox(t);
  fs.mkdirSync(path.dirname(env.configFile), { recursive: true });
  fs.writeFileSync(env.configFile, '{ this is not json', 'utf8');
  const broken = new CodeProjectStore({ configFile: env.configFile, backupRoot: env.backupRoot });
  assert.deepEqual(broken.listProjects(), { activeId: null, projects: [] });

  const first = broken.addProject(env.project);
  assert.match(first.id, /^p_[0-9a-f]{12}$/);
  assert.equal(first.path, fs.realpathSync(env.project));
  assert.equal(first.name, path.basename(env.project));
  assert.equal(broken.listProjects().activeId, first.id);

  const duplicate = broken.addProject(env.project);
  assert.equal(duplicate.id, first.id);
  assert.equal(broken.listProjects().projects.length, 1);

  const second = broken.addProject(env.otherProject);
  assert.notEqual(second.id, first.id);
  assert.equal(broken.listProjects().activeId, second.id);
  broken.setActive(first.id);
  assert.equal(broken.listProjects().activeId, first.id);

  const persisted = JSON.parse(fs.readFileSync(env.configFile, 'utf8'));
  assert.equal(persisted.activeId, first.id);
  assert.equal(persisted.projects.length, 2);
  assert.deepEqual(Object.keys(persisted.projects[0]).sort(), ['addedAt', 'id', 'name', 'path']);

  const reopened = new CodeProjectStore({ configFile: env.configFile, backupRoot: env.backupRoot });
  assert.equal(reopened.listProjects().activeId, first.id);
  assert.equal(reopened.listProjects().projects.length, 2);

  writeText(env.project, 'keep.txt', '磁盘文件不应被删除');
  const removed = reopened.removeProject(first.id);
  assert.equal(removed.projects.length, 1);
  assert.equal(removed.activeId, second.id);
  assert.equal(readText(env.project, 'keep.txt'), '磁盘文件不应被删除');
  errorCode(() => reopened.readFile(first.id, 'keep.txt'), 'project-not-found');
  errorCode(() => reopened.setActive('p_missing'), 'project-not-found');
  errorCode(() => reopened.removeProject('p_missing'), 'project-not-found');
  errorCode(() => reopened.readFile(undefined, 'does-not-exist.txt'), 'file-not-found');
});

test('AC-1 路径安全：越界、绝对/编码路径、敏感文件和符号链接逃逸均拒绝', async (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  writeText(env.project, 'src/index.js', 'const ok = true;\n');
  writeText(env.project, 'visible.txt', 'visible');
  writeText(env.project, '.env', 'ENV_SECRET_CONTENT');
  writeText(env.project, '.env.local', 'LOCAL_SECRET_CONTENT');
  writeText(env.project, '.env.example', 'SAFE_EXAMPLE=1\n');
  writeText(env.project, 'id_rsa', 'PRIVATE_KEY_CONTENT');
  writeText(env.project, 'cert.pem', 'PEM_CONTENT');
  writeText(env.project, 'credentials.json', '{"token":"CREDENTIAL_CONTENT"}');
  writeText(env.project, '.git/config', '[core]\nsecret = GIT_CONTENT\n');
  writeText(env.outside, 'outside.txt', 'OUTSIDE_SECRET_CONTENT');

  const result = env.store.readFile(project.id, 'src/index.js');
  assert.equal(result.content, 'const ok = true;\n');
  assert.equal(result.path, 'src/index.js');
  assert.equal(result.language, 'javascript');
  assert.equal(result.hash, sha256(result.content));

  const example = env.store.readFile(project.id, '.env.example');
  assert.match(example.content, /SAFE_EXAMPLE/);
  assert.equal(isSensitiveRelativePath('.env.example'), false);
  assert.equal(isSensitiveRelativePath('.env.production'), true);
  assert.equal(isSensitiveRelativePath('foo/id_ed25519'), true);

  const forbidden = [
    '../outside.txt',
    '..\\outside.txt',
    'src/../../outside.txt',
    'src%2f..%2f..%2foutside.txt',
    '%252e%252e/outside.txt',
    '/etc/passwd',
    'C:/Windows/win.ini',
    'C:\\Windows\\win.ini',
    '\\\\server\\share\\file.txt',
    'src/index.js\0.txt',
    '.env',
    '.env.local',
    '.env%2elocal',
    '.git/config',
    'id_rsa',
    'id_ed25519',
    'cert.pem',
    'server.key',
    'android/keystore.properties',
    'credentials.json',
    'google-services.json',
    '.npmrc',
  ];
  for (const rel of forbidden) {
    const err = errorCode(() => env.store.readFile(project.id, rel), [
      'invalid-path', 'sensitive-path', 'unsupported-file', 'file-not-found',
    ]);
    const serialized = JSON.stringify({ code: err.code, message: err.message, details: err.details });
    assert.doesNotMatch(serialized, /SECRET_CONTENT|PRIVATE_KEY_CONTENT|PEM_CONTENT|CREDENTIAL_CONTENT|GIT_CONTENT/);
  }

  errorCode(() => env.store.writeFile(project.id, '../escape.txt', 'x', ''), 'invalid-path');
  errorCode(() => env.store.listDir(project.id, '../'), 'invalid-path');
  assert.equal(fs.existsSync(path.join(env.base, 'escape.txt')), false);

  const dir = env.store.listDir(project.id, '');
  assert.equal(dir.path, '');
  assert.ok(dir.entries.some(entry => entry.name === 'src' && entry.dir));
  assert.ok(dir.entries.some(entry => entry.name === 'visible.txt' && !entry.dir));
  assert.ok(!dir.entries.some(entry => entry.name === '.git'));
  assert.ok(!dir.entries.some(entry => entry.name === '.env'));

  await t.test('符号链接/目录联接逃逸（无权限时跳过）', (st) => {
    const link = path.join(env.project, 'linked-out');
    try {
      fs.symlinkSync(env.outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if (['EPERM', 'EACCES', 'PRIVILEGE_NOT_HELD'].includes(err.code)) {
        st.skip(`当前系统不允许创建符号链接/联接（${err.code}），跳过符号链接子项`);
        return;
      }
      throw err;
    }

    errorCode(() => env.store.readFile(project.id, 'linked-out/outside.txt'), 'invalid-path');
    errorCode(() => env.store.readFile(project.id, 'linked-out/missing-new.txt'), 'invalid-path');
    assert.equal(fs.existsSync(path.join(env.project, 'linked-out', 'new-file.txt')), false);
  });
});

test('文件读写：UTF-8/换行、hash 冲突、新建竞态、mode 与类型限制', (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  const original = '你好\r\nworld\n';
  const file = writeText(env.project, 'src/a.js', original);
  if (process.platform !== 'win32') fs.chmodSync(file, 0o640);

  const before = env.store.readFile(project.id, 'src/a.js');
  assert.equal(before.content, original);
  assert.equal(before.size, Buffer.byteLength(original));

  errorCode(
    () => env.store.writeFile(project.id, 'src/a.js', 'bad', sha256('not-current')),
    'conflict'
  );
  assert.equal(readText(env.project, 'src/a.js'), original);

  const next = '你好\nupdated\n';
  const expectedNext = '你好\r\nupdated\r\n';
  const saved = env.store.writeFile(project.id, 'src/a.js', next, before.hash);
  assert.equal(saved.hash, sha256(expectedNext));
  assert.equal(readText(env.project, 'src/a.js'), expectedNext);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o640);

  const created = env.store.writeFile(project.id, 'new/deep/b.txt', 'brand new', '');
  assert.equal(created.path, 'new/deep/b.txt');
  assert.equal(readText(env.project, 'new/deep/b.txt'), 'brand new');
  errorCode(
    () => env.store.writeFile(project.id, 'new/deep/b.txt', 'overwrite', ''),
    'conflict'
  );
  errorCode(
    () => env.store.writeFile(project.id, 'another-new.txt', 'x', sha256('unexpected')),
    'conflict'
  );

  // 在“父目录已确认、目标尚未创建”之后注入竞态新文件，模拟其他进程抢先创建。
  const racePath = path.join(env.project, 'race.txt');
  const originalEnsureParentDirs = env.store._ensureParentDirs.bind(env.store);
  env.store._ensureParentDirs = (resolved) => {
    originalEnsureParentDirs(resolved);
    if (resolved.rel === 'race.txt' && !fs.existsSync(racePath)) {
      fs.writeFileSync(racePath, 'external winner', 'utf8');
    }
  };
  try {
    errorCode(() => env.store.writeFile(project.id, 'race.txt', 'AI loser', ''), 'conflict');
  } finally {
    env.store._ensureParentDirs = originalEnsureParentDirs;
  }
  assert.equal(fs.readFileSync(racePath, 'utf8'), 'external winner');

  writeText(env.project, 'binary.bin', 'not allowed');
  writeText(env.project, 'binary.txt', Buffer.from([0x61, 0x00, 0x62]));
  writeText(env.project, 'big.txt', 'x'.repeat(1024 * 1024 + 1));
  errorCode(() => env.store.readFile(project.id, 'binary.bin'), 'unsupported-file');
  errorCode(() => env.store.readFile(project.id, 'binary.txt'), 'binary-file');
  errorCode(() => env.store.readFile(project.id, 'big.txt'), 'file-too-large');
  errorCode(() => env.store.readFile(project.id, 'missing.txt'), 'file-not-found');

  const leftovers = fs.readdirSync(path.join(env.project, 'src')).filter(name => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('提案：零/多匹配、哈希冲突、整批预检、拒绝不写盘与接受只改目标', (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  writeText(env.project, 'a.txt', 'alpha target omega\n');
  writeText(env.project, 'b.txt', 'before-b\n');

  const rejected = env.store.createProposal(project.id, [
    { path: 'a.txt', oldText: 'target', newText: 'changed' },
    { path: 'b.txt', content: 'after-b\n' },
  ], '稍后拒绝');
  assert.equal(rejected.status, 'pending');
  assert.match(rejected.id, /^proposal_/);
  assert.equal(rejected.files.length, 2);
  assert.equal(rejected.files[0].beforeHash, sha256('alpha target omega\n'));
  assert.equal(rejected.files[0].after, 'alpha changed omega\n');
  assert.equal(readText(env.project, 'a.txt'), 'alpha target omega\n');

  const rejectedResult = env.store.rejectProposal(rejected.id);
  assert.equal(rejectedResult.status, 'rejected');
  assert.equal(readText(env.project, 'a.txt'), 'alpha target omega\n');
  assert.equal(readText(env.project, 'b.txt'), 'before-b\n');
  errorCode(() => env.store.applyProposal(rejected.id), 'proposal-state');

  errorCode(() => env.store.createProposal(project.id, [
    { path: 'a.txt', oldText: 'not-present', newText: 'x' },
  ]), 'no-match');

  writeText(env.project, 'repeat.txt', 'same\nsame\n');
  errorCode(() => env.store.createProposal(project.id, [
    { path: 'repeat.txt', oldText: 'same', newText: 'x' },
  ]), 'multiple-matches');
  assert.equal(readText(env.project, 'repeat.txt'), 'same\nsame\n');
  writeText(env.project, 'overlap.txt', 'aaa\n');
  errorCode(() => env.store.createProposal(project.id, [
    { path: 'overlap.txt', oldText: 'aa', newText: 'x' },
  ]), 'multiple-matches');
  errorCode(() => env.store.createProposal(project.id, [
    { path: 'a.txt', content: 'unexpected empty hash', expectedHash: '' },
  ]), 'conflict');

  const beforeA = readText(env.project, 'a.txt');
  const beforeB = readText(env.project, 'b.txt');
  const proposalCount = env.store.listProposals().length;
  errorCode(() => env.store.createProposal(project.id, [
    { path: 'a.txt', oldText: 'target', newText: 'should-not-write' },
    { path: 'b.txt', oldText: 'missing', newText: 'x' },
  ]), 'no-match');
  assert.equal(readText(env.project, 'a.txt'), beforeA);
  assert.equal(readText(env.project, 'b.txt'), beforeB);
  assert.equal(env.store.listProposals().length, proposalCount, '校验失败时不应保存提案');

  errorCode(() => env.store.createProposal(project.id, [
    { path: 'a.txt', content: 'wrong expected', expectedHash: sha256('other') },
  ]), 'conflict');

  const applied = env.store.createProposal(project.id, [
    { path: 'a.txt', oldText: 'target', newText: 'accepted' },
    { path: 'b.txt', content: 'after-b\n' },
  ], '接受一次');
  const result = env.store.applyProposal(applied.id);
  assert.equal(result.ok, true);
  assert.equal(result.batchId, applied.batchId);
  assert.equal(readText(env.project, 'a.txt'), 'alpha accepted omega\n');
  assert.equal(readText(env.project, 'b.txt'), 'after-b\n');
  assert.equal(env.store.getProposal(applied.id).status, 'applied');
  errorCode(() => env.store.applyProposal(applied.id), 'proposal-state');

  errorCode(() => env.store.createProposal(project.id, [
    { path: 'a.txt', content: 'one' },
    { path: 'a.txt', content: 'two' },
  ]), 'duplicate-path');
});

test('AC-5 应用前冲突：整批不写；备份后可撤销已有/新建文件', (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  writeText(env.project, 'a.txt', 'before-a\n');
  writeText(env.project, 'b.txt', 'before-b\n');

  const conflictProposal = env.store.createProposal(project.id, [
    { path: 'a.txt', oldText: 'before-a', newText: 'ai-a' },
    { path: 'b.txt', oldText: 'before-b', newText: 'ai-b' },
  ]);
  writeText(env.project, 'b.txt', 'external edit\n');
  errorCode(() => env.store.applyProposal(conflictProposal.id), 'conflict');
  assert.equal(readText(env.project, 'a.txt'), 'before-a\n', '任一文件冲突时整批不写');
  assert.equal(readText(env.project, 'b.txt'), 'external edit\n');
  assert.equal(fs.existsSync(path.join(env.backupRoot, conflictProposal.batchId)), false);

  writeText(env.project, 'b.txt', 'before-b\n');
  const proposal = env.store.createProposal(project.id, [
    { path: 'a.txt', content: 'after-a\n' },
    { path: 'b.txt', content: 'after-b\n' },
    { path: 'new/c.txt', content: 'ai-new\n' },
  ], '批次撤销测试');
  const applied = env.store.applyProposal(proposal.id);
  const batchDir = path.join(env.backupRoot, applied.batchId);
  const manifest = JSON.parse(fs.readFileSync(path.join(batchDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.status, 'applied');
  assert.equal(manifest.files.length, 3);
  assert.equal(manifest.files.find(f => f.path === 'new/c.txt').existed, false);
  assert.ok(fs.existsSync(path.join(batchDir, manifest.files[0].backup)));

  writeText(env.project, 'b.txt', 'external after apply\n');
  const beforeFailedUndoA = readText(env.project, 'a.txt');
  errorCode(() => env.store.undoBatch(applied.batchId), 'conflict');
  assert.equal(readText(env.project, 'a.txt'), beforeFailedUndoA, '撤销预检失败时不能先恢复其他文件');
  assert.equal(readText(env.project, 'b.txt'), 'external after apply\n');
  assert.equal(fs.existsSync(path.join(env.project, 'new/c.txt')), true);
  assert.equal(env.store.listBatches()[0].status, 'applied');

  // 恢复到 AI 写入后的哈希，模拟用户撤销前放弃外部修改。
  writeText(env.project, 'b.txt', 'after-b\n');
  const undone = env.store.undoBatch(applied.batchId);
  assert.equal(undone.ok, true);
  assert.equal(readText(env.project, 'a.txt'), 'before-a\n');
  assert.equal(readText(env.project, 'b.txt'), 'before-b\n');
  assert.equal(fs.existsSync(path.join(env.project, 'new/c.txt')), false);
  assert.equal(env.store.getProposal(proposal.id).status, 'undone');
  assert.equal(env.store.listBatches()[0].status, 'undone');
  errorCode(() => env.store.undoBatch(applied.batchId), 'batch-state');
  errorCode(() => env.store.undoBatch('batch_missing'), 'batch-not-found');

  const undoneManifest = JSON.parse(fs.readFileSync(path.join(batchDir, 'manifest.json'), 'utf8'));
  assert.equal(undoneManifest.status, 'undone');

  // 另一个已应用批次：新实例只依赖配置与 manifest 也应能撤销。
  const secondProposal = env.store.createProposal(project.id, [
    { path: 'a.txt', content: 'restart-after\n' },
    { path: 'new/restart.txt', content: 'restart-new\n' },
  ]);
  const secondApplied = env.store.applyProposal(secondProposal.id);
  const reopened = new CodeProjectStore({ configFile: env.configFile, backupRoot: env.backupRoot });
  assert.ok(reopened.listBatches().some(batch => batch.id === secondApplied.batchId));
  const restartUndo = reopened.undoBatch(secondApplied.batchId);
  assert.equal(restartUndo.ok, true);
  assert.equal(readText(env.project, 'a.txt'), 'before-a\n');
  assert.equal(fs.existsSync(path.join(env.project, 'new/restart.txt')), false);
});

test('凭据内容：常见服务账号/OAuth 文件名与伪装文本中的私钥、令牌均拒绝', (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  writeText(env.project, 'serviceAccountKey.json', '{"private_key":"abc"}');
  writeText(env.project, 'oauth/token.json', '{"access_token":"abc"}');
  writeText(env.project, 'notes.txt', '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----');
  writeText(env.project, 'example.json', '{"client_secret":"your_client_secret_here"}');
  errorCode(() => env.store.readFile(project.id, 'serviceAccountKey.json'), 'sensitive-path');
  errorCode(() => env.store.readFile(project.id, 'oauth/token.json'), 'sensitive-path');
  errorCode(() => env.store.readFile(project.id, 'notes.txt'), 'sensitive-content');
  const example = env.store.readFile(project.id, 'example.json');
  assert.match(example.content, /your_client_secret/);
});

test('AC-3 搜索：跳过依赖/构建/敏感目录，返回相对路径和行号并限制结果', (t) => {
  const env = makeSandbox(t);
  const project = env.store.addProject(env.project);
  writeText(env.project, 'src/first.js', 'const a = 1;\nconst needleValue = "one";\n');
  writeText(env.project, 'src/nested/second.txt', 'nothing\nNEEDLE two\n');
  writeText(env.project, 'README.md', '# needle docs\n');

  const ignored = [
    'node_modules/pkg/index.js', 'dist/bundle.js', 'build/generated.js',
    'release/app.js', 'release-tmp/app.js', 'release-web/app.js',
    'toolchain/tool.js', 'out/out.js', 'coverage/lcov.js', '.next/server.js',
    '.nuxt/app.js', '.cache/cache.js', '__pycache__/mod.py', '.venv/lib/x.py',
    'venv/lib/x.py', 'bin/app.js', 'obj/generated.js', 'gradle/plugin.js',
    '.git/config.js',
  ];
  for (const rel of ignored) writeText(env.project, rel, 'needle ignored\n');
  writeText(env.project, '.env', 'needle secret\n');

  const result = env.store.search(project.id, 'NEEDLE');
  assert.equal(result.scannedFiles, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.results.map(r => ({ path: r.path, line: r.line })).sort((a, b) => {
    return `${a.path}:${a.line}`.localeCompare(`${b.path}:${b.line}`);
  }), [
    { path: 'README.md', line: 1 },
    { path: 'src/first.js', line: 2 },
    { path: 'src/nested/second.txt', line: 2 },
  ]);
  assert.ok(result.results.every(r => typeof r.text === 'string' && r.text.length > 0));
  assert.ok(result.results.some(r => r.path === 'src/first.js' && r.line === 2));

  const limited = env.store.search(project.id, 'needle', { maxResults: 1 });
  assert.equal(limited.results.length, 1);
  assert.equal(limited.truncated, true);

  const regex = env.store.search(project.id, 'needle(Value)?', { regex: true });
  assert.ok(regex.results.some(r => r.path === 'src/first.js' && r.line === 2));
  errorCode(() => env.store.search(project.id, '(', { regex: true }), 'invalid-regex');
  assert.deepEqual(env.store.search(project.id, '').results, []);

  assert.equal(isIgnoredDirName('node_modules'), true);
  assert.equal(isIgnoredDirName('release-tmp'), true);
  assert.equal(isIgnoredDirName('src'), false);
});

test('危险命令识别：拦截破坏性磁盘/系统操作，放行正常开发命令', () => {
  const blocked = [
    'format C: /q',
    'format.com /q C:',
    'diskpart /s clean.txt',
    'cipher /w:C:\\Users\\test',
    'vssadmin delete shadows /all /quiet',
    'wbadmin delete catalog -quiet',
    'bcdedit /set {default} recoveryenabled no',
    'reg delete HKLM\\SOFTWARE\\Example /f',
    'sudo rm -rf /',
    'rm -rf /*',
    'Remove-Item -Recurse -Force C:\\',
  ];
  for (const command of blocked) {
    assert.equal(isBlockedCodeCommand(command), true, `应拦截: ${command}`);
  }

  const allowed = [
    'npm install',
    'npm test',
    'node tests/code-projects.test.js',
    'gradle assembleDebug --console=plain',
    'git diff --stat',
    'git status --short',
    'npm run format',
    'git format-patch -1 HEAD',
    'rm -rf node_modules',
    'cipher /?',
    'reg delete HKCU\\Software\\Example /f',
  ];
  for (const command of allowed) {
    assert.equal(isBlockedCodeCommand(command), false, `不应误拦: ${command}`);
  }
  assert.equal(isBlockedCodeCommand(''), false);
});
