'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { TextDecoder } = require('util');

const MAX_READ_BYTES = 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_LIST_ENTRIES = 500;
const MAX_SEARCH_FILES = 5000;
const MAX_SEARCH_RESULTS = 200;
const MAX_BATCHES = 20;

const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

const IGNORED_DIR_NAMES = new Set([
  '.git', 'node_modules', 'dist', 'build', 'release', 'release-tmp', 'release-web',
  'toolchain', 'out', 'coverage', '.next', '.nuxt', '.cache', '__pycache__',
  '.venv', 'venv', 'bin', 'obj', 'gradle', '.gradle', 'target', '.turbo',
  '.parcel-cache', '.svelte-kit', '.output', '.expo', '.dart_tool', '.pytest_cache',
  '.mypy_cache', '.ruff_cache', '.tox', '.eggs', 'DerivedData', 'Pods',
]);

const TEXT_EXTENSIONS = new Set([
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.json', '.jsonc',
  '.css', '.scss', '.sass', '.less', '.html', '.htm', '.xml', '.svg', '.vue',
  '.svelte', '.md', '.markdown', '.mdx', '.txt', '.text', '.csv', '.tsv', '.log',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.properties', '.py', '.pyw',
  '.java', '.kt', '.kts', '.scala', '.groovy', '.gradle', '.rb', '.php', '.go',
  '.rs', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.hxx', '.cs', '.fs',
  '.fsx', '.swift', '.m', '.mm', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.psm1',
  '.psd1', '.bat', '.cmd', '.sql', '.graphql', '.gql', '.proto', '.lua', '.r',
  '.dart', '.ex', '.exs', '.erl', '.hrl', '.clj', '.cljs', '.cljc', '.edn', '.hs',
  '.lhs', '.elm', '.nim', '.zig', '.sol', '.dockerfile', '.gitignore', '.patch',
  '.diff', '.lock', '.map', '.webmanifest', '.jsonl', '.ndjson', '.tf', '.tfvars',
  '.hcl', '.nix', '.cake', '.csx', '.fsx', '.fsi', '.vb', '.vbs', '.asm', '.s',
  '.wat', '.cmake', '.meson', '.bazel', '.bzl', '.sqlx', '.prisma', '.pro',
  '.mod', '.sum', '.work', '.props', '.targets', '.ruleset', '.proj',
]);

const TEXT_BASENAMES = new Set([
  'dockerfile', 'containerfile', 'makefile', 'gnumakefile', 'rakefile', 'gemfile',
  'procfile', 'jenkinsfile', 'vagrantfile', 'brewfile', 'license', 'licence',
  'copying', 'changelog', 'authors', 'contributors', 'readme', 'todo', 'notes',
  'notice', 'editorconfig', 'gitignore', 'gitattributes', 'gitmodules',
  'dockerignore', 'npmignore', 'prettierignore', 'eslintignore', 'stylelintignore',
  'browserslistrc', 'nvmrc', 'node-version', 'python-version', 'prettierrc',
  'eslintrc', 'babelrc', 'stylelintrc', 'env.example', 'env.template', 'env.sample',
  'gradlew', 'mvnw', 'bashrc', 'bash_profile', 'zshrc', 'profile', 'gitconfig',
  'clang-format', 'clang-tidy', 'dockerignore', 'editorconfig',
]);

const LANGUAGE_BY_EXTENSION = {
  '.js': 'javascript', '.jsx': 'jsx', '.mjs': 'javascript', '.cjs': 'javascript',
  '.ts': 'typescript', '.tsx': 'tsx', '.mts': 'typescript', '.cts': 'typescript',
  '.json': 'json', '.jsonc': 'json', '.css': 'css', '.scss': 'scss',
  '.sass': 'sass', '.less': 'less', '.html': 'html', '.htm': 'html',
  '.xml': 'xml', '.svg': 'xml', '.vue': 'vue', '.svelte': 'svelte',
  '.md': 'markdown', '.markdown': 'markdown', '.mdx': 'markdown',
  '.txt': 'text', '.text': 'text', '.yml': 'yaml', '.yaml': 'yaml',
  '.toml': 'toml', '.ini': 'ini', '.properties': 'properties',
  '.py': 'python', '.pyw': 'python', '.java': 'java', '.kt': 'kotlin',
  '.kts': 'kotlin', '.scala': 'scala', '.groovy': 'groovy', '.gradle': 'groovy',
  '.rb': 'ruby', '.php': 'php', '.go': 'go', '.rs': 'rust',
  '.c': 'c', '.h': 'c', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp',
  '.hpp': 'cpp', '.cs': 'csharp', '.swift': 'swift', '.m': 'objective-c',
  '.mm': 'objective-cpp', '.sh': 'shell', '.bash': 'shell', '.zsh': 'shell',
  '.fish': 'shell', '.ps1': 'powershell', '.psm1': 'powershell', '.psd1': 'powershell',
  '.bat': 'batch', '.cmd': 'batch', '.sql': 'sql', '.graphql': 'graphql',
  '.gql': 'graphql', '.proto': 'protobuf', '.lua': 'lua', '.r': 'r',
  '.dart': 'dart', '.ex': 'elixir', '.exs': 'elixir', '.erl': 'erlang',
  '.clj': 'clojure', '.cljs': 'clojure', '.hs': 'haskell', '.nim': 'nim',
  '.zig': 'zig', '.sol': 'solidity', '.patch': 'diff', '.diff': 'diff',
};

class CodeError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'CodeError';
    this.code = code;
    if (details && typeof details === 'object') this.details = details;
  }

  toJSON() {
    return { ok: false, code: this.code, error: this.message, ...(this.details || {}) };
  }
}

function fail(code, message, details) {
  throw new CodeError(code, message, details);
}

function sha1(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function randomId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`;
}

function normalizeHash(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function isSamePath(a, b) {
  let rel = path.relative(path.resolve(a), path.resolve(b));
  if (process.platform === 'win32') {
    rel = path.win32.relative(path.win32.normalize(a).toLowerCase(), path.win32.normalize(b).toLowerCase());
  }
  return rel === '';
}

function isPathInside(root, candidate) {
  if (isSamePath(root, candidate)) return true;
  let rel;
  if (process.platform === 'win32') {
    rel = path.win32.relative(path.win32.normalize(root).toLowerCase(), path.win32.normalize(candidate).toLowerCase());
  } else {
    rel = path.relative(path.resolve(root), path.resolve(candidate));
  }
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) &&
    !rel.startsWith('../') && !rel.startsWith('..\\') && !path.isAbsolute(rel);
}

function isAbsoluteOrWindowsPath(value) {
  return path.isAbsolute(value) || path.win32.isAbsolute(value) ||
    path.posix.isAbsolute(value) || /^[a-zA-Z]:/.test(value) ||
    /^[\\/]{2}/.test(value);
}

function decodeRepeatedly(value) {
  let current = value;
  for (let i = 0; i < 3; i++) {
    let decoded;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      break;
    }
    if (decoded === current) break;
    current = decoded;
  }
  return current;
}

function normalizeSegments(value) {
  if (typeof value !== 'string' || value.includes('\0')) {
    fail('invalid-path', '路径无效');
  }
  if (isAbsoluteOrWindowsPath(value)) {
    fail('invalid-path', '只允许使用项目内的相对路径');
  }

  const segments = [];
  const parts = value.replace(/\\/g, '/').split('/');
  for (const rawPart of parts) {
    if (rawPart === '' || rawPart === '.') continue;
    if (process.platform === 'win32' &&
        /^(?:con|prn|aux|nul|clock\$|com[1-9]|lpt[1-9])(?:\.|$)/i.test(rawPart)) {
      fail('invalid-path', '路径包含 Windows 保留设备名');
    }
    if (process.platform === 'win32' && /[ .]$/.test(rawPart) && !/^\.\.[ .]*$/.test(rawPart)) {
      fail('invalid-path', '路径段不能以空格或点结尾');
    }
    // Windows 会忽略末尾空格和点，不能让 ".. " 之类变体绕过边界。
    if (rawPart === '..' || (process.platform === 'win32' && /^\.\.[ .]+$/.test(rawPart))) {
      if (segments.length === 0) fail('invalid-path', '路径不能逃逸项目根目录');
      segments.pop();
      continue;
    }
    // 拒绝 Windows 盘符、ADS 冒号及设备路径变体；普通相对路径不需要冒号。
    if (rawPart.includes(':')) fail('invalid-path', '路径包含非法字符');
    segments.push(rawPart);
  }
  return segments;
}

function preserveEol(text, original) {
  const value = String(text == null ? '' : text);
  if (!original || !original.includes('\r\n')) return value;
  return value.replace(/\r\n|\n|\r/g, '\r\n');
}

function normalizeRelativePath(rel) {
  if (rel == null || rel === '') return '';
  if (typeof rel !== 'string') fail('invalid-path', '路径必须是字符串');
  if (rel.includes('\0')) fail('invalid-path', '路径包含非法字符');

  const decoded = decodeRepeatedly(rel);
  if (decoded !== rel) {
    if (decoded.includes('\0') || isAbsoluteOrWindowsPath(decoded)) {
      fail('invalid-path', '编码后的路径越界或无效');
    }
    normalizeSegments(decoded);
  }
  return normalizeSegments(rel).join('/');
}

function baseName(rel) {
  const normalized = String(rel == null ? '' : rel).replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
}

function isSensitiveBasename(name) {
  const base = name.toLowerCase();
  if (base === '.git') return true;
  if (base === '.env') return true;
  if (/^\.env\./.test(base)) {
    return !['.env.example', '.env.template', '.env.sample'].includes(base);
  }
  if (['id_rsa', 'id_ed25519', 'id_dsa', 'id_ecdsa'].includes(base)) return true;
  if (/\.(?:pem|key|p12|pfx|jks|keystore)$/.test(base)) return true;
  if (['credentials.json', 'google-services.json', 'keystore.properties',
    '.npmrc', '.pypirc', '.netrc', '_netrc', '.htpasswd', 'auth.json',
    'serviceaccountkey.json', 'service-account-key.json', 'service_account.json',
    'token.json', 'oauth-token.json', 'oauth_credentials.json', 'gh-token',
    'github_token', 'gitlab_token'].includes(base)) {
    return true;
  }
  if (/^(?:service-account|serviceaccount|client-secret|google-credentials|.*-credentials|.*-token)\.json$/.test(base)) {
    return true;
  }
  return false;
}

function isSensitiveRelativePath(rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) return true;
  try {
    const decoded = decodeRepeatedly(rel);
    if (decoded.includes('\0')) return true;
    const normalized = decoded.replace(/\\/g, '/').toLowerCase();
    return normalized.split('/').filter(Boolean).some(isSensitiveBasename);
  } catch {
    return true;
  }
}

function isIgnoredDirName(name) {
  if (typeof name !== 'string' || !name) return false;
  const base = baseName(name);
  return IGNORED_DIR_NAMES.has(base) || base.endsWith('.egg-info');
}

function isTextRelativePath(rel) {
  const base = baseName(rel);
  if (!base) return false;
  if (['.env.example', '.env.template', '.env.sample'].includes(base)) return true;
  const bareBase = base.startsWith('.') ? base.slice(1) : base;
  if (TEXT_BASENAMES.has(base) || TEXT_BASENAMES.has(bareBase)) return true;
  const ext = path.posix.extname(base);
  return TEXT_EXTENSIONS.has(ext);
}

function languageForPath(rel) {
  const base = baseName(rel);
  const ext = path.posix.extname(base);
  if (ext && LANGUAGE_BY_EXTENSION[ext]) return LANGUAGE_BY_EXTENSION[ext];
  if (['dockerfile', 'containerfile'].includes(base)) return 'dockerfile';
  if (['makefile', 'gnumakefile'].includes(base)) return 'makefile';
  if (['license', 'licence', 'copying', 'changelog', 'authors', 'contributors',
    'readme', 'todo', 'notes', 'notice'].includes(base)) return 'text';
  return ext ? ext.slice(1) : 'text';
}

function containsCredentialMaterial(content) {
  const text = String(content || '');
  if (/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/.test(text)) return true;
  // 只拦截具有实际长度的常见凭据字段，避免误伤测试、文档中的占位示例。
  const patterns = [
    /"(?:private_key|refresh_token|access_token|client_secret)"\s*:\s*"([^"\\\r\n]{16,})"/gi,
    /\b(?:refresh_token|access_token|client_secret)\s*[:=]\s*['"]?([A-Za-z0-9._~+/\-]{24,})/gi,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(text))) {
      const value = match[1] || '';
      if (!/^(?:x+|example|placeholder|your[_-]|test[_-]|dummy|fake|redacted|<|\$\{)/i.test(value)) return true;
    }
  }
  return false;
}

function looksLikeText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return true;
  const sample = buffer.subarray(0, 8000);
  if (sample.includes(0)) return false;
  try {
    UTF8_DECODER.decode(sample);
    return true;
  } catch {
    return false;
  }
}

function makeManifestIdSafe(value) {
  return typeof value === 'string' && /^batch_[a-zA-Z0-9_-]+$/.test(value);
}

function commandSegments(command) {
  return String(command).toLowerCase().split(/&&|\|\||[;\n\r|]+/).map(s => s.trim()).filter(Boolean);
}

function isBlockedCodeCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const lower = command.toLowerCase();

  // 这些模式只匹配可执行命令位置，避免误伤 npm run format、git format-patch 等。
  if (/(^|[;&|()\n]\s*)(?:[a-z]:[\\/][^\s;&|]*?[\\/])?format(?:\.exe|\.com)?(?:\s|$)/m.test(lower)) return true;
  if (/\bformat(?:\.exe|\.com)?\s+(?:(?:\/[a-z0-9_:-]+\s+)+)?[a-z]:/.test(lower)) return true;
  if (/\bformat-volume\b|\bclear-disk\b|\bremove-partition\b/.test(lower)) return true;
  if (/\bdiskpart(?:\.exe)?\b/.test(lower)) return true;
  if (/\bcipher(?:\.exe)?\s+[^\r\n;&|]*\/w(?:\b|:)/.test(lower)) return true;
  if (/\bvssadmin(?:\.exe)?\s+delete\b/.test(lower)) return true;
  if (/\bwbadmin(?:\.exe)?\s+delete\b/.test(lower)) return true;
  if (/\bbcdedit(?:\.exe)?\b/.test(lower)) return true;
  if (/\breg(?:\.exe)?\s+delete\s+["']?(?:hklm|hkey_local_machine)\b/.test(lower)) return true;

  for (const segment of commandSegments(command)) {
    const rm = segment.match(/(?:^|\s)(?:sudo\s+)?(?:\/(?:bin|usr\/bin)\/)?rm\s+([^]*)$/);
    if (rm) {
      const args = rm[1].trim().split(/\s+/).filter(Boolean);
      const flags = args.filter(a => a.startsWith('-')).join(' ');
      const recursive = /(?:^|\s)(?:-[a-z]*r[a-z]*|--recursive)/.test(flags);
      const force = /(?:^|\s)(?:-[a-z]*f[a-z]*|--force)/.test(flags);
      const targets = args.filter(a => !a.startsWith('-'));
      const rootTarget = targets.some(a => /^(?:\/+|\/\*+|[a-z]:[\\/]?)$/i.test(a));
      if (recursive && force && rootTarget) return true;
    }

    if (/\bremove-item\b/.test(segment) && /(?:^|\s)(?:-recurse|-r)(?:\s|$)/.test(segment) &&
        /(?:^|\s)(?:-force|-f)(?:\s|$)/.test(segment)) {
      if (/(?:^|\s)(?:\/+|[a-z]:[\\/]?)(?:\s|$)/.test(segment)) return true;
    }
    if (/(?:^|\s)(?:rd|rmdir)\s+[^]*\/s\b/i.test(segment) &&
        /(?:^|\s)[a-z]:[\\/]?(?=\s|$)/i.test(segment)) return true;
  }

  return false;
}

class CodeProjectStore {
  constructor(options = {}) {
    options = options && typeof options === 'object' ? options : {};
    this.configFile = path.resolve(options.configFile || path.join(process.cwd(), 'code-projects.json'));
    this.backupRoot = path.resolve(options.backupRoot || path.join(path.dirname(this.configFile), 'code-backups'));
    this.projects = new Map();
    this.activeId = null;
    this.proposals = new Map();
    this.batches = new Map();
    this._loadProjects();
  }

  _loadProjects() {
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
    } catch {
      parsed = null;
    }
    if (!parsed || !Array.isArray(parsed.projects)) {
      this.projects.clear();
      this.activeId = null;
      return;
    }

    for (const item of parsed.projects) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.id !== 'string' || !item.id || typeof item.path !== 'string' || !item.path ||
          !path.isAbsolute(item.path)) continue;
      if (this.projects.has(item.id)) continue;
      const project = {
        id: item.id,
        name: typeof item.name === 'string' && item.name ? item.name : path.basename(item.path),
        path: item.path,
        addedAt: Number(item.addedAt) || Date.now(),
      };
      this.projects.set(project.id, project);
    }

    if (typeof parsed.activeId === 'string' && this.projects.has(parsed.activeId)) {
      this.activeId = parsed.activeId;
    } else {
      this.activeId = this.projects.size ? this.projects.keys().next().value : null;
    }
  }

  _persistProjects() {
    const data = {
      activeId: this.activeId,
      projects: Array.from(this.projects.values()).map(p => ({ ...p })),
    };
    try {
      fs.mkdirSync(path.dirname(this.configFile), { recursive: true });
      this._atomicWriteBuffer(this.configFile, Buffer.from(JSON.stringify(data, null, 2), 'utf8'));
    } catch (err) {
      fail('config-write-failed', '项目配置保存失败', { causeCode: err && err.code });
    }
  }

  _publicProject(project) {
    return { id: project.id, name: project.name, path: project.path, addedAt: project.addedAt };
  }

  _state() {
    return { activeId: this.activeId, projects: this.listProjects().projects };
  }

  listProjects() {
    return {
      activeId: this.activeId,
      projects: Array.from(this.projects.values()).map(p => this._publicProject(p)),
    };
  }

  addProject(absPath) {
    if (typeof absPath !== 'string' || !absPath || absPath.includes('\0')) {
      fail('invalid-path', '项目目录路径无效');
    }
    if (!isAbsoluteOrWindowsPath(absPath)) {
      fail('invalid-path', '请提供绝对项目目录');
    }

    let realPath;
    let stat;
    try {
      realPath = fs.realpathSync(absPath);
      stat = fs.statSync(realPath);
    } catch (err) {
      fail('project-not-found', '项目目录不存在或无法访问', { causeCode: err && err.code });
    }
    if (!stat.isDirectory()) fail('not-a-directory', '项目路径必须是目录');

    let project = Array.from(this.projects.values()).find(item => isSamePath(item.path, realPath));
    const id = project ? project.id : `p_${sha1(realPath).slice(0, 12)}`;
    if (!project) {
      const parsed = path.parse(realPath);
      project = {
        id,
        name: path.basename(realPath) || parsed.base || realPath,
        path: realPath,
        addedAt: Date.now(),
      };
      this.projects.set(id, project);
    }
    this.activeId = id;
    this._persistProjects();
    return this._publicProject(project);
  }

  removeProject(id) {
    const project = this._requireProject(id);
    this.projects.delete(project.id);
    if (this.activeId === project.id) {
      this.activeId = this.projects.size ? this.projects.keys().next().value : null;
    }
    this._persistProjects();
    return this._state();
  }

  setActive(id) {
    const project = this._requireProject(id);
    this.activeId = project.id;
    this._persistProjects();
    return this._state();
  }

  _requireProject(projectId) {
    const id = projectId == null || projectId === '' ? this.activeId : projectId;
    if (typeof id !== 'string' || !id || !this.projects.has(id)) {
      fail('project-not-found', '项目不存在、已移除或尚未选择');
    }
    return this.projects.get(id);
  }

  _projectRoot(project) {
    let rootReal;
    let stat;
    try {
      rootReal = fs.realpathSync(project.path);
      stat = fs.statSync(rootReal);
    } catch (err) {
      fail('project-unavailable', '授权项目目录不存在或无法访问', { causeCode: err && err.code });
    }
    if (!stat.isDirectory()) fail('project-unavailable', '授权项目路径不再是目录');
    if (!isSamePath(rootReal, project.path)) {
      fail('project-changed', '授权项目根目录的真实路径已变化，请重新添加项目');
    }
    return rootReal;
  }

  _inspectPathLinks(rootReal, normalizedRel) {
    if (!normalizedRel) return;
    const segments = normalizedRel.split('/');
    let currentDir = rootReal;
    const sameName = (a, b) => process.platform === 'win32'
      ? a.toLowerCase() === b.toLowerCase()
      : a === b;

    for (let i = 0; i < segments.length; i++) {
      let entries;
      try {
        entries = fs.readdirSync(currentDir, { withFileTypes: true });
      } catch (err) {
        if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return;
        fail('path-unreadable', '无法检查路径中的链接', { causeCode: err && err.code });
      }
      const entry = entries.find(item => sameName(item.name, segments[i]));
      if (!entry) return;
      const candidate = path.join(currentDir, entry.name);

      if (entry.isSymbolicLink()) {
        let realTarget;
        try {
          realTarget = fs.realpathSync(candidate);
        } catch (err) {
          fail('invalid-path', '无法解析路径中的符号链接或目录联接', { causeCode: err && err.code });
        }
        if (!isPathInside(rootReal, realTarget)) {
          fail('invalid-path', '符号链接指向项目根之外，访问已拒绝');
        }
        if (i < segments.length - 1) {
          currentDir = realTarget;
          continue;
        }
        return;
      }

      if (i < segments.length - 1) {
        if (!entry.isDirectory()) return;
        currentDir = candidate;
      }
    }
  }

  _resolvePath(project, rel, options = {}) {
    const normalizedRel = normalizeRelativePath(rel);
    if (isSensitiveRelativePath(normalizedRel)) {
      fail('sensitive-path', '出于安全限制，不能访问该文件或目录');
    }

    const rootReal = this._projectRoot(project);
    this._inspectPathLinks(rootReal, normalizedRel);
    const absPath = path.join(rootReal, ...(normalizedRel ? normalizedRel.split('/') : []));
    let lstat;
    try {
      lstat = fs.lstatSync(absPath);
    } catch (err) {
      if (err && err.code === 'ENOTDIR') fail('invalid-path', '路径中包含不是目录的上级节点');
      if (!err || err.code !== 'ENOENT') {
        fail('path-unreadable', '无法读取目标路径', { causeCode: err && err.code });
      }
      lstat = null;
    }

    if (lstat) {
      let realPath;
      let stat;
      try {
        realPath = fs.realpathSync(absPath);
        stat = fs.statSync(realPath);
      } catch (err) {
        fail('invalid-path', '无法解析目标文件的真实路径', { causeCode: err && err.code });
      }
      if (!isPathInside(rootReal, realPath)) {
        fail('invalid-path', '符号链接指向项目根之外，访问已拒绝');
      }
      const realRel = path.relative(rootReal, realPath).split(path.sep).join('/');
      if (realRel && isSensitiveRelativePath(realRel)) {
        fail('sensitive-path', '出于安全限制，不能访问该文件或目录');
      }
      if (options.mustBeFile && !stat.isFile()) fail('not-a-file', '目标不是普通文件');
      if (options.mustBeDirectory && !stat.isDirectory()) fail('not-a-directory', '目标不是目录');
      return {
        project,
        rel: normalizedRel,
        absPath,
        realPath,
        realRel,
        rootReal,
        existed: true,
        stat,
        mode: stat.mode,
      };
    }

    // 目标不存在时，解析最近的已存在父目录，阻断不存在路径经由符号链接逃逸。
    let parent = path.dirname(absPath);
    for (;;) {
      try {
        const parentStat = fs.statSync(parent);
        if (!parentStat.isDirectory()) fail('invalid-path', '路径的上级节点不是目录');
        const realParent = fs.realpathSync(parent);
        if (!isPathInside(rootReal, realParent)) {
          fail('invalid-path', '路径经由符号链接逃逸到项目根之外');
        }
        const parentRel = path.relative(rootReal, realParent).split(path.sep).join('/');
        if (parentRel && isSensitiveRelativePath(parentRel)) {
          fail('sensitive-path', '出于安全限制，不能访问该目录');
        }
        break;
      } catch (err) {
        if (err instanceof CodeError) throw err;
        if (err && err.code === 'ENOTDIR') fail('invalid-path', '路径中包含不是目录的上级节点');
        if (!err || err.code !== 'ENOENT') {
          fail('path-unreadable', '无法解析目标路径的父目录', { causeCode: err && err.code });
        }
        const next = path.dirname(parent);
        if (next === parent) fail('invalid-path', '无法确认项目内的父目录');
        parent = next;
      }
    }

    if (options.mustExist) fail('file-not-found', '文件或目录不存在');
    return {
      project,
      rel: normalizedRel,
      absPath,
      realPath: absPath,
      realRel: normalizedRel,
      rootReal,
      existed: false,
      stat: null,
      mode: null,
    };
  }

  _assertTextFile(resolved) {
    if (!isTextRelativePath(resolved.rel) ||
        (resolved.realRel && resolved.realRel !== resolved.rel && !isTextRelativePath(resolved.realRel))) {
      fail('unsupported-file', '只允许读取或修改常见文本和源码文件');
    }
  }

  _readSnapshot(project, rel, options = {}) {
    const resolved = this._resolvePath(project, rel, { mustBeFile: true });
    this._assertTextFile(resolved);
    if (!resolved.existed) {
      return {
        ...resolved,
        content: '',
        buffer: Buffer.alloc(0),
        hash: null,
        size: 0,
        mtimeMs: 0,
        mode: null,
      };
    }

    if (resolved.stat.size > MAX_READ_BYTES) {
      fail('file-too-large', '文件超过 1MB，已拒绝读取或修改');
    }
    let buffer;
    try {
      buffer = fs.readFileSync(resolved.realPath);
    } catch (err) {
      fail('file-unreadable', '文件无法读取', { causeCode: err && err.code });
    }
    if (buffer.length > MAX_READ_BYTES) fail('file-too-large', '文件超过 1MB，已拒绝读取或修改');
    if (!looksLikeText(buffer)) fail('binary-file', '不支持读取二进制或非 UTF-8 文件');

    let content;
    try {
      content = buffer.toString('utf8');
      // 再执行一次完整 UTF-8 校验（采样只检查前 8000 字节）。
      UTF8_DECODER.decode(buffer);
    } catch {
      fail('binary-file', '不支持读取二进制或非 UTF-8 文件');
    }
    if (containsCredentialMaterial(content)) {
      fail('sensitive-content', '文件内容包含私钥或有效形态的访问令牌，已拒绝读取或修改');
    }
    return {
      ...resolved,
      content,
      buffer,
      hash: sha256(buffer),
      size: buffer.length,
      mtimeMs: resolved.stat.mtimeMs,
      mode: resolved.stat.mode,
    };
  }

  listDir(projectId, rel = '') {
    const project = this._requireProject(projectId);
    const resolved = this._resolvePath(project, rel, { mustExist: true, mustBeDirectory: true });
    let dirents;
    try {
      dirents = fs.readdirSync(resolved.realPath, { withFileTypes: true });
    } catch (err) {
      fail('dir-unreadable', '目录无法读取', { causeCode: err && err.code });
    }

    const entries = [];
    for (const dirent of dirents) {
      const name = dirent.name;
      const childRel = resolved.rel ? `${resolved.rel}/${name}` : name;
      if (isSensitiveRelativePath(childRel)) continue;
      // 不跟随目录项中的符号链接；直接访问合法的项目内链接仍由 realpath 校验。
      if (dirent.isSymbolicLink()) continue;
      const isDir = dirent.isDirectory();
      if (isDir && isIgnoredDirName(name)) continue;
      if (!isDir && !dirent.isFile()) continue;

      let size = 0;
      let mtimeMs = 0;
      try {
        const childAbs = path.join(resolved.realPath, name);
        const stat = fs.statSync(childAbs);
        if (!isDir && !stat.isFile()) continue;
        size = isDir ? 0 : stat.size;
        mtimeMs = stat.mtimeMs;
      } catch {
        continue;
      }
      entries.push({ name, rel: childRel, dir: isDir, size });
    }

    entries.sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN', { sensitivity: 'base' });
    });

    return {
      project: this._publicProject(project),
      path: resolved.rel,
      entries: entries.slice(0, MAX_LIST_ENTRIES),
    };
  }

  readFile(projectId, rel) {
    const project = this._requireProject(projectId);
    if (normalizeRelativePath(rel) === '') fail('invalid-path', '文件路径不能为空');
    const snapshot = this._readSnapshot(project, rel);
    if (!snapshot.existed) fail('file-not-found', '文件不存在');
    return {
      project: this._publicProject(project),
      path: snapshot.rel,
      content: snapshot.content,
      hash: snapshot.hash,
      size: snapshot.size,
      mtimeMs: snapshot.mtimeMs,
      language: languageForPath(snapshot.rel),
    };
  }

  _ensureExpectedHash(snapshot, expectedHash) {
    const expected = normalizeHash(expectedHash);
    if (snapshot.existed) {
      if (!expected || expected !== snapshot.hash) {
        fail('conflict', '文件已被外部修改，请重新读取后再保存', {
          currentHash: snapshot.hash,
        });
      }
    } else if (expected) {
      fail('conflict', '目标文件当前不存在，但携带了旧文件哈希');
    }
  }

  _ensureParentDirs(resolved) {
    const parent = path.dirname(resolved.absPath);
    try {
      fs.mkdirSync(parent, { recursive: true });
    } catch (err) {
      fail('write-failed', '无法创建文件父目录', { causeCode: err && err.code });
    }
    // mkdir 后再次确认真实父目录没有借符号链接越界。
    const realParent = fs.realpathSync(parent);
    if (!isPathInside(resolved.rootReal, realParent)) {
      fail('invalid-path', '文件父目录逃逸到项目根之外');
    }
  }

  _atomicWriteBuffer(target, buffer, mode) {
    const dir = path.dirname(target);
    const base = path.basename(target);
    const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`);
    let fd = null;
    try {
      const fileMode = mode == null ? 0o666 : (mode & 0o777);
      fd = fs.openSync(tmp, 'wx', fileMode);
      fs.writeFileSync(fd, buffer);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      if (mode != null) {
        try { fs.chmodSync(tmp, fileMode); } catch { /* Windows 权限模型下可忽略 */ }
      }
      fs.renameSync(tmp, target);
    } catch (err) {
      if (fd != null) {
        try { fs.closeSync(fd); } catch {}
      }
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  _createNewFileNoReplace(target, buffer, mode) {
    const dir = path.dirname(target);
    const base = path.basename(target);
    const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(5).toString('hex')}.tmp`);
    let fd = null;
    try {
      fd = fs.openSync(tmp, 'wx', mode == null ? 0o666 : (mode & 0o777));
      fs.writeFileSync(fd, buffer);
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      // 同目录 hard-link 创建是原子的，并且 target 已存在时以 EEXIST 失败，
      // 因而不会覆盖检查之后竞态出现的新文件。成功后删除临时名字。
      try {
        fs.linkSync(tmp, target);
        try { fs.unlinkSync(tmp); } catch { /* 目标已创建，残留临时名可稍后清理 */ }
        return;
      } catch (err) {
        // 不同 Node/文件系统对“目标已存在”可能返回 EEXIST 或 EISDIR。
        // 只要 target 已存在，就绝不继续 rename 覆盖它。
        try {
          fs.lstatSync(target);
          const race = new Error('target appeared during create');
          race.code = 'EEXIST';
          throw race;
        } catch (checkErr) {
          if (checkErr && checkErr.code === 'EEXIST') throw checkErr;
          if (!checkErr || checkErr.code !== 'ENOENT') throw err;
        }
        if (err && (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'ENOSYS')) {
          // 没有可靠的 no-replace rename 可用时宁可不创建，也不能退化为覆盖。
          fail('create-unsupported', '当前文件系统不支持安全新建，请手动创建文件后再修改');
        }
        throw err;
      }
    } catch (err) {
      if (fd != null) {
        try { fs.closeSync(fd); } catch {}
      }
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
  }

  _commitSnapshot(resolved, buffer, mode, expectedCurrentHash) {
    // 写入前再解析一次，并在提供 expectedCurrentHash 时复查，避免覆盖外部变化。
    const fresh = this._resolvePath(resolved.project, resolved.rel, { mustBeFile: false });
    this._assertTextFile(fresh);
    if (expectedCurrentHash !== undefined) {
      if (fresh.existed) {
        if (fresh.stat.size > MAX_READ_BYTES) {
          fail('conflict', '写入前发现文件已变化，操作已停止');
        }
        const current = fs.readFileSync(fresh.realPath);
        if (current.length > MAX_READ_BYTES || sha256(current) !== expectedCurrentHash) {
          fail('conflict', '写入前发现文件已变化，操作已停止');
        }
      } else if (expectedCurrentHash !== null) {
        fail('conflict', '写入前发现目标文件状态已变化');
      }
    }
    this._ensureParentDirs(fresh);
    if (fresh.existed) {
      this._atomicWriteBuffer(fresh.absPath, buffer, mode == null ? fresh.mode : mode);
    } else {
      this._createNewFileNoReplace(fresh.absPath, buffer, mode);
    }
  }

  writeFile(projectId, rel, content, expectedHash) {
    const project = this._requireProject(projectId);
    if (typeof content !== 'string') fail('bad-request', '文件内容必须是字符串');
    if (Buffer.byteLength(content, 'utf8') > MAX_READ_BYTES) {
      fail('file-too-large', '保存内容超过 1MB');
    }

    if (normalizeRelativePath(rel) === '') fail('invalid-path', '文件路径不能为空');
    const snapshot = this._readSnapshot(project, rel);
    this._ensureExpectedHash(snapshot, expectedHash);
    const normalizedContent = snapshot.existed ? preserveEol(content, snapshot.content) : content;
    const afterBuffer = Buffer.from(normalizedContent, 'utf8');
    try {
      this._commitSnapshot(snapshot, afterBuffer, snapshot.mode, snapshot.hash);
    } catch (err) {
      if (err instanceof CodeError) throw err;
      if (err && err.code === 'EEXIST') {
        fail('conflict', '目标位置出现了新文件，未覆盖其内容');
      }
      fail('write-failed', '文件保存失败', { causeCode: err && err.code });
    }

    let stat;
    try {
      stat = fs.statSync(snapshot.absPath);
    } catch {
      stat = { size: afterBuffer.length, mtimeMs: Date.now() };
    }
    return {
      ok: true,
      project: this._publicProject(project),
      path: snapshot.rel,
      hash: sha256(afterBuffer),
      size: afterBuffer.length,
      mtimeMs: stat.mtimeMs,
    };
  }

  search(projectId, query, options = {}) {
    const project = this._requireProject(projectId);
    const opts = options && typeof options === 'object' ? options : {};
    if (typeof query !== 'string') fail('bad-request', '搜索关键词必须是字符串');
    if (query === '') return { results: [], scannedFiles: 0, truncated: false };

    const requested = Number(opts.maxResults);
    const maxResults = Number.isFinite(requested) && requested > 0
      ? Math.min(MAX_SEARCH_RESULTS, Math.floor(requested))
      : MAX_SEARCH_RESULTS;

    let matcher;
    if (opts.regex instanceof RegExp) {
      matcher = opts.regex;
    } else if (opts.regex) {
      try {
        matcher = new RegExp(query);
      } catch (err) {
        fail('invalid-regex', '正则表达式无效', { reason: err && err.message });
      }
    } else {
      const needle = query.toLowerCase();
      matcher = { test(line) { return line.toLowerCase().includes(needle); } };
    }

    const rootReal = this._projectRoot(project);
    const results = [];
    let scannedFiles = 0;
    let truncated = false;
    let stopped = false;

    const walk = (dirAbs, dirRel) => {
      if (stopped) return;
      let dirents;
      try {
        dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
      } catch {
        return;
      }
      dirents.sort((a, b) => a.name.localeCompare(b.name, 'en'));

      for (const dirent of dirents) {
        if (stopped) return;
        const name = dirent.name;
        const childRel = dirRel ? `${dirRel}/${name}` : name;
        if (dirent.isSymbolicLink()) continue;

        if (dirent.isDirectory()) {
          if (isIgnoredDirName(name) || isSensitiveRelativePath(childRel)) continue;
          const childAbs = path.join(dirAbs, name);
          let realChild;
          try {
            realChild = fs.realpathSync(childAbs);
          } catch {
            continue;
          }
          if (!isPathInside(rootReal, realChild)) continue;
          walk(realChild, childRel);
          continue;
        }

        if (!dirent.isFile()) continue;
        if (isSensitiveRelativePath(childRel) || !isTextRelativePath(childRel)) continue;
        if (scannedFiles >= MAX_SEARCH_FILES) {
          truncated = true;
          stopped = true;
          return;
        }

        const childAbs = path.join(dirAbs, name);
        let stat;
        try {
          stat = fs.statSync(childAbs);
        } catch {
          continue;
        }
        if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) continue;
        scannedFiles += 1;

        let buffer;
        try {
          buffer = fs.readFileSync(childAbs);
        } catch {
          continue;
        }
        if (buffer.length > MAX_SEARCH_FILE_BYTES || !looksLikeText(buffer)) continue;
        let content;
        try {
          content = buffer.toString('utf8');
          UTF8_DECODER.decode(buffer);
        } catch {
          continue;
        }
        if (containsCredentialMaterial(content)) continue;
        const lines = content.split(/\r\n|\n|\r/);
        for (let i = 0; i < lines.length; i++) {
          let matched = false;
          try {
            if (matcher instanceof RegExp) {
              matcher.lastIndex = 0;
              matched = matcher.test(lines[i]);
            } else {
              matched = matcher.test(lines[i]);
            }
          } catch {
            stopped = true;
            truncated = true;
            return;
          }
          if (!matched) continue;

          if (results.length >= maxResults) {
            truncated = true;
            stopped = true;
            return;
          }
          const text = lines[i].length > 1000 ? `${lines[i].slice(0, 1000)}…` : lines[i];
          results.push({ path: childRel, line: i + 1, text });
        }
      }
    };

    walk(rootReal, '');
    return { results, scannedFiles, truncated };
  }

  _validateChanges(project, changes) {
    if (!Array.isArray(changes) || changes.length === 0) {
      fail('bad-request', 'changes 必须是非空数组');
    }

    const seen = new Set();
    const files = [];
    for (let index = 0; index < changes.length; index++) {
      const change = changes[index];
      if (!change || typeof change !== 'object') fail('bad-request', `第 ${index + 1} 项修改格式无效`);
      const rel = normalizeRelativePath(change.path);
      if (!rel) fail('invalid-path', '文件路径不能为空');
      const seenKey = process.platform === 'win32' ? rel.toLowerCase() : rel;
      if (seen.has(seenKey)) fail('duplicate-path', '同一批次中不能重复修改同一个文件');
      seen.add(seenKey);
      if (isSensitiveRelativePath(rel)) fail('sensitive-path', '出于安全限制，不能修改该文件');

      const snapshot = this._readSnapshot(project, rel);
      if (Object.prototype.hasOwnProperty.call(change, 'expectedHash') && change.expectedHash != null) {
        const expected = normalizeHash(change.expectedHash);
        if (snapshot.existed) {
          if (!expected || expected !== snapshot.hash) {
            fail('conflict', `修改提案的原文件哈希不一致：${rel}`, { path: rel });
          }
        } else if (expected) {
          fail('conflict', `目标文件已存在：${rel}`, { path: rel });
        }
      }

      let after;
      if (Object.prototype.hasOwnProperty.call(change, 'oldText')) {
        if (typeof change.oldText !== 'string' || typeof change.newText !== 'string') {
          fail('bad-request', `oldText/newText 必须是字符串：${rel}`, { path: rel });
        }
        if (!snapshot.existed) fail('no-match', `找不到要替换的内容：${rel}`, { path: rel });
        const oldText = change.oldText;
        if (oldText === '') fail('no-match', `空 oldText 无法唯一匹配：${rel}`, { path: rel });

        const countOccurrences = needle => {
          let count = 0;
          let first = -1;
          let cursor = snapshot.content.indexOf(needle);
          while (cursor !== -1) {
            count += 1;
            if (count === 1) first = cursor;
            // 每次前进一个 UTF-16 码元，重叠出现（如 "aa" 在 "aaa" 中）也算多次。
            cursor = snapshot.content.indexOf(needle, cursor + 1);
          }
          return { count, first };
        };
        let matchText = oldText;
        let found = countOccurrences(matchText);
        // 模型从 JSON 或界面复制代码时常把 CRLF 写成 LF；精确匹配失败后按文件主换行符再试。
        if (found.count === 0 && /\r\n|\n|\r/.test(oldText)) {
          const eol = snapshot.content.includes('\r\n') ? '\r\n' : '\n';
          const eolText = oldText.replace(/\r\n|\n|\r/g, eol);
          if (eolText !== oldText) {
            matchText = eolText;
            found = countOccurrences(matchText);
          }
        }
        if (found.count > 1) {
          fail('multiple-matches', `要替换的内容在文件中出现多次：${rel}`, { path: rel, matches: found.count });
        }
        if (found.count === 0) fail('no-match', `找不到要替换的内容：${rel}`, { path: rel });
        const eol = snapshot.content.includes('\r\n') ? '\r\n' : '\n';
        const replacement = change.newText.replace(/\r\n|\n|\r/g, eol);
        after = snapshot.content.slice(0, found.first) + replacement +
          snapshot.content.slice(found.first + matchText.length);
      } else if (Object.prototype.hasOwnProperty.call(change, 'content')) {
        if (typeof change.content !== 'string') {
          fail('bad-request', `整文件 content 必须是字符串：${rel}`, { path: rel });
        }
        after = snapshot.existed ? preserveEol(change.content, snapshot.content) : change.content;
      } else {
        fail('bad-request', `每项修改必须包含 oldText/newText 或 content：${rel}`, { path: rel });
      }

      if (Buffer.byteLength(after, 'utf8') > MAX_READ_BYTES) {
        fail('file-too-large', `修改后的文件超过 1MB：${rel}`, { path: rel });
      }
      const afterBuffer = Buffer.from(after, 'utf8');
      files.push({
        path: rel,
        before: snapshot.content,
        after,
        beforeHash: snapshot.hash,
        afterHash: sha256(afterBuffer),
        existed: snapshot.existed,
        mode: snapshot.mode,
        beforeSize: snapshot.size,
      });
    }
    return files;
  }

  createProposal(projectId, changes, summary = '') {
    const project = this._requireProject(projectId);
    const files = this._validateChanges(project, changes);
    const now = Date.now();
    const batchId = randomId('batch');
    const proposal = {
      id: randomId('proposal'),
      batchId,
      status: 'pending',
      projectId: project.id,
      summary: typeof summary === 'string' ? summary.slice(0, 2000) : '',
      createdAt: now,
      appliedAt: null,
      files,
    };
    this.proposals.set(proposal.id, proposal);
    return this.getProposal(proposal.id);
  }

  _cloneProposal(proposal) {
    return JSON.parse(JSON.stringify(proposal));
  }

  getProposal(id) {
    const proposal = this.proposals.get(id);
    if (!proposal) fail('proposal-not-found', '修改提案不存在');
    return this._cloneProposal(proposal);
  }

  listProposals() {
    return Array.from(this.proposals.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(p => this._cloneProposal(p));
  }

  rejectProposal(id) {
    const proposal = this.proposals.get(id);
    if (!proposal) fail('proposal-not-found', '修改提案不存在');
    if (proposal.status === 'rejected') return this._cloneProposal(proposal);
    if (proposal.status !== 'pending') {
      fail('proposal-state', '只有待确认的提案可以拒绝');
    }
    proposal.status = 'rejected';
    proposal.rejectedAt = Date.now();
    return this._cloneProposal(proposal);
  }

  _currentFileState(project, file) {
    const resolved = this._resolvePath(project, file.path);
    if (!resolved.existed) {
      return { existed: false, hash: null, buffer: null, mode: null };
    }
    // 校验当前状态时不要求仍是文本：外部改成二进制/超大文件同样只是哈希冲突。
    if (!resolved.stat.isFile() || resolved.stat.size > MAX_READ_BYTES) {
      return { existed: true, hash: null, buffer: null, mode: resolved.mode };
    }
    let buffer;
    try {
      buffer = fs.readFileSync(resolved.realPath);
    } catch (err) {
      fail('file-unreadable', '无法校验文件当前内容', { causeCode: err && err.code });
    }
    if (buffer.length > MAX_READ_BYTES) {
      return { existed: true, hash: null, buffer: null, mode: resolved.mode };
    }
    return {
      existed: true,
      hash: sha256(buffer),
      buffer,
      mode: resolved.mode,
    };
  }

  _assertProposalUnchanged(project, files, hashField) {
    for (const file of files) {
      const current = this._currentFileState(project, file);
      const expectedExisted = hashField === 'beforeHash' ? file.existed : true;
      const expectedHash = file[hashField];
      if (current.existed !== expectedExisted || current.hash !== expectedHash) {
        fail('conflict', `文件已被外部修改，操作未写入任何内容：${file.path}`, { path: file.path });
      }
    }
  }

  _writeBatchManifest(batchDir, manifest) {
    fs.mkdirSync(path.join(batchDir, 'files'), { recursive: true });
    this._atomicWriteBuffer(
      path.join(batchDir, 'manifest.json'),
      Buffer.from(JSON.stringify(manifest, null, 2), 'utf8')
    );
  }

  _saveBackup(proposal, batchDir) {
    const manifestFiles = [];
    proposal.files.forEach((file, index) => {
      let backup = null;
      if (file.existed) {
        backup = `files/${String(index).padStart(4, '0')}.before`;
        const backupPath = path.join(batchDir, ...backup.split('/'));
        fs.mkdirSync(path.dirname(backupPath), { recursive: true });
        fs.writeFileSync(backupPath, Buffer.from(file.before, 'utf8'), { mode: file.mode || 0o666 });
      }
      manifestFiles.push({
        path: file.path,
        beforeHash: file.beforeHash,
        afterHash: file.afterHash,
        existed: file.existed,
        mode: file.mode,
        backup,
      });
    });

    const manifest = {
      id: proposal.batchId,
      batchId: proposal.batchId,
      proposalId: proposal.id,
      projectId: proposal.projectId,
      projectPath: proposal.projectPath,
      summary: proposal.summary,
      createdAt: proposal.createdAt,
      appliedAt: proposal.appliedAt,
      status: 'applying',
      files: manifestFiles,
    };
    this._writeBatchManifest(batchDir, manifest);
    return manifest;
  }

  applyProposal(id) {
    const proposal = this.proposals.get(id);
    if (!proposal) fail('proposal-not-found', '修改提案不存在');
    if (proposal.status !== 'pending') fail('proposal-state', '只有待确认的提案可以应用');
    const project = this._requireProject(proposal.projectId);

    // 先对整批文件做乐观锁校验；此处失败不会创建备份或写任何项目文件。
    this._assertProposalUnchanged(project, proposal.files, 'beforeHash');

    const batchDir = path.join(this.backupRoot, proposal.batchId);
    let manifest;
    try {
      proposal.projectPath = project.path;
      proposal.appliedAt = Date.now();
      manifest = this._saveBackup(proposal, batchDir);
    } catch (err) {
      fail('backup-failed', '无法保存修改前备份，提案未应用', { causeCode: err && err.code });
    }

    const written = [];
    try {
      for (const file of proposal.files) {
        const resolved = this._resolvePath(project, file.path);
        const afterBuffer = Buffer.from(file.after, 'utf8');
        this._commitSnapshot(resolved, afterBuffer, file.mode, file.beforeHash);
        written.push(file);
      }
    } catch (err) {
      this._rollbackWritten(project, written);
      proposal.appliedAt = null;
      try {
        manifest.status = 'failed';
        this._writeBatchManifest(batchDir, manifest);
      } catch {}
      if (err instanceof CodeError) throw err;
      fail('apply-failed', '批量写入失败，已尽量恢复已写文件', { causeCode: err && err.code });
    }

    proposal.status = 'applied';
    proposal.appliedAt = Date.now();
    manifest.status = 'applied';
    manifest.appliedAt = proposal.appliedAt;
    try {
      this._writeBatchManifest(batchDir, manifest);
    } catch (err) {
      // 备份原文已经落盘；状态清单更新失败时仍保留内存批次供撤销。
      manifest.manifestWarning = err && err.code;
    }

    const batch = {
      id: proposal.batchId,
      batchId: proposal.batchId,
      proposalId: proposal.id,
      projectId: proposal.projectId,
      summary: proposal.summary,
      status: 'applied',
      createdAt: proposal.createdAt,
      appliedAt: proposal.appliedAt,
      dir: batchDir,
      files: proposal.files.map((f, index) => ({
        ...f,
        backupPath: f.existed
          ? path.join(batchDir, 'files', `${String(index).padStart(4, '0')}.before`)
          : null,
      })),
    };
    this.batches.set(batch.id, batch);

    return {
      ok: true,
      batchId: proposal.batchId,
      files: proposal.files.map(f => ({
        path: f.path,
        existed: f.existed,
        beforeHash: f.beforeHash,
        afterHash: f.afterHash,
      })),
    };
  }

  _rollbackWritten(project, written) {
    for (let i = written.length - 1; i >= 0; i--) {
      const file = written[i];
      try {
        const resolved = this._resolvePath(project, file.path);
        if (!resolved.existed) continue;
        const current = fs.readFileSync(resolved.realPath);
        if (sha256(current) !== file.afterHash) continue;
        if (file.existed) {
          this._atomicWriteBuffer(resolved.absPath, Buffer.from(file.before, 'utf8'), file.mode);
        } else {
          fs.unlinkSync(resolved.absPath);
        }
      } catch {
        // 继续尝试恢复其余文件；调用方会报告这是“尽量回滚”。
      }
    }
  }

  listBatches() {
    const batches = new Map(this.batches);
    try {
      const dirs = fs.readdirSync(this.backupRoot, { withFileTypes: true });
      for (const dirent of dirs) {
        if (!dirent.isDirectory() || !makeManifestIdSafe(dirent.name) || batches.has(dirent.name)) continue;
        try {
          const manifestFile = path.join(this.backupRoot, dirent.name, 'manifest.json');
          const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
          if (!manifest || ![ 'applied', 'undone' ].includes(manifest.status)) continue;
          batches.set(dirent.name, {
            id: dirent.name,
            projectId: manifest.projectId,
            summary: manifest.summary || '',
            status: manifest.status,
            createdAt: Number(manifest.createdAt) || 0,
            appliedAt: Number(manifest.appliedAt) || null,
          });
        } catch {
          // 单个损坏/未完成备份不影响其他批次展示。
        }
      }
    } catch {
      // 备份目录尚未创建时只返回内存批次。
    }

    return Array.from(batches.values())
      .sort((a, b) => (b.appliedAt || b.createdAt) - (a.appliedAt || a.createdAt))
      .slice(0, MAX_BATCHES)
      .map(batch => ({
        id: batch.id,
        projectId: batch.projectId,
        summary: batch.summary,
        status: batch.status,
        createdAt: batch.createdAt,
      }));
  }

  _loadBatch(batchId) {
    if (this.batches.has(batchId)) return this.batches.get(batchId);
    if (!makeManifestIdSafe(batchId)) fail('batch-not-found', '备份批次不存在');
    const batchDir = path.join(this.backupRoot, batchId);
    const manifestFile = path.join(batchDir, 'manifest.json');
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    } catch {
      fail('batch-not-found', '备份批次不存在或清单损坏');
    }
    if (!manifest || !Array.isArray(manifest.files) ||
        (manifest.batchId !== batchId && manifest.id !== batchId)) {
      fail('batch-not-found', '备份批次清单无效');
    }
    if (!['applied', 'undone'].includes(manifest.status)) {
      fail('batch-state', '该批次未处于可撤销状态');
    }

    const files = manifest.files.map(item => {
      if (!item || typeof item.path !== 'string') fail('batch-not-found', '备份批次文件记录无效');
      let backupPath = null;
      if (item.existed) {
        if (typeof item.backup !== 'string' || path.isAbsolute(item.backup)) {
          fail('batch-not-found', '备份文件路径无效');
        }
        backupPath = path.resolve(batchDir, ...item.backup.split('/'));
        if (!isPathInside(batchDir, backupPath)) fail('batch-not-found', '备份路径越界');
      }
      return {
        path: item.path,
        beforeHash: item.beforeHash,
        afterHash: item.afterHash,
        existed: !!item.existed,
        mode: item.mode,
        backupPath,
      };
    });

    const batch = {
      id: batchId,
      batchId,
      proposalId: manifest.proposalId,
      projectId: manifest.projectId,
      summary: manifest.summary || '',
      status: manifest.status,
      createdAt: Number(manifest.createdAt) || Date.now(),
      appliedAt: Number(manifest.appliedAt) || null,
      dir: batchDir,
      files,
      restoredFromDisk: true,
    };
    this.batches.set(batchId, batch);
    return batch;
  }

  undoBatch(batchId) {
    const batch = this._loadBatch(batchId);
    if (batch.status !== 'applied') fail('batch-state', '只有已应用且尚未撤销的批次可以撤销');
    const project = this._requireProject(batch.projectId);

    // 读取并验证所有当前文件及备份；任何外部变化都在写入前报 conflict。
    const preparations = [];
    for (const file of batch.files) {
      const current = this._currentFileState(project, file);
      if (!current.existed || current.hash !== file.afterHash) {
        fail('conflict', `文件在应用后又被外部修改，撤销未写入任何内容：${file.path}`, {
          path: file.path,
        });
      }

      let beforeBuffer = null;
      if (file.existed) {
        let backupPath = file.backupPath;
        if (!backupPath) backupPath = path.join(batch.dir, 'files', 'missing.before');
        try {
          beforeBuffer = fs.readFileSync(backupPath);
        } catch {
          fail('backup-corrupt', `找不到撤销所需的原文件备份：${file.path}`, { path: file.path });
        }
        if (sha256(beforeBuffer) !== file.beforeHash) {
          fail('backup-corrupt', `原文件备份哈希不匹配：${file.path}`, { path: file.path });
        }
      }
      preparations.push({ file, current, beforeBuffer });
    }

    const undone = [];
    try {
      for (const preparation of preparations) {
        const { file, beforeBuffer } = preparation;
        const resolved = this._resolvePath(project, file.path);
        if (file.existed) {
          const current = fs.readFileSync(resolved.realPath);
          if (sha256(current) !== file.afterHash) {
            fail('conflict', `撤销过程中文件发生变化：${file.path}`, { path: file.path });
          }
          this._atomicWriteBuffer(
            resolved.absPath,
            beforeBuffer,
            file.mode == null ? undefined : file.mode
          );
        } else if (resolved.existed) {
          const current = fs.readFileSync(resolved.realPath);
          if (sha256(current) !== file.afterHash) {
            fail('conflict', `撤销过程中文件发生变化：${file.path}`, { path: file.path });
          }
          fs.unlinkSync(resolved.absPath);
        }
        undone.push(preparation);
      }
    } catch (err) {
      this._compensateUndo(project, undone);
      if (err instanceof CodeError) throw err;
      fail('undo-failed', '撤销失败，已尽量恢复撤销前状态', { causeCode: err && err.code });
    }

    batch.status = 'undone';
    const proposal = batch.proposalId && this.proposals.get(batch.proposalId);
    if (proposal) proposal.status = 'undone';
    try {
      const manifestFile = path.join(batch.dir, 'manifest.json');
      const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
      manifest.status = 'undone';
      manifest.undoneAt = Date.now();
      this._writeBatchManifest(batch.dir, manifest);
    } catch {
      // 内存状态仍明确为 undone；清单更新失败不影响已完成的文件恢复。
    }

    return {
      ok: true,
      batchId,
      files: batch.files.map(f => ({ path: f.path, restored: f.existed, deleted: !f.existed })),
    };
  }

  _compensateUndo(project, undone) {
    for (let i = undone.length - 1; i >= 0; i--) {
      const { file, current } = undone[i];
      try {
        const resolved = this._resolvePath(project, file.path);
        if (file.existed) {
          this._atomicWriteBuffer(resolved.absPath, current.buffer, current.mode || file.mode);
        } else if (!resolved.existed) {
          this._createNewFileNoReplace(resolved.absPath, current.buffer, file.mode);
        }
      } catch {
        // best effort
      }
    }
  }
}

module.exports = {
  CodeProjectStore,
  CodeError,
  isSensitiveRelativePath,
  isIgnoredDirName,
  isBlockedCodeCommand,
  isTextRelativePath,
  MAX_READ_BYTES,
  MAX_SEARCH_FILE_BYTES,
  MAX_SEARCH_FILES,
  MAX_SEARCH_RESULTS,
  MAX_LIST_ENTRIES,
};
