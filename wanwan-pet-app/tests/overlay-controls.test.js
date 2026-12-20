'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const css = read('wanwan-pet/styles.css');
const main = read('wanwan-pet/src/main.js');
const linkViewer = read('wanwan-pet/src/link-viewer.js');
const index = read('wanwan-pet/index.html');

// 回归：桌面互联查看器 / 图片预览 / 游戏预览按钮点不动、全屏栏被 Windows 窗口按钮盖住。
// 根因：Electron 的 -webkit-app-region: drag 会吞掉覆盖在其上的顶层浮层点击；
// titleBarOverlay 的原生按钮又永远在网页之上，右上角控件必须用 --ww-caption-right 让出热区。

for (const selector of ['.link-viewer-mask', '.game-preview-mask', '.lightbox', '.msg-menu']) {
  const re = new RegExp(`${selector.replace(/\./g, '\\.')}\\s*\\{[^}]*-webkit-app-region:\\s*no-drag`);
  assert.ok(re.test(css), `${selector} 必须声明 -webkit-app-region: no-drag，否则拖拽区会吞掉点击`);
}

assert.ok(/body\.desktop-app:not\(\.pet-only\)\s+\.link-viewer-bar\s*\{[^}]*--ww-caption-right/.test(css),
  '查看器顶栏右侧按钮应避让 Windows 原生窗口控制按钮');
assert.ok(/body\.desktop-app:not\(\.pet-only\)\s+\.lightbox\s+\.lb-close\s*\{[^}]*--ww-caption-right/.test(css),
  '图片预览关闭按钮应避让 Windows 原生窗口控制按钮');
assert.ok(/\.remote-fullscreen-bar\s*\{[^}]*--ww-caption-right/.test(css),
  '远控全屏比例/退出栏应避让 Windows 原生窗口控制按钮');
assert.ok(/\.remote-fullscreen-bar\s*\{[^}]*var\(--safe-t/.test(css),
  '远控全屏栏顶部应使用带原生状态栏兜底的安全区变量');
assert.ok(/--safe-t:\s*max\(env\(safe-area-inset-top,\s*0px\),\s*var\(--ww-safe-top,\s*0px\)\)/.test(css),
  '--safe-t 应合并原生状态栏高度兜底');
assert.ok(/statusBarHeightDp/.test(main) && /--ww-safe-top/.test(main),
  'boot 应通过 WanwanNative.statusBarHeightDp() 写入 --ww-safe-top');

// 查看器关闭备用路径与清理
assert.ok(/rootKeyHandler\s*=\s*e\s*=>/.test(linkViewer) && /document\.addEventListener\('keydown', rootKeyHandler\)/.test(linkViewer),
  '互联查看器应注册 Esc 关闭兜底');
assert.ok(/if \(e\.target === stage\) closeLinkViewer\(\)/.test(linkViewer),
  '媒体查看器应支持点击舞台空白处关闭');
assert.ok(/cleanup\s*=\s*\(\)\s*=>\s*\{[\s\S]*?stage\.removeEventListener\('click', onStageClick\)/.test(linkViewer),
  '媒体查看器 cleanup 必须无条件清理监听并暂停媒体');
assert.ok(/document\.addEventListener\('keydown', onKey\);/.test(linkViewer.slice(linkViewer.indexOf('export async function openPdfPresentation'))),
  'PDF 演示的键盘监听必须真正注册');
assert.ok(/window\.addEventListener\('ww-link-page', onRemotePage\);/.test(linkViewer),
  'PDF 演示应注册跟随主讲的远端翻页监听');

// 图片预览快速关闭再打开时，旧定时器不能误删新预览
const closeLb = main.slice(main.indexOf('function closeImageLightbox()'), main.indexOf('function renderLightboxImg()'));
assert.ok(/_lb = null;[\s\S]*setTimeout\(\(\) => \{ if \(cur\.el\.parentNode\) cur\.el\.parentNode\.removeChild\(cur\.el\); \}, 240\);/.test(closeLb),
  'closeImageLightbox 应先解绑全局 _lb，再异步移除旧节点');

// 改过前端源码后缓存戳必须同步递增，否则安装包仍旧加载旧 bundle
const petStamp = (index.match(/assets3d\/pet\.js\?v=(\d+)/) || [])[1];
const cssStamp = (index.match(/styles\.css\?v=(\d+)/) || [])[1];
assert.ok(Number(petStamp) >= 130 && petStamp === cssStamp,
  'index.html 的 styles.css 与 pet.js 缓存戳应一致并已递增');

console.log('overlay-controls: 15 assertions passed');
