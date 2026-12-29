'use strict';

// 回归：后台运行模式在桌面端（Electron 主进程/托盘/隐藏渲染层）与安卓端（前台服务/隐藏 WebView/开机恢复）
// 必须显式持久化，并能在关闭窗口或划掉任务后继续提醒、主动心跳与后台陪伴。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

const desktopMain = read('desktop/main.js');
const desktopPreload = read('desktop/preload.js');
const platform = read('wanwan-pet/src/platform.js');
const frontMain = read('wanwan-pet/src/main.js');
const index = read('wanwan-pet/index.html');
const service = read('android/app/src/main/java/com/dafeiyu/pet/FloatingPetService.java');
const nativeBridge = read('android/app/src/main/java/com/dafeiyu/pet/WanwanNative.java');
const bootReceiver = read('android/app/src/main/java/com/dafeiyu/pet/BootReceiver.java');
const reminderReceiver = read('android/app/src/main/java/com/dafeiyu/pet/ReminderReceiver.java');
const notifier = read('android/app/src/main/java/com/dafeiyu/pet/Notifier.java');
const overlayPlugin = read('android/app/src/main/java/com/dafeiyu/pet/WanwanOverlayPlugin.java');
const guide = read('wanwan-pet/启动说明.txt');

// ---------- 桌面端 ----------
assert.ok(/let backgroundMode = false;/.test(desktopMain), '桌面主进程应保存 backgroundMode 状态');
assert.ok(/JSON\.stringify\(\{ desktop: desktopMode, background: backgroundMode \}\)/.test(desktopMain),
  'desktop-mode.json 应同时持久化 desktop 与 background，并兼容旧文件');
assert.ok(/function ensureBackgroundRenderer\(\)/.test(desktopMain) &&
  /createMain\(\{ hidden: true \}\)/.test(desktopMain),
  '后台模式应在没有可见渲染层时创建隐藏 mainWin 承载主动引擎');
assert.ok(/show:\s*!hidden/.test(desktopMain) && /backgroundThrottling:\s*false/.test(desktopMain),
  '隐藏主窗口必须保持 backgroundThrottling:false，避免后台定时器被节流');
assert.ok(/function setBackgroundMode\(on\)/.test(desktopMain) &&
  /ipcMain\.handle\('ww-get-background-mode'/.test(desktopMain) &&
  /ipcMain\.handle\('ww-set-background-mode'/.test(desktopMain),
  '桌面主进程应提供后台模式读写 IPC');
assert.ok(/if \(backgroundMode\) return;/.test(desktopMain.slice(desktopMain.indexOf('function wake()'), desktopMain.indexOf('function showReminderNotification'))),
  '后台模式下 wake() 不能弹出窗口抢焦点');
assert.ok(/dispatchReminder/.test(desktopMain) && /function dispatchReminder\(rem, opts = \{\}\)/.test(desktopMain) &&
  /if \(backgroundMode\) \{[\s\S]*?ensureBackgroundRenderer\(\)/.test(desktopMain),
  '调度器在后台模式下应把提醒交给隐藏渲染层而不是唤醒窗口');
assert.ok(/label: '后台运行模式'/.test(desktopMain) && /backgroundMode \? '后台运行模式已开启/.test(desktopMain),
  '托盘菜单应提供后台运行模式复选项及提示');
assert.ok(/else if \(backgroundMode\) ensureBackgroundRenderer\(\)/.test(desktopMain),
  '开机自启时后台模式应创建隐藏渲染层');
assert.ok(/powerSaveBlocker/.test(desktopMain) && /prevent-app-suspension/.test(desktopMain),
  '后台模式应阻止系统挂起渲染层');
assert.ok(/getBackgroundMode:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('ww-get-background-mode'\)/.test(desktopPreload) &&
  /setBackgroundMode:\s*on\s*=>\s*ipcRenderer\.invoke\('ww-set-background-mode'/.test(desktopPreload),
  'preload 应暴露 getBackgroundMode / setBackgroundMode');
assert.ok(/background: backgroundMode/.test(desktopMain),
  'ww-pet-state 状态事件应携带 background 供窗口同步');
assert.ok(/function closePet\(\)/.test(desktopMain) &&
  /ipcMain\.on\('ww-close-pet'/.test(desktopMain) &&
  /closePet: \(\) => ipcRenderer\.send\('ww-close-pet'\)/.test(desktopPreload),
  '关闭悬浮层应走独立 IPC，只收起桌宠不调用 showMain');
const closePetBody = desktopMain.slice(desktopMain.indexOf('function closePet()'), desktopMain.indexOf('function setDesktopMode'));
assert.ok(closePetBody && !/showMain\(/.test(closePetBody) && /ensureBackgroundRenderer\(\)/.test(closePetBody),
  '关闭悬浮层不能打开主窗口，后台模式开启时仍需保留隐藏渲染层');
assert.ok(/closePetWindow/.test(platform) && /closePetWindow\(\)/.test(frontMain.slice(frontMain.indexOf("$('#petCloseBtn')"), frontMain.indexOf("$('#petCloseBtn')") + 700)),
  '桌宠关闭按钮在桌面端应调用 closePetWindow');

// ---------- 安卓端 ----------
assert.ok(/KEY_BACKGROUND_MODE = "bg_mode_on"/.test(service) && /public static boolean backgroundModeEnabled/.test(service),
  '安卓端应在 wwp 中持久化 bg_mode_on');
assert.ok(/public static void setBackgroundMode\(Context ctx, boolean on\)/.test(service) &&
  /startServiceCompat\(app, i\)/.test(service),
  '安卓后台模式开启时应启动前台服务');
assert.ok(/boolean keep = backgroundModeEnabled\(ctx\) \|\| overlayEnabled\(ctx\)/.test(service),
  '关闭悬浮层时若后台模式开启，不能停掉前台服务');
assert.ok(/public void onTaskRemoved\(Intent rootIntent\)/.test(service) &&
  /onTaskRemoved[\s\S]*?backgroundModeEnabled\(this\)\) ensureBackgroundWeb\(\)/.test(service),
  '划掉最近任务后后台模式应保持服务与隐藏渲染层');
assert.ok(/public void ensureBackgroundWeb\(\)/.test(service) &&
  /index\.html\?mode=pet&bg=1/.test(service) &&
  /private volatile WebView bgWeb;/.test(service),
  '安卓后台模式应创建隐藏 WebView 承载主动心跳');
assert.ok(/buildPetWebView/.test(service) && /addJavascriptInterface\(new WanwanNative\(this, this\), "WanwanNative"\)/.test(service),
  '隐藏 WebView 必须注入 WanwanNative 桥');
assert.ok(/WebView target = web != null \? web : bgWeb;/.test(service) &&
  /WebView bg = bgWeb;/.test(service),
  '提醒事件与心跳推送应覆盖隐藏 WebView');
assert.ok(/public boolean getBackgroundMode\(\)/.test(nativeBridge) &&
  /public String setBackgroundMode\(boolean on\)/.test(nativeBridge) &&
  /public String backgroundModeStatus\(\)/.test(nativeBridge) &&
  /public boolean openBatteryOptimizationSettings\(\)/.test(nativeBridge),
  'WanwanNative 应向 JS 暴露后台模式读写、状态与电池优化入口');
assert.ok(/bg_mode_on/.test(bootReceiver) && /else if \(bgMode\)/.test(bootReceiver) &&
  /guard_only/.test(bootReceiver),
  'BootReceiver 在后台模式开启时应恢复前台服务且不误弹悬浮窗');
assert.ok(/backgroundModeEnabled\(ctx\)[\s\S]*?startForegroundService/.test(reminderReceiver) ||
  /backgroundModeEnabled\(ctx\)[\s\S]*?startServiceCompat/.test(reminderReceiver),
  '心跳广播在后台模式下应确保承载服务存活');
assert.ok(/FloatingPetService\.backgroundModeEnabled\(ctx\)/.test(notifier) &&
  /大肥鱼在后台运行/.test(notifier),
  '常驻通知应根据后台模式更新文案');
assert.ok(/o\.put\("background", FloatingPetService\.backgroundModeEnabled/.test(overlayPlugin),
  '悬浮层插件状态应返回后台模式');

// ---------- 前端统一开关与隐藏承载页 ----------
assert.ok(/export function backgroundModeSupported/.test(platform) &&
  /export function getBackgroundMode/.test(platform) &&
  /export function setBackgroundMode/.test(platform) &&
  /export function backgroundModeStatus/.test(platform) &&
  /export function openBatteryOptimizationSettings/.test(platform),
  'platform.js 应提供跨端后台模式 API');
assert.ok(/const BG_WEBVIEW_HOST = PET_ONLY && new URLSearchParams\(location\.search\)\.get\('bg'\) === '1'/.test(frontMain),
  '前端应识别安卓后台隐藏承载页');
assert.ok(/if \(PET_ONLY && !BG_WEBVIEW_HOST\) return;/.test(frontMain),
  '__wanwanTick 只在隐藏后台承载页/主界面执行，普通悬浮窗仍不抢占去重');
assert.ok(/if \(isCapApp \|\| isElectron \|\| isOverlayWeb\) return;/.test(frontMain),
  '悬浮窗/隐藏承载页不能重复执行页面侧的一次性提醒轮询，避免与原生闹钟双发');
assert.ok(/id="backgroundModeSwitch"/.test(frontMain) && /function bindBackgroundModeSettings\(\)/.test(frontMain),
  '设置页应提供统一的后台运行模式开关');
assert.ok(/id="bgBatteryBtn"/.test(frontMain) && /id="bgAutoStartBtn"/.test(frontMain),
  '安卓后台模式设置块应提供电池优化与自启动入口');
assert.ok(/if \(!BG_WEBVIEW_HOST\) \{[\s\S]*?proactiveLoop\(\);/.test(frontMain),
  '隐藏后台承载页不应重复跑 UI 主动闲聊');
assert.ok(/后台运行模式/.test(guide) && /大肥鱼在后台运行/.test(guide),
  '启动说明应补充两端后台运行模式说明');

// 缓存戳必须同步到新 bundle
const petStamp = (index.match(/assets3d\/pet\.js\?v=(\d+)/) || [])[1];
const cssStamp = (index.match(/styles\.css\?v=(\d+)/) || [])[1];
assert.ok(Number(petStamp) >= 130 && petStamp === cssStamp, 'index.html 缓存戳应 >=130 且保持一致');

console.log('background-mode: all assertions passed');
