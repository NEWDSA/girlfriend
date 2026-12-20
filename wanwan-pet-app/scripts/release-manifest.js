'use strict';

// 生成发布产物哈希清单。用法：
//   node scripts/release-manifest.js [APK路径] [EXE路径]
// 不传路径时按 package.json 版本使用根目录中文名安装包。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const workspace = path.dirname(root);
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const prefix = '\u665A\u665A';
const defaults = [
  path.join(workspace, `${prefix}-Android-${version}.apk`),
  path.join(workspace, `${prefix}-Setup-${version}.exe`),
];
const inputs = process.argv.slice(2);
const files = inputs.length ? inputs.map(p => path.resolve(p)) : defaults;

function sha256(file) {
  const hash = crypto.createHash('sha256');
  const stream = fs.createReadStream(file);
  return new Promise((resolve, reject) => {
    stream.on('data', chunk => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function main() {
  const artifacts = [];
  for (const file of files) {
    if (!fs.existsSync(file)) {
      artifacts.push({ path: file, present: false });
      continue;
    }
    const stat = fs.statSync(file);
    artifacts.push({
      path: file,
      present: true,
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      sha256: await sha256(file),
    });
  }
  const manifest = {
    app: pkg.name,
    version,
    generatedAt: new Date().toISOString(),
    artifacts,
  };
  const outDir = path.join(root, 'release');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `manifest-${version}.json`);
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`[release-manifest] ${outFile}`);
  for (const a of artifacts) console.log(`${a.present ? a.sha256 : 'MISSING'}  ${a.path}`);
}

main().catch(err => { console.error(err); process.exit(1); });
