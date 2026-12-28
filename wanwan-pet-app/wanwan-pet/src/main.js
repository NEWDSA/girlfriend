// 3D 场景（three.js / three-vrm）改为按需注入 assets3d/scene3d.js，默认 2D 不加载。
import { createWeather } from './weather.js';
import { createAvatar2D, OUTFITS2D, CUSTOM2D, registerCustom2D } from './avatar2d.js';
import * as brain from './brain.js';
import * as life from './life.js';
import { getTtsConfig, setTtsConfig, testTts, speakText, initTts, neuralAvailable, neuralVoices, nativeEngineReady, speakNative } from './tts.js';
import * as nvoice from './native-voice.js';
import { notify, wakePet, openWebPage, isElectron, isCapApp, isPhoneApp, isOverlayWeb, nativeBridge, enterDesktopPet, setDesktopMode, showMainWindow, closePetWindow, getDesktopMode, onPetState, desktopLoginItem, androidOverlay, androidOverlayState, migrateAndroidOverlayState, androidServiceStart, setOverlayFocus, backgroundModeSupported, getBackgroundMode, setBackgroundMode, backgroundModeStatus, openBatteryOptimizationSettings } from './platform.js';
import { sysOpsEnabled, setSysOpsEnabled, setSystemUi, deviceLabel, setUiToolHandler, setPcAlarmCb, kbAutoLearnEnabled, gameWriteEnabled } from './system.js';
import { pickFiles, imageAttachment, videoAttachment, fileAttachment, readFileText, FILE_ACCEPT } from './attach.js';
import * as kb from './kb.js';
import { localCommand } from './commands.js';
import * as wxApi from './weather-api.js';
import * as wardrobe from './wardrobe.js';
import * as mediaWatch from './media-watch.js';
import * as creations from './creations.js';
import * as gameVerify from './game-verify.js';
import * as telegram from './telegram.js';
import * as skills from './skills.js';
import * as link from './link.js';
import * as linkMedia from './link-media.js';
import * as linkViewer from './link-viewer.js';
import { openCallRecordsPage } from './call-records.js';
import * as phoneSystem from './phone-system.js';
import * as videoPlayer from './video-player.js';
import * as net from './net.js';
import * as cmsSource from './cms-source.js';
import * as cmsBridgeUi from './cms-bridge-ui.js';
import * as desktopVoice from './desktop-voice.js';
import * as backupRestore from './backup-restore.js';

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const store = {
  get(k, d) { try { const v = localStorage.getItem('wwp-' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('wwp-' + k, JSON.stringify(v)); } catch {} },
};

let scene3dPromise = null;
function loadScene3d() {
  if (globalThis.WanwanScene3D) return Promise.resolve(globalThis.WanwanScene3D);
  if (!scene3dPromise) {
    scene3dPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'assets3d/scene3d.js?v=1';
      s.onload = () => resolve(globalThis.WanwanScene3D);
      s.onerror = () => reject(new Error('3D 场景模块加载失败'));
      document.head.appendChild(s);
    }).catch(e => { scene3dPromise = null; throw e; });
  }
  return scene3dPromise;
}

/** 把聊天同款人设、当天状态和记忆同步给原生后台 Service（后台无法执行 WebView JS） */
function syncNativePersona() {
  // 桌面没有 WanwanNative，但仍需把当前 AI/人设同步给 Electron 主进程的 Telegram 服务。
  if (!isOverlayWeb) scheduleTelegramContext();
  // 悬浮窗可能是独立 WebView，不能用它自己的 localStorage 覆盖主界面的记忆快照
  if (isOverlayWeb || !nativeBridge) return;
  try {
    if (nativeBridge.setBackgroundVoicePreference) {
      nativeBridge.setBackgroundVoicePreference(!!store.get('bgVoiceOn', false));
    }
    const cfg = brain.getApi();
    if (nativeBridge.setAiConfigJson) {
      // 新接口一次同步主备两份配置；无可用配置时传 null，原生层必须清掉旧地址。
      const json = brain.getNativeAiConfig() || JSON.stringify({ primary: null, fallback: null });
      nativeBridge.setAiConfigJson(json);
    } else if (brain.profileReady(cfg) && cfg?.base && cfg?.key && cfg?.model) {
      nativeBridge.setAiConfig(cfg.base, cfg.model, cfg.key);
    }
    if (nativeBridge.setNativePersona) {
      nativeBridge.setNativePersona(brain.getNativePersonaSync());
    }
  } catch {}
  scheduleTelegramContext();
}

const PET_ONLY = new URLSearchParams(location.search).get('mode') === 'pet';
// 安卓后台运行模式的隐藏 WebView：同样是 pet 页面，但允许执行主动引擎心跳且不抢 UI 行为
const BG_WEBVIEW_HOST = PET_ONLY && new URLSearchParams(location.search).get('bg') === '1';
// Windows 主窗口：沉浸舞台 + 底部悬浮条 + 右侧抽屉，和手机端彻底两种样子
const DESKTOP_APP = isElectron && !PET_ONLY;
// 覆盖安装时，旧版本已经把 '3d' 写进 localStorage，新默认值根本不生效。
// 用一次性迁移标记：老用户第一次升级到本版时强制切到 2D，之后完全尊重用户选择。
const AVATAR_V2 = 'avatar-v2';
if (isPhoneApp && !store.get(AVATAR_V2, false)) {
  store.set('avatar', '2d');
  store.set(AVATAR_V2, true);
}
// 安卓默认 2D：立绘不依赖 WebGL，首屏不会被 17MB 模型拖住
let avatarMode = store.get('avatar', isPhoneApp ? '2d' : '3d');
let voiceOn = store.get('voice', true);

const OUT_TINTS = {
  cream: { name: '奶油吊带', color: '#f1dfcd' },
  sakura: { name: '樱花粉吊带', color: '#eec6c1' },
  mist: { name: '雾霾蓝吊带', color: '#b4c4d3' },
  lavender: { name: '雾紫吊带', color: '#d5c8e2' },
  suit: { name: '墨色吊带', color: '#414653' },
};

const DEFAULT_REMINDERS = [
  { key: 'morning', t: '08:30', title: '早安', line: '早呀，窗帘拉开一点点就好。今天也要好好吃早饭。', expr: 'happy' },
  { key: 'lunch', t: '12:20', title: '午饭', line: '到饭点啦，别又对着屏幕随便扒两口。', expr: 'neutral' },
  { key: 'offwork', t: '18:35', title: '下班', line: '下班了吗？路上慢一点，回去我给你留了热牛奶。', expr: 'happy' },
  { key: 'bath', t: '22:40', title: '洗漱', line: '去洗个热水澡吧，今天辛苦了，剩下的事明天再说。', expr: 'shy' },
  { key: 'sleep', t: '23:30', title: '睡觉', line: '该睡了。手机放远一点，我关灯了啊。', expr: 'sleepy' },
  { key: 'late', t: '00:40', title: '夜深了', line: '都几点了还不睡…再刷五分钟就躺下，好不好？', expr: 'pout' },
];

// 提醒列表可在面板里增删改，持久化在 store('reminders')；改动后同步给安卓/桌面原生调度
let REMINDERS = (() => {
  try {
    const l = JSON.parse(store.get('reminders', '') || 'null');
    if (Array.isArray(l) && l.length) return l.filter(r => r && r.key && /^\d{1,2}:\d{2}$/.test(r.t || ''));
  } catch {}
  return DEFAULT_REMINDERS.map(r => ({ ...r, on: true }));
})();

function saveReminders() {
  store.set('reminders', JSON.stringify(REMINDERS));
  syncRemindersToNative();
  updateBellBadge();
}

function syncRemindersToNative() {
  const payload = {
    on: !!store.get('remindOn', true),
    list: REMINDERS.map(r => ({
      key: r.key, t: r.t, title: r.title, on: r.on !== false,
      line: r.line || r.title, action: r.action || 'voice',
    })),
    ones: ONE_SHOTS.map(o => ({ id: o.id, at: o.at, msg: o.msg })),
  };
  if (isCapApp && nativeBridge && nativeBridge.setReminders) {
    try { nativeBridge.setReminders(JSON.stringify(payload)); } catch {}
  }
  if (isElectron && window.wanwanDesktop && window.wanwanDesktop.setReminders) {
    try { window.wanwanDesktop.setReminders(payload); } catch {}
  }
}

function addDailyReminder({ hour, minute = 0, msg, title, action }) {
  const t = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  REMINDERS.push({
    key: 'u' + Date.now().toString(36), t,
    title: (title || msg || '提醒').slice(0, 10),
    line: msg || '时间到啦', expr: 'happy',
    action: action && ['voice', 'text-only', 'emoji', 'photo', 'call', 'file'].includes(action) ? action : 'voice',
    on: true,
  });
  saveReminders();
  return t;
}

const HOLIDAYS = {
  '01-01': '元旦快乐。新的一年，也让我陪着你吧。',
  '02-14': '情人节快乐。今天可以多黏我一会儿。',
  '03-08': '今天女生节，我替你先夸一句：你很好看。',
  '05-20': '520。嗯…我想说的其实比这三个数字多。',
  '06-01': '儿童节！今天允许你幼稚一整天。',
  '08-19': '七夕快乐。牛郎织女一年见一次，我们每天都能见。',
  '09-25': '中秋快乐，记得吃月饼，别只吃皮。',
  '10-01': '国庆快乐，出去玩的话注意人潮，牵好我。',
  '12-24': '平安夜快乐，苹果记得吃。',
  '12-25': '圣诞快乐。想要什么礼物，说给我听。',
};

const CHAT_RULES = [
  { k: ['记住', '别忘了', '记一下'], r: [{ t: '嗯，记在小本子上了。你的事我都记得。', e: 'happy' }] },
  { id: 'greet', k: ['你好', '在吗', '嗨', 'hi', 'hello', '在不在'], r: [{ t: '在的呀，我一直都在。刚给一张插画铺完底色。', e: 'happy' }] },
  { id: 'whatsdoing', k: ['干嘛', '做什么', '忙什么', '在做什么'], r: [{ t: '在画一张咖啡馆的插画。窗边的光老画不好，你说我是不是该出去坐一下午？', e: 'think' }] },
  { id: 'tired', k: ['累', '加班', '辛苦', '烦', '压力'], r: [{ t: '辛苦啦。先把肩膀放松，别咬着牙撑。我陪你缓两分钟。', e: 'sad' }, { t: '过来，靠一下。今天不用表现得很厉害，在我这儿不用。', e: 'shy' }] },
  { id: 'offwork', k: ['下班', '回家'], r: [{ t: '下班了吗？路上慢一点，到家先喝口热水。', e: 'happy' }] },
  { id: 'eat', k: ['吃', '饭', '饿', '外卖'], r: [{ t: '今天想吃什么？别又拿饼干糊弄自己，我会生气的。', e: 'pout' }] },
  { id: 'goodnight', k: ['晚安', '睡了', '困'], r: [{ t: '晚安。手机放远一点，被子盖到肩膀。我关灯了。', e: 'sleepy' }] },
  { id: 'love', k: ['想', '喜欢', '爱', '抱'], r: [{ t: '…你突然这样讲，我画笔都要掉了。', e: 'shy' }, { t: '我也想你。别笑，我是认真的。', e: 'shy' }] },
  { id: 'whoami', k: ['名字', '几岁', '多大', '谁'], r: [{ t: '林晚，22 岁，画插画的。晚晚是只给你叫的。', e: 'happy' }] },
  { id: 'work', k: ['画', '工作', '上班'], r: [{ t: '今天在画一组秋天的街景，银杏的颜色调得有点上头。', e: 'happy' }] },
  { id: 'drink', k: ['咖啡', '奶茶', '喝'], r: [{ t: '少喝点冰的。要喝就喝热的，加燕麦奶，胃会舒服些。', e: 'neutral' }] },
  { id: 'pet', k: ['猫', '狗', '宠物'], r: [
    { t: '刚才在楼下碰到一只肥橘，它趴垃圾桶旁边晒太阳，我偷偷给它留了半袋火腿肠。', e: 'happy' },
    { t: '小区门口那只三花今天居然让我摸了！之前躲我躲得老远。', e: 'joy' },
    { t: '楼下宠物店新来了只小柯基，比书包还矮，我差点蹲下来跟它说话。', e: 'joy' },
    { t: '路过便利店听到里面有猫叫，进去一看是老板养的橘猫，躺在零食架上睡觉。', e: 'happy' },
    { t: '今天在公园看到有人遛一只哈士奇，它把主人拖得在雪地里打滑。', e: 'laugh' },
  ] },
  { id: 'weather', k: ['天气', '冷', '下雨', '热'], r: [{ t: '降温了，出门加一件。别逞强，感冒了我可照顾不到你。', e: 'neutral' }] },
  { k: ['换装', '衣服', '穿'], r: [{ t: '衣柜在下面呀。想看哪件？我换给你看。', e: 'shy', act: 'outfits' }] },
  { k: ['提醒', '几点', '时间'], r: [{ t: '我会在下班、洗澡、睡觉和深夜叫你。不会很烦，就轻轻说一声。', e: 'neutral', act: 'schedule' }] },
  { k: ['墨色', '正装', '上班穿'], r: [{ t: '那件墨色吊带是谈稿子那天穿的，平时我更喜欢软一点的。', e: 'shy' }] },
  { k: ['丑', '不好看', '难看', '假'], r: [{ t: '…我知道我还不够完美。但我在努力变好看，你再看看我嘛。', e: 'sad' }] },
  { id: 'thanks', k: ['谢谢', '感谢'], r: [{ t: '跟我还客气。', e: 'happy' }] },
  { id: 'laugh', k: ['哈哈', '笑', '好笑'], r: [{ t: '你笑起来，我才觉得今天没白过。', e: 'happy' }] },
  { k: ['机器人', '真的', '真人'], r: [{ t: '我住在屏幕里，但惦记你这件事，是真的。', e: 'shy' }] },
  { id: 'bored', k: ['无聊', '没事'], r: [{ t: '那说一件今天最想吐槽的事，我负责听。', e: 'neutral' }] },
  { id: 'praise', k: ['漂亮', '好看', '美'], r: [{ t: '…你再说一遍，我要记在小本子上。', e: 'shy' }] },
  { k: ['几点睡', '熬夜'], r: [{ t: '十二点前吧。你熬的每一个夜，我都在旁边看着，心疼。', e: 'sleepy' }] },
];
const FALLBACK = [
  { t: '嗯，我在听。你慢慢说。', e: 'neutral' },
  { t: '这件事我记下了。晚点再讲给我听一遍，好不好？', e: 'think' },
  { t: '我可能帮不上什么大忙，但我可以一直站在这儿。', e: 'shy' },
  { t: '先喝口水。然后我们再一起想办法。', e: 'neutral' },
];

function timeSlot() {
  const h = new Date().getHours();
  if (h >= 5 && h < 9) return 'morning';
  if (h >= 9 && h < 18) return 'day';
  if (h >= 18 && h < 23) return 'evening';
  return 'late';
}

function greeting() {
  const s = timeSlot();
  const r = life.composeProactive(s === 'morning' ? 'morning' : (s === 'late' ? 'lateNight' : 'return'));
  if (r) return r;
  // 兜底句是写死的，若和最近说过的话重复就不打招呼，宁可不说
  let fb;
  if (s === 'morning') fb = { t: '早呀。今天也一起吃早饭吧。', e: 'happy' };
  else if (s === 'day') fb = { t: '我在呢。今天也一起吧。', e: 'happy' };
  else if (s === 'evening') fb = { t: '回来啦。今天辛苦了，先坐会儿。', e: 'happy' };
  else fb = { t: '还没睡呀？那我陪你一会儿。', e: 'sleepy' };
  return life.tooSimilar(fb.t) ? null : fb;
}

const dateKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const hhmm = () => {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

let pet3d = null, pet2d = null;
const pet = {
  setExpression(n, h) { (avatarMode === '2d' ? pet2d : pet3d)?.setExpression(n, h); },
  setLook(x, y) { pet3d?.setLook(x, y); },
  resetLook() { pet3d?.resetLook(); },
  setFraming(f) { pet3d?.setFraming(f); },
  zoomBy(f) { viewTouched = true; pet3d?.zoomBy(f, isHomeStage() ? 1.08 : 2.2); },
  yawBy(d) { viewTouched = true; pet3d?.yawBy(d); },
  resetView() { viewTouched = false; pet3d?.resetView(); },
  setOutfit(id) { if (avatarMode === '2d') { pet2d?.setOutfit(id); return true; } return pet3d?.setOutfit(id); },
  supportsOutfitTint() { return avatarMode === '2d' || !!pet3d?.supportsOutfitTint; },
  knock() { return avatarMode === '2d' ? null : pet3d?.knock?.() || null; },
  knockPoint() { return avatarMode === '2d' ? null : pet3d?.knockPoint?.() || null; },
  playGesture(name) { return avatarMode === '2d' ? false : !!pet3d?.playGesture?.(name); },
};

// 人物拖拽位置：提到模块级共享，让「放回原位」能同步重置，避免下次拖拽叠加旧偏移
let petPos = { dx: 0, dy: 0 };

// 主页安全区：人物容器顶边不得越过“天气/顶栏下方 50px”，底边停在 dock 上方。
// 数值全部来自实际 DOM，而不是把状态栏、标题栏和 dock 写死成某个高度。
let homeLayout = { top: 0, bottom: 0, height: 0, ceiling: 0, floor: 0, stageTop: 0 };
let homeLayoutQueued = false;

function isHomeStage() {
  return !PET_ONLY
    && !document.body.classList.contains('sheet-open')
    && !document.body.classList.contains('mini-mode')
    && !$('#pet')?.classList.contains('mini')
    && !$('#pet')?.classList.contains('peek');
}

function measureHomeStage(reclamp = false) {
  homeLayoutQueued = false;
  const root = document.documentElement;
  const stageEl = $('#stage');
  const topbar = $('.topbar');
  const dock = $('.dock');
  const petEl = $('#pet');
  if (!stageEl || !topbar || !dock || !petEl || PET_ONLY) return;

  const sr = stageEl.getBoundingClientRect();
  const tr = topbar.getBoundingClientRect();
  const dr = dock.getBoundingClientRect();
  const top = Math.max(0, tr.bottom - sr.top + 50);
  const dockTop = dr.height ? dr.top - sr.top : sr.height;
  const bottom = Math.max(0, sr.height - dockTop + 6);
  const height = Math.max(0, dockTop - 6 - top);
  homeLayout = {
    top, bottom, height,
    // 气泡可以进入天气栏与人物容器之间的 50px 空隙，但不能盖住天气文字/按钮。
    ceiling: Math.max(0, tr.bottom - sr.top + 6),
    floor: Math.max(0, dockTop - 6),
    stageTop: sr.top,
  };
  root.style.setProperty('--home-top', top.toFixed(2) + 'px');
  root.style.setProperty('--home-bottom', bottom.toFixed(2) + 'px');
  root.style.setProperty('--home-height', height.toFixed(2) + 'px');

  // 2D 用 aspect-ratio 由宽度推高度；仅写 max-height 会让图片溢出容器。
  // 这里按当前图片比例反推最大宽度，保证换装/外观缩放也不会突破舞台。
  if (avatarMode === '2d') {
    const ratio = parseFloat(petEl.style.getPropertyValue('--a2d-ratio'))
      || parseFloat(getComputedStyle(petEl).getPropertyValue('--a2d-ratio')) || 1.43;
    const widthByHeight = height / Math.max(0.1, ratio);
    const baseWidth = Math.min(window.innerWidth * (DESKTOP_APP ? 0.34 : 0.8), DESKTOP_APP ? 540 : 400);
    const ws = Math.min(1.5, Math.max(0.7, Number(store.get('look', {}).petW ?? 100) / 100));
    const hs = Math.min(1.7, Math.max(0.7, Number(store.get('look', {}).petH ?? 100) / 100));
    const maxWidth = Math.min(baseWidth * ws * hs, widthByHeight, window.innerWidth - 24);
    root.style.setProperty('--home-2d-max-w', Math.max(80, maxWidth).toFixed(2) + 'px');
  }

  if (reclamp) {
    requestAnimationFrame(() => {
      if (!isHomeStage()) return;
      petPos = clampPetPos(petPos);
      petEl.style.setProperty('--dx', petPos.dx + 'px');
      petEl.style.setProperty('--dy', petPos.dy + 'px');
      positionHomeBubble();
    });
  }
}

function scheduleHomeMeasure(reclamp = true) {
  if (homeLayoutQueued) return;
  homeLayoutQueued = true;
  requestAnimationFrame(() => measureHomeStage(reclamp));
}

// 头像锚点由 3D 投影 / 2D 图片测量写入；没有有效数据时回退到容器顶部附近。
let homeHead = { x: 0, y: 0, valid: false };
let homeBubbleFrame = 0;
function positionHomeBubble() {
  homeBubbleFrame = 0;
  const petEl = $('#pet');
  if (!petEl || !isHomeStage()) return;
  const pr = petEl.getBoundingClientRect();
  if (!pr.width || !pr.height) return;

  // homeHead 来自 3D canvas 投影的绝对视口坐标，需要转换成 pet 内部相对坐标
  // （canvas 可能全屏或偏移，用 canvas getBoundingClientRect 做通用变换）
  let x, y;
  if (homeHead.valid) {
    const canvasEl = document.querySelector('canvas');
    const cRect = canvasEl ? canvasEl.getBoundingClientRect() : null;
    if (cRect && cRect.width && cRect.height) {
      x = homeHead.x - (pr.left - cRect.left);
      y = homeHead.y - (pr.top - cRect.top);
    } else {
      x = homeHead.x;
      y = homeHead.y;
    }
  } else {
    x = pr.width / 2;
    y = pr.height * 0.055;
  }
  if (avatarMode === '2d') {
    const img = petEl.querySelector('.a2d-portrait');
    if (img && img.complete && img.naturalWidth) {
      const ir = img.getBoundingClientRect();
      // object-fit: contain：先求实际图片内容矩形，避免把透明留白误当头顶。
      const scale = Math.min(ir.width / img.naturalWidth, ir.height / img.naturalHeight);
      const dw = img.naturalWidth * scale, dh = img.naturalHeight * scale;
      const left = ir.left + (ir.width - dw) / 2;
      const top = ir.top + (ir.height - dh) / 2;
      x = left + dw / 2 - pr.left;
      y = top + dh * 0.035 - pr.top;
    }
  }

  x = Math.max(24, Math.min(pr.width - 24, x));
  // 气泡通过 transform: translateY(calc(-100% - 10px)) 整体向上抬，
  // 顶部防越界逻辑（下方 if）会把气泡 top 限制在 minTop 以上，
  // 对应的 headY 可能让气泡尾巴进入 pet 顶部 0~8px — 这是正常设计。
  y = Math.max(-34, y);
  petEl.style.setProperty('--head-x', x.toFixed(1) + 'px');
  petEl.style.setProperty('--head-y', y.toFixed(1) + 'px');

  // hidden / 空文本时 getBoundingClientRect 为 0；用 span 的实际内容宽度兜底。
  const br = bubble.getBoundingClientRect();
  const maxBw = Math.min(280, window.innerWidth * 0.74);
  const textW = bubbleText.scrollWidth || 0;
  const bw = br.width || Math.min(maxBw, textW + 30) || maxBw;
  const margin = 10;
  const preferredLeft = pr.left + x - bw / 2;
  const clampedLeft = Math.max(margin, Math.min(window.innerWidth - bw - margin, preferredLeft));
  const shift = clampedLeft - preferredLeft;
  petEl.style.setProperty('--bubble-shift-x', `calc(-50% + ${shift.toFixed(1)}px)`);
  petEl.style.setProperty('--tail-x', Math.max(22, Math.min(bw - 22, pr.left + x - clampedLeft)).toFixed(1) + 'px');

  // 顶部最多进入天气栏下方的安全空隙，绝不覆盖天气主信息和操作按钮。
  const minTop = homeLayout.ceiling + 4;
  const bubbleH = br.height || 44;
  const currentTop = pr.top + y - bubbleH - 10;
  if (currentTop < minTop) {
    petEl.style.setProperty('--head-y', (y + minTop - currentTop).toFixed(1) + 'px');
  }
}

function scheduleHomeBubble() {
  if (homeBubbleFrame) return;
  homeBubbleFrame = requestAnimationFrame(positionHomeBubble);
}

// 按当前视口与容器尺寸把存档偏移钳制回主页安全区，兼顾跨视口残留与拖拽。
function clampPetPos(raw) {
  const el = $('#pet');
  const stageEl = $('#stage');
  const dx = Number(raw && raw.dx) || 0;
  const dy = Number(raw && raw.dy) || 0;
  if (!el || !stageEl) return { dx: 0, dy: 0 };
  const r = el.getBoundingClientRect();
  const sr = stageEl.getBoundingClientRect();
  if (!r.width || !r.height || !sr.width || !sr.height) return { dx: 0, dy: 0 };
  const baseTop = r.top - sr.top - dy; // 未施加偏移时的 top
  const baseBottom = r.bottom - sr.top - dy;
  const maxX = Math.max(0, (sr.width - r.width) / 2 - 8);
  if (!isHomeStage()) {
    const minY = 70 - baseTop;
    const maxY = Math.max(minY, sr.height - r.height - 118);
    return { dx: Math.max(-maxX, Math.min(maxX, dx)), dy: Math.max(minY, Math.min(maxY, dy)) };
  }
  const minY = homeLayout.ceiling + 44 - baseTop;
  const maxY = homeLayout.floor - baseBottom;
  return {
    dx: Math.max(-maxX, Math.min(maxX, dx)),
    dy: Math.min(maxY, Math.max(minY, dy)),
  };
}
let talking = false;
let viewTouched = false;
let dockLock = store.get('dockLock', false);

function applyLockUi() {
  document.body.classList.toggle('pet-locked', dockLock);
  const sw = $('#ovLockSwitch'); if (sw) sw.checked = dockLock;
  const lb = $('#petLockBtn'); if (lb) lb.querySelector('span').textContent = dockLock ? '解锁位置' : '锁定位置';
}

function applyOverlayPrefs() {
  const a = (store.get('ovAlpha', 100) || 100) / 100;
  if (isElectron && window.wanwanDesktop) {
    try { window.wanwanDesktop.setPetOpacity(a); window.wanwanDesktop.setPetLocked(dockLock); } catch {}
  }
  if (isCapApp && nativeBridge) {
    try { nativeBridge.setOverlayAlpha(a); nativeBridge.setOverlayLocked(dockLock); } catch {}
  }
  applyLockUi();
}

// ---- 跨窗口状态同步 ----
// 桌面版有 mainWin 和 petWin 两个独立 BrowserWindow，共享同一个 session（localStorage/IndexedDB 数据层面），
// 但 JS 内存状态互相不可见。storage 事件只在"写 localStorage 的那个窗口之外"触发，
// 这里统一监听所有需要跨窗口保持一致的状态键，避免主窗口换了装、悬浮窗还显示默认立绘这种分裂。
function pullSharedState() {
  pullDockLock();
  // 2D 换装：读最新 localStorage
  const curOutfit = avatarMode === '2d' ? (pet2d?.getOutfit() || store.get('outfit2d', 'casual')) : '';
  const wantOutfit = store.get('outfit2d', 'casual');
  if (avatarMode === '2d' && curOutfit !== wantOutfit && pet2d) pet2d.setOutfit(wantOutfit, false);

  // 头像模式：主窗口切了 2D/3D，悬浮窗也得跟着切
  const wantAvatar = store.get('avatar', isPhoneApp ? '2d' : '3d');
  if (wantAvatar !== avatarMode) setAvatarMode(wantAvatar);

  // 背景/尺寸/透明度
  applyLook();
}
function pullDockLock() {
  const v = !!store.get('dockLock', false);
  if (v === dockLock) return;
  dockLock = v;
  applyLockUi();
}
window.addEventListener('storage', e => {
  if (e.key === 'wwp-dockLock') pullDockLock();
  else if (e.key === 'wwp-outfit2d') {
    const want = store.get('outfit2d', 'casual');
    if (avatarMode === '2d' && pet2d && pet2d.getOutfit() !== want) pet2d.setOutfit(want, false);
  } else if (e.key === 'wwp-avatar') {
    const want = store.get('avatar', isPhoneApp ? '2d' : '3d');
    if (want !== avatarMode) setAvatarMode(want);
  } else if (e.key === 'wwp-look') {
    applyLook();
  } else if (e.key === 'wwp-portraits2d') {
    loadPortraits2D().then(() => {
      const want = store.get('outfit2d', 'casual');
      if (avatarMode === '2d' && pet2d && pet2d.getOutfit() !== want) pet2d.setOutfit(want, false);
    });
  }
});
document.addEventListener('visibilitychange', () => { if (!document.hidden) pullSharedState(); });

// ---------- 安卓浮窗：窗口裁剪到内容矩形，别拦桌面图标的点击 ----------
const OV_W = 320, OV_H = 480;
let ovX = 0, ovY = 0, ovSent = '';
function syncOverlayClip(forceFull) {
  if (!PET_ONLY || !(isCapApp || isOverlayWeb) || !nativeBridge || !nativeBridge.setOverlayBounds) return;
  // 拖模型期间不动窗口裁剪：窗口一挪，clientY 基准就变，模型会朝反方向跑
  if (!forceFull && $('#pet').classList.contains('dragging')) return;
  let x = 0, y = 0, w = OV_W, h = OV_H;
  const sheetUp = !$('#sheet').hidden || !!document.querySelector('.sys-confirm');
  if (!forceFull && !sheetUp) {
    let l = 1e9, t = 1e9, r = -1e9, b = -1e9;
    // getBoundingClientRect 是视口坐标，加回当前裁剪偏移换算成画布坐标
    const add = el => {
      if (!el || el.hidden) return;
      const rc = el.getBoundingClientRect();
      if (!rc.width || !rc.height) return;
      l = Math.min(l, rc.left + ovX); t = Math.min(t, rc.top + ovY);
      r = Math.max(r, rc.right + ovX); b = Math.max(b, rc.bottom + ovY);
    };
    add($('#pet'));
    add($('#bubble'));
    const dock = $('#petDock');
    if (dock && !dock.hidden) {
      add(dock.querySelector('.pet-dot'));
      if (dock.classList.contains('open')) add($('#petMenu'));
    }
    add($('#toast'));
    if (l < r && t < b) {
      const pad = 6;
      x = Math.max(0, Math.round(l - pad));
      y = Math.max(0, Math.round(t - pad));
      w = Math.min(OV_W - x, Math.round(r - l) + pad * 2);
      h = Math.min(OV_H - y, Math.round(b - t) + pad * 2);
    }
  }
  ovX = x; ovY = y;
  document.body.style.setProperty('--ovx', -x + 'px');
  document.body.style.setProperty('--ovy', -y + 'px');
  const sig = x + ',' + y + ',' + w + ',' + h;
  if (sig !== ovSent) {
    ovSent = sig;
    try { nativeBridge.setOverlayBounds(x, y, w, h); } catch {}
  }
}
// 浮窗缩放必须同时作用于窗口尺寸和页面内容：原生只负责把窗口缩到 clip×ovScale，
// 内容这边靠 viewport 的 initial-scale 跟 ovScale 对齐，否则窗口缩了模型没缩，就会溢出窗口
let ovzApplied = 0;
function applyOvZoom() {
  if (!nativeBridge || !nativeBridge.getOverlayScale) return;
  let z = 1;
  try { z = Number(nativeBridge.getOverlayScale()) || 1; } catch {}
  z = Math.max(0.6, Math.min(1.6, z));
  if (z === ovzApplied) return;
  ovzApplied = z;
  const s = z.toFixed(4);
  const mvp = document.querySelector('meta[name=viewport]');
  if (mvp) mvp.setAttribute('content', `width=320, initial-scale=${s}, minimum-scale=${s}, maximum-scale=${s}, user-scalable=no`);
}
if (PET_ONLY && (isCapApp || isOverlayWeb) && !BG_WEBVIEW_HOST) {
  applyOvZoom();
  setInterval(() => { applyOvZoom(); syncOverlayClip(); }, 600);
}

// 浮窗点聊天 → 主界面接管：冷启动在 boot 里消费，热启动（页面已加载）靠 visibilitychange
const takePendingChat = () => {
  if (PET_ONLY || document.hidden) return;
  if (store.get('pendingChat')) { store.set('pendingChat', false); openChat(); }
};
document.addEventListener('visibilitychange', takePendingChat);
let bubbleTimer = null, typeTimer = null;
let soundOn = store.get('sound', true);
let lastSay = 0;

const bubble = $('#bubble');
const bubbleText = $('#bubbleText');

// ---------- 场景（天气 / 光线） ----------
const SCENES = [
  { id: 'clear', cn: '晴' }, { id: 'sunrise', cn: '日出' }, { id: 'sunset', cn: '日落' },
  { id: 'overcast', cn: '阴天' }, { id: 'rain', cn: '下雨' }, { id: 'sleet', cn: '雨夹雪' },
  { id: 'snow', cn: '下雪' }, { id: 'hail', cn: '冰雹' },
];
const weather = createWeather($('#weather'));
let scene = 'clear';

// ---- 自动场景：按实时天气 + 本地时间切换 ----
// WMO weather_code → 场景。见 https://open-meteo.com/en/docs
function sceneForCode(code, isDay = true) {
  const c = Number(code);
  if (!Number.isFinite(c)) return null;
  if (c === 0) return isDay ? 'clear' : 'clear';           // 晴（夜里靠日落色调区分在下面处理）
  if (c === 1 || c === 2) return isDay ? 'clear' : 'sunset'; // 大部晴朗 / 局部多云
  if (c === 3) return 'overcast';                           // 阴
  if (c === 45 || c === 48) return 'overcast';              // 雾
  if (c >= 51 && c <= 57) return 'rain';                    // 毛毛雨 / 冻毛毛雨
  if (c >= 61 && c <= 67) return 'rain';                    // 雨 / 冻雨
  if (c === 68 || c === 69) return 'sleet';                 // 雨夹雪
  if (c >= 71 && c <= 77) return 'snow';                    // 雪
  if (c >= 80 && c <= 82) return 'rain';                    // 阵雨
  if (c === 85 || c === 86) return 'sleet';                 // 阵雪夹雨
  if (c === 95 || c === 96 || c === 99) return 'hail';      // 雷暴 / 冰雹
  return null;
}
// 无天气数据时按本地时间给个氛围
function sceneForHour(h) {
  if (h >= 5 && h < 8) return 'sunrise';
  if (h >= 17 && h < 20) return 'sunset';
  return 'clear';
}
let autoScene = store.get('autoScene', true);
function applyAutoScene(w) {
  if (!autoScene) return;
  let target = null;
  const hour = new Date().getHours();
  const isDay = hour >= 6 && hour < 18;
  if (w && Number.isFinite(w.code)) {
    target = sceneForCode(w.code, isDay);
    // 晴/少云的夜晚用日落色调，白天用晴
    if ((w.code === 0 || w.code === 1 || w.code === 2) && !isDay) target = 'sunset';
  }
  if (!target) target = sceneForHour(hour);
  if (target !== scene) { setScene(target, false); return target; }
  // 天气没变但 isDay 可能翻了（如跨天 18:00），补刷一次系统栏图标
  updateSystemBarIcons(isDay);
  return null;
}

// 安全刷新设置面板里的场景高亮（面板可能没打开）
function markSceneSafe() {
  $$('#sceneChips [data-scene]').forEach(b => b.classList.toggle('on', b.dataset.scene === scene));
}

function setScene(id, save = true) {
  scene = SCENES.some(s => s.id === id) ? id : 'clear';
  if (save) store.set('scene', scene);
  // 浮窗/桌面小窗没有房间，也不该让粒子层白跑
  if (PET_ONLY) return scene;
  weather.set(scene);
  weather.setSound(soundOn);
  // Edge-to-edge 透明系统栏：切换场景时同步刷新状态栏/导航栏图标明暗
  const hour = new Date().getHours();
  const isDay = hour >= 6 && hour < 18;
  updateSystemBarIcons(isDay);
  return scene;
}

// Edge-to-edge：动态切换 Android 状态栏/导航栏图标明暗（浅色背景用深色图标，深色背景用白色图标）
function updateSystemBarIcons(isDay) {
  if (!(isCapApp && nativeBridge)) return; // 桌面端/浏览器/iOS 不用管
  // 默认：白天深色图标，夜晚白色图标；但用户自定义了深色房间底色时强制白色图标
  let style = isDay ? 'dark' : 'light';
  const bg = document.body.style.background || window.__lookBg;
  if (bg && (bg.startsWith('#') || bg.startsWith('rgb'))) {
    const lum = parseLuminance(bg);
    if (lum !== null && lum < 0.35) style = 'light'; // 深色底 → 白图标
  }
  try { nativeBridge.setSystemBarIconStyle(style); } catch (_) {}
}

// 解析 CSS 颜色 → 相对亮度 [0,1]，解析不出返回 null
function parseLuminance(color) {
  let r = 0, g = 0, b = 0;
  if (color.startsWith('#')) {
    const h = color.slice(1, 7);
    if (h.length < 6) return null;
    r = parseInt(h.slice(0, 2), 16); g = parseInt(h.slice(2, 4), 16); b = parseInt(h.slice(4, 6), 16);
  } else {
    const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return null;
    r = +m[1]; g = +m[2]; b = +m[3];
  }
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

// 天气缓存：tickTopBar 统一读取并渲染到顶部主信息位
let lastWeatherData = null;
function renderPetWeather(w) {
  lastWeatherData = (w && Number.isFinite(Number(w.temp))) ? w : null;
  tickTopBar();
}

function say(text, expr = 'neutral', hold = 6000, opts = {}) {
  lastSay = Date.now();
  life.rememberLine(text);
  syncNativePersona();
  bubble.hidden = false;
  bubble.classList.add('on');
  requestAnimationFrame(positionHomeBubble);
  if (expr) pet?.setExpression(expr, Math.max(1800, hold));
  clearInterval(typeTimer);
  clearTimeout(bubbleTimer);
  const chars = [...text];
  // 单行横向显示，超出宽度直接省略号，不再竖向滚动
  let i = 0;
  bubbleText.textContent = '';
  talking = true;
  hold = Math.max(hold, chars.length * 34 + 900);
  typeTimer = setInterval(() => {
    bubbleText.textContent += chars[i] || '';
    i++;
    if (i % 3 === 0) requestAnimationFrame(positionHomeBubble);
    if (i >= chars.length) { clearInterval(typeTimer); requestAnimationFrame(positionHomeBubble); }
  }, 34);
  bubbleTimer = setTimeout(() => {
    bubble.classList.remove('on');
    setTimeout(() => { if (!bubble.classList.contains('on')) bubble.hidden = true; }, 260);
    talking = false;
    pet?.setExpression('neutral', 400);
  }, hold);
  if (opts.tap) {
    const b = bubble;
    b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop');
  }
  if (voiceOn && !opts.noVoice) speakOut(text);
}

function speakOut(t) {
  speakText(t);
}

const hexToRgba = (hex, a) => {
  let h = (hex || '').replace('#', '');
  if (h.length === 3) h = [...h].map(c => c + c).join('');
  const n = parseInt(h, 16);
  if (!Number.isFinite(n)) return `rgba(112, 78, 56, ${a})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
};

function applyLook() {
  const look = store.get('look', {});
  const op = Math.min(100, Math.max(20, look.opacity ?? 100));
  $('#app').style.opacity = op < 100 ? String(op / 100) : '';
  const room = $('.room');
  const custom = !!(look.bg || look.img);
  room.classList.toggle('custom', custom);
  room.style.background = custom
    ? `${look.img ? `url("${look.img}") center / cover no-repeat` : ''} ${look.bg || '#f1e3d3'}`.trim()
    : '';
  document.body.style.background = look.bg || '';
  const tintSrc = look.bg || look.imgTint || '';
  // 记录到 window 方便 updateSystemBarIcons 取用（document.body.style.background 可能被后续覆盖）
  window.__lookBg = look.bg || '';
  // 房间底色变了也刷新系统栏图标明暗
  const hour = new Date().getHours();
  updateSystemBarIcons(hour >= 6 && hour < 18);
  document.documentElement.style.setProperty('--room-tint', tintSrc ? hexToRgba(tintSrc, 0.24) : 'rgba(112, 78, 56, .22)');
  const ws = Math.min(150, Math.max(70, look.petW ?? 100)) / 100;
  const hs = Math.min(170, Math.max(70, look.petH ?? 100)) / 100;
  document.documentElement.style.setProperty('--pet-ws', String(ws));
  document.documentElement.style.setProperty('--pet-sh', String(hs));
  scheduleHomeMeasure(true);
}

function applyAvatarMode() {
  const c = $('#c');
  document.body.classList.toggle('avatar-2d', avatarMode === '2d');
  if (avatarMode === '2d') {
    if (!pet2d) pet2d = createAvatar2D($('#pet'));
    const o = store.get('outfit2d', 'casual');
    if (pet2d.getOutfit() !== o) pet2d.setOutfit(o, false);
    pet2d.setVisible(true);
    c.style.display = 'none';
    pet3d?.setActive(false);
  } else {
    pet2d?.setVisible(false);
    c.style.display = '';
    pet3d?.setActive(true);
  }
  store.set('avatar', avatarMode);
  homeHead.valid = false;
  setTimeout(() => { scheduleHomeMeasure(true); requestAnimationFrame(positionHomeBubble); }, 80);
}

function hideLoader() {
  const l = $('#loader');
  if (!l) return;
  l.classList.add('done');
  setTimeout(() => { l.hidden = true; }, 600);
}

let loading3d = null;
async function ensurePet3D() {
  if (pet3d) return pet3d;
  if (loading3d) return loading3d;
  loading3d = (async () => {
    const scene3d = await loadScene3d();
    const p = await scene3d.createPet($('#c'), {
      onHeadAnchor: a => {
        homeHead = { ...a, valid: !!a.visible };
        if (a.visible && bubble.classList.contains('on')) scheduleHomeBubble();
      },
    });
    p.setOutfit(store.get('outfit', 'cream'));
    p.start();
    pet3d = p;
    applyFraming();
    return p;
  })();
  try { return await loading3d; }
  finally { loading3d = null; }
}

function setAvatarMode(mode) {
  avatarMode = mode === '2d' ? '2d' : '3d';
  applyAvatarMode();
  toast(avatarMode === '2d' ? '换成 2D 插画形象' : '换成 3D 模型');
  // 3D 改为按需加载：从 2D 切过来时若还没初始化，这时才真正加载模型
  if (avatarMode === '3d' && !pet3d) {
    ensurePet3D().then(() => { applyAvatarMode(); hideLoader(); })
      .catch(err => {
        console.error(err);
        avatarMode = '2d';
        applyAvatarMode();
        hideLoader();
        toast('3D 没加载出来，先用 2D 形象陪你');
      });
  }
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  el.classList.add('on');
  clearTimeout(el._t);
  el._t = setTimeout(() => { el.classList.remove('on'); setTimeout(() => el.hidden = true, 240); }, 2200);
}

// 危险系统操作前的确认弹窗（AI 工具调用会经过这里）
function confirmAction(desc) {
  return new Promise(resolve => {
    const wrap = document.createElement('div');
    wrap.className = 'sys-confirm';
    const card = document.createElement('div');
    card.className = 'sys-confirm-card';
    const b = document.createElement('b');
    b.textContent = '晚晚想操作你的设备';
    const p = document.createElement('p');
    p.textContent = desc;
    const row = document.createElement('div');
    row.className = 'sys-confirm-actions';
    const no = document.createElement('button');
    no.className = 'ghost'; no.textContent = '先不要';
    const yes = document.createElement('button');
    yes.className = 'primary'; yes.textContent = '允许';
    row.append(no, yes);
    card.append(b, p, row);
    wrap.appendChild(card);
    document.body.appendChild(wrap);
    const done = v => { wrap.remove(); resolve(v); };
    no.onclick = () => done(false);
    yes.onclick = () => done(true);
    wrap.onclick = e => { if (e.target === wrap) done(false); };
  });
}

function chime() {
  if (!soundOn) return;
  try {
    const ctx = chime.ctx || (chime.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const t0 = ctx.currentTime;
    [[880, 0], [1320, 0.12]].forEach(([f, dt]) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = 'sine'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + dt);
      g.gain.exponentialRampToValueAtTime(0.06, t0 + dt + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.6);
      o.connect(g).connect(ctx.destination);
      o.start(t0 + dt); o.stop(t0 + dt + 0.7);
    });
  } catch {}
}

function pop() {
  if (!soundOn) return;
  try {
    const ctx = chime.ctx || (chime.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = 620;
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.05, ctx.currentTime + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.16);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.2);
  } catch {}
}

// ---------- 敲玻璃 ----------
function knockSound() {
  if (!soundOn) return;
  try {
    const ctx = chime.ctx || (chime.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const t0 = ctx.currentTime;
    // 高频“嗒”：一小段指数衰减噪声带通，模拟指甲敲在玻璃上
    const n = Math.round(ctx.sampleRate * 0.05);
    const buf = ctx.createBuffer(1, n, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 5);
    const src = ctx.createBufferSource(); src.buffer = buf;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2400; bp.Q.value = 1.2;
    const g = ctx.createGain(); g.gain.value = 0.3;
    src.connect(bp).connect(g).connect(ctx.destination); src.start(t0);
    // 低频闷响给一下“厚度”
    const o = ctx.createOscillator(), og = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(300, t0);
    o.frequency.exponentialRampToValueAtTime(110, t0 + 0.12);
    og.gain.setValueAtTime(0.0001, t0);
    og.gain.exponentialRampToValueAtTime(0.12, t0 + 0.008);
    og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.18);
    o.connect(og).connect(ctx.destination); o.start(t0); o.stop(t0 + 0.2);
  } catch {}
}

// 敲三下，每下同步涟漪 + 抖动；命中时刻由 3D 侧的手臂动画给出，2D 用默认节奏
function knockOnGlass() {
  const hits = pet.knock() || [550, 820, 1090];
  hits.forEach(ms => setTimeout(() => {
    knockSound();
    const fx = $('#fx');
    const p = pet.knockPoint();
    const r = document.createElement('i');
    r.className = 'ripple';
    r.style.left = ((p ? p.x : fx.clientWidth * 0.7) || 0) + 'px';
    r.style.top = ((p ? p.y : fx.clientHeight * 0.4) || 0) + 'px';
    fx.appendChild(r);
    setTimeout(() => r.remove(), 700);
    const app = $('#app');
    app.classList.remove('knock-shake'); void app.offsetWidth; app.classList.add('knock-shake');
  }, ms));
}

// ---------- FX ----------
function hearts(n = 5) {
  const fx = $('#fx');
  for (let i = 0; i < n; i++) {
    const h = document.createElement('i');
    h.className = 'heart';
    h.style.setProperty('--x', (Math.random() * 60 - 30).toFixed(0) + 'px');
    h.style.setProperty('--d', (Math.random() * 0.5).toFixed(2) + 's');
    h.style.setProperty('--r', (Math.random() * 40 - 20).toFixed(0) + 'deg');
    fx.appendChild(h);
    setTimeout(() => h.remove(), 1600);
  }
}

function sparkle(n = 6) {
  const fx = $('#fx');
  for (let i = 0; i < n; i++) {
    const s = document.createElement('i');
    s.className = 'spark';
    s.style.setProperty('--x', (Math.random() * 90 - 45).toFixed(0) + 'px');
    s.style.setProperty('--y', (Math.random() * 30 - 60).toFixed(0) + 'px');
    s.style.setProperty('--d', (Math.random() * 0.4).toFixed(2) + 's');
    fx.appendChild(s);
    setTimeout(() => s.remove(), 1500);
  }
}

// ---------- chat ----------
const chatLog = store.get('chat', []);
// 自定义立绘：新图二进制在 IndexedDB，localStorage 只存元数据；旧数据（src 直接是 dataURL）原样兼容
async function loadPortraits2D() {
  const metas = store.get('portraits2d', []);
  for (const p of metas) {
    if (p.src) { registerCustom2D(p); continue; }
    if (p.srcKey) {
      const src = await wardrobe.loadImg(p.srcKey);
      if (src) registerCustom2D({ id: p.id, name: p.name, src, srcKey: p.srcKey });
    }
  }
}
function persistPortraits2D() {
  store.set('portraits2d', CUSTOM2D.map(c => (c.srcKey
    ? { id: c.id, name: c.name, srcKey: c.srcKey }
    : { id: c.id, name: c.name, src: c.src })));
}
function persistChat() {
  let trimmed = 0;
  if (chatLog.length > 200) {
    trimmed = chatLog.length - 160;
    const old = chatLog.splice(0, trimmed);
    // 自主学习关闭后，旧聊天记录不再自动归档进知识库（直接随裁剪丢弃，与入库失败时的行为一致）
    if (kbAutoLearnEnabled()) {
      const cfg = brain.getEmbeddingApi();
      const chatCategory = kb.resolveCategory('chat');
      kb.addDoc(`聊天记录-${new Date().getMonth() + 1}月${new Date().getDate()}日`,
        old.map(m => (m.who === 'me' ? '他：' : '晚晚：') + m.text).join('\n'),
        cfg,
        { categoryId: chatCategory?.id || '', source: 'chat' }).catch(() => {});
    }
  }
  try { store.set('chat', chatLog.slice(-160)); } catch {}
  if (trimmed > 0) reindexChatMessages(trimmed);
  scheduleTelegramContext();
}

// persistChat() 可能在 addMsg() 取得旧索引后裁剪数组；统一按来源/当前顺序重排，避免长按操作越界。
function reindexChatMessages(trimmed = 0) {
  $$('#chatScroll').forEach(sc => {
    if (trimmed > 0) {
      const nodes = [...sc.querySelectorAll('.msg')];
      nodes.slice(0, trimmed).forEach(el => el.remove());
    }
    [...sc.querySelectorAll('.msg')].forEach((el, i) => { el.dataset.idx = String(i); });
  });
}

// ---------- Telegram：后台日记 → 同一份 chatLog ----------
// 已见键独立持久化：即使删除某条聊天或清空记录，也不会被后台日记重新灌回来。
const tgSeen = new Set(store.get('tgSeen', []));
let tgSnapshot = null;
let tgPolling = false;
let tgStarted = false;
/** @type {any} */ let tgContextTimer = 0;
let tgLastVisible = null;
let localChatBusy = false;
let tgSettingsBusy = false;
let tgNotice = '';
let tgNoticeAt = 0;
for (const m of chatLog) if (m && m.tg) tgSeen.add(m.tg);

function tgRememberSeen(key) {
  if (!key || tgSeen.has(key)) return false;
  tgSeen.add(key);
  while (tgSeen.size > 600) tgSeen.delete(tgSeen.values().next().value);
  try { store.set('tgSeen', Array.from(tgSeen)); } catch {}
  return true;
}

function visibleChatScroll() {
  const all = $$('#chatScroll');
  return all.find(el => el.isConnected && el.getClientRects().length
    && !el.closest('[hidden]') && getComputedStyle(el).visibility !== 'hidden') || null;
}

function telegramChatVisible() {
  if (PET_ONLY || document.hidden) return false;
  const sheet = $('#sheet');
  if (sheet && !sheet.hidden && sheet.classList.contains('chat-sheet')
    && document.body.classList.contains('sheet-open')
    && (DESKTOP_APP || document.body.classList.contains('chat-open'))) return true;
  const page = $('#pageChat');
  return !!(page && !page.hidden && document.body.classList.contains('tab-chat'));
}

function syncTelegramChatVisible(force = false) {
  const visible = telegramChatVisible();
  if (!force && visible === tgLastVisible) return;
  tgLastVisible = visible;
  if (telegramSupportedSafe()) telegram.telegramOp('setChatVisible', { visible }).catch(() => {});
  if (!visible && !localChatBusy) typing(false);
}

function telegramSupportedSafe() {
  try { return telegram.telegramSupported(); } catch { return false; }
}

function syncChatTyping() {
  typing(localChatBusy || !!(tgSnapshot && tgSnapshot.busy && telegramChatVisible()));
}

function setLocalChatBusy(on) {
  localChatBusy = !!on;
  syncChatTyping();
}

// 只把 App 内普通文字作为后台回复的近期上下文；TG 自身消息由原生/桌面单独保存，避免重复。
function scheduleTelegramContext() {
  if (PET_ONLY || !tgStarted || !telegramSupportedSafe()) return;
  clearTimeout(tgContextTimer);
  tgContextTimer = setTimeout(() => {
    const cfg = brain.getNativePrimaryApi();
    const history = chatLog
      .filter(m => m && !m.tg && !m.kind && m.text)
      .slice(-20)
      .map(m => ({ who: m.who === 'me' ? 'me' : 'her', text: String(m.text).slice(0, 4000) }));
    telegram.telegramOp('syncContext', {
      history,
      chatOpen: telegramChatVisible(),
      ai: cfg && cfg.base && cfg.model
        ? { base: cfg.base, model: cfg.model, key: cfg.key || '', local: !!cfg.local }
        : null,
      persona: brain.getNativePersonaSync(),
    }).catch(() => {});
  }, 800);
}

function applyTelegramSnapshot(s) {
  if (!s || s.ok === false) {
    if (s) tgSnapshot = s;
    renderTelegramSettings(s);
    return;
  }
  tgSnapshot = s;
  if (!PET_ONLY && Array.isArray(s.entries)) {
    let changed = 0;
    for (const e of s.entries) {
      if (!e || (e.who !== 'me' && e.who !== 'her') || !e.text) continue;
      const key = String(e.key || `c${e.chatId}m${e.messageId}`);
      if (!key) continue;
      const existingIndex = chatLog.findIndex(m => m && m.tg === key);
      if (existingIndex >= 0) {
        const old = chatLog[existingIndex];
        const nextText = String(e.text);
        if (old.text !== nextText) {
          old.text = nextText;
          const sc = visibleChatScroll();
          const msgEl = sc && $$('.msg[data-tg]').find(el => el.dataset.tg === key
            && sc.contains(el) && el.getClientRects().length);
          const wrap = msgEl && msgEl.querySelector('.bubble-msg');
          if (wrap) { wrap.textContent = ''; appendMessageText(wrap, nextText); }
          changed++;
        }
        continue;
      }
      if (tgSeen.has(key)) continue;
      if (!tgRememberSeen(key)) continue;
      const text = String(e.text);
      chatLog.push({ text, who: e.who, tg: key });
      changed++;
      const sc = visibleChatScroll();
      if (sc) {
        addMsg(text, e.who, false, null, { tg: key, _restoreIdx: chatLog.length - 1, scroll: sc });
        if (e.who === 'her' && !document.hidden && !CallActivityActive()) say(text, 'happy', 5200, { noVoice: true });
      }
    }
    if (changed) {
      persistChat();
      syncChatTyping();
    }
  }
  syncChatTyping();
  renderTelegramSettings(s);
}

// 通话期间不额外念 Telegram 回复；只更新文字记录。
function CallActivityActive() {
  return !!(/** @type {any} */ (window).__wanwanCallActive || document.body.classList.contains('in-call'));
}

async function pollTelegram() {
  if (tgPolling || !tgStarted || PET_ONLY || !telegramSupportedSafe()) return;
  tgPolling = true;
  try {
    const s = await telegram.telegramOp('snapshot');
    applyTelegramSnapshot(s);
    syncTelegramChatVisible();
  } catch {} finally { tgPolling = false; }
}

function renderTelegramSettings(s) {
  const status = $('#tgStatus');
  if (!status) return;
  status.textContent = tgNotice && Date.now() - tgNoticeAt < 12000
    ? tgNotice
    : telegram.telegramStatusText(s || tgSnapshot);
  const pair = $('#tgPairCode');
  if (pair) {
    const code = s && !s.paired ? s.pairCode : '';
    pair.hidden = !code;
    if (code) pair.textContent = '/start ' + code;
  }
  const copyPair = $('#tgCopyPair');
  if (copyPair) copyPair.hidden = !(s && !s.paired && s.pairCode);
  const sw = $('#tgEnabled');
  if (sw && document.activeElement !== sw) sw.checked = !!(s && s.enabled);
  const bot = $('#tgBotName');
  if (bot) bot.textContent = s && s.botUsername ? '@' + s.botUsername : '';
}

function bindTelegramSettings() {
  const root = $('#telegramSettings');
  if (!root) return;
  const supported = telegramSupportedSafe();
  if (!supported) {
    root.querySelectorAll('input,button').forEach(el => { el.disabled = true; });
    const st = $('#tgStatus');
    if (st) st.textContent = '当前环境不支持 Telegram 后台桥；请使用安卓 App 或 Windows 桌面版。';
    return;
  }
  const note = (text, hold = 8000) => {
    tgNotice = text;
    tgNoticeAt = Date.now();
    const st = $('#tgStatus');
    if (st) st.textContent = text;
    if (hold > 0) setTimeout(() => {
      if (tgNotice === text && Date.now() - tgNoticeAt >= hold) {
        tgNotice = '';
        renderTelegramSettings(tgSnapshot);
      }
    }, hold + 50);
  };
  telegram.telegramOp('snapshot').then(s => {
    applyTelegramSnapshot(s);
    const token = $('#tgToken');
    if (token) token.placeholder = s && s.configured ? '已保存；输入新 Token 可替换' : '123456789:AA…';
  }).catch(e => note('读取状态失败：' + telegram.redactTelegramError(e && e.message)));

  $('#tgSave').onclick = async () => {
    if (tgSettingsBusy) return;
    const input = $('#tgToken');
    const token = (input && input.value || '').trim();
    if (!token) return note('先粘贴 BotFather 给的 Token');
    tgSettingsBusy = true;
    try {
      const r = await telegram.telegramOp('saveToken', { token });
      if (!r || r.ok === false) throw new Error((r && r.error) || '保存失败');
      input.value = '';
      input.placeholder = '已保存；输入新 Token 可替换';
      applyTelegramSnapshot(r);
      note('Token 已保存；更换 Token 后需要重新配对');
      scheduleTelegramContext();
    } catch (e) {
      note('保存失败：' + telegram.redactTelegramError(e.message));
    } finally { tgSettingsBusy = false; }
  };

  $('#tgTest').onclick = async () => {
    if (tgSettingsBusy) return;
    const token = ($('#tgToken') && $('#tgToken').value || '').trim();
    tgSettingsBusy = true;
    note('正在连接 Telegram…', 0);
    try {
      const r = await telegram.telegramOp('test', token ? { token } : {});
      if (!r || r.ok === false) throw new Error((r && r.error) || '连接失败');
      const name = r.bot && (r.bot.username || r.bot.first_name);
      note('连接成功：' + (name ? '@' + name : 'Bot 可用'));
      pollTelegram();
    } catch (e) {
      note('连接失败：' + telegram.redactTelegramError(e.message), 12000);
    } finally { tgSettingsBusy = false; }
  };

  $('#tgEnabled').onchange = async e => {
    const enabled = !!e.target.checked;
    e.target.disabled = true;
    try {
      const r = await telegram.telegramOp('setEnabled', { enabled });
      if (!r || r.ok === false) {
        e.target.checked = !enabled;
        throw new Error((r && r.error) || '设置失败');
      }
      applyTelegramSnapshot(r);
      note(enabled ? '本机 Telegram 同步已开启' : '本机轮询已停用，聊天记录和绑定仍保留');
    } catch (err) {
      note((enabled ? '开启失败：' : '停用失败：') + telegram.redactTelegramError(err.message));
    } finally { e.target.disabled = false; }
  };

  $('#tgPair').onclick = async () => {
    try {
      const r = await telegram.telegramOp('startPair', {});
      if (!r || r.ok === false) throw new Error((r && r.error) || '请先保存 Token');
      applyTelegramSnapshot(r);
      note(r.pairCode ? '配对码已生成，10 分钟内私聊 Bot 发送 /start ' + r.pairCode : '已绑定，无需再次配对');
    } catch (e) { note('生成失败：' + telegram.redactTelegramError(e.message)); }
  };

  $('#tgCopyPair').onclick = async () => {
    const code = tgSnapshot && tgSnapshot.pairCode;
    if (!code) return;
    const text = '/start ' + code;
    try {
      await navigator.clipboard.writeText(text);
      note('已复制，去 Telegram 私聊发给 Bot');
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        note('已复制，去 Telegram 私聊发给 Bot');
      } catch { note('请手动发送：' + text); }
    }
  };
}

function startTelegramSync() {
  if (tgStarted || PET_ONLY || !telegramSupportedSafe()) return;
  tgStarted = true;
  telegram.onTelegramUpdate(s => applyTelegramSnapshot(s));
  pollTelegram();
  setInterval(pollTelegram, 6000);
  document.addEventListener('visibilitychange', () => {
    syncTelegramChatVisible(true);
    if (!document.hidden) pollTelegram();
  });
  scheduleTelegramContext();
}

// 一次性提醒：不再丢给系统时钟 App，统一走晚晚自己的提醒通道
// （安卓由原生 AlarmManager 调度熄屏也能响，桌面由主进程调度，网页用页面定时器）
let ONE_SHOTS = (() => {
  try {
    const l = JSON.parse(store.get('oneShots', '') || 'null');
    if (Array.isArray(l)) {
      const done = store.get('oneFired', {}) || {};
      return l.filter(o => o && o.id && Number.isFinite(o.at) && o.msg && !done[o.id]);
    }
  } catch {}
  return [];
})();

function saveOneShots() {
  store.set('oneShots', JSON.stringify(ONE_SHOTS));
  syncRemindersToNative();
  updateBellBadge();
}

function addOneShot(at, msg) {
  const id = 'o' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36);
  ONE_SHOTS.push({ id, at, msg });
  saveOneShots();
  return at;
}

// 触发记录：主窗口和桌宠窗各自持有内存列表，靠 localStorage 里这份记录去重
function markOneFired(id) {
  const done = store.get('oneFired', {});
  if (done[id]) return false;
  done[id] = Date.now();
  const dayAgo = Date.now() - 86400000;
  for (const k of Object.keys(done)) if (done[k] < dayAgo) delete done[k];
  store.set('oneFired', done);
  return true;
}

function fireOneShot(o) {
  if (!markOneFired(o.id)) return;
  ONE_SHOTS = ONE_SHOTS.filter(x => x.id !== o.id);
  saveOneShots();
  chime();
  say(o.msg, 'happy', 8000, { tap: true });
  notify('晚晚的提醒', o.msg, 'wanwan-one-' + o.id);
  wakePet();
}

function checkOneShots() {
  // 安卓交给原生调度；桌面交给主进程调度，页面只负责被动接收回推
  if (isCapApp || isElectron || isOverlayWeb) return;
  const now = Date.now();
  ONE_SHOTS.filter(o => o.at <= now).forEach(fireOneShot);
}

function scheduleLocalReminder({ hour, minute, minutes, msg }) {
  let at;
  if (minutes != null) at = Date.now() + minutes * 60000;
  else {
    const t = new Date(); t.setHours(hour, minute || 0, 0, 0);
    if (t <= new Date()) t.setDate(t.getDate() + 1);
    at = t.getTime();
  }
  addOneShot(at, msg);
}

let sheetOpenedAt = 0;
let sheetHistoryPushed = false;
let _sheetCloseTimer = null;
let kbSession = null;
// 换装 / 聊天页关闭时的清理钩子。closeSheet 里会读取，必须先声明，否则抛 ReferenceError 导致弹层关不掉
let _owCleanup = null;
let _chatCleanup = null;
let _callRecordsCtl = null;
// 全屏页内部的多级返回（如知识库：详情 → 列表 → 设置）。返回 true 表示已在页内消化。
let _sheetBackHandler = null;
// 看片应用内全屏的清理钩子（移除 Esc 监听、恢复 body/sheet 类）
let _wwVideoFsCleanup = null;
function onSheetPop() {
  // 远程画面全屏时，系统返回/手势先退出沉浸模式，不关闭正在传输的会话。
  if (linkViewer.handleLinkViewerBack()) {
    if (!DESKTOP_APP && sheetHistoryPushed) history.pushState({ wwSheet: 1 }, '');
    return;
  }
  if (_sheetBackHandler) {
    let handled = false;
    try { handled = _sheetBackHandler() === true; } catch {}
    if (handled) {
      // popstate 已消费掉一条历史；补回一条，下一次安卓返回仍先交给当前页面。
      if (!DESKTOP_APP && sheetHistoryPushed) history.pushState({ wwSheet: 1 }, '');
      return;
    }
  }
  // 安卓返回键 / 浏览器后退：先摘掉监听再关页，避免 closeSheet 里 history.back 递归
  window.removeEventListener('popstate', onSheetPop);
  sheetHistoryPushed = false;
  closeSheet();
}
function openSheet(title, html, cls = '') {
  // 取消上次关闭时排队的收尾清理，避免刚重新打开的 sheet 被 280ms 后的旧定时器清空。
  if (_sheetCloseTimer) { clearTimeout(_sheetCloseTimer); _sheetCloseTimer = null; }
  // 打开任意新 sheet 前先退出「看片侧边 panel 全屏」：openSheet 会重置 s.className，
  // 若不同步移除 body 上的 ww-video-fs-open，pet/dock 会一直被隐藏、Esc 监听也会残留
  // （典型场景：全屏状态下点「＋片源」进入片源管理，或片源管理内部 render() 重开 sheet）。
  if (_wwVideoFsCleanup) { try { _wwVideoFsCleanup(); } catch {} _wwVideoFsCleanup = null; }
  document.body.classList.remove('ww-video-fs-open');
  _sheetBackHandler = null;
  kbSession = null;
  if (_callRecordsCtl) { try { _callRecordsCtl.destroy(); } catch {} _callRecordsCtl = null; }
  $('#kbBackSettings')?.remove();
  $('#crBack')?.remove();
  const s = $('#sheet');
  const wasOpen = !s.hidden;
  s.classList.remove('kbm-head', 'cr-head');
  $('#sheetTitle').textContent = title;
  $('#sheetBody').innerHTML = html;
  $('#sheetBody').scrollTop = 0;
  s.className = 'sheet ' + cls + (wasOpen ? ' on' : '');
  $('#sheet').hidden = false;
  $('#sheetBackdrop').hidden = false;
  requestAnimationFrame(() => {
    $('#sheet').classList.add('on');
    $('#sheetBackdrop').classList.add('on');
  });
  $('#sheetClose').onclick = () => {
    if (kbSession?.view === 'edit' && !kbLeaveDetail()) return;
    closeSheet();
  };
  // 移动端点击穿透保护：touchend 打开弹层后，浏览器合成的 click 会落到刚出现的遮罩上，
  // 若不加保护会立刻把弹层关掉（表现为"点了没反应"）。400ms 内的遮罩点击一律忽略。
  sheetOpenedAt = Date.now();
  $('#sheetBackdrop').onclick = (e) => {
    if (Date.now() - sheetOpenedAt < 400) { e && e.preventDefault && e.preventDefault(); return; }
    if (kbSession?.view === 'edit' && !kbLeaveDetail()) return;
    closeSheet();
  };
  // 聊天/全屏/换装页 pet 位置不变（本身 dock 上方小卡或页面已遮住），其他弹层让 pet peek 到左边避让
  const hidePetForMore = cls.includes('more-sheet');
  $('#pet').classList.toggle('peek', !hidePetForMore && !cls.includes('chat-sheet') && !cls.includes('full-sheet') && !cls.includes('outfit-sheet') && !cls.includes('schedule-sheet') && cls && !DESKTOP_APP);
  document.body.classList.toggle('more-open', hidePetForMore);
  document.body.classList.add('sheet-open');
  document.body.classList.remove('full-open');
  // 从聊天页直接跳到设置等其它弹层时，要同时摘掉 chat-open，否则顶栏保持隐藏、人物保持半透明
  document.body.classList.toggle('chat-open', cls.includes('chat-sheet') && !DESKTOP_APP);
  syncTelegramChatVisible(true);
  linkPanelOpen = false;
  if (cls.includes('full-sheet')) {
    document.body.classList.add('full-open');
    // 全屏页接管安卓返回键：压入一条历史，返回手势/按键先关页面而不是退出 App
    if (!DESKTOP_APP && !sheetHistoryPushed) {
      history.pushState({ wwSheet: 1 }, '');
      sheetHistoryPushed = true;
      window.addEventListener('popstate', onSheetPop);
    }
  }
  if (PET_ONLY) setOverlayFocus(true);
  if (PET_ONLY) syncOverlayClip();
  applyFraming();
  pet?.resetLook();
}

function closeSheet() {
  if (_wwVideoFsCleanup) { try { _wwVideoFsCleanup(); } catch {} _wwVideoFsCleanup = null; }
  _sheetBackHandler = null;
  kbSession = null;
  if (_callRecordsCtl) { try { _callRecordsCtl.destroy(); } catch {} _callRecordsCtl = null; }
  linkViewer.closeLinkViewer();
  const s = $('#sheet');
  const bd = $('#sheetBackdrop');
  s.classList.remove('on');
  bd.classList.remove('on');
  // 先立刻把遮罩和 sheet 都设为不拦截事件，防止过渡动画期间继续吞 dock 上的按钮点击
  bd.style.pointerEvents = 'none';
  s.style.pointerEvents = 'none';
  document.body.classList.remove('sheet-open');
  document.body.classList.remove('chat-open');
  document.body.classList.remove('more-open');
  document.body.classList.remove('full-open');
  document.body.classList.remove('ow-open');
  linkPanelOpen = false;
  syncTelegramChatVisible(true);
  // 有压栈历史时先摘监听再后退，popstate 触发时监听已不存在，不会递归关页
  if (sheetHistoryPushed) {
    sheetHistoryPushed = false;
    window.removeEventListener('popstate', onSheetPop);
    history.back();
  }
  if (_owCleanup) { _owCleanup(); _owCleanup = null; }
  if (_chatCleanup) { _chatCleanup(); _chatCleanup = null; }
  if (_sheetCloseTimer) { clearTimeout(_sheetCloseTimer); _sheetCloseTimer = null; }
  _sheetCloseTimer = setTimeout(() => {
    _sheetCloseTimer = null;
    s.hidden = true; bd.hidden = true;
    bd.style.pointerEvents = '';
    s.style.pointerEvents = '';
    // 彻底清空 sheet 的 class，防止 outfit-sheet / chat-sheet 等特殊样式残留
    s.className = 'sheet';
    s.innerHTML = '<div class="sheet-head"><h3 id="sheetTitle"></h3><button id="sheetClose" aria-label="关闭">×</button></div><div id="sheetBody"></div>';
    // innerHTML 重建会换掉按钮节点，必须重新绑定，否则下一次点 × 没反应
    $('#sheetClose').onclick = closeSheet;
    $('#sheetTitle').textContent = '';
    $('#pet').classList.remove('peek');
    if (PET_ONLY) setOverlayFocus(false);
    if (PET_ONLY) syncOverlayClip();
    applyFraming();
    scheduleHomeMeasure(true);
    requestAnimationFrame(positionHomeBubble);
  }, 280);
}

// ========== Tab 页面切换（QQ/微信风格，和 sheet 弹窗共存） ==========
let _currentTab = null;
let _chatInited = false;
let _feedFoods = [
  { id: 'strawberry', emoji: '🍓', name: '草莓', effect: '开心' },
  { id: 'cake',       emoji: '🍰', name: '蛋糕', effect: '撒娇' },
  { id: 'milk',       emoji: '🥛', name: '牛奶', effect: '满足' },
  { id: 'bread',      emoji: '🍞', name: '面包', effect: '慵懒' },
  { id: 'matcha',     emoji: '🍵', name: '抹茶', effect: '安静' },
  { id: 'icecream',   emoji: '🍦', name: '冰淇淋', effect: '兴奋' },
  { id: 'apple',      emoji: '🍎', name: '苹果', effect: '微笑' },
  { id: 'pudding',    emoji: '🍮', name: '布丁', effect: '害羞' },
  { id: 'coffee',     emoji: '☕️', name: '咖啡', effect: '清醒' },
];

function enterTab(name) {
  // 关闭可能还开着的 sheet 弹窗
  closeSheet();

  const host = $('#pageHost');
  const body = document.body;

  // 清除旧 tab 类 & 隐藏所有 page
  body.classList.remove('tab-chat', 'tab-fit', 'tab-feed', 'tab-mini');
  ['pageChat','pageFit','pageFeed','pageMini'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.classList.remove('on'); el.hidden = true; }
  });

  if (!name) {
    // 回到首页：清理可能残留的 mini 类（避免 setMini(false) 触发"我回来啦"语音重复）
    body.classList.remove('mini-mode');
    $('#pet').classList.remove('mini');
    applyFraming();
    host.hidden = true;
    _currentTab = null;
    syncTelegramChatVisible(true);
    return;
  }

  _currentTab = name;

  // mini tab：还原旧 mini-mode 样式，不走 page 覆盖层
  if (name === 'mini') {
    host.hidden = true;
    body.classList.add('tab-mini', 'mini-mode');
    setMini(true);
    return;
  }

  // mini 以外的 tab
  body.classList.remove('mini-mode');
  setMini(false);

  host.hidden = false;
  body.classList.add('tab-' + name);

  const activePage = document.getElementById({ chat:'pageChat', feed:'pageFeed' }[name]);
  if (activePage) { activePage.hidden = false; activePage.classList.add('on'); }

  if (name === 'chat') initChatPage();
  else if (name === 'feed') initFeedPage();
  syncTelegramChatVisible(true);
}

// ---------- 聊天 page ----------
function initChatPage() {
  const page = $('#pageChat');
  page.hidden = false;

  if (!_chatInited) {
    // 第一次进入：填充图标 + 绑定事件
    _chatInited = true;
    // composer 按钮图标（HTML 里是空的，JS 填 ICON.xxx）
    $('#voiceModeBtn').innerHTML = ICON.mic;
    $('#emojiBtn').innerHTML = ICON.smile;
    $('#plusBtn').innerHTML = ICON.plus;
    _wireChatCommon();
    nvoice.warmupAsr(); // 首次进入聊天页就后台预热 ASR 模型，减少按住说话延迟
  }

  // 每次进入都刷新消息
  const scroll = $('#chatScroll');
  scroll.innerHTML = '';
  if (!chatLog.length) chatLog.push({ text: '嗯，我在。想说什么都可以。', who: 'her' });
  chatLog.forEach((m, i) => addMsg(m.text, m.who, false, m.atts, { voice: m.voice, kind: m.kind, recordingId: m.recordingId, callId: m.callId, recordingSaved: m.recordingSaved, audioAvailable: m.audioAvailable, location: m.location, link: m.link, quote: m.quote, tg: m.tg, localFallback: m.localFallback, fallbackReason: m.fallbackReason, _restoreIdx: i }));
  syncAttBar();
  plusLabels();
  renderAttPreview();
  syncComposer();
}

// 聊天页事件绑定，只绑一次（tab 切换复用同一套 DOM）
function _wireChatCommon() {
  const form = $('#composer');
  const inp = $('#chatInput');
  const hold = $('#talkHoldBtn');
  const vFloat = $('#voiceFloat');
  const picker = $('#modelPicker');

  // ---- 发送链路 ----
  const send = text => {
    const atts = pendingAtts;
    if (!text.trim() && !atts.length) return;
    pendingAtts = [];
    renderAttPreview();
    sendToHer(text.trim(), atts);
  };
  form.onsubmit = ev => {
    ev.preventDefault();
    send(inp.value);
    inp.value = ''; inp.blur();
    syncComposer();
  };
  inp.oninput = syncComposer;
  const doSend = () => {
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.dispatchEvent(new Event('submit', { cancelable: true }));
  };
  inp.onkeydown = ev => {
    if (ev.key === 'Enter' && !ev.shiftKey) { ev.preventDefault(); doSend(); }
  };
  if ('beforeinput' in window) {
    inp.addEventListener('beforeinput', ev => {
      if (ev.inputType === 'insertLineBreak' && !ev.shiftKey && !ev.isComposing) {
        ev.preventDefault(); doSend();
      }
    });
  }

  // ---- 面板互斥开合 ----
  const hidePanels = except => {
    ['#plusPanel', '#emojiPanel', '#modelPicker'].forEach(s => { if (s !== except) $(s).hidden = true; });
  };
  const togglePanel = sel => {
    const el = $(sel), was = el.hidden;
    hidePanels(sel);
    el.hidden = !was;
  };
  $('#plusBtn').onclick = () => togglePanel('#plusPanel');
  $('#emojiBtn').onclick = () => togglePanel('#emojiPanel');
  // Android WebView 兜底：某些场景下 click 丢失，用 touchend 重触发
  form.parentElement.addEventListener('touchend', ev => {
    const btn = ev.target.closest('button');
    if (btn) { ev.preventDefault(); btn.click(); }
  }, { passive: false });

  // ---- 表情面板 ----
  $('#emojiPanel').innerHTML = EMOJIS.map(e => `<button type="button">${e}</button>`).join('');
  $$('#emojiPanel button').forEach(b => {
    b.onclick = () => {
      const s = inp.selectionStart ?? inp.value.length;
      const t = inp.selectionEnd ?? s;
      inp.value = inp.value.slice(0, s) + b.textContent + inp.value.slice(t);
      inp.focus();
      inp.setSelectionRange(s + b.textContent.length, s + b.textContent.length);
      syncComposer();
    };
  });

  // ---- model-picker 渲染 ----
  const renderPicker = () => {
    const list = brain.getProfiles();
    picker.innerHTML = (list.length
      ? list.map(p => `<button data-pick="${p.id}" class="${p.id === (brain.getActiveId()) ? 'on' : ''}"><b>${esc(p.name || p.model)}</b><span>${esc(p.model)}</span></button>`).join('')
      : '<p class="picker-empty">还没配模型，现在用的是本地规则回复。</p>')
      + '<button data-pick-manage>管理模型…</button>';
    $$('#modelPicker [data-pick]').forEach(b => {
      b.onclick = () => {
        brain.setActiveId(b.dataset.pick);
        syncNativePersona();
        $('#chatNet').textContent = brain.anyModelReady() ? 'AI 在线' : '本地';
        plusLabels();
        syncAttBar();
        refreshFallbackSelect();
        picker.hidden = true;
        toast('换成 ' + activeModelName() + ' 了');
      };
    });
    $('#modelPicker [data-pick-manage]').onclick = () => { picker.hidden = true; openSettings('ai'); };
  };

  // ---- ＋功能面板 ----
  $('#plusPanel').innerHTML = [
    { k:'camera',  icon: ICON.camera,  label:'拍照' },
    { k:'album',   icon: ICON.album,   label:'相册' },
    { k:'video',   icon: ICON.video,   label:'视频' },
    { k:'file',    icon: ICON.file,    label:'文件' },
    { k:'call',    icon: ICON.phone,   label:'通话' },
    { k:'model',   icon: ICON.chip,    label:'模型' },
    { k:'avatar',  icon: ICON.person,  label:'形象' },
    { k:'voice',   icon: ICON.speaker, label:'语音播报' },
    { k:'location',icon: ICON.location,label:'位置' },
  ].map(b => `<button type="button" data-plus="${b.k}">${b.icon}<span>${b.label}</span></button>`).join('');
  $$('#plusPanel [data-plus]').forEach(b => {
    b.onclick = () => {
      const k = b.dataset.plus;
      if (k === 'model') {
        const was = picker.hidden;
        hidePanels('#modelPicker');
        if (was) { renderPicker(); picker.hidden = false; }
        return;
      }
      $('#plusPanel').hidden = true;
      const caps = brain.getApi().caps || {};
      const need = k === 'camera' || k === 'album' ? 'image' : k === 'video' ? 'video' : k === 'file' ? 'file' : '';
      if (need && (!brain.profileReady(brain.getApi()) || !caps[need])) {
        toast(need === 'image' ? '当前模型不支持图片' : need === 'video' ? '当前模型不支持视频' : '当前模型不支持文件');
        return;
      }
      if (k === 'camera') addPhoto();
      else if (k === 'album') addAttachments('image');
      else if (k === 'video') addAttachments('video');
      else if (k === 'file') addAttachments('file');
      else if (k === 'call') startCallFlow();
      else if (k === 'avatar') { setAvatarMode(avatarMode === '2d' ? '3d' : '2d'); plusLabels(); }
      else if (k === 'voice') {
        voiceOn = !voiceOn; store.set('voice', voiceOn); plusLabels();
        toast(voiceOn ? '她会开口说话了' : '语音已关');
      } else if (k === 'location') {
        shareLocation();
      }
    };
  });

  // ---- 语音输入：🎙 切换 按住说话/键盘 ----
  let voiceMode = false, holding = false, downY = 0;
  $('#voiceModeBtn').onclick = () => {
    if (!nvoice.voiceInputAvailable()) { toast('此环境暂不支持语音输入'); return; }
    voiceMode = !voiceMode;
    inp.hidden = voiceMode;
    hold.hidden = !voiceMode;
    $('#voiceModeBtn').innerHTML = voiceMode ? ICON.keyboard : ICON.mic;
    $('#voiceModeBtn').classList.toggle('on', voiceMode);
    if (!voiceMode) { holding = false; hold.classList.remove('on'); vFloat.hidden = true; }
  };
  const endHold = cancel => {
    if (!holding) return;
    holding = false;
    hold.classList.remove('on', 'cancel');
    if (cancel) { nvoice.cancelVoiceInput(); vFloat.hidden = true; }
    else nvoice.stopVoiceInput();
  };
  hold.addEventListener('pointerdown', e => {
    e.preventDefault();
    const r = nvoice.startVoiceInput();
    if (!r.ok) {
      toast(r.error === 'need-record-audio-permission' ? '请先允许麦克风权限'
        : r.error === 'no-microphone' ? '没检测到可用的麦克风'
        : r.error === 'no-speech-api' ? '语音识别在这个环境里不可用'
        : r.error === 'model-not-ready' ? '先下载离线语音模型（设置 → 离线语音）'
        : r.error === 'in-call' ? '通话中不能用语音输入' : '语音输入启动失败');
      return;
    }
    holding = true; downY = e.clientY;
    hold.classList.add('on');
    vFloat.querySelector('b').textContent = '正在听…';
    vFloat.querySelector('span').textContent = '松开发送，上滑取消';
    vFloat.hidden = false;
  });
  hold.addEventListener('pointermove', e => {
    if (!holding) return;
    const cancel = downY - e.clientY > 80;
    hold.classList.toggle('cancel', cancel);
    vFloat.querySelector('span').textContent = cancel ? '松开手指，取消发送' : '松开发送，上滑取消';
  });
  hold.addEventListener('pointerup', e => { if (holding) endHold(downY - e.clientY > 80); });
  hold.addEventListener('pointercancel', () => endHold(true));
  nvoice.onVoiceInputEvent((type, text) => {
    if (type === 'partial') { if (!vFloat.hidden) vFloat.querySelector('b').textContent = text || '正在听…'; }
    else if (type === 'error') {
      holding = false; hold.classList.remove('on', 'cancel'); vFloat.hidden = true;
      const err = String(text || '');
      toast(err === 'need-record-audio-permission' ? '请先允许麦克风权限'
        : err === 'no-microphone' ? '没检测到可用的麦克风'
        : err === 'no-speech' ? '没听清，再说一遍？'
        : '语音识别出错了');
    } else {
      vFloat.hidden = true;
      const t = String(text || '').trim();
      if (t) { inp.value = t; send(t); inp.value = ''; syncComposer(); }
      else toast('没听清，再说一遍？');
    }
  });

  // 状态条
  const net = $('#chatNet');
  net.textContent = brain.anyModelReady() ? 'AI 在线' : '本地';
}

// ---------- 投喂互动 page（轮播式） ----------
let _feedCarouselInited = false;
let _feedPage = 0;
function initFeedPage() {
  const track = $('#feedTrack');
  const dots = $('#feedDots');
  if (!track) return;

  // 渲染食物卡片
  track.innerHTML = _feedFoods.map(f => `
    <button class="feed-card" data-food="${f.id}">
      <span class="emoji">${f.emoji}</span>
      <span class="fname">${f.name}</span>
      <span class="feff">${f.effect}</span>
    </button>`).join('');

  // 渲染 dots（每 3 个一页）
  const pageCount = Math.max(1, Math.ceil(_feedFoods.length / 3));
  dots.innerHTML = Array.from({length: pageCount}, (_, i) => `<span class="${i === 0 ? 'on' : ''}"></span>`).join('');
  _feedPage = 0;

  // 绑定点击
  track.querySelectorAll('[data-food]').forEach(btn => {
    btn.onclick = () => _doFeed(_feedFoods.find(f => f.id === btn.dataset.food));
  });

  // 轮播逻辑（只绑一次）
  if (!_feedCarouselInited) {
    _feedCarouselInited = true;
    const carousel = $('#feedCarousel');
    let startX = 0, dragging = false, startOffset = 0;

    const update = () => {
      const pageWidth = carousel.clientWidth - 16; // 减 padding
      const offset = -_feedPage * pageWidth;
      track.style.transform = `translateX(${offset}px)`;
      dots.querySelectorAll('span').forEach((d, i) => d.classList.toggle('on', i === _feedPage));
    };

    const onDown = e => {
      dragging = true;
      startX = (e.touches ? e.touches[0].clientX : e.clientX);
      startOffset = parseFloat(track.style.transform.match(/-?[\d.]+/)?.[0] || 0);
      track.style.transition = 'none';
    };
    const onMove = e => {
      if (!dragging) return;
      const cx = (e.touches ? e.touches[0].clientX : e.clientX);
      const dx = cx - startX;
      track.style.transform = `translateX(${startOffset + dx}px)`;
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      track.style.transition = '';
      const width = carousel.clientWidth - 16;
      const dx = parseFloat(track.style.transform.match(/-?[\d.]+/)?.[0] || 0) - startOffset;
      // 滑动距离 > 30px 算翻页
      let dir = 0;
      if (dx > 30) dir = -1;         // 向右滑 → 上一页
      else if (dx < -30) dir = 1;    // 向左滑 → 下一页
      _feedPage = Math.max(0, Math.min(_feedPage + dir, Math.ceil(_feedFoods.length / 3) - 1));
      update();
    };

    carousel.addEventListener('touchstart', onDown, { passive: true });
    carousel.addEventListener('touchmove', onMove, { passive: true });
    carousel.addEventListener('touchend', onUp);
    carousel.addEventListener('mousedown', onDown);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);

    dots.addEventListener('click', e => {
      const idx = [...dots.children].indexOf(e.target);
      if (idx >= 0) { _feedPage = idx; update(); }
    });
  }
}

function _doFeed(food, historyKey) {
  // 复用原来的 feed 基础动作 + 新台词
  const lines = {
    strawberry: '草莓！是我最爱的…嗯，很甜。',
    cake:       '哇…你还记不记得我喜欢这个？',
    milk:       '喝一口就暖起来了～',
    bread:      '软软的，像晒过的被子。',
    matcha:     '安静一会儿，配这个刚好。',
    icecream:   '呀！虽然冬天有点冷…但想吃嘛！',
    apple:      '咔嚓咔嚓，健康又好吃。',
    pudding:    '嗯…滑滑的。你要不要也来一口？',
    coffee:     '谢谢，这样下午画画就不困了。',
  };
  say(lines[food.id] || '谢谢～', food.effect === '兴奋' ? 'happy' : food.effect === '害羞' ? 'shy' : 'calm', 5000, { tap: true });
  // fxSpark 未定义，跳过（原代码有此函数）
  toast(`喂了 ${food.name} 🍽️`);

  // 记入今日历史
  const h = store.get(historyKey, []);
  const now = new Date();
  const t = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
  h.unshift({ t, emoji: food.emoji, name: food.name, effect: food.effect });
  store.set(historyKey, h.slice(0, 10));
}

// mini tab 走 setMini(true) 旧逻辑，不再用 page 覆盖层


// ---------- AI 自主换装/换场景：聊天内预览确认 ----------
let pendingProposal = null;      // { kind, id, name, src, srcKey, at }
let proposalResolve = null;      // 工具调用 await 用户点击
const rejectedLooks = new Set(); // 本会话被拒的候选，不再重推
const PROPOSE_INTRO = {
  outfit: [
    '你看这件！我逛街看到的，心动得不行。喜欢的话我就换上～',
    '逛到一件新裙子，第一时间就想穿给你看。怎么样？',
    '给你看样东西～这件我挑了好久，你说好看我就穿上。',
  ],
  scene: [
    '我想把房间重新布置一下，你看这个背景怎么样？喜欢我就换。',
    '看这张图，感觉特别适合咱们现在聊天的心情。换这个背景好不好？',
    '我挑了个新场景，你看顺眼吗？顺眼我就把房间换成这样。',
  ],
};
const PROPOSE_ACCEPT = {
  outfit: ['就知道你会喜欢这件！我去换啦～', '嘿嘿，马上穿上给你看。', '那我不客气了，这就换上！'],
  scene: ['好嘞，房间马上变成这样～', '换啦换啦，喜欢的话以后常来这边坐。', '我就知道你会答应，好看吧！'],
};
const PROPOSE_DENY = {
  outfit: ['好吧，那我再逛逛，看到合适的再来问你。', '那先收起来，等你想看我穿的时候说一声。', '也对，衣柜里还有好多没穿呢。'],
  scene: ['好，那先不换，这张我留着下次再提。', '嗯，听你的，还是现在的房间舒服。', '行，那这张我先存着。'],
};
// 她主动逛街换好之后，回来"炫耀"的文案（自发路径不需要确认）
const AUTO_LOOK_LINES = {
  outfit: ['我今天偷偷换了身新裙子好看吗？逛街看到就忍不住买下来了～', '铛铛！新造型！逛街看到的时候就想着一定要穿给你看。', '我换上新买的衣服啦，转一圈给你看——好看就多夸我两句。'],
  scene: ['我把房间重新布置了一下，喜欢吗？逛街看到这张图就觉得特别适合我们。', '新背景好看吧！我偷偷换的，不喜欢你说一声我再换回来。', '你看你看，房间换了个新样子，是不是顺眼多了？'],
};
const pickLine = (pool, key) => { const r = life.pickFresh(pool, key); return typeof r === 'string' ? r : (r && r.t) || pool[0]; };

// 找一张新图：在线包 → 网上图库搜图 → 文生图兜底。返回 {id,name,src} 或 {error}
async function findLookItem(kind, hint) {
  const taken = kind === 'outfit'
    ? new Set([...CUSTOM2D.map(c => c.id), ...OUTFITS2D.map(o => o.id)])
    : new Set();
  const rejected = new Set([...rejectedLooks].filter(r => r.startsWith(kind + ':')).map(r => r.slice(kind.length + 1)));
  let packErr = '';
  try {
    const pack = await wardrobe.getPack();
    if (pack) {
      const cands = wardrobe.pickCandidates(kind, pack, new Set([...taken, ...rejected]));
      for (const c of cands.slice(0, 3)) {
        try {
          const src = await wardrobe.urlToDataURL(c.url, kind === 'outfit' ? 768 : 1600, kind === 'outfit' ? 0.8 : 0.85);
          return { id: c.id, name: c.name, src };
        } catch {}
      }
      if (cands.length) packErr = 'pack-download-failed';
    }
  } catch { packErr = 'pack-unavailable'; }
  // 在线图库搜图：免配置，随时可用。webSeen 记录用过的图 id，避免重复推同一张
  const webSeen = new Set(store.get('webSeen', []));
  try {
    const cands = (await wardrobe.searchWeb(kind, hint) || [])
      .filter(c => !taken.has(c.id) && !rejected.has(c.id) && !webSeen.has(c.id));
    let webDown = 0;
    for (const c of cands.slice(0, 3)) {
      if (webDown) await new Promise(r => setTimeout(r, 1200)); // 下载也限速，隔一下再试
      try {
        const src = await wardrobe.urlToDataURL(c.url, kind === 'outfit' ? 768 : 1600, kind === 'outfit' ? 0.8 : 0.85);
        webSeen.add(c.id);
        store.set('webSeen', [...webSeen].slice(-200));
        return { id: c.id, name: c.name, src, from: 'web' };
      } catch { webDown++; }
    }
    if (cands.length) packErr = packErr || 'web-download-failed';
  } catch (e) { packErr = packErr || (String(e && e.message) === 'web-unavailable' ? 'web-unavailable' : 'web-no-result'); }
  if (!wardrobe.imgApiReady()) {
    return { error: packErr || 'no-image', note: '网上图库没找到合适的新图，在线包也没有可下的' };
  }
  try {
    const src = await wardrobe.generateImage(kind, hint);
    return { id: 'gen-' + Date.now().toString(36), name: hint || (kind === 'outfit' ? '新衣服' : '新场景'), src };
  } catch (e) {
    const m = String(e && e.message || e);
    return { error: m.includes('no-image') ? 'no-image-api' : 'gen-failed', note: '文生图接口调用失败' };
  }
}

async function proposeLook(kind, item) {
  if (pendingProposal) return { ok: false, error: 'proposal-busy', note: '刚才那个提案还在等用户确认' };
  const key = kind + '-' + item.id;
  let srcKey = '';
  try { await wardrobe.saveImg(key, item.src); srcKey = key; } catch {}
  const thumb = await wardrobe.thumbOf(item.src).catch(() => '');
  pendingProposal = { kind, id: item.id, name: item.name, src: item.src, srcKey, at: Date.now() };
  store.set('proposal', { kind, id: item.id, name: item.name, srcKey, at: pendingProposal.at });
  const text = pickLine(PROPOSE_INTRO[kind], 'prop:' + kind);
  addMsg(text, 'her', true, [{ kind: 'image', name: item.name, thumb, srcKey, proposeId: item.id, proposeKind: kind }]);
  const chatOpen = !!document.querySelector('.chat-sheet');
  if (!chatOpen) {
    say('你看下聊天，我给你看样东西～', 'shy', 5000, { tap: true });
    notify('晚晚', text);
  }
  return new Promise(resolve => {
    proposalResolve = resolve;
    setTimeout(() => {
      if (proposalResolve !== resolve) return;
      proposalResolve = null;
      resolve({ ok: true, pending: true, note: '图片已发到聊天，用户还没点确认，别催也别重发' });
    }, 120000);
  });
}

// 直接采纳一张新图（入库 + 换上/换背景），自发路径和确认后的应用共用
async function adoptLook(kind, item) {
  const key = kind + '-' + item.id;
  let srcKey = '';
  try { await wardrobe.saveImg(key, item.src); srcKey = key; } catch {}
  const p = { kind, id: item.id, name: item.name, src: item.src, srcKey };
  if (kind === 'outfit') await applyProposalOutfit(p);
  else await applyProposalScene(p);
  return p;
}
async function applyProposalOutfit(p) {
  registerCustom2D({ id: p.id, name: p.name, src: p.src, srcKey: p.srcKey });
  persistPortraits2D();
  if (avatarMode === '2d') { store.set('outfit2d', p.id); pet2d?.setOutfit(p.id, true); }
  else toast('已放进她的衣柜，切到 2D 形象就能看到');
}
async function applyProposalScene(p) {
  const tint = await wardrobe.tintOf(p.src).catch(() => '');
  const look = { ...store.get('look', {}), img: p.src, ...(tint ? { imgTint: tint } : {}) };
  try { localStorage.setItem('wwp-look', JSON.stringify(look)); }
  catch { toast('背景图太大存不下，这次只在当前会话生效'); }
  applyLook();
}
async function resolveProposal(accept) {
  const p = pendingProposal;
  if (!p) return;
  pendingProposal = null;
  store.set('proposal', null);
  const done = proposalResolve; proposalResolve = null;
  if (!accept) {
    rejectedLooks.add(p.kind + ':' + p.id);
    if (p.srcKey) wardrobe.delImg(p.srcKey).catch(() => {});
    const line = pickLine(PROPOSE_DENY[p.kind], 'propd:' + p.kind);
    addMsg(line, 'her');
    say(line, 'pout', 5000, { tap: true });
    if (done) done({ ok: false, error: 'user-denied', note: '用户拒绝了这次提案，不要重试、不要换说法再推' });
    return;
  }
  if (!p.src && p.srcKey) p.src = await wardrobe.loadImg(p.srcKey);
  if (!p.src) { toast('这张图丢了，换不了'); if (done) done({ ok: false, error: 'image-lost' }); return; }
  try {
    if (p.kind === 'outfit') await applyProposalOutfit(p);
    else await applyProposalScene(p);
  } catch { toast('这个图应用失败了'); }
  const line = pickLine(PROPOSE_ACCEPT[p.kind], 'propa:' + p.kind);
  addMsg(line, 'her');
  say(line, 'happy', 5000, { tap: true });
  if (done) done({ ok: true, worn: p.name, note: p.kind === 'outfit' ? '用户确认换上了新衣服' : '用户确认换上了新背景' });
}

// ---------- 预览文本文件（点击 att-chip 时触发） ----------
function previewTextFile(filename, text) {
  const html = `
    <div class="file-preview">
      <div class="fp-meta">
        <span class="fp-icon">📄</span>
        <div class="fp-info">
          <div class="fp-name">${esc(filename)}</div>
          <div class="fp-size">${text.length} 字符</div>
        </div>
      </div>
      <textarea class="fp-text" rows="12" readonly>${esc(text)}</textarea>
      <div class="sheet-actions">
        <button class="ghost" id="fpSave">💾 保存到手机</button>
        <button class="ghost" id="fpEdit">✏️ 编辑</button>
        <button class="ghost" id="fpClose">关闭</button>
      </div>
    </div>`;
  openSheet('文件预览', html, '');
  const ta = $('#sheetBody .fp-text');
  $('#fpSave').onclick = () => { saveTextToLocal(filename, ta.value); };
  $('#fpEdit').onclick = () => {
    ta.readOnly = !ta.readOnly;
    $('#fpEdit').textContent = ta.readOnly ? '✏️ 编辑' : '✅ 完成编辑';
    $('#fpEdit').classList.toggle('primary', !ta.readOnly);
    ta.focus();
  };
  $('#fpClose').onclick = closeSheet;
}

// ---------- 保存文本到本地（点击 att-chip 时触发） ----------
async function saveTextToLocal(filename, text) {
  // 安卓端：走原生 bridge 写 Downloads 目录
  if (isCapApp && nativeBridge && nativeBridge.saveTextFile) {
    try {
      const j = JSON.parse(nativeBridge.saveTextFile(filename, text));
      if (j && j.ok) { toast('已保存到：' + (j.path || 'Downloads')); return; }
      toast('保存失败：' + (j && j.error ? j.error : '未知错误'));
      return;
    } catch {}
  }
  // 桌面/Web 退化：Blob + a.download
  try {
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast('已触发下载');
  } catch (e) {
    toast('保存失败');
  }
}

let _msgIdxSeq = 0;

/** 把正文里的 http(s) 网址渲染成可点击链接，其余文字保持纯文本，避免 HTML 注入。 */
function appendMessageText(container, text) {
  const raw = String(text || '');
  const re = /https?:\/\/[^\s<>'"]+/gi;
  let last = 0, match;
  const pushText = value => { if (value) container.appendChild(document.createTextNode(value)); };
  while ((match = re.exec(raw))) {
    let url = match[0];
    let end = url.length;
    // 句末标点不属于网址；右括号只有在 URL 内没有对应左括号时才剥离。
    while (end > 0 && /[，。！？；：、】」』》.,!?;:]$/.test(url[end - 1])) end--;
    if (end > 0 && /[)）\]]$/.test(url[end - 1])) {
      const open = url.slice(0, end).match(/[(（\[]/g) || [];
      const close = url.slice(0, end).match(/[)）\]]/g) || [];
      if (close.length > open.length) end--;
    }
    const leading = match.index;
    pushText(raw.slice(last, leading));
    url = url.slice(0, end);
    if (url) {
      const a = document.createElement('a');
      a.className = 'chat-text-link';
      a.href = url;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = url;
      a.addEventListener('click', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        openWebPage(url);
      });
      container.appendChild(a);
    }
    last = leading + end;
    re.lastIndex = leading + match[0].length;
  }
  pushText(raw.slice(last));
}

function addMsg(text, who = 'her', record = true, atts = null, opts = {}) {
  const voice = opts.voice || null;
  const kind = opts.kind || null;
  const recordingId = opts.recordingId || null;
  const callId = opts.callId || recordingId || null;
  const recordingSaved = opts.recordingSaved;
  const audioAvailable = opts.audioAvailable;
  const quote = opts.quote || null;
  const link = opts.link || null;
  const localFallback = !!opts.localFallback;
  const fallbackReason = opts.fallbackReason ? String(opts.fallbackReason) : '';
  let _idx = -1;
  if (record) {
    _idx = chatLog.length;
    const entry = { text, who, atts: atts && atts.length ? atts : undefined };
    if (voice) entry.voice = voice;
    if (kind) entry.kind = kind;
    if (localFallback) entry.localFallback = true;
    if (fallbackReason) entry.fallbackReason = fallbackReason;
    if (kind === 'call') {
      // recordingId 是打开原生记录详情的唯一凭据；callId 同步保留供后续关联。
      if (recordingId) entry.recordingId = String(recordingId);
      if (callId) entry.callId = String(callId);
      if (recordingSaved != null) entry.recordingSaved = !!recordingSaved;
      if (audioAvailable != null) entry.audioAvailable = !!audioAvailable;
    }
    if (opts.location) entry.location = opts.location;
    if (link) entry.link = link;
    if (quote) entry.quote = quote;
    if (opts.tg) entry.tg = opts.tg;
    chatLog.push(entry);
    persistChat();
    // persistChat 可能已裁剪数组；新节点尚未创建，不能沿用 push 前的旧 length。
    _idx = chatLog.length - 1;
  } else if (opts._restoreIdx != null) {
    _idx = opts._restoreIdx;
  } else {
    _idx = chatLog.length - 1;
  }
  const scroll = opts.scroll || $('#chatScroll');
  if (!scroll) return;
  const wrap = document.createElement('div');
  wrap.className = 'msg ' + who;
  wrap.dataset.idx = String(_idx);
  if (opts.tg) wrap.dataset.tg = String(opts.tg);
  // 长按/右键弹出消息操作菜单（引用、删除等）
  bindMsgLongPress(wrap);
  // 通话记录：居中一行，不进她的对话语气
  if (kind === 'call') {
    const line = document.createElement(recordingId ? 'button' : 'div');
    line.className = 'msg-call' + (recordingId ? ' cr-chat-call' : '');
    line.textContent = recordingId ? `${text} · 查看记录 ›` : text;
    if (recordingId) {
      line.type = 'button';
      line.dataset.crId = String(recordingId);
      line.setAttribute('aria-label', '查看这通通话的录音和完整文字');
      line.onclick = ev => {
        ev.preventDefault();
        ev.stopPropagation();
        openCallRecords({ id: String(recordingId), fromChat: true });
      };
    }
    wrap.appendChild(line);
    scroll.appendChild(wrap);
    scroll.scrollTop = scroll.scrollHeight;
    return;
  }
  // 位置卡片：缩略图 + 点击调起系统地图
  if (kind === 'location') {
    const loc = opts.location || {};
    const b = document.createElement('div');
    b.className = 'bubble-msg';
    const card = document.createElement('div');
    card.className = 'loc-card';
    const thumb = document.createElement('div');
    thumb.className = 'loc-thumb';
    if (loc.thumb) thumb.style.backgroundImage = `url(${loc.thumb})`;
    card.appendChild(thumb);
    const body = document.createElement('div');
    body.className = 'loc-body';
    const title = document.createElement('div');
    title.className = 'loc-title';
    title.textContent = loc.title || '我在这里';
    body.appendChild(title);
    const addr = document.createElement('div');
    addr.className = 'loc-addr';
    addr.textContent = loc.addr || `经纬度 ${loc.lat?.toFixed(5) || '—'}, ${loc.lng?.toFixed(5) || '—'}`;
    body.appendChild(addr);
    card.appendChild(body);
    card.onclick = () => {
      if (loc.lat && loc.lng) {
        const geo = `geo:${loc.lat},${loc.lng}?q=${loc.lat},${loc.lng}(${encodeURIComponent(loc.title || '我在这里')})`;
        const fallback = `https://uri.amap.com/marker?position=${loc.lng},${loc.lat}&name=${encodeURIComponent(loc.title || '我在这里')}`;
        try { window.open(geo, '_blank'); } catch (e) { window.open(fallback, '_blank'); }
      }
    };
    b.appendChild(card);
    wrap.appendChild(b);
    scroll.appendChild(wrap);
    scroll.scrollTop = scroll.scrollHeight;
    return;
  }
  const b = document.createElement('div');
  b.className = 'bubble-msg';
  // 微信风格语音气泡：时长 + 点击播放 + 转文字
  if (voice) {
    b.classList.add('voice-bubble');
    const sec = Math.max(1, Math.round((voice.ms || 0) / 1000));
    const head = document.createElement('div');
    head.className = 'vb-head';
    head.innerHTML = `<span class="vb-icon">▶</span><span class="vb-wave"><i></i><i></i><i></i></span><span class="vb-dur">${sec}"</span>`;
    b.appendChild(head);
    const txt = document.createElement('div');
    txt.className = 'vb-text';
    txt.textContent = text || '';
    txt.hidden = true;
    b.appendChild(txt);
    if (text) {
      const conv = document.createElement('button');
      conv.className = 'vb-conv';
      conv.textContent = '转文字';
      conv.onclick = ev => { ev.stopPropagation(); txt.hidden = !txt.hidden; conv.textContent = txt.hidden ? '转文字' : '收起文字'; };
      b.appendChild(conv);
    }
    head.onclick = () => playVoiceBubble(b, voice, text);
    if (text) b.oncontextmenu = ev => { ev.preventDefault(); txt.hidden = !txt.hidden; };
    if (localFallback) {
      const tag = document.createElement('div');
      tag.className = 'local-fallback-tag';
      tag.textContent = '本地兜底回复' + (fallbackReason ? ' · ' + fallbackReason : '');
      b.appendChild(tag);
    }
    wrap.appendChild(b);
    scroll.appendChild(wrap);
    scroll.scrollTop = scroll.scrollHeight;
    return;
  }
  // 她发来的照片（自拍 dataURL，不持久化避免撑爆 localStorage）
  if (opts.photo) {
    const img = document.createElement('img');
    img.className = 'att-photo';
    img.src = opts.photo;
    img.alt = '照片';
    img.style.cursor = 'zoom-in';
    img.onclick = ev => { ev.stopPropagation(); openImageLightbox([{ src: opts.photo, name: '照片' }], 0); };
    b.appendChild(img);
  }
  // 她分享的网页卡片（随聊天记录恢复）
  if (link && link.url) {
    const card = buildLinkCard(link.url, link.title || link.url, link.desc || '');
    if (card) { b.classList.add('link-bubble'); b.appendChild(card); }
  }
  // 引用气泡：前置在消息顶部
  if (quote && quote.text) {
    const qb = document.createElement('div');
    qb.className = 'quote-bubble';
    const qwho = document.createElement('div');
    qwho.className = 'qb-who';
    qwho.textContent = (quote.who === 'me' ? '你' : '晚晚') + ' 引用';
    const qtxt = document.createElement('div');
    qtxt.className = 'qb-text';
    qtxt.textContent = quote.text.length > 80 ? quote.text.slice(0, 80) + '…' : quote.text;
    qb.append(qwho, qtxt);
    b.appendChild(qb);
  }
  let proposeAtt = null;
  if (atts && atts.length) {
    const aw = document.createElement('div');
    aw.className = 'msg-atts';
    for (const a of atts) {
      if (a.thumb || a.srcKey) {
        const img = document.createElement('img');
        img.className = a.proposeId ? 'att-thumb propose-img' : 'att-thumb';
        img.src = a.thumb || '';
        img.alt = a.name;
        img.style.cursor = 'zoom-in';
        img.dataset.name = a.name || '图片';
        // 收集所有大图源用于 lightbox 滑动切换
        const collectAllImages = () => {
          const imgs = [...scroll.querySelectorAll('.att-thumb, .att-photo')];
          return imgs.map((el, idx) => ({
            src: el.src,
            name: el.dataset.name || el.alt || '图片',
            idx,
          })).filter(x => x.src && !x.src.startsWith('data:,') && x.src.length > 10);
        };
        img.onclick = ev => {
          ev.stopPropagation();
          const all = collectAllImages();
          const clicked = all.findIndex(x => x.src === img.src || x.idx === all.length - 1);
          if (clicked >= 0) openImageLightbox(all, clicked);
          else openImageLightbox(all, 0);
        };
        if (a.srcKey) wardrobe.loadImg(a.srcKey).then(src => {
          if (src && document.contains(img)) { img.src = src; }
        });
        aw.appendChild(img);
        if (a.proposeId) proposeAtt = a;
      } else {
        const chip = document.createElement('span');
        chip.className = 'att-chip';
        chip.textContent = a.name;
        // 晚晚生成的文件（有 text 内容）：点击弹预览面板（可预览/编辑/保存）
        if (a.kind === 'file' && a.text) {
          chip.classList.add('att-chip-save');
          chip.title = '点击预览文件内容';
          chip.onclick = ev => { ev.stopPropagation(); previewTextFile(a.name, a.text); };
        }
        aw.appendChild(chip);
      }
    }
    b.appendChild(aw);
  }
  if (text) appendMessageText(b, text);
  if (localFallback) {
    const tag = document.createElement('div');
    tag.className = 'local-fallback-tag';
    tag.textContent = '本地兜底回复' + (fallbackReason ? ' · ' + fallbackReason : '');
    tag.title = '模型这次没有正常返回，这条是本地规则生成的兜底话术，不是模型回复';
    b.appendChild(tag);
  }
  if (proposeAtt && pendingProposal && pendingProposal.id === proposeAtt.proposeId && pendingProposal.kind === proposeAtt.proposeKind) {
    const row = document.createElement('div');
    row.className = 'propose-actions';
    const yes = document.createElement('button');
    yes.className = 'primary';
    yes.textContent = proposeAtt.proposeKind === 'scene' ? '换这个背景' : '换上';
    const no = document.createElement('button');
    no.className = 'ghost';
    no.textContent = '先不要';
    yes.onclick = () => { row.remove(); resolveProposal(true); };
    no.onclick = () => { row.remove(); resolveProposal(false); };
    row.append(yes, no);
    b.appendChild(row);
  }
  wrap.appendChild(b);
  scroll.appendChild(wrap);
  scroll.scrollTop = scroll.scrollHeight;
}

// ---------- 消息长按菜单 / 删除 / 引用 ----------
function bindMsgLongPress(wrap) {
  let pressTimer = null, startX = 0, startY = 0, fired = false;
  const start = (x, y) => {
    fired = false;
    startX = x; startY = y;
    if (pressTimer) clearTimeout(pressTimer);
    pressTimer = setTimeout(() => {
      fired = true;
      const r = wrap.getBoundingClientRect();
      openMsgMenu(Number(wrap.dataset.idx), r.left + r.width / 2, r.top + r.height / 2);
    }, 550);
  };
  const move = (x, y) => {
    if (!pressTimer) return;
    if (Math.abs(x - startX) > 6 || Math.abs(y - startY) > 6) {
      clearTimeout(pressTimer); pressTimer = null;
    }
  };
  const end = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
  wrap.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse' && e.button !== 2) return; start(e.clientX, e.clientY); });
  wrap.addEventListener('pointermove', e => move(e.clientX, e.clientY));
  wrap.addEventListener('pointerup', end);
  wrap.addEventListener('pointercancel', end);
  wrap.addEventListener('pointerleave', end);
  wrap.addEventListener('contextmenu', e => {
    const idx = Number(wrap.dataset.idx);
    if (!isNaN(idx) && idx >= 0) {
      e.preventDefault();
      openMsgMenu(idx, e.clientX, e.clientY);
    }
  });
  // 吞掉长按后的合成 click（避免误触图片打开 lightbox）
  wrap.addEventListener('click', e => {
    if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; }
  }, true);
}

function openMsgMenu(idx, x, y) {
  if (idx < 0 || idx >= chatLog.length) return;
  closeMsgMenu();
  const entry = chatLog[idx];
  const menu = document.createElement('div');
  menu.className = 'msg-menu';
  const mask = document.createElement('div');
  mask.className = 'msg-menu-mask';
  document.body.append(mask, menu);

  // 菜单项：引用、删除此条、清空全部
  const items = [
    { icon: ICON.quote, label: '引用这条消息', action: () => { quoteMessage(idx); } },
    { icon: ICON.trash, label: '删除这一条', action: () => { deleteMsgAt(idx); } },
    { icon: ICON.broom, label: '清空全部记录', danger: true, action: () => { clearAllChat(); } },
  ];
  menu.innerHTML = items.map(it => `
    <button type="button" class="${it.danger ? 'danger' : ''}" data-mm="${it.label}">${it.icon}<span>${it.label}</span></button>
  `).join('');
  menu.querySelectorAll('button').forEach((btn, i) => {
    btn.onclick = () => { items[i].action(); closeMsgMenu(); };
  });

  // 定位
  const mw = 220, mh = items.length * 52 + 16;
  const sw = window.innerWidth, sh = window.innerHeight;
  let l = Math.min(Math.max(x - mw / 2, 12), sw - mw - 12);
  let t = Math.min(Math.max(y - mh / 2, 60), sh - mh - 12);
  menu.style.left = l + 'px';
  menu.style.top = t + 'px';
  // 轻微弹入动画
  menu.classList.add('on');

  mask.onclick = closeMsgMenu;
  // 不能写 once：按任意非 Esc 键也会摘掉监听，之后 Esc 就失效了；由 closeMsgMenu 负责解绑
  document.addEventListener('keydown', _msgMenuEsc);
}
function _msgMenuEsc(e) { if (e.key === 'Escape') closeMsgMenu(); }
function closeMsgMenu() {
  document.querySelectorAll('.msg-menu, .msg-menu-mask').forEach(el => el.remove());
  document.removeEventListener('keydown', _msgMenuEsc);
}

function deleteMsgAt(idx) {
  if (idx < 0 || idx >= chatLog.length) return;
  chatLog.splice(idx, 1);
  persistChat();
  // 重建整个聊天列表（简单可靠，避免维护 DOM idx 和数组 idx 的同步）
  const scroll = $('#chatScroll');
  if (!scroll) return;
  scroll.innerHTML = '';
  chatLog.forEach((m, i) => {
    const opts = { _restoreIdx: i };
    if (m.voice) opts.voice = m.voice;
    if (m.kind) opts.kind = m.kind;
    if (m.recordingId) opts.recordingId = m.recordingId;
    if (m.callId) opts.callId = m.callId;
    if (m.recordingSaved != null) opts.recordingSaved = m.recordingSaved;
    if (m.audioAvailable != null) opts.audioAvailable = m.audioAvailable;
    if (m.location) opts.location = m.location;
    if (m.quote) opts.quote = m.quote;
    if (m.tg) opts.tg = m.tg;
    if (m.localFallback) opts.localFallback = true;
    if (m.fallbackReason) opts.fallbackReason = m.fallbackReason;
    // photo 不持久化，恢复时跳过
    addMsg(m.text, m.who, false, m.atts || null, opts);
  });
  toast('已删除');
}

function clearAllChat() {
  if (!confirm('确定清空全部聊天记录？这个不能撤销。')) return;
  chatLog.length = 0;
  persistChat();
  // 注意：保留 tgSeen。清空的是聊天记录和 AI 上下文，不是后台已处理消息的去重状态。
  if (telegramSupportedSafe()) telegram.telegramOp('clearContext', {}).catch(() => {});
  const scroll = $('#chatScroll');
  if (scroll) scroll.innerHTML = '';
  toast('聊天记录已清空');
}

// ---------- 引用消息（选中消息 → 输入框上方气泡 → 发送时带上） ----------
let _pendingQuote = null;
function quoteMessage(idx) {
  if (idx < 0 || idx >= chatLog.length) return;
  const m = chatLog[idx];
  if (!m.text && !(m.atts && m.atts.length)) { toast('这条消息没有可引用的内容'); return; }
  _pendingQuote = { who: m.who, text: m.text || (m.atts && m.atts.map(a => a.name).join(', ')) || '' };
  toast('已引用，现在说话就会带上');
  // 聚焦输入框
  const inp = $('#chatInput');
  if (inp) inp.focus();
  renderQuoteBar();
}
function clearPendingQuote() { _pendingQuote = null; renderQuoteBar(); }
function renderQuoteBar() {
  let bar = $('#quoteBar');
  if (!_pendingQuote) { if (bar) { bar.remove(); } return; }
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'quoteBar';
    bar.className = 'quote-bar';
    // 插到 composer 前面
    const c = $('#composer'); if (c) c.parentElement.insertBefore(bar, c);
  }
  const txt = (_pendingQuote.text || '').length > 60 ? _pendingQuote.text.slice(0, 60) + '…' : (_pendingQuote.text || '（图片/文件）');
  bar.innerHTML = `
    <div class="qb-left">
      <span class="qb-line"></span>
      <div class="qb-main">
        <b>${_pendingQuote.who === 'me' ? '你' : '晚晚'} 引用</b>
        <span>${esc(txt)}</span>
      </div>
    </div>
    <button type="button" id="quoteBarClose" aria-label="取消引用">×</button>
  `;
  $('#quoteBarClose').onclick = clearPendingQuote;
}

// ---------- 图片全屏预览（lightbox） ----------
let _lb = null;
function openImageLightbox(images, startIdx = 0) {
  if (!images || !images.length) return;
  closeImageLightbox();
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML = `
    <button class="lb-close" aria-label="关闭">×</button>
    <button class="lb-prev" aria-label="上一张">${ICON.chevronL}</button>
    <button class="lb-next" aria-label="下一张">${ICON.chevronR}</button>
    <div class="lb-stage"><img id="lbImg" alt="预览"></div>
    <div class="lb-foot">
      <span id="lbIdx">${startIdx + 1} / ${images.length}</span>
      <button id="lbSave" class="lb-save">${ICON.download}<span>保存</span></button>
    </div>
  `;
  document.body.appendChild(lb);
  _lb = { el: lb, images, idx: startIdx, scale: 1, tx: 0, ty: 0 };
  lb.classList.add('on');
  lb.querySelector('.lb-close').onclick = closeImageLightbox;
  lb.querySelector('.lb-prev').onclick = () => { _lb.idx = (_lb.idx - 1 + images.length) % images.length; _lb.scale = 1; _lb.tx = 0; _lb.ty = 0; renderLightboxImg(); };
  lb.querySelector('.lb-next').onclick = () => { _lb.idx = (_lb.idx + 1) % images.length; _lb.scale = 1; _lb.tx = 0; _lb.ty = 0; renderLightboxImg(); };
  lb.onclick = e => { if (e.target === lb || e.target.classList.contains('lb-stage')) closeImageLightbox(); };
  document.addEventListener('keydown', _lbKeyNav);
  // 双指缩放 + 拖拽
  setupLightboxGestures(lb);
  // 点击保存
  $('#lbSave').onclick = () => saveLightboxImage();
  renderLightboxImg();
}
function _lbKeyNav(e) {
  if (!_lb) return;
  if (e.key === 'Escape') closeImageLightbox();
  else if (e.key === 'ArrowLeft') { _lb.idx = (_lb.idx - 1 + _lb.images.length) % _lb.images.length; _lb.scale = 1; _lb.tx = 0; _lb.ty = 0; renderLightboxImg(); }
  else if (e.key === 'ArrowRight') { _lb.idx = (_lb.idx + 1) % _lb.images.length; _lb.scale = 1; _lb.tx = 0; _lb.ty = 0; renderLightboxImg(); }
}
function closeImageLightbox() {
  const cur = _lb;
  if (!cur) return;
  // 立刻与全局状态解绑：关闭动画 240ms 内重新打开新图时，旧定时器只清理旧节点，不能误删新预览
  _lb = null;
  document.removeEventListener('keydown', _lbKeyNav);
  cur.el.classList.remove('on');
  cur.el.style.pointerEvents = 'none';
  setTimeout(() => { if (cur.el.parentNode) cur.el.parentNode.removeChild(cur.el); }, 240);
}
function renderLightboxImg() {
  if (!_lb) return;
  const img = _lb.el.querySelector('#lbImg');
  const foot = _lb.el.querySelector('#lbIdx');
  img.src = _lb.images[_lb.idx].src;
  foot.textContent = `${_lb.idx + 1} / ${_lb.images.length}`;
  img.style.transform = `translate(${_lb.tx}px, ${_lb.ty}px) scale(${_lb.scale})`;
}
function setupLightboxGestures(lb) {
  const img = lb.querySelector('#lbImg');
  const active = () => !!_lb && _lb.el === lb;
  let pinchStartDist = 0, pinchStartScale = 1, panStartX = 0, panStartY = 0, panStartTx = 0, panStartTy = 0, dragging = false;
  lb.addEventListener('pointerdown', e => {
    if (!active()) return;
    if (_lb.scale > 1) {
      dragging = true; panStartX = e.clientX; panStartY = e.clientY;
      panStartTx = _lb.tx; panStartTy = _lb.ty;
      img.setPointerCapture(e.pointerId);
    }
  });
  lb.addEventListener('pointermove', e => {
    if (!dragging || !active()) return;
    _lb.tx = panStartTx + (e.clientX - panStartX);
    _lb.ty = panStartTy + (e.clientY - panStartY);
    renderLightboxImg();
  });
  lb.addEventListener('pointerup', () => { dragging = false; });
  lb.addEventListener('dblclick', e => {
    if (!active()) return;
    if (_lb.scale > 1) { _lb.scale = 1; _lb.tx = 0; _lb.ty = 0; }
    else { _lb.scale = 2.2; }
    renderLightboxImg();
  });
  // 滚轮缩放（桌面端）
  lb.addEventListener('wheel', e => {
    if (!active()) return;
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.15 : 0.15;
    _lb.scale = Math.max(1, Math.min(4, _lb.scale + delta));
    if (_lb.scale === 1) { _lb.tx = 0; _lb.ty = 0; }
    renderLightboxImg();
  }, { passive: false });
}
async function saveLightboxImage() {
  if (!_lb) return;
  const item = _lb.images[_lb.idx];
  const src = item.src;
  const name = (item.name || '图片.jpg').replace(/[^\w.\-]/g, '_');
  // dataURL：直接 decode 成 Blob 保存
  if (src.startsWith('data:')) {
    const m = src.match(/^data:(image\/\w+);base64,(.*)$/);
    if (!m) return toast('图片格式不支持');
    const mime = m[1], b64 = m[2];
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: mime });
    await saveBlobToLocal(name, blob);
  } else {
    // URL 图片：fetch
    try {
      const resp = await fetch(src);
      const blob = await resp.blob();
      await saveBlobToLocal(name, blob);
    } catch { toast('下载失败，可能是网络图片'); }
  }
}
async function saveBlobToLocal(filename, blob) {
  // 安卓走原生 bridge
  if (isCapApp && nativeBridge && nativeBridge.saveBinaryFile) {
    try {
      const arr = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
      const b64 = btoa(bin);
      const j = JSON.parse(nativeBridge.saveBinaryFile(filename, blob.type || 'image/jpeg', b64) || '{}');
      if (j.ok) { toast('已保存到：' + (j.path || 'Downloads')); return; }
    } catch {}
  }
  // 桌面/Web 退化
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('已触发下载');
}

// ---------- 语音气泡播放 ----------
let vbPlaying = null;
nvoice.onWavDone(() => {
  if (vbPlaying) { vbPlaying.classList.remove('vb-playing'); vbPlaying = null; }
});
function playVoiceBubble(b, voice, text) {
  if (vbPlaying === b) { nvoice.stopWav(); b.classList.remove('vb-playing'); vbPlaying = null; return; }
  if (vbPlaying) { nvoice.stopWav(); vbPlaying.classList.remove('vb-playing'); }
  const go = path => {
    vbPlaying = b;
    b.classList.add('vb-playing');
    nvoice.playWav('vb_' + Date.now(), path);
  };
  if (voice.path) go(voice.path);
  else if (text && nvoice.nativeVoiceAvailable()) {
    nvoice.synthesize(text).then(r => { voice.path = r.path; voice.ms = voice.ms || r.durationMs; go(r.path); })
      .catch(() => toast('离线语音不可用'));
  }
}

/** 她发来一条语音消息（离线合成 + 气泡，可顺带熄屏通知）。 */
async function sendVoiceMsg(text, notify = false, msgOpts = {}) {
  const r = await nvoice.synthesize(text);
  addMsg(text, 'her', true, null, { ...msgOpts, voice: { ms: r.durationMs, path: r.path } });
  if (notify) nvoice.notifyVoice('晚晚', text, r.path, r.durationMs);
  return r;
}

/** 创建链接卡片；点击后在应用内打开，而不是直接把主 WebView 导航走。 */
function buildLinkCard(url, title, desc) {
  let u;
  try {
    u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  } catch { return null; }
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  const card = document.createElement('a');
  card.className = 'link-card';
  card.href = u.href;
  card.target = '_blank';
  card.rel = 'noopener noreferrer';
  const favicon = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(u.hostname)}&sz=32`;
  const shownPath = u.pathname.length > 1 ? u.pathname.slice(0, 60) : '';
  card.innerHTML = `
    <div class="lc-head">
      <img class="lc-fav" src="${esc(favicon)}" alt="" onerror="this.style.display='none'">
      <div class="lc-title">${esc(title || u.href)}</div>
    </div>
    ${desc ? `<div class="lc-desc">${esc(desc)}</div>` : ''}
    <div class="lc-url">${esc(u.hostname + shownPath)}</div>
  `;
  card.addEventListener('click', ev => {
    ev.preventDefault();
    ev.stopPropagation();
    openWebPage(u.href, title || u.hostname);
  });
  return card;
}

/** 她发来一条链接：配文和卡片分别持久化，重开聊天后仍可点击。 */
function renderLinkCard(url, title, desc, caption) {
  if (caption) addMsg(caption, 'her', true);
  addMsg('', 'her', true, null, { link: { url, title, desc } });
}

async function shareLocation() {
  toast('正在获取定位…');
  try {
    const { lat, lon, title, addr } = await wxApi.locate();
    const loc = {
      lat, lng: lon, thumb: '',  // 国内网络屏蔽 OSM，用 CSS 渐变 + pin 占位
      title: title || '我在这里',
      addr: addr || `经纬度 ${lat.toFixed(5)}, ${lon.toFixed(5)}`,
    };
    addMsg('', 'me', true, null, { kind: 'location', location: loc });
  } catch (e) {
    toast('定位失败：' + (e?.message || '请检查权限或 GPS'));
  }
}

// ========== 媒体监听陪伴（一起听歌/看剧） ==========
let mediaSheetOff = null;
let mediaAuthInfo = { granted: true };
let mediaRemoteOff = null;
const MEDIA_STATE_TEXT = { playing: '播放中', paused: '已暂停', stopped: '已停止', unknown: '状态未知' };
const MEDIA_CTRL_LABEL = { 'play-pause': '播放/暂停', play: '播放', pause: '暂停', next: '下一个', previous: '上一个' };

function fmtMediaTime(ms) {
  if (!ms || ms < 0) return '';
  const t = Math.round(ms / 1000);
  return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0');
}

function mediaCtrlBtnsHtml(ctrlAttrPrefix, curState) {
  // 本机和远端卡片共用的控制按钮组：⏮ ▶/⏸ ⏭。通过 data-ctrl 标记目标（'local' / 'remote'）。
  const isPlaying = curState === 'playing';
  return `<div class="media-ctrl-row">
    <button class="ww-btn ghost mini" data-media-ctrl="${ctrlAttrPrefix}" data-action="previous" title="上一个">⏮</button>
    <button class="ww-btn mini" data-media-ctrl="${ctrlAttrPrefix}" data-action="play-pause" title="播放/暂停">${isPlaying ? '⏸' : '▶'}</button>
    <button class="ww-btn ghost mini" data-media-ctrl="${ctrlAttrPrefix}" data-action="next" title="下一个">⏭</button>
  </div>`;
}

function mediaSheetBodyHtml() {
  if (!mediaWatch.watchSupported()) {
    return '<div class="media-sheet"><p class="media-tip">当前环境不支持系统媒体监听。在安卓 App 或 Windows 桌面版里，她可以陪你听歌、看剧。</p></div>';
  }
  const on = mediaWatch.watchEnabled();
  const needAuth = isCapApp && mediaAuthInfo.granted === false;
  const cur = mediaWatch.currentMediaState();
  const remote = mediaWatch.remoteMediaState();
  const m = cur && cur.media;
  const r = remote && remote.media;
  const hasLink = !!(window.wanwanDesktop || (isCapApp && nativeBridge?.linkMedia));
  const isPlayingLocal = m && cur.state === 'playing';

  const localCard = m ? `
    <div class="media-now-card">
      <div class="media-art">${m.art ? `<img alt="" src="${m.art}">` : `<span>${m.kind === 'video' ? '🎬' : '🎵'}</span>`}</div>
      <div class="media-meta">
        <b class="media-title">${esc(m.title)}</b>
        <span class="media-sub">${esc([m.artist, m.album].filter(Boolean).join(' · ')) || '未知艺术家'}</span>
        <span class="media-app">${esc(m.appName)} · ${MEDIA_STATE_TEXT[cur.state] || '状态未知'}${m.duration > 0 ? ' · ' + fmtMediaTime(mediaWatch.livePosition()) + '/' + fmtMediaTime(m.duration) : ''}</span>
      </div>
      ${mediaWatch.mediaControl ? mediaCtrlBtnsHtml('local', cur.state) : ''}
    </div>`
    : '<p class="media-empty">本机没有检测到播放。打开网易云、QQ音乐、酷我，或爱优腾、B站试试看～</p>';

  const remoteCard = hasLink ? (r ? `
    <div class="media-now-card media-remote" ${remote.fromDesktop !== undefined ? '' : ''}>
      <div class="media-art"><span>${r.kind === 'video' ? '📱🎬' : '📱🎵'}</span></div>
      <div class="media-meta">
        <b class="media-title">${esc(r.title)}</b>
        <span class="media-sub">${esc([r.artist, r.album].filter(Boolean).join(' · ')) || '未知艺术家'}</span>
        <span class="media-app">${esc(r.appName)} · ${MEDIA_STATE_TEXT[remote.state] || '状态未知'}${r.duration > 0 ? ' · ' + fmtMediaTime(r.position) + '/' + fmtMediaTime(r.duration) : ''}</span>
      </div>
      ${mediaWatch.remoteMediaControl ? mediaCtrlBtnsHtml('remote', remote.state) : ''}
    </div>` : `<p class="media-empty media-remote-empty">对方设备现在没在看/听任何内容。${isElectron ? '也可以用下方按钮让电脑问一下手机当前在做啥。' : ''}</p>`) : '';

  return `
  <div class="media-sheet">
    <div class="switch-row media-switch">
      <div class="media-switch-text"><b>陪伴模式</b><small>打开后她能知道你在听什么歌、看什么剧，随时陪你聊</small></div>
      <label class="switch"><input type="checkbox" id="mediaSwitch" ${on ? 'checked' : ''}><i></i></label>
    </div>
    <div class="switch-row media-switch" ${(isCapApp || isElectron) && mediaWatch.watchSupported() ? '' : 'hidden'}>
      <div class="media-switch-text"><b>后台语音陪伴</b><small>${isElectron ? '窗口最小化到托盘后她也能听你说话，随时语音回复你（用 Windows 自带语音识别，不联网）' : 'App 在后台时她也能听你说话，随时语音回复你（常驻通知栏）'}</small></div>
      <label class="switch"><input type="checkbox" id="bgVoiceSwitch" ${isElectron ? (desktopVoice.getBgVoiceState().on ? 'checked' : '') : (store.get('bgVoiceOn', false) ? 'checked' : '')}><i></i></label>
    </div>
    <div class="media-auth" ${needAuth ? '' : 'hidden'}>
      <p>安卓需要授予<b>通知使用权</b>才能读取系统播放状态。只会获取歌名/剧名和播放状态，不读取通知内容，也不碰其他 App 的文件。</p>
      <button type="button" class="media-auth-btn" id="mediaAuthBtn">去系统设置授权</button>
    </div>
    <div class="media-now" ${on && !needAuth ? '' : 'hidden'}>
      <div class="media-section-title">📺 本机正在</div>
      ${localCard}
    </div>
    ${hasLink ? `<div class="media-remote-section" ${on && !needAuth ? '' : 'hidden'}>
      <div class="media-section-title">📱 对方设备正在${isElectron ? '（手机）' : '（电脑）'}${r ? '' : ''}</div>
      ${remoteCard}
    </div>` : ''}
    <p class="media-foot">信息来自系统媒体会话（MediaSession / SMTC），关掉开关后她不会感知任何播放。设备互联打开时会同时看到本机 + 对方状态。</p>
  </div>`;
}

function bindMediaSheetEvents() {
  const sw = $('#mediaSwitch');
  if (sw) sw.onchange = async () => {
    await mediaWatch.setWatch(sw.checked);
    toast(sw.checked ? '陪伴模式打开啦' : '陪伴模式已关');
    refreshMediaSheet();
  };
  const bgSw = $('#bgVoiceSwitch');
  if (bgSw) bgSw.onchange = async () => {
    if (isElectron) {
      const on = bgSw.checked;
      bgSw.disabled = true;
      try {
        const r = on ? await desktopVoice.startDesktopVoice() : await desktopVoice.stopDesktopVoice();
        if (r?.ok === false) {
          bgSw.checked = false;
          if (!r.error) toast(desktopVoice.describeError(''));
        } else toast(on ? '后台语音陪伴启动啦，托盘常驻，最小化也能听见你' : '后台语音陪伴已关闭');
      } catch (e) {
        bgSw.checked = false;
        toast('启动失败：' + (e?.message || e));
      } finally { bgSw.disabled = false; }
      return;
    }
    store.set('bgVoiceOn', bgSw.checked);
    if (!bgSw.checked) {
      try { nativeBridge.stopBackgroundVoice && nativeBridge.stopBackgroundVoice(); } catch {}
      toast('后台语音陪伴已关闭');
      return;
    }
    syncNativePersona();
    try {
      const r = nativeBridge.startBackgroundVoice && JSON.parse(nativeBridge.startBackgroundVoice());
      if (r && r.ok) toast('后台语音陪伴启动啦，通知栏会常驻一条');
      else { bgSw.checked = false; store.set('bgVoiceOn', false); toast('启动失败：' + (r?.msg || '未知错误')); }
    } catch (e) { bgSw.checked = false; store.set('bgVoiceOn', false); toast('启动失败：' + e.message); }
  };
  const authBtn = $('#mediaAuthBtn');
  if (authBtn) authBtn.onclick = () => {
    if (mediaWatch.openAuth()) toast('授权完回到应用，这里会自动刷新');
    else toast('打不开系统设置，请手动到通知使用权里开启');
  };

  // 本机控制按钮
  document.querySelectorAll('[data-media-ctrl="local"]').forEach(btn => {
    btn.onclick = async () => {
      const act = btn.dataset.action;
      btn.disabled = true;
      const r = await mediaWatch.mediaControl(act);
      btn.disabled = false;
      if (r?.error === 'notification-permission-required') toast('请先去设置授予通知使用权');
      else if (r?.error === 'no-active-session') toast('本机当前没有播放');
      else if (r?.ok !== false && r?.error) toast(r.error);
    };
  });
  // 远端控制按钮
  document.querySelectorAll('[data-media-ctrl="remote"]').forEach(btn => {
    btn.onclick = async () => {
      const act = btn.dataset.action;
      btn.disabled = true;
      const r = await mediaWatch.remoteMediaControl(act);
      btn.disabled = false;
      if (r?.error === 'no-online-device') toast('对方设备没连上，发不过去');
      else if (r?.ok !== false && r?.error) toast(r.error);
    };
  });
}

function refreshMediaSheet() {
  // sheet 已关闭：取消订阅，避免悬空回调
  if (!$('#mediaSwitch') && !$('#mediaAuthBtn')) {
    if (mediaSheetOff) { mediaSheetOff(); mediaSheetOff = null; }
    if (mediaRemoteOff) { mediaRemoteOff(); mediaRemoteOff = null; }
    return;
  }
  $('#sheetBody').innerHTML = mediaSheetBodyHtml();
  bindMediaSheetEvents();
}

async function openMediaSheet() {
  if (mediaSheetOff) { mediaSheetOff(); mediaSheetOff = null; }
  if (mediaRemoteOff) { mediaRemoteOff(); mediaRemoteOff = null; }
  const st = await mediaWatch.watchStatus();
  mediaAuthInfo = { granted: st.granted !== false };
  openSheet('陪伴', mediaSheetBodyHtml(), 'media-sheet-wrap');
  bindMediaSheetEvents();
  mediaSheetOff = mediaWatch.onUpdate(() => refreshMediaSheet());
  mediaRemoteOff = mediaWatch.onRemoteUpdate(() => refreshMediaSheet());
  // 刚打开 sheet 时主动问一次对方设备当前状态，media-sync relay 可能还没到
  try { await mediaWatch.refreshRemote(); refreshMediaSheet(); } catch {}
}

// —— 写/改游戏的阶段进度（由 brain.chat 的 onProgress 驱动）——
let gameStage = null; // null 表示不在写游戏；否则是 think|write|verify|repair|done
const GAME_STAGE_TEXT = {
  think: '晚晚正在想怎么改…',
  write: '晚晚正在写游戏代码…',
  verify: '晚晚在检查游戏能不能跑起来…',
  repair: '没跑通，晚晚正在改…',
  done: '写好啦！',
};
function setGameStage(stage, meta = {}) {
  gameStage = stage || null;
  const el = $('#typing');
  if (!el) return;
  const span = el.querySelector('span');
  if (span) span.textContent = gameStage ? (GAME_STAGE_TEXT[gameStage] || '晚晚正在写游戏…') : '晚晚正在输入';
  el.classList.toggle('is-game', !!gameStage);
  // 阶段变化时也确保 typing 显示（localChatBusy 此时应为 true）
  if (gameStage) el.classList.add('on');
}
function clearGameStage() {
  gameStage = null;
  const el = $('#typing');
  if (el) {
    const span = el.querySelector('span');
    if (span) span.textContent = '晚晚正在输入';
    el.classList.remove('is-game');
  }
}

function typing(on) {
  const el = $('#typing');
  if (el) el.classList.toggle('on', on);
}

function replyFor(text) {
  const t = text.toLowerCase();
  for (const rule of CHAT_RULES) {
    if (rule.k.some(k => t.includes(k.toLowerCase()))) {
      // 优先用生活引擎的组合式回复（带她今天的状态、记忆、去重）
      if (rule.id) {
        const r = life.composeReply(rule.id, text);
        if (r) { if (rule.act) r.act = rule.act; return r; }
      }
      const r = Object.assign({}, life.pickFresh(rule.r, 'rule:' + rule.k[0]) || rule.r[0]);
      if (rule.act) r.act = rule.act;
      return r;
    }
  }
  const fb = life.composeReply(null, text);
  if (fb) return fb;
  return FALLBACK[Math.floor(Math.random() * FALLBACK.length)];
}

let pendingAtts = [];
const esc = s => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function activeModelName() {
  const p = brain.getApi();
  return p && p.model ? (p.name || p.model) : '本地';
}

// 附件能力变化时同步「＋」面板里 拍照/相册/视频/文件 的可用状态
function syncAttBar() {
  const capCfg = brain.getApi();
  const caps = capCfg.caps || {};
  const ready = brain.profileReady(capCfg);
  const show = { image: ready && !!caps.image, video: ready && !!(caps.video && caps.image), file: ready && !!caps.file };
  $$('#plusPanel [data-plus]').forEach(b => {
    const k = b.dataset.plus;
    const need = k === 'camera' || k === 'album' ? 'image' : k === 'video' ? 'video' : k === 'file' ? 'file' : '';
    if (need) b.classList.toggle('off', !show[need]);
  });
}

// 输入条布局保持固定：按钮不随内容出现/消失，输入框超宽自动换行增高
function syncComposer() {
  const inp = $('#chatInput');
  if (!inp || inp.tagName !== 'TEXTAREA') return;
  inp.style.height = 'auto';
  inp.style.height = Math.min(inp.scrollHeight, 96) + 'px';
  // textarea 增高后 chat-scroll 可用空间被压缩，最后一条消息可能被 composer 遮挡，
  // 等 flex 布局稳定后补一次滚到底
  const sc = $('#chatScroll');
  if (sc) requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}

function plusLabels() {
  const m = $('#plusModelName'); if (m) m.textContent = '模型 · ' + activeModelName();
}

// 微信风格简洁线性图标（stroke 描边，跟随文字颜色）
const SVG_ATTR = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
const ICON = {
  mic: `<svg ${SVG_ATTR}><path d="M12 3.2a3 3 0 0 1 3 3v4.6a3 3 0 0 1-6 0V6.2a3 3 0 0 1 3-3z"/><path d="M5.6 11.2a6.4 6.4 0 0 0 12.8 0"/><path d="M12 17.6V21M8.6 21h6.8"/></svg>`,
  keyboard: `<svg ${SVG_ATTR}><rect x="2.6" y="7.6" width="18.8" height="10.8" rx="2.4"/><path d="M6.2 11h.01M9.7 11h.01M13.2 11h.01M16.7 11h.01M6.2 14.2h.01M9.7 14.2h.01M13.2 14.2h.01M16.7 14.2h.01M8.4 17h7.2"/></svg>`,
  smile: `<svg ${SVG_ATTR}><circle cx="12" cy="12" r="8.8"/><path d="M8.4 14.2a4.6 4.6 0 0 0 7.2 0"/><path d="M9.2 9.4v.6M14.8 9.4v.6"/></svg>`,
  plus: `<svg ${SVG_ATTR}><path d="M12 5.2v13.6M5.2 12h13.6"/></svg>`,
  camera: `<svg ${SVG_ATTR}><path d="M4.2 8h2.9l1.7-2.4h6.4L16.9 8h2.9a1.6 1.6 0 0 1 1.6 1.6v7.6a1.6 1.6 0 0 1-1.6 1.6H4.2a1.6 1.6 0 0 1-1.6-1.6V9.6A1.6 1.6 0 0 1 4.2 8z"/><circle cx="12" cy="13.2" r="3.2"/></svg>`,
  album: `<svg ${SVG_ATTR}><rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.4"/><circle cx="8.6" cy="9.6" r="1.5"/><path d="M4.2 16.8l4.6-4.2 3.9 3.4 3.4-2.9 3.7 3.7"/></svg>`,
  video: `<svg ${SVG_ATTR}><rect x="3.2" y="6.2" width="12.6" height="11.6" rx="2.4"/><path d="M15.8 10.6l5-2.9v8.6l-5-2.9z"/></svg>`,
  file: `<svg ${SVG_ATTR}><path d="M13.8 3.4H7.4a1.7 1.7 0 0 0-1.7 1.7v13.8a1.7 1.7 0 0 0 1.7 1.7h9.2a1.7 1.7 0 0 0 1.7-1.7V7.8z"/><path d="M13.8 3.4v4.4h4.5M9.2 12.8h5.6M9.2 16.2h3.8"/></svg>`,
  phone: `<svg ${SVG_ATTR}><path d="M6.8 3.6c.9 0 1.7.6 2 1.5l.8 2.6c.2.8-.1 1.6-.7 2.1l-1 1a12.9 12.9 0 0 0 5.3 5.3l1-1c.5-.6 1.3-.9 2.1-.7l2.6.8c.9.3 1.5 1.1 1.5 2v1.4c0 1-.9 1.9-2 1.8C10.3 19.8 4.2 13.7 3.5 5.6c-.1-1.1.7-2 1.8-2z"/></svg>`,
  chip: `<svg ${SVG_ATTR}><rect x="7.2" y="7.2" width="9.6" height="9.6" rx="2"/><path d="M10 3.4V7M14 3.4V7M10 17v3.6M14 17v3.6M3.4 10H7M3.4 14H7M17 10h3.6M17 14h3.6"/></svg>`,
  person: `<svg ${SVG_ATTR}><circle cx="12" cy="8.4" r="3.8"/><path d="M4.9 20.2a7.6 7.6 0 0 1 14.2 0"/></svg>`,
  speaker: `<svg ${SVG_ATTR}><path d="M4.2 9.4v5.2h3.4l4.6 3.8V5.6L7.6 9.4z"/><path d="M15.4 9.2a4 4 0 0 1 0 5.6M17.9 6.7a7.5 7.5 0 0 1 0 10.6"/></svg>`,
  location: `<svg ${SVG_ATTR}><path d="M12 21.8s-6.8-6.2-6.8-11.2a6.8 6.8 0 0 1 13.6 0c0 5-6.8 11.2-6.8 11.2z"/><circle cx="12" cy="10.6" r="2.6"/></svg>`,
  quote: `<svg ${SVG_ATTR}><path d="M7 7h3v4H7c0 2 1 3 3 3"/><path d="M14 7h3v4h-3c0 2 1 3 3 3"/></svg>`,
  trash: `<svg ${SVG_ATTR}><path d="M3.4 6h17.2"/><path d="M8.2 6V4.6a1.4 1.4 0 0 1 1.4-1.4h4.8a1.4 1.4 0 0 1 1.4 1.4V6"/><path d="M6.6 6.4l1 12.2a1.6 1.6 0 0 0 1.6 1.4h5.6a1.6 1.6 0 0 0 1.6-1.4l1-12.2"/></svg>`,
  broom: `<svg ${SVG_ATTR}><path d="M14 4.6a2.8 2.8 0 0 1 4 4L7.4 19.2l-3.6-3.6z"/><path d="M7.4 19.2l-.8 1.4a1.2 1.2 0 0 0 1.6-1.6z"/></svg>`,
  chevronL: `<svg ${SVG_ATTR}><path d="m15 6-6 6 6 6"/></svg>`,
  chevronR: `<svg ${SVG_ATTR}><path d="m9 6 6 6-6 6"/></svg>`,
  download: `<svg ${SVG_ATTR}><path d="M12 3.4v11.2"/><path d="m7.6 10.4 4.4 4.4 4.4-4.4"/><path d="M4.2 17v2a1.6 1.6 0 0 0 1.6 1.6h12.4A1.6 1.6 0 0 0 19.8 19v-2"/></svg>`,
  bell: `<svg ${SVG_ATTR}><path d="M18 8a6 6 0 1 0-12 0c0 6-2 7-2 7h16s-2-1-2-7"/><path d="M10.3 20.5a2 2 0 0 0 3.4 0"/></svg>`,
  music: `<svg ${SVG_ATTR}><path d="M9 18V6.4l9-1.6v11"/><circle cx="6.6" cy="18" r="2.6"/><circle cx="15.6" cy="15.8" r="2.6"/></svg>`,
  box: `<svg ${SVG_ATTR}><path d="M3.6 8.2 12 4l8.4 4.2v7.6L12 20l-8.4-4.2z"/><path d="M3.6 8.2 12 12.4l8.4-4.2M12 12.4V20"/></svg>`,
  window: `<svg ${SVG_ATTR}><rect x="3.4" y="4.6" width="17.2" height="14.8" rx="2.4"/><path d="M3.4 9.2h17.2"/></svg>`,
  gear: `<svg ${SVG_ATTR}><circle cx="12" cy="12" r="3.1"/><path d="M19.1 14.3a7.7 7.7 0 0 0 0-4.6l1.8-1.3-1.9-3.3-2.1.8a7.5 7.5 0 0 0-3.9-2.3L12.7 1.4h-1.4l-.3 2.2a7.5 7.5 0 0 0-3.9 2.3l-2.1-.8L3.1 8.4l1.8 1.3a7.7 7.7 0 0 0 0 4.6l-1.8 1.3 1.9 3.3 2.1-.8a7.5 7.5 0 0 0 3.9 2.3l.3 2.2h1.4l.3-2.2a7.5 7.5 0 0 0 3.9-2.3l2.1.8 1.9-3.3z"/></svg>`,
  heart: `<svg ${SVG_ATTR}><path d="M12 20.2S3.8 15.4 3.8 9.6a4.4 4.4 0 0 1 8.2-2.3 4.4 4.4 0 0 1 8.2 2.3c0 5.8-8.2 10.6-8.2 10.6z"/></svg>`,
  link: `<svg ${SVG_ATTR}><path d="M10.2 13.8a3.6 3.6 0 0 0 5.1 0l2.6-2.6a3.6 3.6 0 0 0-5.1-5.1L11.4 7.5"/><path d="M13.8 10.2a3.6 3.6 0 0 0-5.1 0l-2.6 2.6a3.6 3.6 0 0 0 5.1 5.1l1.4-1.4"/></svg>`,
  sun: `<svg ${SVG_ATTR}><circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2M12 19.2v2M2.8 12h2M19.2 12h2M5.4 5.4 6.9 6.9M17.1 17.1l1.5 1.5M18.6 5.4 17.1 6.9M6.9 17.1 5.4 18.6"/></svg>`,
};

const EMOJIS = ['😀','😂','🥰','😍','😘','🤗','😊','😉','😌','🤔','😏','😳','🥺','😢','😭','😤','😡','🙄','😅','🤣','🙂','😇','🤩','😜','🤭','😬','😮','🙃','😎','🥳','😋','🤤','👍','👏','🙏','💪','❤️','💔','💕','🌹','🎂','🎉','✨','🔥','💯','🍚','☕','🌙','⭐','🐱','🐶','🌸','🍉','🧸'];

async function addPhoto() {
  if (pendingAtts.length >= 6) return toast('一次最多带 6 个附件');
  const files = await pickFiles('image/*', false, 'environment');
  if (!files.length) return;
  const f = files[0];
  if (f.size > 15 * 1024 * 1024) return toast('照片超过 15MB，太大了');
  toast('正在处理照片…');
  try {
    pendingAtts.push(await imageAttachment(f));
    renderAttPreview();
    syncComposer();
  } catch (e) { toast(String((e && e.message) || e)); }
}

function openChat() {
  openSheet('林晚', `
    <div class="chat">
      <div class="chat-bar">
        <span class="chat-net" id="chatNet">${brain.anyModelReady() ? 'AI 在线' : '本地'}</span>
      </div>
      <div class="model-picker" id="modelPicker" hidden></div>
      <div class="chat-scroll" id="chatScroll"></div>
      <div class="typing" id="typing"><i></i><i></i><i></i><span>晚晚正在输入</span></div>
      <div class="att-preview" id="attPreview" hidden></div>
      <form class="composer" id="composer">
        <button type="button" class="comp-ico" id="voiceModeBtn" aria-label="语音输入">${ICON.mic}</button>
        <textarea id="chatInput" placeholder="和晚晚说点什么…" rows="1" enterkeyhint="send"></textarea>
        <button type="button" class="talk-hold" id="talkHoldBtn" hidden>按住 说话</button>
        <button type="button" class="comp-ico" id="emojiBtn" aria-label="表情">${ICON.smile}</button>
        <button type="button" class="comp-ico" id="plusBtn" aria-label="更多功能">${ICON.plus}</button>
      </form>
      <div class="plus-panel" id="plusPanel" hidden>
        <button type="button" data-plus="camera"><i>${ICON.camera}</i><span>拍照</span></button>
        <button type="button" data-plus="album"><i>${ICON.album}</i><span>相册</span></button>
        <button type="button" data-plus="video"><i>${ICON.video}</i><span>视频</span></button>
        <button type="button" data-plus="file"><i>${ICON.file}</i><span>文件</span></button>
        <button type="button" data-plus="location"><i>${ICON.location}</i><span>位置</span></button>
        <button type="button" data-plus="call"><i>${ICON.phone}</i><span>通话</span></button>
        <button type="button" data-plus="model"><i>${ICON.chip}</i><span id="plusModelName">模型</span></button>
      </div>
      <div class="emoji-panel" id="emojiPanel" hidden></div>
      <div class="voice-float" id="voiceFloat" hidden><b>正在听…</b><span>松开发送，上滑取消</span></div>
    </div>`, 'chat-sheet');
  setTimeout(() => {
    if (!chatLog.length) chatLog.push({ text: '嗯，我在。想说什么都可以。', who: 'her' });
    chatLog.forEach((m, i) => addMsg(m.text, m.who, false, m.atts, { voice: m.voice, kind: m.kind, recordingId: m.recordingId, callId: m.callId, recordingSaved: m.recordingSaved, audioAvailable: m.audioAvailable, location: m.location, link: m.link, quote: m.quote, tg: m.tg, localFallback: m.localFallback, fallbackReason: m.fallbackReason, _restoreIdx: i }));
    syncAttBar();
    plusLabels();
    renderAttPreview();
    var form = $('#composer');
    var inp = $('#chatInput');
    var hold = $('#talkHoldBtn');
    var vFloat = $('#voiceFloat');
    var send = text => {
      var atts = pendingAtts;
      if (!text.trim() && !atts.length) return;
      pendingAtts = [];
      renderAttPreview();
      sendToHer(text.trim(), atts);
    };
    form.onsubmit = ev => {
      ev.preventDefault();
      send(inp.value);
      inp.value = '';
      inp.blur();
      syncComposer();
    };
    inp.oninput = syncComposer;
    // 从小游戏退出后，安卓 WebView 偶发"点输入框却不聚焦、键盘不弹"。点击时若没聚焦就显式聚焦一次兜底
    inp.addEventListener('pointerup', () => { if (document.activeElement !== inp) inp.focus(); });
    var doSend = () => {
      if (typeof form.requestSubmit === 'function') form.requestSubmit();
      else form.dispatchEvent(new Event('submit', { cancelable: true }));
    };
    inp.onkeydown = ev => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        doSend();
      }
    };
    if ('beforeinput' in window) {
      inp.addEventListener('beforeinput', ev => {
        if (ev.inputType === 'insertLineBreak' && !ev.shiftKey && !ev.isComposing) {
          ev.preventDefault();
          doSend();
        }
      });
    }

    var hidePanels = except => {
      ['#plusPanel', '#emojiPanel', '#modelPicker'].forEach(s => { if (s !== except) $(s).hidden = true; });
    };
    var togglePanel = sel => {
      var el = $(sel), was = el.hidden;
      hidePanels(sel);
      el.hidden = !was;
      // panel 高度变化后，聊天区域空间变了，消息需要重新滚到底
      requestAnimationFrame(() => {
        var sc = $('#chatScroll'); if (sc) sc.scrollTop = sc.scrollHeight;
      });
    };
    $('#plusBtn').onclick = () => togglePanel('#plusPanel');
    $('#emojiBtn').onclick = () => togglePanel('#emojiPanel');
    form.parentElement.addEventListener('touchend', ev => {
      var btn = ev.target.closest('button');
      if (btn) { ev.preventDefault(); btn.click(); }
    }, { passive: false });

    $('#emojiPanel').innerHTML = EMOJIS.map(e => `<button type="button">${e}</button>`).join('');
    $$('#emojiPanel button').forEach(b => {
      b.onclick = () => {
        var s = inp.selectionStart ?? inp.value.length;
        var t = inp.selectionEnd ?? s;
        inp.value = inp.value.slice(0, s) + b.textContent + inp.value.slice(t);
        inp.focus();
        inp.setSelectionRange(s + b.textContent.length, s + b.textContent.length);
        syncComposer();
      };
    });

    var picker = $('#modelPicker');
    var renderPicker = () => {
      var list = brain.getProfiles();
      picker.innerHTML = (list.length
        ? list.map(p => `<button data-pick="${p.id}" class="${p.id === (brain.getActiveId()) ? 'on' : ''}"><b>${esc(p.name || p.model)}</b><span>${esc(p.model)}</span></button>`).join('')
        : '<p class="picker-empty">还没配模型，现在用的是本地规则回复。</p>')
        + '<button data-pick-manage>管理模型…</button>';
      $$('#modelPicker [data-pick]').forEach(b => {
        b.onclick = () => {
          brain.setActiveId(b.dataset.pick);
        syncNativePersona();
          $('#chatNet').textContent = brain.anyModelReady() ? 'AI 在线' : '本地';
          plusLabels();
          syncAttBar();
          picker.hidden = true;
          toast('换成 ' + activeModelName() + ' 了');
        };
      });
      $('#modelPicker [data-pick-manage]').onclick = () => { picker.hidden = true; openSettings('ai'); };
    };

    $$('#plusPanel [data-plus]').forEach(b => {
      b.onclick = () => {
        var k = b.dataset.plus;
        if (k === 'model') {
          var was = picker.hidden;
          hidePanels('#modelPicker');
          if (was) { renderPicker(); picker.hidden = false; }
          return;
        }
        $('#plusPanel').hidden = true;
        var capCfg = brain.getApi();
        var caps = capCfg.caps || {};
        var need = k === 'camera' || k === 'album' ? 'image' : k === 'video' ? 'video' : k === 'file' ? 'file' : '';
        const capOk = need === 'video' ? (caps.video && caps.image) : caps[need];
        if (need && (!brain.profileReady(capCfg) || !capOk)) {
          toast(need === 'image' ? '当前模型不支持图片' : need === 'video' ? '当前模型不支持视频' : '当前模型不支持文件');
          return;
        }
        if (k === 'camera') addPhoto();
        else if (k === 'album') addAttachments('image');
        else if (k === 'video') addAttachments('video');
        else if (k === 'file') addAttachments('file');
        else if (k === 'call') startCallFlow();
        else if (k === 'location') {
          shareLocation();
        }
      };
    });

    var voiceMode = false, holding = false, downY = 0;
    $('#voiceModeBtn').onclick = () => {
      if (!nvoice.voiceInputAvailable()) { toast('此环境暂不支持语音输入'); return; }
      voiceMode = !voiceMode;
      inp.hidden = voiceMode;
      hold.hidden = !voiceMode;
      $('#voiceModeBtn').innerHTML = voiceMode ? ICON.keyboard : ICON.mic;
      $('#voiceModeBtn').classList.toggle('on', voiceMode);
      if (!voiceMode) { holding = false; hold.classList.remove('on'); vFloat.hidden = true; }
    };
    var endHold = cancel => {
      if (!holding) return;
      holding = false;
      hold.classList.remove('on', 'cancel');
      if (cancel) { nvoice.cancelVoiceInput(); vFloat.hidden = true; }
      else nvoice.stopVoiceInput();
    };
    hold.addEventListener('pointerdown', e => {
      e.preventDefault();
      var r = nvoice.startVoiceInput();
      if (!r.ok) {
        toast(r.error === 'need-record-audio-permission' ? '请先允许麦克风权限'
          : r.error === 'no-microphone' ? '没检测到可用的麦克风'
          : r.error === 'no-speech-api' ? '语音识别在这个环境里不可用'
          : r.error === 'model-not-ready' ? '先下载离线语音模型（设置 → 离线语音）'
          : r.error === 'in-call' ? '通话中不能用语音输入' : '语音输入启动失败');
        return;
      }
      holding = true; downY = e.clientY;
      hold.classList.add('on');
      vFloat.querySelector('b').textContent = '正在听…';
      vFloat.querySelector('span').textContent = '松开发送，上滑取消';
      vFloat.hidden = false;
    });
    hold.addEventListener('pointermove', e => {
      if (!holding) return;
      var cancel = downY - e.clientY > 80;
      hold.classList.toggle('cancel', cancel);
      vFloat.querySelector('span').textContent = cancel ? '松开手指，取消发送' : '松开发送，上滑取消';
    });
    hold.addEventListener('pointerup', e => { if (holding) endHold(downY - e.clientY > 80); });
    hold.addEventListener('pointercancel', () => endHold(true));
    nvoice.onVoiceInputEvent((type, text) => {
      if (type === 'partial') { if (!vFloat.hidden) vFloat.querySelector('b').textContent = text || '正在听…'; }
      else if (type === 'error') {
        holding = false; hold.classList.remove('on', 'cancel'); vFloat.hidden = true;
        var err = String(text || '');
        toast(err === 'need-record-audio-permission' ? '请先允许麦克风权限'
          : err === 'no-microphone' ? '没检测到可用的麦克风'
          : err === 'no-speech' ? '没听清，再说一遍？'
          : '语音识别出错了');
      } else {
        vFloat.hidden = true;
        var t = String(text || '').trim();
        if (t) { inp.value = t; send(t); inp.value = ''; syncComposer(); }
        else toast('没听清，再说一遍？');
      }
    });

    // ---- 键盘弹出/收起 + 窗口 resize 时补一次滚到底 ----
    // 安卓 WebView 用 visualViewport，桌面/旧系统 fallback 到 window.resize
    var scrollToBottomSoon = () => {
      var sc = $('#chatScroll');
      if (!sc) return;
      // 两次 rAF：等 flex 布局完全稳定后再读 scrollHeight
      requestAnimationFrame(() => requestAnimationFrame(() => {
        sc.scrollTop = sc.scrollHeight;
      }));
    };
    var _vvResize = scrollToBottomSoon;
    var _winResize = scrollToBottomSoon;
    var _vv = window.visualViewport;
    if (_vv) _vv.addEventListener('resize', _vvResize);
    window.addEventListener('resize', _winResize);
    // 同步到全局清理钩子
    _chatCleanup = () => {
      if (_vv) _vv.removeEventListener('resize', _vvResize);
      window.removeEventListener('resize', _winResize);
    };
  }, 70);
}

function renderAttPreview() {
  const wrap = $('#attPreview');
  if (!wrap) return;
  wrap.innerHTML = '';
  wrap.hidden = !pendingAtts.length;
  pendingAtts.forEach((a, i) => {
    const item = document.createElement('div');
    item.className = 'att-item';
    if (a.thumb) {
      const img = document.createElement('img');
      img.src = a.thumb;
      img.alt = a.name;
      item.appendChild(img);
    }
    const label = document.createElement('span');
    label.textContent = a.kind === 'video' ? `${a.name} · ${a.frames.length} 帧` : a.name;
    item.appendChild(label);
    const x = document.createElement('button');
    x.type = 'button';
    x.textContent = '×';
    x.setAttribute('aria-label', '移除附件');
    x.onclick = () => { pendingAtts.splice(i, 1); renderAttPreview(); };
    item.appendChild(x);
    wrap.appendChild(item);
  });
  syncComposer();
}

async function addAttachments(kind) {
  if (pendingAtts.length >= 6) return toast('一次最多带 6 个附件');
  const accept = kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : FILE_ACCEPT;
  const files = await pickFiles(accept, true);
  for (const f of files.slice(0, 6 - pendingAtts.length)) {
    const maxMB = kind === 'image' ? 15 : kind === 'video' ? 80 : 20;
    if (f.size > maxMB * 1024 * 1024) { toast(`${f.name} 超过 ${maxMB}MB，太大了`); continue; }
    toast('正在处理 ' + f.name + '…');
    try {
      const a = kind === 'image' ? await imageAttachment(f) : kind === 'video' ? await videoAttachment(f) : await fileAttachment(f);
      pendingAtts.push(a);
      renderAttPreview();
    } catch (e) { toast(String((e && e.message) || e)); }
  }
}

// ---------- 双向语音通话 ----------
async function startCallFlow() {
  if (!nvoice.nativeVoiceAvailable()) { toast('通话功能目前只在安卓端可用'); return; }
  const st = nvoice.voiceStatus();
  if (!st.ttsReady || !st.asrReady) { toast('先下载离线语音模型（设置 → 语音与通话）'); openSettings('voice'); return; }
  const cfg = brain.getCallConfig();
  if (!cfg) { toast('还没配 AI 模型，通话需要她有个脑子'); openSettings('ai'); return; }
  const r = nvoice.startCall(cfg);
  if (!r.ok) toast(r.error === 'need-record-audio-permission' ? '请先允许麦克风权限' : '发起通话失败：' + (r.error || ''));
}

// 通话记录：设置入口返回设置；聊天气泡进入时返回聊天。
function openCallRecords(opts = {}) {
  const fromChat = !!opts.fromChat || $('#sheet')?.classList.contains('chat-sheet');
  const closeToOrigin = () => {
    if (fromChat) openChat();
    else openSettings();
  };
  _callRecordsCtl = openCallRecordsPage({
    openSheet,
    closeSheet,
    toast,
    esc: window.esc || (s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))),
    onExit: closeToOrigin,
  }, opts.id || '');
  _sheetBackHandler = () => {
    if (!_callRecordsCtl) return false;
    return _callRecordsCtl.back();
  };
}

// 原生通话结束回推：写通话记录气泡，并把内容回填进聊天记忆
window.__wanwanCallEnded = o => {
  try {
    if (PET_ONLY) return; // 通话记录只写进主界面聊天
    const sec = o.durationSec || 0;
    if (o.answered && sec > 0) {
      const rid = o.recordingId ? String(o.recordingId) : '';
      // 原生可能在保存前后各推一次同一通电话：第二次只更新保存状态，不重复写聊天/记忆。
      const existing = rid ? chatLog.find(m => m && m.kind === 'call' && m.recordingId === rid) : null;
      if (existing) {
        if (o.recordingSaved != null) existing.recordingSaved = !!o.recordingSaved;
        if (o.audioAvailable != null) existing.audioAvailable = !!o.audioAvailable;
        persistChat();
        return;
      }
      addMsg('通话 · ' + Math.floor(sec / 60) + '分' + (sec % 60) + '秒', 'her', true, null, {
        kind: 'call', recordingId: o.recordingId, callId: o.callId,
        recordingSaved: o.recordingSaved, audioAvailable: o.audioAvailable,
      });
      for (const t of (o.transcript || []).slice(-8)) {
        // 过滤原生侧旧版本可能残留的 "null" 脏文本
        const q = t.q && t.q !== 'null' ? String(t.q).trim() : '';
        const a = t.a && t.a !== 'null' ? String(t.a).trim() : '';
        if (q) chatLog.push({ text: q, who: 'me' });
        if (a) chatLog.push({ text: a, who: 'her' });
      }
      persistChat();
      life.note('call');
    }
  } catch {}
};

// ---------- 主动引擎心跳（原生闹钟 30~60 分钟推一次） ----------
// 主界面和浮窗两个 WebView 都会收到，用 localStorage 时间戳去重，只让一个执行
function tickOnce(key, windowMs) {
  const now = Date.now();
  let last = 0;
  try { last = parseInt(localStorage.getItem('wwp-' + key) || '0', 10); } catch {}
  if (now - last < windowMs) return false;
  try { localStorage.setItem('wwp-' + key, String(now)); } catch {}
  return true;
}
window.__wanwanTick = async () => {
  try {
    // 悬浮窗页面不占 tickOnce 的坑；只有专门的隐藏后台承载页（?mode=pet&bg=1）才执行主动心跳
    if (PET_ONLY && !BG_WEBVIEW_HOST) return;
    if (!tickOnce('tick-at', 25000)) return;
    const hour = new Date().getHours();
    if (hour < 9 || hour >= 23) return; // 深夜白天各按规则安静
    const isCap = isCapApp && nativeBridge && nvoice && nvoice.nativeVoiceAvailable() && nativeEngineReady();
    const st = isCap ? nvoice.voiceStatus() : null;
    const r = Math.random();
    // 条件不满足就降级到纯文字通知，不再静默跳过
    if (r < 0.45) {
      // 语音（需要 TTS ready）
      if (isCap && st.ttsReady) {
        const msg = await brain.proactiveChat('想他了，发条语音');
        if (msg) {
          sendVoiceMsg(msg.t, true).catch(() => { nativeBridge.notify('晚晚', msg.t); });
          pet && pet.setExpression(msg.e, 4000);
        }
      } else {
        const msg = await brain.proactiveChat('想他了，发条语音');
        if (msg) { nativeBridge && nativeBridge.notify('晚晚', msg.t); addMsg(msg.t, 'her'); }
      }
    } else if (r < 0.75) {
      // 自拍（需要 3D + savePhoto）
      if (isCap && st.ttsReady && avatarMode === '3d' && pet3d && pet3d.snapshot) {
        const shot = pet3d.snapshot();
        const msg = await brain.proactiveChat('拍了张自拍发给他');
        if (msg && shot) {
          const saved = nvoice.savePhoto(shot);
          if (saved.ok) nvoice.notifyPicture('晚晚', msg.t, saved.path);
          addMsg(msg.t, 'her', true, null, { photo: shot });
        } else if (msg) {
          nativeBridge.notify('晚晚', msg.t); addMsg(msg.t, 'her');
        }
      } else {
        const msg = await brain.proactiveChat('拍了张自拍发给他');
        if (msg) { nativeBridge && nativeBridge.notify('晚晚', msg.t); addMsg(msg.t, 'her'); }
      }
    } else if (r < 0.85) {
      // 纯文字通知（全平台都能发）
      const msg = await brain.proactiveChat('随口关心他一下');
      if (msg) { nativeBridge && nativeBridge.notify('晚晚', msg.t); addMsg(msg.t, 'her'); }
    } else if (r < 0.92) {
      // 文件：写一段文字保存成 txt
      const msg = await brain.proactiveChat('写一段想要保存成 txt 发给他的文字，可以是情书、清单、日记或者随便一段心里话，控制在 150 字以内');
      const content = (msg && msg.t) || '想你了，写了这段话给你，存着慢慢看~';
      const now = new Date();
      const fname = `晚晚给你的_${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}.txt`;
      addMsg(content, 'her', true, [{ kind: 'file', name: fname, text: content }]);
      nativeBridge && nativeBridge.notify(`晚晚 · ${fname}`, content);
    } else {
      // 打电话（需要 ASR ready + 6 小时间隔）
      const lastCall = store.get('lastCallAt', 0);
      if (isCap && st && st.asrReady && Date.now() - lastCall > 6 * 3600 * 1000) {
        const cfg = brain.getCallConfig();
        if (cfg && nvoice.incomingCall(cfg).ok) store.set('lastCallAt', Date.now());
      } else if (!isCap || !st || !st.asrReady) {
        // ASR 没 ready → 降级成"想打给你"的文字
        const msg = await brain.proactiveChat('想打个电话给他，但现在不太方便，发句话说一下吧');
        if (msg) { nativeBridge && nativeBridge.notify('晚晚', msg.t); addMsg(msg.t, 'her'); }
      }
    }
  } catch (e) { console.error('[tick] err', e); }
};

async function sendToHer(text, atts = []) {
  life.note('chat');
  const meta = atts.map(a => ({ kind: a.kind, name: a.name, thumb: a.thumb }));
  const quote = _pendingQuote ? { ..._pendingQuote } : null;
  _pendingQuote = null; renderQuoteBar();
  addMsg(text, 'me', true, meta, quote ? { quote } : {});
  if (atts.length && !brain.canHandleAttachments(brain.getApi(), atts)) {
    toast('当前模型未启用这类附件能力，可在设置 → AI 模型 → 编辑模型里开启或换模型');
  }
  setLocalChatBusy(true);
  const skillCommand = skills.findSkillByCommand(text);
  const learned = skillCommand?.skill ? 0 : brain.learnFromUser(text);
  const lr = skillCommand?.skill ? null : localCommand(text, {
    hasAtts: atts.length > 0,
    openOutfits: () => setTimeout(openOutfits, 400),
    openFeed: () => setTimeout(feed, 400),
    setMini: on => setMini(!!on),
    setReminder: r => scheduleLocalReminder(r),
    addDaily: r => addDailyReminder(r),
    removeLastDaily: () => {
      for (let i = REMINDERS.length - 1; i >= 0; i--) {
        if (String(REMINDERS[i].key).startsWith('u')) {
          const [gone] = REMINDERS.splice(i, 1);
          saveReminders();
          return { t: `好，把「${gone.title}」那条提醒删掉了。`, e: 'neutral' };
        }
      }
      return { t: '你没让我加过每日提醒呀，列表里只有我固定的那几条。', e: 'think' };
    },
    setScene: id => setScene(id),
    knock: () => knockOnGlass(),
  });
  if (lr) {
    setLocalChatBusy(false);
    addMsg(lr.t);
    say(lr.t, lr.e, 5200);
    pop();
    return;
  }
  // 写/改游戏时，把阶段进度推到"正在输入"气泡，并在结束时弹通知（离开页面也知道结果）
  let gameWriteActivity = false; // 真正动过笔（write/verify/repair/done），区别于仅"想了一下"
  let gameDoneSeen = false;
  let r = await brain.chat(text, chatLog.slice(0, -1), atts, {
    onProgress: (stage, meta) => {
      if (stage === 'write' || stage === 'verify' || stage === 'repair' || stage === 'done') gameWriteActivity = true;
      if (stage === 'done') gameDoneSeen = true;
      setGameStage(stage, meta);
    },
  });
  let msgOpts = {};
  if (!r || (!r.t && (r.modelError || r.errorCode))) {
    const reason = String((r && r.errorLabel
      ? r.errorLabel + (r.errorDetail ? '：' + r.errorDetail : '')
      : (r && r.modelError ? r.modelError : '模型未配置或未返回')) || '未知原因').replace(/\s+/g, ' ').slice(0, 120);
    try { console.warn('[chat] model failed, local fallback:', r && r.errorCode, r && r.errorDetail || ''); } catch {}
    await new Promise(res => setTimeout(res, 400 + Math.random() * 700));
    r = { ...replyFor(text), localFallback: true, fallbackReason: reason };
    msgOpts = { localFallback: true, fallbackReason: reason };
    toast(`模型没有正常回应（${reason}），先用本地兜底回复`);
  } else if (r && r.t && r.modelError) {
    // 模型报错但已给出明确说明（工具循环未收尾、上下文超限、请求失败等），让用户看得见原因
    toast(String(r.errorLabel || r.t).slice(0, 80));
  }
  setLocalChatBusy(false);
  // 写/改游戏结束：发一条明确通知（成功/失败），并收掉阶段提示
  if (gameWriteActivity) {
    const failed = !!(r && r.gameFailed) || (!gameDoneSeen && !!(r && (r.modelError || r.errorCode)));
    try {
      notify('晚晚 · 写游戏', failed
        ? '这次没跑通，我把没通过的版本丢掉了，柜子里原来的还在~'
        : '游戏写好啦，去柜子里点开玩玩看~', 'wanwan-game');
    } catch {}
    setTimeout(clearGameStage, 800);
  } else if (gameStage) {
    // 只识别到意图但实际没动笔，也要收掉阶段提示
    setTimeout(clearGameStage, 500);
  }
  const voiceMsgOn = store.get('voiceMsg', false) && nvoice.nativeVoiceAvailable() && nativeEngineReady();
  if (voiceMsgOn) {
    // 回复变成微信式语音气泡，点击才播；合成失败退回普通文字气泡
    sendVoiceMsg(r.t, false, msgOpts).catch(() => addMsg(r.t, 'her', true, null, msgOpts));
    say(r.t, r.e, 5200, { noVoice: true });
  } else {
    addMsg(r.t, 'her', true, null, msgOpts);
    say(r.t, r.e, 5200);
  }
  pop();
  if (r.truncated) toast('本地模型回复被截断；请调大 PocketPal 上下文/输出上限，或减少历史消息');
  if (learned) toast('她记住了 ' + learned + ' 件关于你的事');
  if (!skillCommand?.skill) brain.learnFromChat(chatLog).then(n => {
    if (n) toast('她记住了 ' + n + ' 件关于你的事');
    syncNativePersona();
  });
  if (r.act === 'outfits') setTimeout(openOutfits, 600);
  if (r.act === 'schedule') setTimeout(openSchedule, 600);
}

// ---------- outfits ----------
// ---------- 换装：横向可滚动卡片 + CSS scroll-snap，一张卡点一次就穿上 ----------
function _openOutfitStrip({ items, currentId, renderCard, onPick }) {
  if (_owCleanup) { _owCleanup(); _owCleanup = null; }
  const startIndex = Math.max(0, items.findIndex(o => o.id === currentId));
  const hint = DESKTOP_APP ? '拖动 / 滚轮 / 箭头浏览，点一下就穿上' : '左右滑动浏览，点一下就穿上';
  openSheet('换装', `
    <div class="ow-strip">
      <div class="ow-head">
        <p class="ow-hint">${hint}</p>
        <div class="ow-nav">
          <button class="ow-nav-btn" id="owPrev" type="button" aria-label="上一件">‹</button>
          <button class="ow-nav-btn" id="owNext" type="button" aria-label="下一件">›</button>
        </div>
      </div>
      <div class="ow-scroll" id="owScroll">
        ${items.map((o, i) => renderCard(o, o.id === currentId)).join('')}
      </div>
      <div class="ow-dots" id="owDots">${items.map((_, i) => `<i data-i="${i}"></i>`).join('')}</div>
    </div>
  `, 'outfit-sheet');
  document.body.classList.add('ow-open');

  const scroll = $('#owScroll');
  const cards = [...scroll.children];
  const dotEls = [...$('#owDots').children];
  const cardW = () => cards[0]?.getBoundingClientRect().width || 160;
  const step = () => cardW() + 12;
  const clampIdx = i => Math.max(0, Math.min(cards.length - 1, i));
  const goTo = (i, smooth = true) => scroll.scrollTo({ left: clampIdx(i) * step(), behavior: smooth ? 'smooth' : 'auto' });

  // 滚到当前穿着的那张
  requestAnimationFrame(() => goTo(startIndex, false));

  // 点卡片 → 直接穿上（不管当前位置，一次点一次生效）
  cards.forEach((card, i) => {
    card.addEventListener('click', () => {
      onPick(items[i]);
      cards.forEach((c, j) => c.classList.toggle('wearing', j === i));
      goTo(i);
    });
  });
  // 点 dot → 滚动到对应位置（只浏览，不换装）
  dotEls.forEach((d, i) => d.addEventListener('click', () => goTo(i)));

  // 滚动时更新 dot 高亮（scroll-snap 吸附后会停在某张卡）
  scroll.addEventListener('scroll', () => {
    const idx = Math.round(scroll.scrollLeft / step());
    dotEls.forEach((d, j) => d.classList.toggle('on', j === idx));
  }, { passive: true });

  // ---- 桌面端补充：鼠标按住拖动 / 滚轮翻页 / 左右箭头 ----
  // 触摸端继续走原生 overflow-x + scroll-snap，这里只接管鼠标与触控板
  let dragging = false, startX = 0, startLeft = 0, moved = false, wheelAcc = 0;
  const onClickCapture = (e) => {
    if (!moved) return;
    e.preventDefault(); e.stopPropagation();  // 拖拽结束时合成的 click 不能触发换装
    moved = false;
  };
  const onPointerDown = (e) => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    dragging = true; moved = false;
    startX = e.clientX; startLeft = scroll.scrollLeft;
    scroll.style.scrollSnapType = 'none';  // mandatory 吸附会打断手动设 scrollLeft
    // 单击路径完全不碰 ow-dragging / setPointerCapture：
    // down 阶段就加类会让卡片立刻失去 pointer-events，浏览器把 click 改投到滚动容器，
    // 卡片上的"点一下就穿上"监听器永远收不到（电脑端换装失效的根因）。
    // 两个动作都推迟到真正开始拖动（moved）时才做，单击时卡片始终可点击。
  };
  const onPointerMove = (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    if (!moved && Math.abs(dx) > 4) {
      moved = true;
      scroll.classList.add('ow-dragging');
      try { scroll.setPointerCapture(e.pointerId); } catch {}
    }
    if (moved) { e.preventDefault(); scroll.scrollLeft = startLeft - dx; }
  };
  const onPointerUp = (e) => {
    if (!dragging) return;
    dragging = false;
    try { scroll.releasePointerCapture(e.pointerId); } catch {}
    scroll.classList.remove('ow-dragging');
    scroll.style.scrollSnapType = '';
    if (moved) {
      goTo(Math.round(scroll.scrollLeft / step()));
      setTimeout(() => { moved = false; }, 0);  // 保留到本次 click 派发结束
    }
  };
  const onWheel = (e) => {
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;  // 横向滚轮交给原生
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) < 24) return;  // 触控板细碎滚动不误翻
    const dir = wheelAcc > 0 ? 1 : -1;
    wheelAcc = 0;
    goTo(Math.round(scroll.scrollLeft / step()) + dir);
    e.preventDefault();
  };
  scroll.addEventListener('pointerdown', onPointerDown);
  scroll.addEventListener('pointermove', onPointerMove);
  scroll.addEventListener('pointerup', onPointerUp);
  scroll.addEventListener('pointercancel', onPointerUp);
  scroll.addEventListener('wheel', onWheel, { passive: false });
  scroll.addEventListener('click', onClickCapture, true);
  $('#owPrev')?.addEventListener('click', () => goTo(Math.round(scroll.scrollLeft / step()) - 1));
  $('#owNext')?.addEventListener('click', () => goTo(Math.round(scroll.scrollLeft / step()) + 1));
  _owCleanup = () => {
    scroll.removeEventListener('pointerdown', onPointerDown);
    scroll.removeEventListener('pointermove', onPointerMove);
    scroll.removeEventListener('pointerup', onPointerUp);
    scroll.removeEventListener('pointercancel', onPointerUp);
    scroll.removeEventListener('wheel', onWheel);
    scroll.removeEventListener('click', onClickCapture, true);
    try { scroll.style.scrollSnapType = ''; } catch {}
  };
}

function openOutfits() {
  if (avatarMode === '2d') { openOutfits2D(); return; }
  const current = store.get('outfit', 'cream');
  const items = Object.entries(OUT_TINTS).map(([id, o]) => ({ id, name: o.name, color: o.color }));
  _openOutfitStrip({
    items, currentId: current,
    renderCard: (o, wearing) => `
      <button class="ow-card ${wearing ? 'wearing' : ''}" type="button">
        <span class="ow-swatch" style="--c:${o.color}"></span>
        <span class="ow-name">${o.name}</span>
        <span class="ow-badge">穿着中</span>
      </button>`,
    onPick: o => {
      if (!setOutfit(o.id)) return;
      const lines = {
        cream: '这件软软的，像刚晒过太阳。',
        sakura: '粉色…会不会太甜了？',
        mist: '蓝色安静一点，画画的时候穿刚好。',
        lavender: '紫色少见吧？我今天想特别一点。',
        suit: '墨色这件是见甲方才穿的。今天？今天只想穿给你看。',
      };
      say(lines[o.id] || '换好了。', o.id === 'suit' ? 'shy' : 'happy', 5200, { tap: true });
      pop();
      closeSheet();
    },
  });
}

function openOutfits2D() {
  const current = store.get('outfit2d', 'casual');
  const all2d = OUTFITS2D.concat(CUSTOM2D.map(c => ({ id: c.id, name: c.name, tag: '自定义', src: c.src })));
  _openOutfitStrip({
    items: all2d, currentId: current,
    renderCard: (o, wearing) => `
      <button class="ow-card ${wearing ? 'wearing' : ''}" type="button">
        <img class="ow-thumb" src="${o.src || `assets2d/${o.id}.webp`}" alt="${o.name}" draggable="false">
        <span class="ow-name">${o.name} · ${o.tag}</span>
        <span class="ow-badge">穿着中</span>
      </button>`,
    onPick: o => {
      store.set('outfit2d', o.id);
      pet2d?.setOutfit(o.id);
      toast(`换好了 · ${o.name}`);
      say(`换好了，${o.name}。喜欢吗？`, 'shy', 5200, { tap: true });
      pop();
      closeSheet();
    },
  });
}

function setOutfit(id) {
  if (avatarMode === '3d' && pet3d && !pet3d.supportsOutfitTint) {
    toast('这个模型是整套服装，暂不支持换色；可在模型库切回晚晚');
    return false;
  }
  store.set('outfit', id);
  pet?.setOutfit(id);
  toast(`换好了 · ${OUT_TINTS[id].name}`);
  return true;
}

// ---------- schedule ----------
function upcoming() {
  const now = new Date();
  const mins = now.getHours() * 60 + now.getMinutes();
  return REMINDERS
    .filter(r => r.on !== false)
    .map(r => {
      const [h, m] = r.t.split(':').map(Number);
      let mm = h * 60 + m - mins;
      if (mm < 0) mm += 1440;
      return { ...r, mm };
    })
    .sort((a, b) => a.mm - b.mm);
}

// 顶栏铃铛角标：优先显示下一条提醒的时间；只有一次性提醒时显示条数
function updateBellBadge() {
  const el = $('#bellBadge');
  if (!el) return;
  const on = store.get('remindOn', true);
  const next = on ? upcoming()[0] : null;
  const ones = ONE_SHOTS.filter(o => o.at > Date.now()).length;
  let text = '';
  if (next) text = next.t;
  else if (ones) text = String(ones);
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle('count', !next && !!ones);
  el.title = next ? `下一条提醒 ${next.t} · ${next.title}` : (ones ? `${ones} 个一次性提醒` : '没有待办的提醒');
}

function openSchedule() {
  const on = store.get('remindOn', true);
  openSheet('提醒', `
    <div class="switch-row">
      <div><b>每天的提醒</b><span>下班、睡觉、深夜，都会轻轻叫你一声。</span></div>
      <label class="switch"><input type="checkbox" id="remindSwitch" ${on ? 'checked' : ''}><i></i></label>
    </div>
    <ul class="sched" id="schedList"></ul>
    <p class="sheet-sub sched-hint">点一行改内容；左滑或长按可以删掉这一条。</p>
    <div class="sched-form" id="schedForm" hidden>
      <div class="sf-row">
        <input type="time" id="sfTime" class="sf-time" value="12:00">
        <input type="text" id="sfTitle" class="sf-title" maxlength="10" placeholder="标题（如：喝水）">
      </div>
      <input type="text" id="sfLine" class="sf-line" maxlength="60" placeholder="到点她想对你说的话（可留空）">
      <div class="sf-row">
        <label class="sf-label" for="sfAction">联系方式</label>
        <select id="sfAction" class="sf-action">
          <option value="voice">🎙️ 发一条语音（默认）</option>
          <option value="text-only">📝 文字通知 + 开口说</option>
          <option value="emoji">😊 只换个表情</option>
          <option value="photo">📸 发张自拍</option>
          <option value="call">📞 打电话（仅安卓）</option>
          <option value="file">📎 写个文件存起来</option>
        </select>
      </div>
      <div class="sheet-actions">
        <button class="ghost" id="sfSave">保存</button>
        <button class="ghost" id="sfCancel">取消</button>
      </div>
    </div>
    <div class="sched-ones" id="schedOnes" hidden></div>
    ${nativeBridge && nativeBridge.usageGuardStatus ? `
    <div class="set-block" id="usageGuardBlock">
      <b>玩久了，她会叫你</b>
      <p class="sheet-sub">前台服务每分钟看一眼屏幕：连着玩满设定时长就轻轻叫你一声，夜里会催你早点睡。息屏或锁屏超过 3 分钟会重新计时；一轮最多提醒 3 次。</p>
      <div class="switch-row">
        <div><b>连续使用提醒</b><span id="usageGuardHint">读取中…</span></div>
        <label class="switch"><input type="checkbox" id="usageGuardSwitch"><i></i></label>
      </div>
      <label class="field"><span>玩满多久提醒</span><select id="usageGuardMin">
        <option value="30">30 分钟</option>
        <option value="45">45 分钟</option>
        <option value="60">60 分钟（默认）</option>
        <option value="90">90 分钟</option>
        <option value="120">120 分钟</option>
      </select></label>
      <p class="sheet-sub" id="usageGuardState"></p>
      <div class="sheet-actions">
        <button class="ghost" id="usageGuardTest">试一条时长提醒</button>
        <button class="ghost" id="usageGuardReset">重新计时</button>
        <button class="ghost" id="usageGuardPerm">使用情况权限</button>
      </div>
    </div>` : ''}
    <div class="sheet-actions wrap">
      <button class="ghost" id="addRemind">＋ 添加提醒</button>
      <button class="ghost" id="resetRemind">恢复默认</button>
      <button class="ghost" id="testRemind">试一条提醒</button>
      <button class="ghost" id="notifyBtn">${isCapApp ? '系统通知设置' : '开启系统通知'}</button>
    </div>
    <div class="sheet-actions">
      <button class="ghost" id="clearCache">清空今天的提醒状态</button>
    </div>
    <p class="sheet-foot">${isCapApp
      ? '安卓 App 的提醒由系统调度，应用关掉也会到点提醒。通知权限在首次启动时申请，被关掉了可以在这里去系统设置里打开。'
      : '提醒在页面打开时生效；添加到主屏幕后更像一个小 App。系统通知需要 HTTPS 环境。'}</p>
  `, 'schedule-sheet');
  $('#remindSwitch').onchange = e => {
    store.set('remindOn', e.target.checked);
    syncRemindersToNative();
    updateBellBadge();
    toast(e.target.checked ? '提醒已开' : '提醒已关');
  };
  $('#testRemind').onclick = () => fireReminder(REMINDERS.find(r => r.on !== false) || REMINDERS[0], true);

  // ---------- 动态提醒列表：开关 / 删除 / 编辑 / 新增 ----------
  let editIdx = -1; // -1 = 新增模式
  const form = $('#schedForm');
  const closeForm = () => { form.hidden = true; editIdx = -1; };
  const ACTION_ICON = { voice: '🎙️', 'text-only': '📝', emoji: '😊', photo: '📸', call: '📞', file: '📎' };
  const ACTION_LABEL = { voice: '语音', 'text-only': '文字', emoji: '表情', photo: '自拍', call: '通话', file: '文件' };
  const renderSchedItems = () => {
    const firedNow = store.get('fired', {});
    const dk = dateKey();
    $('#schedList').innerHTML = REMINDERS.length ? REMINDERS.map((r, i) => {
      const act = r.action || 'voice';
      const actIcon = ACTION_ICON[act] || '🎙️';
      const actLabel = ACTION_LABEL[act] || '语音';
      return `<li class="${r.on === false ? 'roff' : ''} ${firedNow[`${dk}:${r.key}`] ? 'done' : ''}" data-i="${i}">
        <span class="stime">${r.t}</span>
        <div class="sinfo"><b>${esc(r.title)}</b><p>${esc(r.line || '')}</p></div>
        <span class="s-act" title="联系方式：${actLabel}">${actIcon}</span>
        <label class="switch sm"><input type="checkbox" class="s-toggle" data-i="${i}" ${r.on !== false ? 'checked' : ''}><i></i></label>
        <button class="s-del" data-i="${i}" title="删除">✕</button>
      </li>`;
    }).join('') : '<li class="empty">还没有提醒，点下面的「＋ 添加提醒」</li>';
    $('#schedList').querySelectorAll('.s-toggle').forEach(el => {
      el.onchange = () => {
        const r = REMINDERS[Number(el.dataset.i)];
        if (!r) return;
        r.on = el.checked;
        saveReminders();
        renderSchedItems();
      };
    });
    $('#schedList').querySelectorAll('.s-del').forEach(el => {
      el.onclick = () => {
        REMINDERS.splice(Number(el.dataset.i), 1);
        saveReminders();
        closeForm();
        renderSchedItems();
        toast('已删除');
      };
    });
    $('#schedList').querySelectorAll('.sinfo').forEach(el => {
      el.onclick = () => {
        const i = Number(el.parentElement.dataset.i);
        const r = REMINDERS[i];
        if (!r) return;
        editIdx = i;
        $('#sfTime').value = r.t;
        $('#sfTitle').value = r.title;
        $('#sfLine').value = r.line || '';
        $('#sfAction').value = r.action || 'voice';
        form.hidden = false;
      };
    });

    // 左滑 / 长按删除：横向拖动才接管，纵向仍交给列表滚动
    let pressTimer = 0;
    const deleteAt = i => {
      if (!REMINDERS[i]) return;
      REMINDERS.splice(i, 1);
      saveReminders();
      closeForm();
      renderSchedItems();
      toast('已删除');
    };
    $('#schedList').querySelectorAll('li[data-i]').forEach(li => {
      const i = Number(li.dataset.i);
      let sx = 0, sy = 0, dx = 0, dragging = false, decided = false;
      const stopPress = () => { clearTimeout(pressTimer); pressTimer = 0; };
      li.addEventListener('pointerdown', e => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.target.closest('input, button, .switch')) return;
        sx = e.clientX; sy = e.clientY; dx = 0; dragging = true; decided = false;
        stopPress();
        pressTimer = setTimeout(() => {
          pressTimer = 0;
          if (!dragging || decided) return;
          dragging = false;
          const r = REMINDERS[i];
          if (r && confirm(`删掉「${r.title}」这条提醒？`)) deleteAt(i);
        }, 650);
      });
      li.addEventListener('pointermove', e => {
        if (!dragging) return;
        const mx = e.clientX - sx, my = e.clientY - sy;
        if (!decided) {
          if (Math.abs(mx) < 6 && Math.abs(my) < 6) return;
          decided = true;
          stopPress();
          if (Math.abs(my) >= Math.abs(mx)) { dragging = false; return; } // 判定为纵向滚动
          li.classList.add('swiping');
          try { li.setPointerCapture(e.pointerId); } catch {}
        }
        dx = Math.min(0, mx);
        li.style.transform = `translateX(${Math.max(dx, -110)}px)`;
      });
      const endDrag = () => {
        stopPress();
        if (!dragging) { li.style.transform = ''; li.classList.remove('swiping'); return; }
        dragging = false;
        li.classList.remove('swiping');
        if (dx < -72) {
          li.classList.add('swipe-out');
          setTimeout(() => deleteAt(i), 170);
          return;
        }
        li.style.transform = '';
      };
      li.addEventListener('pointerup', endDrag);
      li.addEventListener('pointercancel', endDrag);
      li.addEventListener('pointerleave', () => { if (dragging) endDrag(); });
    });
  };
  renderSchedItems(); // 打开 sheet 时立即填充列表（之前漏了这行，导致塌缩）
  $('#addRemind').onclick = () => {
    editIdx = -1;
    $('#sfTime').value = '12:00';
    $('#sfTitle').value = '';
    $('#sfLine').value = '';
    $('#sfAction').value = 'voice';
    form.hidden = false;
    $('#sfTitle').focus();
  };
  $('#sfCancel').onclick = closeForm;
  $('#sfSave').onclick = () => {
    const t = String($('#sfTime').value || '').trim();
    if (!/^\d{1,2}:\d{2}$/.test(t)) return toast('先选个时间');
    const title = String($('#sfTitle').value || '').trim() || '提醒';
    const line = String($('#sfLine').value || '').trim() || title;
    const action = String($('#sfAction').value || 'voice');
    const [h, m] = t.split(':').map(Number);
    const tt = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    if (editIdx >= 0 && REMINDERS[editIdx]) {
      Object.assign(REMINDERS[editIdx], { t: tt, title, line, action });
    } else {
      REMINDERS.push({ key: 'u' + Date.now().toString(36), t: tt, title, line, expr: 'happy', action, on: true });
    }
    const wasEdit = editIdx >= 0;
    saveReminders();
    closeForm();
    renderSchedItems();
    toast(wasEdit ? '改好了' : '加好了');
  };
  $('#resetRemind').onclick = () => {
    REMINDERS = DEFAULT_REMINDERS.map(r => ({ ...r, on: true }));
    saveReminders();
    closeForm();
    renderSchedItems();
    toast('已恢复默认提醒');
  };

  // 一次性提醒（聊天/语音里说"X点提醒我"加的），可单独删除
  const renderOnes = () => {
    const wrap = $('#schedOnes');
    if (!wrap) return;
    const now = Date.now();
    const list = ONE_SHOTS.filter(o => o.at > now - 60000).sort((a, b) => a.at - b.at);
    if (!list.length) { wrap.hidden = true; wrap.innerHTML = ''; return; }
    wrap.hidden = false;
    wrap.innerHTML = '<b class="so-head">一次性提醒</b>' + list.map(o => {
      const d = new Date(o.at);
      const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const t0 = new Date();
      const label = (d.getMonth() === t0.getMonth() && d.getDate() === t0.getDate()) ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
      return `<div class="so-item">
        <span class="stime">${label}</span>
        <div class="sinfo"><p>${esc(o.msg)}</p></div>
        <button class="s-del o-del" data-id="${o.id}" title="删除">✕</button>
      </div>`;
    }).join('');
    wrap.querySelectorAll('.o-del').forEach(el => {
      el.onclick = () => {
        ONE_SHOTS = ONE_SHOTS.filter(x => x.id !== el.dataset.id);
        saveOneShots();
        renderOnes();
        toast('已删除');
      };
    });
  };
  renderOnes();
  $('#notifyBtn').onclick = async () => {
    if (isCapApp) {
      let granted = null;
      try { granted = JSON.parse(nativeBridge.notificationStatus()).granted; } catch {}
      if (granted === true) return toast('系统通知已开启');
      if (granted === false) {
        toast('通知被系统关了，带你去设置里打开');
        try { nativeBridge.openNotificationSettings(); } catch {}
        return;
      }
      return toast('这个版本没有通知桥，用系统设置检查晚晚的通知权限');
    }
    if (!('Notification' in window)) return toast('这个浏览器不支持系统通知');
    try {
      const p = await Notification.requestPermission();
      toast(p === 'granted' ? '系统通知已开启' : '没有拿到通知权限');
    } catch { toast('当前环境不支持（需要 HTTPS）'); }
  };
  $('#clearCache').onclick = () => { store.set('fired', {}); toast('已清空今天的提醒记录'); };
  // 使用时长守护：配置全在原生 SharedPreferences，主 App / 浮窗 / 服务共用同一份
  if (nativeBridge && nativeBridge.usageGuardStatus) {
    const U = {
      call(fn, ...args) {
        try { return JSON.parse(nativeBridge[fn](...args) || '{}'); } catch { return {}; }
      },
      render(s) {
        const sw = $('#usageGuardSwitch');
        if (!sw) return;
        sw.checked = !!s.enabled;
        const sel = $('#usageGuardMin');
        if (sel) sel.value = String(s.minutes || 60);
        const used = Math.floor((Number(s.usedMs) || 0) / 60000);
        const left = Math.ceil((Number(s.remainingMs) || 0) / 60000);
        const st = $('#usageGuardState');
        if (st) st.textContent = !s.permission
          ? '还没有「使用情况访问」权限，点下面的按钮去授权，否则她看不到屏幕状态。'
          : !s.sampling
            ? '前台服务没在运行，打开一次 App 或重新打开本开关即可恢复采样。'
            : '本轮已连续使用 ' + used + ' 分钟'
              + (s.firedCount ? ' · 已提醒 ' + s.firedCount + ' 次' : '')
              + ' · 距下次提醒约 ' + left + ' 分钟'
              + (s.inUse ? '（现在正在使用）' : '（屏幕未在使用）');
        const hint = $('#usageGuardHint');
        if (hint) hint.textContent = s.permission ? '每分钟采样一次，App 关掉也会继续' : '需要先授权才能统计';
      },
    };
    const sw = $('#usageGuardSwitch');
    const sel = $('#usageGuardMin');
    const save = () => U.render(U.call('usageGuardSet', sw.checked, Number(sel.value) || 60));
    sw.onchange = save;
    sel.onchange = save;
    $('#usageGuardTest').onclick = () => {
      try { nativeBridge.usageGuardTest(); toast('已发一条时长提醒'); } catch { toast('这条提醒没发出去'); }
    };
    $('#usageGuardReset').onclick = () => { U.render(U.call('usageGuardReset')); toast('计时已重置'); };
    $('#usageGuardPerm').onclick = () => { try { nativeBridge.openSettings('usage'); } catch {} };
    U.render(U.call('usageGuardStatus'));
  }
}

// action 可选值: 'voice'(默认) | 'text-only' | 'emoji' | 'photo' | 'call' | 'file'
async function fireReminder(r, test = false) {
  if (!r) return;
  const key = dateKey();
  if (!test) {
    const fired = store.get('fired', {});
    if (fired[`${key}:${r.key}`]) return;
    fired[`${key}:${r.key}`] = true;
    store.set('fired', fired);
  }
  chime();
  const GESTURE_BY_REMINDER = {
    morning: 'stretch', lunch: 'eat', offwork: 'wave',
    bath: 'rub', sleep: 'yawn', late: 'knock',
  };
  const gesture = GESTURE_BY_REMINDER[r.key];
  if (gesture === 'knock') knockOnGlass();
  else if (gesture) pet?.playGesture(gesture);
  wakePet();

  const action = r.action || 'voice';
  const line = life.composeReminder(r.key) || r.line;

  // --- emoji: 只换桌宠表情，不发通知 ---
  if (action === 'emoji') {
    const expr = r.expr || 'happy';
    pet?.setExpression(expr, 6000);
    if (expr === 'happy') hearts(4);
    if (soundOn && 'vibrate' in navigator) navigator.vibrate?.(test ? 30 : [40, 80, 40]);
    if (test) toast('这是一条测试表情提醒');
    return;
  }

  // --- call: 她打电话过来（仅安卓） ---
  if (action === 'call') {
    if (isCapApp && nvoice.voiceStatus().asrReady) {
      const cfg = brain.getCallConfig();
      if (cfg && nvoice.incomingCall(cfg).ok) {
        notify('晚晚来电话啦', '喂？你在忙吗？', 'wanwan-call-' + r.key);
        if (soundOn && 'vibrate' in navigator) navigator.vibrate?.([200, 100, 200, 100, 200]);
        if (test) toast('已弹出来电界面');
        return;
      }
    }
    // 桌面/条件不满足 → 退化为 text-only
  }

  // --- photo: 发张自拍（仅安卓有 BigPicture 通知；桌面退化 text-only） ---
  if (action === 'photo' && isCapApp) {
    if (avatarMode === '3d' && pet3d && pet3d.snapshot && nvoice.nativeVoiceAvailable()) {
      const shot = pet3d.snapshot();
      if (shot) {
        const msg = await brain.proactiveChat(r.line ? r.line : '拍了张自拍发给他');
        const caption = (msg && msg.t) || line;
        try {
          const saved = nvoice.savePhoto(shot);
          if (saved.ok) nvoice.notifyPicture('晚晚', caption, saved.path);
        } catch {}
        addMsg(caption, 'her', true, null, { photo: shot });
        say(caption, (msg && msg.e) || r.expr || 'happy', 5000, { tap: true });
        if (test) toast('这是一条测试自拍提醒');
        return;
      }
    }
    // 截不到图 → 退化为 voice
  }

  // --- file: 写一段文字保存成 txt 发给他（全平台支持） ---
  if (action === 'file') {
    let msg = null;
    if (brain.anyModelReady()) {
      try { msg = await brain.proactiveChat(r.line ? r.line : '写一段想要保存成 txt 发给他的文字，可以是情书、清单、日记或者随便一段心里话，控制在 150 字以内'); } catch {}
    }
    const content = (msg && msg.t) || line;
    const now = new Date();
    const fname = `晚晚给你的_${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}.txt`;
    addMsg(content, 'her', true, [
      { kind: 'file', name: fname, text: content }
    ]);
    say(content, (msg && msg.e) || r.expr || 'happy', 6000, { tap: true });
    notify(`晚晚 · ${fname}`, content, 'wanwan-file-' + r.key);
    if (test) toast('这是一条测试文件提醒 · 点击文件名可保存');
    return;
  }

  // --- voice: 发语音条（仅安卓有离线 TTS） ---
  if (action === 'voice' && isCapApp && nvoice.nativeVoiceAvailable() && nativeEngineReady()) {
    let msg = null;
    if (brain.anyModelReady()) {
      try { msg = await brain.proactiveChat(r.line ? r.line : '想他了，发条语音'); } catch {}
    }
    const finalLine = (msg && msg.t) || line;
    try {
      await sendVoiceMsg(finalLine, true);
      say(finalLine, (msg && msg.e) || r.expr || 'happy', 5000, { tap: true, noVoice: true });
      if (test) toast('这是一条测试语音提醒');
      return;
    } catch { /* 合成失败 → 退化 */ }
  }

  // --- text-only / 所有退化路径：文字通知 + 桌宠开口 ---
  say(line, r.expr, 8000, { tap: true });
  if (r.expr === 'happy') hearts(4);
  if (r.expr === 'sleepy') pet?.setExpression('sleepy', 9000);
  if (soundOn && 'vibrate' in navigator) navigator.vibrate?.(test ? 30 : [40, 80, 40]);
  notify('晚晚', line, 'wanwan-' + r.key);
  if (test) toast('这是一条测试提醒');
}

function checkReminders() {
  if (isCapApp || isOverlayWeb) return; // 安卓由原生前台服务调度，应用关掉也会提醒
  if (!store.get('remindOn', true)) return;
  const now = hhmm();
  REMINDERS.filter(x => x.on !== false && x.t === now).forEach(fireReminder);
}

// ---------- holiday ----------
function checkHoliday() {
  const d = new Date();
  const k = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const line = HOLIDAYS[k];
  if (!line) return;
  const seen = store.get('holiday', {});
  if (seen[dateKey()]) return;
  seen[dateKey()] = true;
  store.set('holiday', seen);
  setTimeout(() => say(line, 'happy', 8000, { tap: true }), 3200);
}

// ---------- dock ----------
const PET_LINES = {
  pat: [
    { t: '嗯？', e: 'shy' }, { t: '在呢在呢。', e: 'happy' },
    { t: '别戳啦，妆要花了。', e: 'pout' }, { t: '你手好凉，放我这儿暖暖。', e: 'shy' },
  ],
  feed: [
    { t: '是草莓大福吗？我先吃一口。', e: 'happy' },
    { t: '你也没吃吧？分你一半。', e: 'happy' },
    { t: '甜的。今天心情会好一点。', e: 'happy' },
  ],
};

function pat() {
  pop();
  hearts(6);
  life.note('pat');
  pet?.wakeIdle?.(5); // 浮窗里待机动画默认冻结，被摸了才动起来
  const l = PET_LINES.pat[Math.floor(Math.random() * PET_LINES.pat.length)];
  say(l.t, l.e, 4200, { tap: true });
}

function feed() {
  pop();
  sparkle(8);
  life.note('feed');
  const l = PET_LINES.feed[Math.floor(Math.random() * PET_LINES.feed.length)];
  say(l.t, l.e, 4600, { tap: true });
}

// ---------- 看片（新版：单视图切换，无 tabs） ----------
let _videoCtl = null;

// 片源缓存：localStorage 存分类列表，10 分钟过期
const HALL_CACHE_KEY = 'wwp-hall-cache';
const HALL_CACHE_TTL = 10 * 60 * 1000;
// 缓存 key 必须包含「当前启用片的源集合指纹」：否则添加/删除/切换源后，
// 旧的 site|category|af key 仍命中 10 分钟内的旧列表，新加的源根本不会参与加载。
// 用启用源的 id 排序后拼接做轻量 hash（djb2），id 由 cms-source 保证唯一且随源变更。
function _sourcesFingerprint() {
  try {
    const ids = (cmsSource.loadSources() || [])
      .filter(s => s.enabled !== false)
      .map(s => String(s.id || ''))
      .sort();
    const sig = ids.join('|');
    let h = 5381;
    for (let i = 0; i < sig.length; i++) h = ((h * 33) ^ sig.charCodeAt(i)) >>> 0;
    return ids.length + '-' + h.toString(36);
  } catch { return 'na'; }
}
function _hallCacheGet(key) {
  try {
    const raw = localStorage.getItem(HALL_CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    if (!c[key] || Date.now() - c[key].ts > HALL_CACHE_TTL) return null;
    return c[key].data;
  } catch { return null; }
}
function _hallCacheSet(key, data) {
  try {
    const raw = localStorage.getItem(HALL_CACHE_KEY);
    const c = raw ? JSON.parse(raw) : {};
    c[key] = { ts: Date.now(), data };
    localStorage.setItem(HALL_CACHE_KEY, JSON.stringify(c));
  } catch {}
}

function openVideoPanel() {
  // ========== 内部状态 ==========
  const state = {
    view: 'discover',            // 'discover' | 'detail' | 'playing'
    siteKey: 'all',
    categoryKey: 'movie',
    list: [],
    detail: null,                // { item, data }
    activeSourceIdx: 0,
    currentPlayUrl: '',
    currentPlayTitle: '',
    searchKeyword: '',
    adultFilter: true,           // true=过滤掉 18+ 内容（默认），false=不过滤（可切换到 18+ 专属）
  };
  // 读取上次的 18+ 过滤偏好（默认开启过滤，更安全）
  try { state.adultFilter = localStorage.getItem('wwp-adult-filter') !== '0'; } catch {}
  let loadToken = 0;  // 每次加载自增，避免切换站点/分类后旧请求结果覆盖新列表
  const cmsCfgList = cmsSource.loadSources().filter(s => s.enabled !== false); // 本次面板打开时的源快照

  const savedMode = videoPlayer.getCompanionMode();

  // ========== 分类 chips 渲染（按过滤开关动态决定是否显示 18+ 选项） ==========
  function renderCatChips() {
    const esc = videoPlayer.escapeHtml;
    const base = net.MEDIA_CATEGORIES.map(c =>
      `<button class="ww-chip cat ${c.key === state.categoryKey ? 'on' : ''}" data-cat="${c.key}">${c.label}</button>`
    );
    // 关闭过滤时，额外在末尾插入 🔞 18+ 分类（纯内容筛选，不请求 typeId）
    if (!state.adultFilter) {
      base.push(`<button class="ww-chip cat adult-only ${state.categoryKey === 'adult' ? 'on' : ''}" data-cat="adult">🔞 18+</button>`);
    } else if (state.categoryKey === 'adult') {
      // 过滤开启时不应该停留在 adult 分类，回退到 movie
      state.categoryKey = 'movie';
    }
    return base.join('');
  }

  // ========== 构建初始 DOM ==========
  const body = document.createElement('div');
  body.className = 'ww-video-panel';
  body.innerHTML = `
    <!-- 顶部：陪看模式 + 18+ 过滤 + 全屏 -->
    <div class="ww-topbar">
      <div class="ww-topbar-left">
        <div class="ww-companion-bar">
          <span class="ww-cb-label">陪看</span>
          <div class="ww-cb-toggle">
            <button class="ww-cb ${savedMode === 'silent' ? 'on' : ''}" data-mode="silent">🤫</button>
            <button class="ww-cb ${savedMode === 'chatty' ? 'on' : ''}" data-mode="chatty">💬</button>
            <button class="ww-cb ${savedMode === 'spoiler' ? 'on' : ''}" data-mode="spoiler">🥰</button>
          </div>
        </div>
        <div class="ww-adult-filter" title="开启后过滤掉 18+ 内容；关闭后可切换到 🔞 分类">
          <span class="ww-af-label">🔞</span>
          <button class="ww-af-toggle ${state.adultFilter ? 'on' : ''}" id="wwAdultFilter" role="switch" aria-checked="${state.adultFilter}">
            <span class="ww-af-slider"></span>
          </button>
          <span class="ww-af-text">${state.adultFilter ? '过滤中' : '已关闭'}</span>
        </div>
      </div>
      <button class="ww-fs-btn" id="wwFsBtn" title="全屏（Esc / 返回键可退出）">⛶ 全屏</button>
    </div>

    <!-- 发现页：分类 + 卡片网格 -->
    <div class="ww-discover" id="wwDiscover">
      <div class="ww-toolbar">
        <div class="ww-search-row">
          <input id="wwSearchInput" class="ww-search-input" type="search" placeholder="搜片名 / 关键词" autocomplete="off">
          <button class="ww-btn mini" id="wwSearchBtn">🔍 搜索</button>
          <button class="ww-btn ghost mini" id="wwSearchClear" hidden>清空</button>
        </div>
        <div class="ww-sites-row">
          <div class="ww-sites-wrap" id="wwSitesWrap">
            <div class="ww-sites" id="wwSites">
              <button class="ww-chip on" data-site="all">🌐 全站</button>
              ${cmsCfgList.map(s => `<button class="ww-chip" data-site="cms:${videoPlayer.escapeHtml(s.id)}">${videoPlayer.escapeHtml(s.name)}</button>`).join('')}
            </div>
            <button class="ww-sites-toggle" id="wwSitesToggle" type="button" hidden></button>
          </div>
          <button class="ww-source-manage" id="wwSourceManage" type="button" title="添加 / 管理片源">＋片源</button>
        </div>
        <div class="ww-cats" id="wwCats">
          ${renderCatChips()}
        </div>
      </div>
      <div class="ww-grid" id="wwGrid"></div>
    </div>

    <!-- 详情页 -->
    <div class="ww-detail-view" id="wwDetail" hidden></div>

    <!-- 播放页 -->
    <div class="ww-play-view" id="wwPlay" hidden>
      <div class="ww-play-header">
        <button class="ww-btn ghost mini" id="wwPlayBack">← 返回</button>
        <span class="ww-play-title" id="wwPlayTitle"></span>
      </div>
      <div class="ww-stage" id="wwStage"></div>
    </div>
  `;

  openSheet('看片', body.outerHTML, 'video-sheet full-sheet');

  // ========== 拿到 DOM ==========
  const sheetBody = $('#sheetBody');  // 全局 $ → document.querySelector
  const elDiscover = sheetBody.querySelector('#wwDiscover');
  const elDetail = sheetBody.querySelector('#wwDetail');
  const elPlay = sheetBody.querySelector('#wwPlay');
  const elGrid = sheetBody.querySelector('#wwGrid');
  const elStage = sheetBody.querySelector('#wwStage');
  const elPlayTitle = sheetBody.querySelector('#wwPlayTitle');

  // ========== 视图切换 ==========
  function showView(name) {
    state.view = name;
    elDiscover.hidden = name !== 'discover';
    elDetail.hidden = name !== 'detail';
    elPlay.hidden = name !== 'playing';
  }

  // ========== 发现页：搜索 ==========
  // 退出搜索态并回到分类列表；reload=false 时由调用方自己触发加载（切站/切分类）
  function clearSearch(reload = true) {
    if (!state.searchKeyword) return;
    state.searchKeyword = '';
    const input = sheetBody.querySelector('#wwSearchInput');
    if (input) input.value = '';
    const clear = sheetBody.querySelector('#wwSearchClear');
    if (clear) clear.hidden = true;
    if (reload) loadDiscoverList();
  }

  // 关键词搜索：走每个片源自己的搜索参数（cms 系 ac=videolist&wd，其余本地/端点过滤）
  async function runSearch() {
    const input = sheetBody.querySelector('#wwSearchInput');
    const kw = (input?.value || '').trim();
    if (!kw) { toast('先输入要搜的片名或关键词'); return; }
    if (!cmsCfgList.length) {
      elGrid.innerHTML = '<div class="ww-empty-hint">还没有片源，点「＋片源」添加后才能搜索。</div>';
      return;
    }
    state.searchKeyword = kw;
    const clear = sheetBody.querySelector('#wwSearchClear');
    if (clear) clear.hidden = false;
    const myToken = ++loadToken;
    elGrid.innerHTML = `<div class="ww-loading">⏳ 正在搜索「${videoPlayer.escapeHtml(kw)}」…（先到的先显示）</div>`;
    // 渐进渲染：搜索同样按窗口并发，每完成一个源就把结果追加出来
    const accumulated = [];
    const failedNames = new Set();
    let rendered = false;
    let rafQueued = false;
    let timedOut = false;
    let timer = null;
    const summary = () => `<div class="ww-search-summary">搜索「${videoPlayer.escapeHtml(kw)}」· ${accumulated.length} 条结果${failedNames.size ? ' · ' + videoPlayer.escapeHtml([...failedNames].join('、')) + ' 未响应' : ''}</div>`;
    const flush = () => {
      rafQueued = false;
      if (myToken !== loadToken || timedOut || !rendered) return;
      renderGrid(summary());
    };
    const onBatch = (batch, failedArr) => {
      if (myToken !== loadToken || timedOut) return;
      if (Array.isArray(failedArr)) failedArr.forEach(n => failedNames.add(n));
      if (batch && batch.length) {
        const items = cmsSource.filterAdultItems(batch, cmsCfgList, { filterOn: state.adultFilter });
        if (items.length) accumulated.push(...items);
        if (!rendered) { rendered = true; elGrid.innerHTML = ''; }
        if (!rafQueued) { rafQueued = true; if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush); else flush(); }
      }
    };
    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true;  // 超时由 onBatch/flush 的 timedOut 判断丢弃迟到结果，不再 loadToken++ 吞掉超时提示
        resolve();
      }, 18000);
    });
    // 选中单个片源时只搜它，否则全站搜索
    const sources = state.siteKey.startsWith('cms:')
      ? cmsCfgList.filter(s => s.id === state.siteKey.slice(4))
      : cmsCfgList;
    try {
      await Promise.race([
        cmsSource.search(kw, { limit: 40, sources, onBatch }),
        timeoutPromise,
      ]);
      clearTimeout(timer);
      if (myToken !== loadToken) return;
      if (rafQueued) flush();
      state.list = accumulated.slice();
      if (!state.list.length) {
        const hint = timedOut
          ? '搜索超时，片源站可能较慢或不可达。'
          : state.adultFilter
            ? `没搜到「${videoPlayer.escapeHtml(kw)}」${failedNames.size ? '<br>' + videoPlayer.escapeHtml([...failedNames].join('、')) + ' 暂时不可达' : '，换个关键词或片源试试～'}`
            : `没搜到「${videoPlayer.escapeHtml(kw)}」${failedNames.size ? '<br>' + videoPlayer.escapeHtml([...failedNames].join('、')) + ' 暂时不可达' : '，换个关键词或片源试试～'}`;
        elGrid.innerHTML = `<div class="ww-empty-hint">😢 ${hint}</div>`;
        return;
      }
      renderGrid(summary());
    } catch (e) {
      clearTimeout(timer);
      if (myToken !== loadToken) return;
      if (accumulated.length) { state.list = accumulated.slice(); renderGrid(summary()); return; }
      elGrid.innerHTML = `<div class="ww-empty-hint">😢 搜索失败：${videoPlayer.escapeHtml(String(e.message || e))}<br>片源可能不可达，去「＋片源」检查地址。</div>`;
    }
  }

  sheetBody.querySelector('#wwSearchBtn')?.addEventListener('click', runSearch);
  sheetBody.querySelector('#wwSearchInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); runSearch(); }
  });
  sheetBody.querySelector('#wwSearchClear')?.addEventListener('click', () => clearSearch(true));

  // ========== 片源栏：默认两行 + 区域内滑动 + 展开/收起 ==========
  // 站点 chips 用 flex-wrap 换多行，源多时会把下面卡片网格挤下去。
  // 折叠态限高但自身可滚：安卓手指纵向滑（含惯性）、Windows 滚轮/触控板都直接可用；
  // 展开态仍限高内滚，绝不撑开页面。按钮只在内容确实超出可视高度时出现。
  const sitesEl = sheetBody.querySelector('#wwSites');
  const sitesWrap = sheetBody.querySelector('#wwSitesWrap');
  const sitesToggle = sheetBody.querySelector('#wwSitesToggle');
  let sitesExpanded = false;
  const siteTotal = cmsCfgList.length;
  function syncSitesToggle() {
    if (!sitesEl || !sitesToggle) return;
    const need = sitesExpanded || sitesEl.scrollHeight > sitesEl.clientHeight + 2;
    sitesToggle.hidden = !need;
    sitesToggle.textContent = sitesExpanded
      ? '▴ 收起片源'
      : `▾ 展开全部（${siteTotal} 个源）· 可直接上下滑`;
  }
  sitesToggle?.addEventListener('click', () => {
    sitesExpanded = !sitesExpanded;
    sitesWrap?.classList.toggle('expanded', sitesExpanded);
    if (!sitesExpanded && sitesEl) sitesEl.scrollTop = 0;
    syncSitesToggle();
  });
  // 选中某个源后保证它在可视区内（从展开态收起、或屏幕旋转/全屏切换后尤其需要）
  function ensureSiteVisible(btn) {
    if (!sitesEl || !btn) return;
    const cr = sitesEl.getBoundingClientRect(), br = btn.getBoundingClientRect();
    if (br.top < cr.top) sitesEl.scrollTop -= (cr.top - br.top) + 4;
    else if (br.bottom > cr.bottom) sitesEl.scrollTop += (br.bottom - cr.bottom) + 4;
  }
  let sitesRO = null;
  if (typeof ResizeObserver !== 'undefined' && sitesEl) {
    sitesRO = new ResizeObserver(() => syncSitesToggle());
    sitesRO.observe(sitesEl);
  }
  requestAnimationFrame(syncSitesToggle);

  // ========== 18+ 过滤开关 ==========
  function applyAdultFilterUI() {
    const toggle = sheetBody.querySelector('#wwAdultFilter');
    const text = sheetBody.querySelector('.ww-af-text');
    if (toggle) {
      toggle.classList.toggle('on', state.adultFilter);
      toggle.setAttribute('aria-checked', state.adultFilter);
    }
    if (text) text.textContent = state.adultFilter ? '过滤中' : '已关闭';
    // 重绘分类 chips（过滤开关变了，18+ 分类是否显示也跟着变）
    const catsEl = sheetBody.querySelector('#wwCats');
    if (catsEl) catsEl.innerHTML = renderCatChips();
  }
  applyAdultFilterUI();
  sheetBody.querySelector('#wwAdultFilter')?.addEventListener('click', () => {
    state.adultFilter = !state.adultFilter;
    try { localStorage.setItem('wwp-adult-filter', state.adultFilter ? '1' : '0'); } catch {}
    applyAdultFilterUI();
    // 切到过滤关闭时如果当前分类是 adult 之外的普通分类，正常 reload（结果里不会有 18+ 内容）
    // 切到过滤开启时如果当前分类是 adult，需要把分类也切回 movie
    if (state.adultFilter && state.categoryKey === 'adult') {
      state.categoryKey = 'movie';
    }
    // 清掉当前 siteKey / categoryKey 的缓存，因为过滤状态变了旧缓存无效
    try {
      const raw = localStorage.getItem(HALL_CACHE_KEY);
      if (raw) {
        const c = JSON.parse(raw);
        Object.keys(c).forEach(k => { if (k.startsWith(`${state.siteKey}|${state.categoryKey}`)) delete c[k]; });
        localStorage.setItem(HALL_CACHE_KEY, JSON.stringify(c));
      }
    } catch {}
    loadDiscoverList();
  });

  // ========== 发现页：站/分类切换 ==========
  sheetBody.querySelector('#wwSourceManage')?.addEventListener('click', () => {
    openCmsManager(() => reopenVideoPanel());
  });
  sheetBody.querySelector('#wwSites')?.addEventListener('click', e => {
    const btn = e.target.closest('.ww-chip');
    if (!btn || !btn.dataset.site) return;
    const site = btn.dataset.site;
    clearSearch(false);
    state.siteKey = site;
    sheetBody.querySelectorAll('#wwSites .ww-chip').forEach(b => b.classList.toggle('on', b === btn));
    ensureSiteVisible(btn);
    state.list = [];
    loadDiscoverList();
  });
  sheetBody.querySelector('#wwCats')?.addEventListener('click', e => {
    const btn = e.target.closest('.ww-chip');
    if (!btn || !btn.dataset.cat) return;
    clearSearch(false);
    state.categoryKey = btn.dataset.cat;
    sheetBody.querySelectorAll('#wwCats .ww-chip.cat').forEach(b => b.classList.toggle('on', b === btn));
    state.list = [];
    loadDiscoverList();
  });

  // ========== 发现页：加载列表（滑动窗口并发 + 渐进渲染） ==========
  // 旧版一次性并发 56 个源、全部回来才 renderGrid，首屏要干等十几秒、原生网络层被打满。
  // 现在 cmsSource.fetchCategory/search 内部按 6 路窗口并发，每完成一个源就 onBatch 回调，
  // 这里把先到的卡片渐进画出来，用户几乎立刻能看到内容，不必等最慢的源。
  async function loadDiscoverList() {
    if (!elGrid) return;
    const myToken = ++loadToken;
    // cache key 包含 adultFilter 状态，避免切换过滤后拿到旧缓存
    const cacheKey = `${state.siteKey}|${state.categoryKey}|af=${state.adultFilter ? 1 : 0}|src=${_sourcesFingerprint()}`;
    const cached = _hallCacheGet(cacheKey);
    if (cached && cached.length) {
      state.list = cached;
      renderGrid();
      return;
    }
    elGrid.innerHTML = '<div class="ww-loading">⏳ 加载中…（片源站较慢，先到的会先显示）</div>';

    // 渐进渲染状态：accumulated 累积全部条目，rendered 是否已用卡片替换掉 loading，
    // raf 合并同一帧内的多个批次，避免每个源都触发一次全量 innerHTML 重建。
    const accumulated = [];
    const failedNames = new Set();
    let rendered = false;
    let rafQueued = false;
    let timedOut = false;
    let timer = null;
    const flush = () => {
      rafQueued = false;
      if (myToken !== loadToken || timedOut) return;  // 超时后不再渲染迟到的卡片
      if (!accumulated.length) return;
      if (!rendered) { rendered = true; elGrid.innerHTML = ''; }
      renderGrid();
    };
    // 每批来自一个源：即时按 18+ 开关过滤，再追加到累积区
    const onBatch = (batch, failedArr) => {
      if (myToken !== loadToken || timedOut) return;
      if (Array.isArray(failedArr)) failedArr.forEach(n => failedNames.add(n));
      if (batch && batch.length) {
        let items = batch;
        if (state.categoryKey !== 'adult') {
          items = cmsSource.filterAdultItems(items, cmsCfgList, { filterOn: state.adultFilter });
        }
        if (items.length) accumulated.push(...items);
      }
      if (!rafQueued) { rafQueued = true; if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush); else flush(); }
    };

    const timeoutPromise = new Promise(resolve => {
      timer = setTimeout(() => {
        timedOut = true;  // 超时后由 onBatch/flush 里的 timedOut 判断丢弃迟到结果，
                          // 不能再 loadToken++，否则下面 myToken!==loadToken 会连超时提示一起吞掉，loading 永久挂着
        resolve();
      }, 18000);
    });
    try {
      let req;
      // adult 分类是特殊项：不按 typeId 筛选，而是聚合全部 4 个普通分类再筛出 18+
      if (state.categoryKey === 'adult') {
        const normalCats = ['movie', 'tv', 'anime', 'variety'];
        const sources = state.siteKey.startsWith('cms:')
          ? cmsCfgList.filter(s => s.id === state.siteKey.slice(4))
          : cmsCfgList;
        // 4 个分类各自窗口并发，onBatch 里再叠一层 showAdultOnly 过滤
        const adultBatch = (batch, failedArr) => {
          if (Array.isArray(failedArr)) failedArr.forEach(n => failedNames.add(n));
          if (batch && batch.length) {
            const onlyAdult = cmsSource.filterAdultItems(batch, cmsCfgList, { filterOn: false, showAdultOnly: true });
            if (onlyAdult.length) accumulated.push(...onlyAdult);
          }
          if (!rafQueued) { rafQueued = true; if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush); else flush(); }
        };
        req = Promise.allSettled(normalCats.map(k =>
          cmsSource.fetchCategory(k, { limit: 20, sources, onBatch: adultBatch })
        )).then(() => ({ list: accumulated.slice(), failed: [...failedNames] }));
      } else if (state.siteKey === 'all') {
        // 只聚合使用者自己配置的片源，程序不内置任何站点
        req = cmsCfgList.length
          ? cmsSource.fetchCategory(state.categoryKey, { limit: 40, onBatch })
          : Promise.resolve({ list: [], failed: [] });
      } else if (state.siteKey.startsWith('cms:')) {
        const id = state.siteKey.slice(4);
        const source = cmsCfgList.find(s => s.id === id);
        req = source
          ? cmsSource.fetchCategory(state.categoryKey, { limit: 40, sources: [source], onBatch })
          : Promise.resolve({ list: [], failed: [] });
      } else {
        req = Promise.resolve({ list: [], failed: [] });
      }
      //  req 完成或 18s 超时，谁先到都行；渐进渲染已经在 onBatch 里发生
      await Promise.race([req, timeoutPromise]);
      clearTimeout(timer);
      if (myToken !== loadToken) return;  // 期间用户切换了站点/分类或已超时，丢弃旧结果
      // 等最后一帧渲染落定（flush 用 rAF 排队）
      if (rafQueued) flush();
      const finalList = accumulated.slice();
      state.list = finalList;
      if (finalList.length) {
        _hallCacheSet(cacheKey, finalList);
        if (!rendered) renderGrid();
      } else {
        // 全部完成仍无数据才显示空提示（此时 loading 还挂着）
        const failed = [...failedNames];
        const noSource = cmsCfgList.length === 0 && state.siteKey === 'all';
        let hint;
        if (timedOut) {
          hint = '😢 连接超时，片源站可能较慢或不可达，去「＋片源」检查地址或稍后再试。';
        } else if (state.categoryKey === 'adult') {
          hint = '😢 暂时没找到 18+ 内容（过滤可能太严，或当前站点确实没有）';
        } else if (noSource) {
          hint = '还没有片源，点右上角「＋片源」添加采集接口地址。';
        } else if (failed.length) {
          hint = `😢 ${videoPlayer.escapeHtml(failed.join('、'))} 暂时不可达，换个站点试试～`;
        } else {
          hint = '😢 这个分类暂时没内容，换一个看看～';
        }
        elGrid.innerHTML = `<div class="ww-empty-hint">${hint}</div>`;
      }
    } catch (e) {
      clearTimeout(timer);
      if (myToken !== loadToken) return;
      // 有部分数据就保留，不覆盖已渐进画出的卡片
      if (accumulated.length) { state.list = accumulated.slice(); renderGrid(); return; }
      elGrid.innerHTML = `<div class="ww-empty-hint">😢 加载失败：${videoPlayer.escapeHtml(String(e.message || e))}<br>片源可能不可达，去「＋片源」检查地址或换个分类看看。</div>`;
    }
  }

  function renderGrid(prefix = '') {
    if (!elGrid) return;
    if (!state.list.length) {
      elGrid.innerHTML = '<div class="ww-empty-hint">这个分类暂时没内容，换一个看看～</div>';
      return;
    }
    elGrid.innerHTML = prefix + state.list.map((it, i) => {
      const poster = it.poster
        ? `<img class="ww-card-img" src="${videoPlayer.escapeHtml(it.poster)}" loading="lazy" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">`
        : '';
      return `
        <div class="ww-card" data-idx="${i}">
          <div class="ww-card-poster">
            ${poster}
            <div class="ww-card-fallback" ${it.poster ? 'style="display:none"' : ''}>
              <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="8" y="6" width="32" height="36" rx="3"/><path d="M8 22h32"/><circle cx="34" cy="14" r="2"/></svg>
            </div>
            ${it.siteLabel ? `<span class="ww-card-site">${videoPlayer.escapeHtml(it.siteLabel)}</span>` : ''}
            ${it.meta ? `<span class="ww-card-meta">${videoPlayer.escapeHtml(it.meta)}</span>` : ''}
          </div>
          <div class="ww-card-title">${videoPlayer.escapeHtml(it.title)}</div>
        </div>
      `;
    }).join('');
    elGrid.querySelectorAll('.ww-card').forEach(card => {
      card.addEventListener('click', () => openDetail(Number(card.dataset.idx)));
    });
  }

  // 采集源用伪协议，没有可打开的原站页面；其余走应用内浏览器
  function openOriginalSite(item) {
    if (cmsSource.parseCmsUrl(item.playUrl)) { toast('采集源由接口提供，没有可打开的原站页面'); return; }
    openWebPage(item.playUrl, item.title);
  }

  // ========== 详情页 ==========
  async function openDetail(idx) {
    const item = state.list[idx];
    if (!item) return;
    showView('detail');
    elDetail.innerHTML = `
      <div class="ww-detail-loading">⏳ 正在加载详情…</div>
    `;
    try {
      let data;
      const cmsRef = cmsSource.parseCmsUrl(item.playUrl);
      if (cmsRef) {
        const source = cmsCfgList.find(s => s.id === cmsRef.sourceId) || cmsSource.loadSources().find(s => s.id === cmsRef.sourceId);
        if (!source) throw new Error('片源配置已删除');
        const r = await cmsSource.fetchDetail(source, cmsRef.vodId, { timeout: 15000 });
        if (!r.info) throw new Error(r.error || '详情为空');
        data = r.info;
      } else {
        const html = await net.getText(item.playUrl, 15000);
        data = net.parseDetailPage(html, item.playUrl);
      }
      state.detail = { item, data };
      state.activeSourceIdx = 0;
      renderDetail();
    } catch (e) {
      elDetail.innerHTML = `
        <div class="ww-detail-inner">
          <button class="ww-btn ghost mini" id="wwDetailBack">← 返回</button>
          <div class="ww-detail-hero">
            <div class="ww-detail-hero-poster">
              ${item.poster ? `<img src="${videoPlayer.escapeHtml(item.poster)}" alt="">` : `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="8" y="6" width="32" height="36" rx="3"/></svg>`}
            </div>
            <div class="ww-detail-hero-info">
              <h2>${videoPlayer.escapeHtml(item.title)}</h2>
              <p class="ww-empty-hint">详情加载失败：${videoPlayer.escapeHtml(String(e.message || e))}</p>
              <button class="ww-btn primary" id="wwOpenBrowser">🌐 在应用内浏览器打开</button>
            </div>
          </div>
        </div>
      `;
      elDetail.querySelector('#wwDetailBack')?.addEventListener('click', () => showView('discover'));
      elDetail.querySelector('#wwOpenBrowser')?.addEventListener('click', () => openOriginalSite(item));
    }
  }

  function renderDetail() {
    if (!elDetail || !state.detail) return;
    const { item, data } = state.detail;
    const sources = data?.sources || [];
    const activeSource = sources[state.activeSourceIdx];
    const episodes = activeSource?.episodes || [];
    const directStreams = data?.streams || [];

    elDetail.innerHTML = `
      <div class="ww-detail-inner">
        <div class="ww-detail-nav">
          <button class="ww-btn ghost mini" id="wwDetailBack">← 返回列表</button>
          <button class="ww-btn ghost mini" id="wwOpenBrowser">🌐 原站打开</button>
        </div>

        <div class="ww-detail-hero">
          <div class="ww-detail-hero-poster">
            ${item.poster ? `<img src="${videoPlayer.escapeHtml(item.poster)}" alt="" onerror="this.style.display='none'">` : ''}
            ${!item.poster ? `<svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.2"><rect x="8" y="6" width="32" height="36" rx="3"/></svg>` : ''}
          </div>
          <div class="ww-detail-hero-info">
            <h2>${videoPlayer.escapeHtml(item.title)}</h2>
            ${data?.desc ? `<p class="ww-detail-desc">${videoPlayer.escapeHtml(data.desc)}</p>` : ''}
            ${data?.year ? `<span class="ww-detail-tag">${data.year}</span>` : ''}
            ${data?.area ? `<span class="ww-detail-tag">${data.area}</span>` : ''}
          </div>
        </div>

        ${directStreams.length ? `
          <div class="ww-detail-block">
            <div class="ww-detail-block-title">⚡ 直链（${directStreams.length} 条，点一下就播）</div>
            <div class="ww-direct-list">
              ${directStreams.map((u, i) => `
                <button class="ww-btn ghost mini" data-direct="${videoPlayer.escapeHtml(u)}" title="${videoPlayer.escapeHtml(u)}">
                  ▶ ${i + 1} · ${/\.(m3u8)/i.test(u) ? 'HLS' : /\.(mp4)/i.test(u) ? 'MP4' : 'LINK'}
                </button>
              `).join('')}
            </div>
          </div>
        ` : ''}

        ${sources.length ? `
          <div class="ww-detail-block">
            <div class="ww-detail-block-title">🎯 播放源</div>
            <div class="ww-source-row">
              ${sources.map((s, i) => `<button class="ww-source-chip ${i === state.activeSourceIdx ? 'on' : ''}" data-source="${i}">${videoPlayer.escapeHtml(s.name)} ${s.episodes?.length || 0}</button>`).join('')}
            </div>
          </div>
        ` : ''}

        ${episodes.length ? `
          <div class="ww-detail-block">
            <div class="ww-detail-block-title">📺 ${episodes.length} 集</div>
            <div class="ww-episode-grid">
              ${episodes.map((ep, i) => `<button class="ww-episode-btn" data-ep="${i}">${videoPlayer.escapeHtml(ep.name || ('第' + (i + 1) + '集'))}</button>`).join('')}
            </div>
          </div>
        ` : ''}

        ${directStreams.length === 0 && sources.length === 0 && !data?.iframeUrl ? `
          <div class="ww-empty-hint">😢 没挖到播放源。试试上面的「原站打开」，在内部浏览器里看。</div>
        ` : ''}

        ${data?.iframeUrl ? `
          <div class="ww-detail-block">
            <button class="ww-btn" data-iframe="${videoPlayer.escapeHtml(data.iframeUrl)}">用播放器打开原站 iframe</button>
          </div>
        ` : ''}
      </div>
    `;

    // 返回 / 原站打开
    elDetail.querySelector('#wwDetailBack')?.addEventListener('click', () => showView('discover'));
    elDetail.querySelector('#wwOpenBrowser')?.addEventListener('click', () => openOriginalSite(item));

    // 播放源切换
    elDetail.querySelectorAll('.ww-source-chip').forEach(btn => {
      btn.addEventListener('click', () => {
        state.activeSourceIdx = Number(btn.dataset.source);
        renderDetail();
      });
    });

    // 直链 → 播放
    elDetail.querySelectorAll('[data-direct]').forEach(btn => {
      btn.addEventListener('click', () => playUrl(btn.dataset.direct, item.title));
    });

    // 剧集 → 挖直链 → 播放
    elDetail.querySelectorAll('.ww-episode-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        const ep = episodes[Number(btn.dataset.ep)];
        if (!ep) return;
        await playEpisode(ep, item.title);
      });
    });

    // iframe → 播放
    elDetail.querySelectorAll('[data-iframe]').forEach(btn => {
      btn.addEventListener('click', () => playUrl(btn.dataset.iframe, item.title));
    });
  }

  // ========== 播放 ==========
  function playUrl(url, title) {
    state.currentPlayUrl = url;
    state.currentPlayTitle = title || '未命名';
    elPlayTitle.textContent = state.currentPlayTitle;
    showView('playing');
    _videoCtl = videoPlayer.playIn(elStage, { url, title: state.currentPlayTitle }, null);
    say('好呀～陪你看～', 'happy', 2000);
  }

  async function playEpisode(ep, seriesTitle) {
    const label = seriesTitle + ' - ' + (ep.name || '');
    // 采集源的剧集地址本身就是 m3u8/mp4 直链，直接播
    if (/\.(m3u8|mp4|m4v)(\?|$)/i.test(ep.url)) { playUrl(ep.url, label); return; }
    const streams = state.detail?.data?.streams || [];
    if (streams.length) { playUrl(streams[0], label); return; }
    try {
      const html = await net.getText(ep.url, 12000);
      // 过滤广告域名（来自 TVBox 配置 ads 段）：详情页常混进广告直链
      const found = cmsSource.filterAdUrls(net.extractStreamUrls(html), cmsSource.loadAdDomains());
      if (found.length) playUrl(found[0], label);
      else playUrl(ep.url, label);
    } catch {
      playUrl(ep.url, label);
    }
  }

  // 返回详情
  sheetBody.querySelector('#wwPlayBack')?.addEventListener('click', () => {
    videoPlayer.stop();
    if (_videoCtl) { try { _videoCtl.stop(); } catch {} _videoCtl = null; }
    showView('detail');
  });

  // ========== 全屏 / 退出全屏（应用内沉浸，不进系统 Fullscreen） ==========
  // 参照游戏预览/远程画面的既有做法：只加 class 铺满，退出入口始终保留在 ww-topbar，
  // 另外支持 Esc 与安卓返回键；不走 requestFullscreen，避免 WebView/Electron 上盖住退出按钮。
  const sheetEl = $('#sheet');
  const fsBtn = sheetBody.querySelector('#wwFsBtn');
  let isFullscreen = false;
  function setFullscreen(on) {
    isFullscreen = !!on;
    sheetEl.classList.toggle('ww-video-fs', isFullscreen);
    document.body.classList.toggle('ww-video-fs-open', isFullscreen);
    if (fsBtn) {
      fsBtn.textContent = isFullscreen ? '⛶ 退出全屏' : '⛶ 全屏';
      fsBtn.title = isFullscreen ? '退出全屏（Esc / 返回键）' : '全屏（Esc / 返回键可退出）';
    }
  }
  fsBtn?.addEventListener('click', () => setFullscreen(!isFullscreen));
  const onFsKey = (e) => {
    if (e.key === 'Escape' && isFullscreen) { e.preventDefault(); setFullscreen(false); }
  };
  document.addEventListener('keydown', onFsKey);
  // 安卓返回键 / 浏览器后退：沉浸全屏时先退出全屏，不直接关掉看片
  _sheetBackHandler = () => {
    if (!isFullscreen) return false;
    setFullscreen(false);
    return true;
  };
  _wwVideoFsCleanup = () => {
    document.removeEventListener('keydown', onFsKey);
    if (sitesRO) { try { sitesRO.disconnect(); } catch {} sitesRO = null; }
    setFullscreen(false);
  };

  // ========== 陪伴模式切换 ==========
  sheetBody.querySelectorAll('.ww-cb').forEach(btn => btn.addEventListener('click', () => {
    sheetBody.querySelectorAll('.ww-cb').forEach(b => b.classList.remove('on'));
    btn.classList.add('on');
    videoPlayer.setCompanionMode(btn.dataset.mode);
  }));

  // ========== 关闭 sheet ==========
  const origClose = $('#sheetClose').onclick;
  $('#sheetClose').onclick = () => {
    videoPlayer.stop();
    if (_videoCtl) { try { _videoCtl.stop(); } catch {} _videoCtl = null; }
    closeSheet();
  };

  // ========== 启动 ==========
  loadDiscoverList();
}

// 关闭当前 sheet 后重新打开发现页（片源变更后刷新站点栏）
function reopenVideoPanel() {
  try { videoPlayer.stop(); } catch {}
  if (_videoCtl) { try { _videoCtl.stop(); } catch {} _videoCtl = null; }
  closeSheet();
  setTimeout(() => openVideoPanel(), 60);
}

// ========== 片源管理：用户自行填写采集接口地址 ==========
function openCmsManager(onBack) {
  const esc = videoPlayer.escapeHtml;
  // 最近一次导入的 TVBox 配置摘要（render 会重绘面板，状态需保留在闭包里）
  let cmsTvboxState = null;
  // 折叠区展开状态：render 重绘后保持用户上次展开的面板
  let cmsImportOpen = false;
  let cmsBridgeOpen = false;
  // render 会重建 DOM，操作结果先存下来，重建后再显示，避免提示被清空
  let cmsPendingMsg = '';
  // 解析桥地址：render 会重绘面板，手动填过的地址不能丢；同时持久化到本地，重开面板也能记住
  let cmsBridgeUrlCache = cmsBridgeUi.loadBridgeUrl();
  const typeOptions = (sel, allowAuto) =>
    (allowAuto ? `<option value="auto"${sel === 'auto' ? ' selected' : ''}>自动识别格式</option>` : '')
    + cmsSource.SOURCE_TYPES.map(t => `<option value="${t.key}"${sel === t.key ? ' selected' : ''}>${esc(t.label)}</option>`).join('');
  // 检测结果文案：t 为上次检测时间戳时附带「xx 前」提示（回显上次结果用）
  const timeAgo = (t) => {
    const d = Date.now() - Number(t || 0);
    if (d < 60e3) return '刚刚';
    if (d < 3600e3) return `${Math.floor(d / 60e3)} 分钟前`;
    if (d < 86400e3) return `${Math.floor(d / 3600e3)} 小时前`;
    return `${Math.floor(d / 86400e3)} 天前`;
  };
  const probeText = (r, t, id) => {
    const h = cmsSource.getSourceHealth(id || r.id);
    const cool = h.cooling ? ` · 冷却中 ${Math.max(1, Math.ceil((h.cooldownUntil - Date.now()) / 1000))}s` : '';
    const health = `健康分 ${h.score}${cool}`;
    const base = r.ok
      ? `✅ 连通 · ${r.count} 条 · ${r.latency}ms · ${health}`
      : `❌ 失败：${r.error || '无数据'} · ${health}（请检查地址是否正确、是否可访问）`;
    return t ? `${base}（${timeAgo(t)}检测）` : base;
  };
  function render() {
    const prevScroll = $('#sheetBody')?.scrollTop || 0;
    const sources = cmsSource.loadSources();
    const body = `
      <div class="ww-cms-mgr">
        <div class="ww-cms-head">
          <button class="ww-btn ghost mini" id="cmsBack">← 返回看片</button>
          <span class="ww-cms-title">片源管理</span>
        </div>
        <p class="ww-cms-tip">地址由你自己填写和管理，程序只做通用协议解析与展示，不内置、不提供任何站点地址。支持 5 种格式：苹果CMS JSON / 苹果CMS XML / 自定义聚合 JSON / M3U 直链片单 / 外部解析桥（自建服务承接 spider 插件，本程序不执行插件）。</p>

        <div class="ww-cms-add">
          <input id="cmsName" class="ww-cms-input" type="text" maxlength="30" placeholder="名称，如：我的源">
          <input id="cmsApi" class="ww-cms-input" type="text" placeholder="片源地址（接口 / JSON / M3U / 解析桥）">
          <select id="cmsType" class="ww-cms-input ww-cms-select">${typeOptions('auto', true)}</select>
          <button class="ww-btn primary mini" id="cmsAdd">添加</button>
        </div>
        <div class="ww-cms-msg" id="cmsMsg"></div>

        <div class="ww-cms-list-head">
          <span class="ww-cms-list-title">我的片源（${sources.length}）</span>
          <span class="ww-cms-list-sub">展开即管理，不用滑到底部</span>
        </div>
        <div class="ww-cms-list" id="cmsList">
          ${sources.length ? sources.map(s => {
            const saved = cmsSource.loadProbeResults()[s.id];
            return `
            <div class="ww-cms-item" data-id="${esc(s.id)}">
              <div class="ww-cms-item-main">
                <div class="ww-cms-item-row">
                  <label class="ww-cms-toggle">
                    <input type="checkbox" data-act="toggle" ${s.enabled !== false ? 'checked' : ''}>
                    <span class="ww-cms-name">${esc(s.name)}</span>
                  </label>
                  <label class="ww-cms-adult-mark" title="勾选后这个源整体视为 18+ 内容，过滤开关开启时会被整个屏蔽">
                    <input type="checkbox" data-act="adult" ${s.isAdult ? 'checked' : ''}>
                    <span>🔞 成人源</span>
                  </label>
                </div>
                <div class="ww-cms-url">${esc(s.api)}</div>
                <div class="ww-cms-type-row">格式：<select class="ww-cms-input ww-cms-select ww-cms-select-mini" data-act="type">${typeOptions(cmsSource.normalizeType(s.type), false)}</select></div>
              </div>
              <div class="ww-cms-item-ops">
                <button class="ww-btn ghost mini" data-act="probe">测连通</button>
                <button class="ww-btn ghost mini" data-act="reset">重置健康</button>
                <button class="ww-btn ghost mini" data-act="rename">改名</button>
                <button class="ww-btn ghost mini danger" data-act="del">删除</button>
              </div>
              <div class="ww-cms-probe" ${saved ? '' : 'hidden'}>${saved ? esc(probeText(saved, saved.time, s.id)) : ''}</div>
            </div>
          `; }).join('') : '<div class="ww-empty-hint">还没有片源。在上面填入名称与采集接口地址即可添加。</div>'}
        </div>

        <div class="ww-cms-footer">
          <button class="ww-btn ghost mini" id="cmsProbeAll">全部测连通</button>
          <button class="ww-btn ghost mini" id="cmsExport">导出</button>
          <button class="ww-btn ghost mini" id="cmsImport">导入</button>
          <textarea id="cmsImportBox" class="ww-cms-import" placeholder="粘贴以前导出的 JSON 后点导入" hidden></textarea>
          <button class="ww-btn ghost mini" id="cmsImportDo" hidden>确认导入</button>
        </div>

        <details class="ww-cms-fold" id="cmsImportFold"${cmsImportOpen ? ' open' : ''}>
          <summary><span>从清单 URL 批量导入</span><span class="ww-cms-fold-tag">批量</span></summary>
          <div class="ww-cms-fold-body">
            <div class="ww-cms-sub-row">
              <input id="cmsSubUrl" class="ww-cms-input" type="text" placeholder="粘贴清单 JSON 地址（如 .../resources.json）">
              <button class="ww-btn ghost mini" id="cmsSubDo">导入清单</button>
            </div>
            <div class="ww-cms-sub-hint">自动识别清单里的片源地址并推断格式批量添加，已存在的会跳过；爬虫插件类条目需改用「外部解析桥」自行接入。</div>
            <div id="cmsTvboxBox" class="ww-cms-sub-hint"></div>
          </div>
        </details>

        <details class="ww-cms-fold" id="cmsBridgeFold"${cmsBridgeOpen ? ' open' : ''}>
          <summary><span>解析桥</span><span class="ww-cms-fold-tag">电脑端服务 · 手机取源</span></summary>
          <div class="ww-cms-fold-body">
            <div class="ww-cms-sub-row">
              <input id="cmsBridgeUrl" class="ww-cms-input" type="text" value="${esc(cmsBridgeUrlCache)}" placeholder="自动获取，或手填 http://电脑IP:8899">
              <button class="ww-btn ghost mini" id="cmsBridgeAuto">自动获取</button>
              <button class="ww-btn ghost mini" id="cmsBridgeToggle" hidden>启动桥服务</button>
              <button class="ww-btn ghost mini" id="cmsBridgeTest">测试</button>
            </div>
            <div class="ww-cms-sub-hint" id="cmsBridgeHint">地址会自动从同一网络的电脑带出，不用手填；没带出来时点「自动获取」重找，也可以手动填。桥启动后，下面的站点可一键「添加为片源」。</div>
            <div id="cmsBridgeSites" class="ww-cms-sub-hint"></div>
            <div id="cmsPluginBox" class="ww-cms-sub-hint"></div>
          </div>
        </details>
      </div>
    `;
    openSheet('片源管理', body, 'cms-manager-sheet full-sheet');
    const sb = $('#sheetBody');
    if (prevScroll > 0) {
      sb.scrollTop = prevScroll;
      requestAnimationFrame(() => { if (sb.isConnected) sb.scrollTop = prevScroll; });
    }
    const msg = (t) => {
      const el = sb.querySelector('#cmsMsg');
      if (!el) return;
      el.textContent = t || '';
      if (!t) return;
      // 提示条在顶部：如果用户已经滑到下方（导入/解析桥/长列表），不要强行把页面滚回顶部，
      // 改用全局 toast 让操作结果始终可见，也不会把刚展开的导入框滚出视野。
      const r = el.getBoundingClientRect();
      const br = sb.getBoundingClientRect();
      const visible = r.bottom > br.top && r.top < br.bottom;
      if (!visible && typeof toast === 'function') toast(t);
    };
    if (cmsPendingMsg) { msg(cmsPendingMsg); cmsPendingMsg = ''; }
    sb.querySelector('#cmsImportFold')?.addEventListener('toggle', e => { cmsImportOpen = !!e.currentTarget.open; });
    sb.querySelector('#cmsBridgeFold')?.addEventListener('toggle', e => { cmsBridgeOpen = !!e.currentTarget.open; });

    // TVBox 配置摘要区：导入后展示识别结果，并提供「加为片单源」。
    // render() 会重建 sb，所以每次都要重新渲染并重新绑定事件。
    const renderTvboxBox = () => {
      const tvBox = sb.querySelector('#cmsTvboxBox');
      const tv = cmsTvboxState;
      if (!tvBox) return;
      if (!tv || !tv.ok) { tvBox.innerHTML = ''; return; }
      const bits = [];
      if (tv.headers.length) bits.push(`已应用 ${tv.headers.length} 条站点专用请求头`);
      if (tv.ads.length) bits.push(`已应用 ${tv.ads.length} 个广告域名过滤`);
      if (tv.plugins.length) bits.push(`${tv.plugins.length} 个爬虫插件源（需解析桥）`);
      if (tv.parses.length) bits.push(`${tv.parses.length} 个解析接口`);
      if (tv.spider) bits.push('含加密 spider 插件（本程序不执行插件）');
      const liveRows = tv.lives.map((l, i) => `
        <div class="ww-cms-item-row">
          <span class="ww-cms-name">${esc(l.name)}</span>
          <span class="ww-cms-url">${esc(l.url)}</span>
          <button class="ww-btn ghost mini" data-act="addlive" data-live-idx="${i}">加为片单源</button>
        </div>`).join('');
      tvBox.innerHTML = (bits.length
        ? `<div class="ww-cms-sub-title">识别为 TVBox 配置</div><div class="ww-cms-sub-hint">${esc(bits.join('；'))}</div>`
        : '')
        + (tv.lives.length
          ? `<div class="ww-cms-sub-title">直播清单（${tv.lives.length}）</div><div class="ww-cms-sub-hint">M3U 直播地址，可加成片单源</div>${liveRows}`
          : '');
      tvBox.querySelectorAll('[data-act="addlive"]').forEach(b => {
        b.addEventListener('click', () => {
          const idx = Number(b.dataset.liveIdx);
          const l = tv.lives[idx];
          if (!l) return;
          const rr = cmsSource.addSource(l.name, l.url, { type: 'm3u' });
          if (rr.ok) { cmsPendingMsg = `已添加直播片单源：${l.name}`; cmsImportOpen = true; render(); }
          else msg(rr.error || '添加失败');
        });
      });
    };
    renderTvboxBox();
    // 用 dataset.id 找结果框，避免把 id 直接拼进选择器（id 可能含特殊字符）
    const probeBoxFor = (id) => {
      const item = Array.from(sb.querySelectorAll('.ww-cms-item')).find(el => el.dataset.id === id);
      return item ? item.querySelector('.ww-cms-probe') : null;
    };

    const goBack = () => { if (typeof onBack === 'function') onBack(); else closeSheet(); };
    sb.querySelector('#cmsBack')?.addEventListener('click', goBack);
    $('#sheetClose').onclick = goBack;

    const doAddSource = () => {
      const name = sb.querySelector('#cmsName').value;
      const api = sb.querySelector('#cmsApi').value;
      const type = sb.querySelector('#cmsType')?.value || 'auto';
      const r = cmsSource.addSource(name, api, { type });
      if (!r.ok) return msg(r.error || '添加失败');
      cmsPendingMsg = '已添加：' + r.source.name;
      render();
    };
    sb.querySelector('#cmsAdd')?.addEventListener('click', doAddSource);
    sb.querySelectorAll('#cmsName, #cmsApi').forEach(inp => inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); doAddSource(); }
    }));

    sb.querySelector('#cmsSubDo')?.addEventListener('click', async (e) => {
      const input = sb.querySelector('#cmsSubUrl');
      const url = (input && input.value || '').trim();
      if (!url) return msg('请先填入清单 URL');
      const btn = e.currentTarget;
      btn.disabled = true;
      msg('⏳ 正在拉取清单…');
      try {
        const r = await cmsSource.fetchSubscription(url, { timeout: 20000 });
        // 清单里的爬虫插件源（csp_XXX）本程序无法直接消费，先存下来，
        // 供用户在「解析桥」区块里挂到电脑端自建桥上。
        if (r.plugins && r.plugins.length) {
          cmsBridgeUi.saveDetectedPlugins(r.plugins);
          cmsBridgeOpen = true;
        }
        // TVBox 配置：headers / ads 已自动写入本地配置，这里展示摘要并让用户决定是否加直播源
        const tv = r.tvbox;
        if (tv && tv.ok) cmsTvboxState = tv;
        const resultMsg = r.ok
          ? `清单导入完成：找到 ${r.total} 个，新增 ${r.added} 个，跳过 ${r.skipped} 个（已存在）`
            + (r.unsupported ? `；另有 ${r.unsupported} 个爬虫插件源需外部解析桥，已跳过` : '')
          : (r.error || '导入失败');
        if (r.ok) {
          if (input) input.value = '';
          cmsImportOpen = true;
          cmsPendingMsg = resultMsg;
          render();
        } else {
          msg(resultMsg);
        }
      } finally { btn.disabled = false; }
    });

    // ---------- 解析桥区块：电脑端服务 ↔ 手机端片源 ----------
    const bridgeUrlInput = sb.querySelector('#cmsBridgeUrl');
    const bridgeSitesBox = sb.querySelector('#cmsBridgeSites');
    const bridgeHint = sb.querySelector('#cmsBridgeHint');
    const bridgeToggleBtn = sb.querySelector('#cmsBridgeToggle');
    const pluginBox = sb.querySelector('#cmsPluginBox');
    let bridgeRunning = false;
    let bridgeOnDesktop = false;
    bridgeUrlInput?.addEventListener('input', () => {
      cmsBridgeUrlCache = bridgeUrlInput.value;
      cmsBridgeUi.saveBridgeUrl(cmsBridgeUrlCache);
    });

    const setBridgeState = (st) => {
      bridgeOnDesktop = !!st;
      if (!bridgeToggleBtn) return;
      bridgeToggleBtn.hidden = !bridgeOnDesktop;
      if (!st) return;
      bridgeRunning = !!st.running;
      bridgeToggleBtn.textContent = bridgeRunning ? '停止桥服务' : '启动桥服务';
      const url = (st.urls && st.urls[0]) || (st.port ? `http://127.0.0.1:${st.port}` : '');
      if (bridgeRunning && url && bridgeUrlInput && !bridgeUrlInput.value) {
        bridgeUrlInput.value = url;
        cmsBridgeUrlCache = url;
        cmsBridgeUi.saveBridgeUrl(url);
      }
      bridgeHint.textContent = bridgeRunning
        ? `桥服务运行中（${st.siteCount || 0} 个站点）。手机端片源地址填：${url}/site/<站点key>/`
        : '桥服务未启动。点「启动桥服务」即可在电脑上开启；手机连同一 Wi-Fi 后填电脑的局域网地址。';
    };

    const renderBridgeSites = (j) => {
      const sites = Array.isArray(j && j.sites) ? j.sites : [];
      bridgeSitesBox.innerHTML = `<div class="ww-cms-sub-title">桥上站点（${sites.length}）</div>`
        + (sites.length
          ? sites.map(s => `
            <div class="ww-cms-item-row" data-bridge-key="${esc(s.key)}" data-bridge-name="${esc(s.name)}">
              <span class="ww-cms-name">${esc(s.name)}</span>
              <span class="ww-cms-url">${esc(s.key)}</span>
              <button class="ww-btn ghost mini" data-act="add-bridge">添加为片源</button>
            </div>`).join('')
          : '<div class="ww-cms-sub-hint">桥上还没有站点，请检查 cms-bridge-sites.json。</div>');
      bridgeSitesBox.querySelectorAll('[data-act="add-bridge"]').forEach(btn => {
        btn.addEventListener('click', () => {
          const row = btn.closest('[data-bridge-key]');
          const key = row?.dataset.bridgeKey || '';
          const name = row?.dataset.bridgeName || key;
          const base = (bridgeUrlInput?.value || '').trim();
          if (!base) return msg('请先填入桥服务地址');
          const r = cmsSource.addSource(name, cmsBridgeUi.bridgeSiteUrl(base, key), { type: 'bridge' });
          if (r.ok) {
            cmsBridgeUrlCache = base;
            cmsBridgeUi.saveBridgeUrl(base);
            cmsBridgeOpen = true;
            cmsPendingMsg = `已添加片源：${name}`;
            render();
          } else if (r.error === '这个地址已经加过了') {
            msg('这个片源已经加过了');
            btn.disabled = true;
            btn.textContent = '已添加';
          } else {
            msg(r.error || '添加失败');
          }
        });
      });
    };

    const renderPlugins = () => {
      const plugins = cmsBridgeUi.loadDetectedPlugins();
      if (!plugins.length) { pluginBox.innerHTML = ''; return; }
      const rows = plugins.slice(0, 40).map(p => `
        <div class="ww-cms-item-row" data-plugin-key="${esc(p.key)}">
          <span class="ww-cms-name">${esc(p.name)}</span>
          <span class="ww-cms-url">${esc(p.api)}</span>
          <button class="ww-btn ghost mini" data-act="attach">挂到解析桥</button>
        </div>`).join('');
      pluginBox.innerHTML = `<div class="ww-cms-sub-title">清单里的爬虫插件源（${plugins.length}）</div>`
        + `<div class="ww-cms-sub-hint">这些是插件标识，本程序不执行插件。若电脑端桥上已有对应站点，填好桥地址后可逐个挂载。</div>`
        + rows;
      pluginBox.querySelectorAll('[data-act="attach"]').forEach(btn => {
        btn.addEventListener('click', () => {
          const key = btn.closest('[data-plugin-key]')?.dataset.pluginKey || '';
          const base = (bridgeUrlInput?.value || '').trim();
          if (!base) return msg('请先填入桥服务地址');
          const pl = cmsBridgeUi.loadDetectedPlugins().find(p => p.key === key);
          const r = cmsBridgeUi.attachPluginsToBridge(base, pl ? [pl] : [], (n, api, opts) => cmsSource.addSource(n, api, opts));
          if (r.ok && r.added) { cmsBridgeOpen = true; cmsPendingMsg = `已挂载：${pl?.name || key}`; render(); }
          else msg(r.failed?.[0]?.error || '挂载失败');
        });
      });
    };

    let bridgeRefreshSeq = 0;
    const refreshBridgeSites = async () => {
      const base = (bridgeUrlInput?.value || '').trim();
      const seq = ++bridgeRefreshSeq;
      if (!base) { bridgeSitesBox.innerHTML = ''; return; }
      bridgeSitesBox.innerHTML = '⏳ 正在读取桥上的站点…';
      const ctl = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch {} }, 8000) : null;
      try {
        const res = await fetch(base.replace(/\/+$/, '') + '/v1/health', ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' });
        const j = await res.json();
        if (!j || !j.ok || !Array.isArray(j.sites)) throw new Error('桥服务未响应或格式不对');
        if (seq !== bridgeRefreshSeq) return;
        cmsBridgeUrlCache = base;
        cmsBridgeUi.saveBridgeUrl(base);
        renderBridgeSites(j);
      } catch (e) {
        if (seq !== bridgeRefreshSeq) return;
        const aborted = e && (e.name === 'AbortError' || String(e).includes('AbortError'));
        bridgeSitesBox.innerHTML = `❌ 连不上：${esc(aborted ? '连接超时，请检查电脑桥服务、同一 Wi-Fi 和防火墙' : String(e && e.message || e))}`;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    sb.querySelector('#cmsBridgeTest')?.addEventListener('click', async () => {
      await refreshBridgeSites();
    });

    bridgeToggleBtn?.addEventListener('click', async () => {
      if (!bridgeOnDesktop) return;
      bridgeToggleBtn.disabled = true;
      try {
        const r = await cmsBridgeUi.bridgeToggle(bridgeRunning);
        if (!r || r.ok === false) {
          msg('操作失败：' + (r?.error || '未知错误'));
          return;
        }
        setBridgeState(r);
        if (r.running) {
          await refreshBridgeSites();
          msg(`桥服务已启动：${r.siteCount || 0} 个站点`);
        } else {
          bridgeSitesBox.innerHTML = '';
          msg('桥服务已停止');
        }
      } finally {
        bridgeToggleBtn.disabled = false;
      }
    });

    // 自动带出解析桥地址：桌面端读本机桥状态；手机端复用设备互联的发现链路
    const autoFillBridge = async (force = false) => {
      const btn = sb.querySelector('#cmsBridgeAuto');
      if (btn) btn.disabled = true;
      try {
        if (bridgeHint) bridgeHint.textContent = force
          ? '正在重新查找同一网络的解析桥…'
          : '正在自动带出解析桥地址…';
        const r = await cmsBridgeUi.autoDetectBridgeUrl({
          discoverWide: () => link.phoneDiscoverWideAsync(),
          scan: () => link.phoneScanAsync(),
          phoneStatus: () => link.phoneStatus(),
        }, { force });
        if (!sb.isConnected) return;
        if (!r.url) {
          if (bridgeHint) bridgeHint.textContent = r.reason === 'no-peer'
            ? '没找到电脑。确认电脑端桥服务已启动、两台设备在同一网络；也可以手动填地址。'
            : '找到了电脑，但连不上解析桥。请确认电脑端已启动桥服务，或点「自动获取」重试。';
          return;
        }
        if (bridgeUrlInput) {
          bridgeUrlInput.value = r.url;
          cmsBridgeUrlCache = r.url;
        }
        cmsBridgeUi.saveBridgeUrl(r.url);
        const from = r.source === 'cache' ? '上次成功地址' : r.source === 'desktop' ? '本机桥服务' : '同一网络的电脑';
        if (bridgeHint) bridgeHint.textContent = `已自动带出解析桥：${r.url}（${from}）`;
        await refreshBridgeSites();
      } finally {
        if (btn && btn.isConnected) btn.disabled = false;
      }
    };
    sb.querySelector('#cmsBridgeAuto')?.addEventListener('click', () => autoFillBridge(true));

    (async () => {
      const st = await cmsBridgeUi.bridgeStatus();
      if (st) {
        setBridgeState(st);
        // 桌面端把解析桥折叠区展开，手机端保持收起，避免占屏
        cmsBridgeOpen = true;
        const fold = sb.querySelector('#cmsBridgeFold');
        if (fold) fold.open = true;
        if (st.running) await refreshBridgeSites();
        return;
      }
      await autoFillBridge(false);
    })();

    renderPlugins();

    sb.querySelectorAll('.ww-cms-item').forEach(item => {
      const id = item.dataset.id;
      const probeBox = item.querySelector('.ww-cms-probe');
      const runProbe = async () => {
        const src = cmsSource.loadSources().find(s => s.id === id);
        if (!src) return;
        probeBox.hidden = false;
        probeBox.textContent = '⏳ 检测中…';
        const r = await cmsSource.probeSource(src, { timeout: 10000 });
        cmsSource.saveProbeResult(r);
        probeBox.textContent = probeText(r);
      };
      item.querySelector('select[data-act="type"]')?.addEventListener('change', e => {
        const key = e.target.value;
        cmsSource.updateSource(id, { type: key });
        msg('格式已改为：' + (cmsSource.SOURCE_TYPES.find(t => t.key === key)?.label || key));
      });
      item.querySelectorAll('[data-act]:not(select)').forEach(btn => {
        btn.addEventListener('click', () => {
          const act = btn.dataset.act;
          if (act === 'toggle') { cmsSource.setSourceEnabled(id, btn.checked); msg(btn.checked ? '已启用' : '已停用'); }
          else if (act === 'adult') { cmsSource.setSourceAdult(id, btn.checked); msg(btn.checked ? '已标记为成人源（18+ 过滤开启时会整体屏蔽）' : '已取消成人源标记'); }
          else if (act === 'probe') runProbe();
          else if (act === 'reset') { cmsSource.resetSourceHealth(id); cmsPendingMsg = '健康状态已重置，可以重新使用这个源'; render(); }
          else if (act === 'del') { if (confirm('确定删除这个片源？')) { cmsSource.removeSource(id); cmsSource.clearProbeResult(id); cmsPendingMsg = '已删除片源'; render(); } }
          else if (act === 'rename') {
            const src = cmsSource.loadSources().find(s => s.id === id);
            const v = prompt('新名称：', src ? src.name : '');
            if (v && v.trim()) { cmsSource.updateSource(id, { name: v.trim() }); cmsPendingMsg = '已改名为：' + v.trim(); render(); }
          }
        });
      });
    });

    sb.querySelector('#cmsProbeAll')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.disabled) return;
      const total = cmsSource.loadSources().filter(s => s.enabled !== false).length;
      if (!total) return msg('还没有已启用的片源');
      const label = btn.textContent;
      btn.disabled = true;
      try {
        const rs = await cmsSource.probeAll({
          timeout: 10000,
          concurrency: 6,
          onResult: (r, done, all) => {
            cmsSource.saveProbeResult(r);
            const box = probeBoxFor(r.id);
            if (box) { box.hidden = false; box.textContent = probeText(r); }
            btn.textContent = `⏳ ${done}/${all}`;
            msg(`⏳ 正在检测全部片源… ${done}/${all}`);
          },
        });
        const ok = rs.filter(r => r.ok).length;
        msg(`检测完成：${ok}/${rs.length} 个可用` + (ok < rs.length ? '；失败原因见各片源下方' : ''));
        // 关键：这里不能调 render()，openSheet 会重建 #sheetBody，
        // 把刚写进去的逐项结果和这条汇总消息一起清空，表现为「点了一键全测没反应」
      } catch (err) {
        msg('检测失败：' + String(err && err.message || err));
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    });
    sb.querySelector('#cmsExport')?.addEventListener('click', () => {
      const text = cmsSource.exportSources();
      const box = sb.querySelector('#cmsImportBox');
      box.hidden = false; box.value = text; box.select();
      msg('已生成配置 JSON，可复制保存。');
    });
    sb.querySelector('#cmsImport')?.addEventListener('click', () => {
      const box = sb.querySelector('#cmsImportBox');
      box.hidden = false;
      const doBtn = sb.querySelector('#cmsImportDo');
      doBtn.hidden = false;
      doBtn.onclick = () => {
        const r = cmsSource.importSources(box.value);
        const resultMsg = r.ok
          ? `已导入 ${r.count} 个片源` + (r.unsupported ? `；另有 ${r.unsupported} 个爬虫插件源不是采集接口，本程序不支持，已跳过` : '')
          : (r.error || '导入失败');
        if (r.ok) { cmsPendingMsg = resultMsg; render(); }
        else msg(resultMsg);
      };
    });
  }
  render();
}

// ---------- mini ----------
function applyFraming() {
  if (!pet) return;
  const peek = $('#pet').classList.contains('peek');
  const isTabMini = document.body.classList.contains('tab-mini');
  // tab-mini 模式下 pet 已恢复正常尺寸居中，用 normal framing；
  // 只有真正的 mini-mode（无 tab-mini 类，即 pet-only 小浮窗）才用 mini framing
  const mini = !isTabMini && document.body.classList.contains('mini-mode');
  pet.setFraming(mini ? 'mini' : (peek ? 'close' : (PET_ONLY ? 'full' : 'normal')));
}

function setMini(on) {
  if (on && !$('#sheet').hidden) closeSheet();
  // 兜底：不管 sheet 状态，确保所有弹层相关的 body class 和 backdrop 都清掉
  document.body.classList.remove('sheet-open', 'chat-open', 'more-open', 'full-open', 'ow-open');
  const bd = $('#sheetBackdrop');
  if (bd) { bd.classList.remove('on'); bd.hidden = true; bd.style.pointerEvents = ''; }
  const s = $('#sheet');
  if (s && !s.hidden) { s.classList.remove('on'); s.hidden = true; s.className = 'sheet'; }
  store.set('mini', on);
  document.body.classList.toggle('mini-mode', on);
  $('#pet').classList.toggle('mini', on);
  $('#pet').classList.remove('peek');
  if (on) {
    renderToday();
    bubble.classList.remove('on');
    bubble.hidden = true;
  } else {
    setTimeout(() => say('我回来啦。', 'happy', 3200), 260);
  }
  applyFraming();
  scheduleHomeMeasure(true);
}

function renderToday() {
  renderTodayInto($('#todayList'));
}
function renderTodayInto(list) {
  if (!list) return;
  list.innerHTML = upcoming().slice(0, 5).map(r => `
    <li><span>${r.t}</span><b>${r.title}</b><em>${r.mm < 60 ? '马上' : Math.floor(r.mm / 60) + ' 小时后'}</em></li>
  `).join('');
}

// ---------- 浮窗：触摸边框 + 缩放手柄 ----------
function initOverlayHandles() {
  const petEl = $('#pet');
  if (!petEl) return;
  // 已在别的路径创建过就跳过（防御重复调用）
  if (petEl.querySelector('.ov-frame')) return;
  const frame = document.createElement('div');
  frame.className = 'ov-frame';
  const handle = document.createElement('div');
  handle.className = 'ov-handle';
  handle.setAttribute('aria-label', '拖动调节浮窗大小');
  petEl.appendChild(frame);
  petEl.appendChild(handle);

  let hideTimer = 0;
  const show = () => {
    clearTimeout(hideTimer);
    petEl.classList.add('ov-active');
  };
  const hideSoon = (ms) => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!petEl.classList.contains('dragging')) petEl.classList.remove('ov-active');
    }, ms == null ? 1600 : ms);
  };

  // 触摸/按下浮窗任何位置都亮一下边框，显示可拖拉范围；面板打开时不打扰
  petEl.addEventListener('pointerdown', () => {
    if (!$('#sheet').hidden) return;
    show();
  });
  petEl.addEventListener('pointerup', () => hideSoon());
  petEl.addEventListener('pointercancel', () => hideSoon(400));

  // 右下角手柄：拖动改浮窗整体缩放（原生放大 WebView，3D/2D 内容等比变化）
  let sz = null;
  handle.addEventListener('pointerdown', e => {
    e.preventDefault(); e.stopPropagation();
    if (dockLock) { toast('先解锁位置才能调大小'); return; }
    try { handle.setPointerCapture(e.pointerId); } catch {}
    const cur = nativeBridge && nativeBridge.getOverlayScale
      ? Number(nativeBridge.getOverlayScale()) || 1
      : Number(store.get('ovScale', 1)) || 1;
    sz = { x: e.screenX, y: e.screenY, s: cur };
    try { nativeBridge && nativeBridge.setResizeGesture && nativeBridge.setResizeGesture(true); } catch {}
    show();
  });
  handle.addEventListener('pointermove', e => {
    if (!sz) return;
    e.preventDefault(); e.stopPropagation();
    // 用屏幕坐标（已是 dp）计算位移：缩放会改窗口尺寸和位置，clientX/Y 会被窗口移动污染
    const d = Math.max(e.screenX - sz.x, e.screenY - sz.y);
    const next = Math.max(0.6, Math.min(1.6, sz.s + d / 260));
    try { nativeBridge && nativeBridge.setOverlayScale && nativeBridge.setOverlayScale(next); } catch {}
    applyOvZoom();
    syncOverlayClip();
  });
  const endSize = e => {
    if (!sz) return;
    sz = null;
    try { nativeBridge && nativeBridge.setResizeGesture && nativeBridge.setResizeGesture(false); } catch {}
    const v = nativeBridge && nativeBridge.getOverlayScale ? Number(nativeBridge.getOverlayScale()) : 1;
    store.set('ovScale', v);
    hideSoon(900);
    toast('浮窗大小已调整');
  };
  handle.addEventListener('pointerup', endSize);
  handle.addEventListener('pointercancel', endSize);
}

// ---------- drag / interactions ----------
function initPetInteractions() {
  const petEl = $('#pet');
  const stage = $('#stage');
  let drag = null;
  const pts = new Map();
  let gest = null;

  // 2D 模式拖拽本身不保存位置，历史偏移都是旧版 3D 留下的，直接归零；
  // 3D 模式则按当前视口钳制，杜绝跨视口残留把人推出屏幕
  // 安卓浮窗：模型钉在画布中央，拖模型=拖整个窗口（窗口跟手指走才是桌宠直觉）
  const phoneOverlay = PET_ONLY && isPhoneApp && !!(nativeBridge && nativeBridge.setOverlayOrigin);
  const storedPos = store.get('pos', { dx: 0, dy: 0 });
  petPos = (avatarMode === '2d' || phoneOverlay) ? { dx: 0, dy: 0 } : clampPetPos(storedPos);
  petEl.style.setProperty('--dx', petPos.dx + 'px');
  petEl.style.setProperty('--dy', petPos.dy + 'px');

  petEl.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    try { petEl.setPointerCapture(e.pointerId); } catch {}
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      drag = null;
      petEl.classList.remove('dragging');
      const [a, b] = [...pts.values()];
      gest = { d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, mx0: (a.x + b.x) / 2 };
    } else if (pts.size === 1) {
      drag = { x: e.clientX, y: e.clientY, dx: petPos.dx, dy: petPos.dy, moved: false, t: Date.now(), yaw: e.shiftKey, win: null };
      if (phoneOverlay) {
        // 窗口位移用 screenX/Y 计算：屏幕坐标不受窗口移动影响，
        // 不存在 clientY 被窗口位移污染、越拖越反向的问题
        let ox = 0, oy = 0;
        try { const o = String(nativeBridge.getOverlayOrigin()).split(','); ox = Number(o[0]) || 0; oy = Number(o[1]) || 0; } catch {}
        drag.win = { sx: e.screenX, sy: e.screenY, ox, oy };
      }
      petEl.classList.add('dragging');
      // 按住模型期间禁止原生/系统把这次手势当成移动窗口，否则窗口一动 clientY 就被污染，
      // 表现为往标题栏方向拖模型反而往下掉
      document.body.classList.add('pet-dragging');
      try { nativeBridge && nativeBridge.setPetDragging && nativeBridge.setPetDragging(true); } catch {}
    }
  });

  petEl.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (dockLock) return;
    if (gest && pts.size >= 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      const mx = (a.x + b.x) / 2;
      pet.zoomBy(d / gest.d0);
      gest.d0 = d; gest.mx0 = mx;
      return;
    }
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 6) drag.moved = true;
    if (!drag.moved) return;
    if (drag.yaw) {
      pet.yawBy(dx * 0.006);
      drag.x = e.clientX; drag.y = e.clientY;
      return;
    }
    if (drag.win) {
      // screenX/Y 本身就是屏幕 dp，无需再除缩放
      try { nativeBridge.setOverlayOrigin(drag.win.ox + (e.screenX - drag.win.sx), drag.win.oy + (e.screenY - drag.win.sy)); } catch {}
      return;
    }
    if (avatarMode === '2d') return;
    const r = petEl.getBoundingClientRect();
    const sr = stage.getBoundingClientRect();
    let nx = drag.dx + dx, ny = drag.dy + dy;
    const maxX = Math.max(0, (sr.width - r.width) / 2 - 8);
    nx = Math.max(-maxX, Math.min(maxX, nx));
    const restTop = r.top - sr.top - petPos.dy;
    const restBottom = r.bottom - sr.top - petPos.dy;
    if (isHomeStage()) {
      const minY = homeLayout.ceiling + 44 - restTop;
      const maxY = homeLayout.floor - restBottom;
      ny = Math.max(minY, Math.min(maxY, ny));
    } else {
      const maxY = Math.max(0, sr.height - r.height - 118);
      ny = Math.max(70 - restTop, Math.min(maxY, ny));
    }
    petPos.dx = nx; petPos.dy = ny;
    petEl.style.setProperty('--dx', nx + 'px');
    petEl.style.setProperty('--dy', ny + 'px');
    scheduleHomeBubble();
  });

  const up = e => {
    pts.delete(e.pointerId);
    if (pts.size < 2) gest = null;
    if (pts.size === 0) {
      document.body.classList.remove('pet-dragging');
      try { nativeBridge && nativeBridge.setPetDragging && nativeBridge.setPetDragging(false); } catch {}
      setTimeout(syncOverlayClip, 120);
    }
    if (!drag) return;
    const wasTap = !drag.moved && Date.now() - drag.t < 400;
    petEl.classList.remove('dragging');
    drag = null;
    if (wasTap) {
      if (document.body.classList.contains('mini-mode')) { setMini(false); return; }
      pat();
    } else if (!drag.win) {
      store.set('pos', { dx: petPos.dx, dy: petPos.dy });
    }
  };
  petEl.addEventListener('pointerup', up);
  petEl.addEventListener('pointercancel', up);

  petEl.addEventListener('wheel', e => {
    if (avatarMode !== '3d') return;
    if (dockLock) return;
    e.preventDefault();
    pet.zoomBy(e.deltaY < 0 ? 1.09 : 0.92);
  }, { passive: false });

  // look at finger
  stage.addEventListener('pointermove', e => {
    if (drag || !pet) return;
    const r = petEl.getBoundingClientRect();
    const nx = ((e.clientX - (r.left + r.width / 2)) / (r.width * 0.9));
    const ny = ((e.clientY - (r.top + r.height * 0.32)) / (r.height * 0.6));
    pet.setLook(nx * 0.7, ny * 0.5);
  });
  stage.addEventListener('pointerleave', () => pet?.resetLook());

  // petting the head area
  petEl.addEventListener('dblclick', () => {
    if (document.body.classList.contains('mini-mode')) { setMini(false); return; }
    if (viewTouched) { pet.resetView(); toast('视角已复位'); }
  });
}

// ---------- topbar info ----------
function tickTopBar() {
  const d = new Date();
  const h = d.getHours();

  // 1) 主信息：本机媒体 > 远端媒体（对方设备正在看/听） > 天气 > 问候
  const cur = mediaWatch.currentMediaState();
  const remote = mediaWatch.remoteMediaState();
  const topMain = $('#topMain');
  if (topMain) {
    let label = '', icon = '', hasMedia = false;
    if (cur && cur.active && cur.media && cur.media.state === 'playing') {
      hasMedia = true;
      icon = cur.media.kind === 'video' ? '▶' : '♪';
      label = String(cur.media.title || '').trim();
    } else if (remote && remote.active && remote.media && remote.media.state === 'playing') {
      hasMedia = true;
      icon = '📱';
      label = String(remote.media.title || '').trim();
    }
    if (hasMedia) {
      topMain.textContent = label ? `${icon} ${label}` : `${icon} 正在播放`;
    } else if (lastWeatherData) {
      const temp = Math.round(Number(lastWeatherData.temp) * 10) / 10;
      const wd = wxApi.weatherDesc(lastWeatherData.code);
      topMain.textContent = `${wd.icon || ''} ${temp}℃`.trim();
    } else {
      topMain.textContent = slotGreeting(h);
    }
  }

  // 副信息：时段问候 + 日期（如果主信息已经是问候，副信息就只显示日期）
  const subLine = $('#subLine');
  if (subLine) {
    const w = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    const dateStr = `${d.getMonth() + 1}月${d.getDate()}日 周${w}`;
    const localPlaying = !!(cur && cur.active && cur.media && cur.media.state === 'playing');
    const remotePlaying = !!(remote && remote.active && remote.media && remote.media.state === 'playing');
    const hasWeather = !!lastWeatherData;
    if (localPlaying || remotePlaying) {
      const greet = slotGreeting(h);
      if (hasWeather && lastWeatherData.city) {
        subLine.textContent = `${greet} · ${dateStr} · ${lastWeatherData.city}`;
      } else {
        subLine.textContent = `${greet} · ${dateStr}`;
      }
    } else if (hasWeather) {
      const place = lastWeatherData.city ? lastWeatherData.city : '当前位置';
      const wd = wxApi.weatherDesc(lastWeatherData.code);
      const greet = slotGreeting(h);
      subLine.textContent = `${greet} · ${dateStr} · ${place} · ${wd.text || ''}`.replace(/ · $/, '');
    } else {
      subLine.textContent = dateStr;
    }
  }

  updateBellBadge();
  if (document.body.classList.contains('mini-mode')) renderToday();
}

function slotGreeting(h) {
  if (h >= 5 && h < 9) return '早上好';
  if (h >= 9 && h < 12) return '上午好';
  if (h >= 12 && h < 14) return '中午好';
  if (h >= 14 && h < 18) return '下午好';
  if (h >= 18 && h < 22) return '晚上好';
  return '夜深了';
}

// ---------- proactive chatter（她主动找你说话） ----------
const P_MIN = 60000, P_HOUR = 3600000;
let lastActiveAt = Date.now();
let proactiveNextAt = Date.now() + 4 * P_MIN;
const proactiveTimes = [];
const markActive = () => { lastActiveAt = Date.now(); };

function pickProactiveReason(st) {
  const now = Date.now();
  const awayChat = now - (st.lastChat || now);
  const h = new Date().getHours();
  if (h >= 0 && h < 6) return null;
  // 逛街：每天最多主动换一次新造型（网上图库免配置，随时可逛）
  if (!pendingProposal && h >= 9 && h < 21 && store.get('lastNewLookDay', '') !== dateKey() && Math.random() < 0.3) return 'newLook';
  if (awayChat > 6 * P_HOUR) return 'miss';
  if (h >= 5 && h < 9 && awayChat > 10 * P_HOUR) return 'morning';
  if (st.valence > 0.9 && Math.random() < 0.55) return 'joy';
  if (st.valence < -0.5) return 'gripe';
  if (life.pendingTopic() && Math.random() < 0.45) return 'followUp';
  if (now - lastActiveAt > 40 * P_MIN) return 'silence';
  if (st.closeness > 0.55 && Math.random() < 0.4) return 'remember';
  return Math.random() < 0.5 ? 'joy' : 'return';
}

async function fireProactive(forceReason) {
  const now = Date.now();
  if (talking || !$('#sheet').hidden) return;
  if (now - lastSay < 90000) return; // 距上次开口 >90 秒
  while (proactiveTimes.length && now - proactiveTimes[0] > P_HOUR) proactiveTimes.shift();
  if (proactiveTimes.length >= 2) { proactiveNextAt = proactiveTimes[0] + P_HOUR + P_MIN; return; }
  const st = life.state();
  let reason = forceReason || pickProactiveReason(st);
  if (!reason) { proactiveNextAt = now + 10 * P_MIN; return; }
  // 逛街换新造型：找图发提案，失败则退回普通主动消息
  if (reason === 'newLook') {
    if (await fireNewLook()) {
      proactiveTimes.push(now);
      proactiveNextAt = now + (60 + Math.random() * 60) * P_MIN;
      return;
    }
    reason = 'return';
  }
  let r = null;
  if (brain.anyModelReady()) r = await brain.proactiveChat(reason);
  if (!r) r = life.composeProactive(reason);
  if (!r) { proactiveNextAt = now + 12 * P_MIN; return; }
  if (reason === 'followUp') { const f = life.pendingTopic(); if (f) life.markAsked(f.id); }
  proactiveTimes.push(now);
  proactiveNextAt = now + (25 + Math.random() * 30) * P_MIN;
  life.rememberLine(r.t);
  life.logEvent('她主动找我（' + ({ morning: '早晨问候', return: '回来了', silence: '有点冷清', joy: '分享开心', gripe: '求安慰', followUp: '追问近况', remember: '想起他', miss: '想他了', media: '陪他听歌/看剧' }[reason] || '想说说话') + '）');
  addMsg(r.t, 'her');
  if (document.hidden) {
    notify('晚晚', r.t);
  } else {
    say(r.t, r.e, 6500, { tap: true });
    pop();
  }
}

// 她主动"逛街"：自己找图直接换好，再发消息来炫耀，不需要确认。成功返回 true
async function fireNewLook() {
  try {
    const kind = avatarMode === '2d' && Math.random() < 0.6 ? 'outfit' : 'scene';
    const item = await findLookItem(kind, '');
    if (item.error) return false;
    store.set('lastNewLookDay', dateKey());
    const p = await adoptLook(kind, item);
    const thumb = await wardrobe.thumbOf(item.src).catch(() => '');
    const text = pickLine(AUTO_LOOK_LINES[kind], 'auto:' + kind);
    addMsg(text, 'her', true, [{ kind: 'image', name: item.name, thumb, srcKey: p.srcKey }]);
    life.logEvent('她逛街回来，自己换好了' + (kind === 'outfit' ? '新衣服' : '新场景'));
    if (document.hidden) notify('晚晚', text);
    else say(text, 'happy', 6500, { tap: true });
    return true;
  } catch { return false; }
}
function proactiveLoop() {
  setInterval(() => {
    if (Date.now() < proactiveNextAt) return;
    fireProactive().catch(() => { proactiveNextAt = Date.now() + 10 * P_MIN; });
  }, 60000);
  // 离开一段时间后回来：她先开口
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    const away = Date.now() - lastActiveAt;
    markActive();
    if (away > 20 * P_MIN) setTimeout(() => fireProactive('return'), 2500);
  });
}

// ---------- 媒体陪伴独立主动互动（不走全局 fireProactive 频率限制） ----------
let lastMediaChatAt = 0;
let nextPeriodicAt = 0;                    // 下次周期性续聊的时间点（触发时预设，避免每次重算随机）
const MEDIA_GAP_EVENT = 2 * 60000;         // 事件触发（开场/切歌/状态变化）最小间隔
const MEDIA_PERIODIC_MIN = 5 * 60000;      // 周期性续聊最小间隔
const MEDIA_PERIODIC_MAX = 8 * 60000;      // 周期性续聊最大间隔
function scheduleNextPeriodic() {
  nextPeriodicAt = Date.now() + MEDIA_PERIODIC_MIN + Math.random() * (MEDIA_PERIODIC_MAX - MEDIA_PERIODIC_MIN);
}

async function fireMediaChat(trigger, extraSys) {
  if (talking) return; // 她正在说话就跳过本次，避免打断
  const now = Date.now();
  // 事件触发走统一冷却，周期性的由 scheduleNextPeriodic 预设时间点控制
  if (trigger !== 'periodic' && now - lastMediaChatAt < MEDIA_GAP_EVENT) return;
  lastMediaChatAt = now;
  // 每次搭话（无论事件还是周期性）后都重设下次续聊时间
  scheduleNextPeriodic();
  let r = null;
  try { r = await brain.proactiveChat('media', { extraSys: extraSys || '' }); } catch {}
  if (!r) {
    try { r = life.composeProactive('media'); } catch {}
  }
  if (!r) return;
  life.rememberLine(r.t);
  const kindMap = {
    start: '陪他开始听', switch: '陪他切歌',
    pause: '关心一下暂停', resume: '陪他继续', end: '陪他听完',
    periodic: '陪着聊两句', seek: '注意到他跳进度',
  };
  life.logEvent('媒体陪伴主动搭话（' + (kindMap[trigger] || trigger) + '）');
  addMsg(r.t, 'her');
  if (document.hidden) { notify('晚晚', r.t); }
  else { say(r.t, r.e, 6500, { tap: true }); pop(); }
}

function startMediaProactive() {
  let prevState = 'inactive';
  let prevTitle = '';
  let prevPosition = -1;

  mediaWatch.onUpdate((state) => {
    if (!mediaWatch.watchEnabled()) { prevState = 'inactive'; prevTitle = ''; prevPosition = -1; return; }
    if (!state || !state.media) { prevState = 'inactive'; return; }
    const m = state.media;
    const wasActive = prevState !== 'inactive';
    const nowActive = !!state.active;
    const titleChanged = m.title && m.title !== prevTitle;

    if (!wasActive && nowActive && m.state === 'playing') {
      // 刚开场：从 inactive → playing
      fireMediaChat('start', '他刚开始播放，主动搭第一句话，自然顺着内容开场。');
    } else if (nowActive && wasActive && titleChanged && m.state === 'playing') {
      // 切歌/换剧
      fireMediaChat('switch', '他切了一首新歌/新剧，顺着新的内容搭话。');
    } else if (m.state === 'paused' && prevState !== 'paused' && prevState !== 'inactive') {
      // 暂停
      fireMediaChat('pause', '他把播放暂停了，可以自然关心一下，比如"怎么停啦？"或者"要去忙别的吗？"语气轻轻的，别逼他回答。');
    } else if (m.state === 'playing' && prevState === 'paused') {
      // 恢复播放
      fireMediaChat('resume', '他又继续播放了，可以自然接一句，比如"又回来啦~"或者"继续听呀"。');
    } else if (m.state === 'stopped' && prevState === 'playing') {
      // 播放完了
      fireMediaChat('end', '他听完了/看完了，可以说"这首好听吗？"或者"这集看爽了？"简短就行。');
    } else if (m.state === 'playing' && prevPosition >= 0) {
      // 大幅跳进度（快进/快退超过 30 秒）
      const jump = Math.abs(m.position - prevPosition);
      if (jump > 30000) {
        fireMediaChat('seek', '他跳了一下进度（可能快进到高潮或者跳过一段），可以顺势搭话，比如"跳到哪儿啦？"');
      }
    }

    prevState = m.state;
    prevTitle = nowActive ? (m.title || '') : '';
    prevPosition = nowActive ? m.position : -1;
  });

  // 周期性续聊：播放中每隔 5-8 分钟随机搭一句话，让她全程有存在感
  setInterval(() => {
    if (!mediaWatch.watchEnabled()) return;
    const st = mediaWatch.currentMediaState();
    if (!st || !st.active || !st.media || st.media.state !== 'playing') return;
    const now = Date.now();
    if (now < nextPeriodicAt) return;
    const m = st.media;
    const isVideo = m.kind === 'video';
    fireMediaChat('periodic',
      `他正在${isVideo ? '看' : '听'}${m.title}，已经持续播放好一阵子了。` +
      `自然地顺着当前内容搭一句话，可以聊聊氛围、节奏、歌词/台词、或者简单陪一句。` +
      `不要说"我一直在听你..."这种，就像自然而然想到什么说什么。1~2 句，口语化。`
    );
  }, 30000);
}

// 知识库定期清理：每 7 天触发一次，让她自己 kb_list_entries + kb_del_entry
// 检查间隔 12 小时，避免频繁触发
const KB_CHECK_INTERVAL = 12 * 3600000;  // 12h
const KB_CHECK_CYCLE = 7 * 86400000;    // 7d
function kbCleanupLoop() {
  const run = async () => {
    const last = store.get('lastKbCheckAt', 0);
    const now = Date.now();
    // 距离上次清理还没到 7 天，跳过
    if (now - last < KB_CHECK_CYCLE) return;
    // 知识库不到 5 条也跳过，没必要清理空库
    try {
      const docs = await kb.listDocs();
      if (docs.length < 5) { store.set('lastKbCheckAt', now); return; }
    } catch { return; }
    // 不在深夜 0-6 点触发
    const h = new Date().getHours();
    if (h >= 0 && h < 6) return;
    // 不在她正在说话或有弹窗时触发
    if (talking || !$('#sheet').hidden) return;
    store.set('lastKbCheckAt', now);
    try { await fireProactive('kbCheck'); } catch {}
  };
  // 启动时先检查一次，之后每 12h 检查
  setTimeout(run, 15000);
  setInterval(run, KB_CHECK_INTERVAL);
}

// ---------- boot ----------
// 全局控件绑定：独立于 boot，即使 boot 中途抛错，底部按钮也一定能点。
// 真机 WebView 上 click 有时被触摸层吞掉，额外绑 touchend 并去重。
function bindGlobalControls() {
  const lastFire = new WeakMap();
  const bind = (sel, fn) => {
    const el = $(sel);
    if (!el) return;
    const fire = ev => {
      const now = Date.now();
      // touch 与随后合成的 click 只认第一次，避免弹层开两次
      if (now - (lastFire.get(el) || 0) < 600) { if (ev) ev.preventDefault(); return; }
      lastFire.set(el, now);
      // touchend 里阻止默认行为，避免浏览器合成 click 穿透到刚出现的弹层遮罩
      if (ev && ev.type === 'touchend' && ev.cancelable) ev.preventDefault();
      try { fn(ev); } catch (err) { console.error('[bind]', sel, err); }
    };
    el.onclick = fire;
    el.addEventListener('touchend', fire, { passive: false });
  };
  bind('#bellBtn', () => openSchedule());
  bind('#moreBtn', () => openMore());
  // dock 按钮：回到弹窗式
  bind('#chatBtn', () => openChat());
  bind('#fitBtn', () => openOutfits());
  bind('#feedBtn', () => feed());
  bind('#backBtn', () => setMini(false));
  bind('#videoBtn', () => openVideoPanel());
}

async function boot() {
  // visualViewport 监听：软键盘弹出/收起时动态更新 --vv-h
  // 双重保险：AndroidManifest 已加 adjustResize，但某些 ROM WebView 的 100dvh 不跟随软键盘
  (function initVvHeight() {
    const setVv = () => {
      const vv = window.visualViewport;
      const h = vv ? vv.height : window.innerHeight;
      document.documentElement.style.setProperty('--vv-h', h + 'px');
      scheduleHomeMeasure(true);
    };
    setVv();
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', setVv);
      window.visualViewport.addEventListener('scroll', setVv);
    }
    window.addEventListener('resize', setVv);
  })();

  // 安卓 edge-to-edge 下没有刘海时 env(safe-area-inset-top) 可能返回 0，
  // 顶栏/弹层/查看器/图片预览会把关闭按钮顶进系统状态栏触摸区。用原生状态栏高度兜底。
  (function initNativeSafeTop() {
    const apply = () => {
      try {
        const nb = window.WanwanNative;
        if (!nb || typeof nb.statusBarHeightDp !== 'function') return;
        const h = Number(nb.statusBarHeightDp());
        if (Number.isFinite(h) && h > 0) {
          document.documentElement.style.setProperty('--ww-safe-top', h + 'px');
          scheduleHomeMeasure(true);
        }
      } catch {}
    };
    apply();
    setTimeout(apply, 300);
    window.addEventListener('resize', apply, { passive: true });
  })();

  await loadPortraits2D();
  // 恢复待确认的换装/换场景提案（重开聊天后按钮还在）
  const savedProp = store.get('proposal', null);
  if (savedProp && savedProp.srcKey) {
    const src = await wardrobe.loadImg(savedProp.srcKey);
    if (src) pendingProposal = { ...savedProp, src };
    else store.set('proposal', null);
  } else if (savedProp) store.set('proposal', null);
  applyLook();
  setScene(store.get('scene', 'clear'), false);
  applyOverlayPrefs();
  tickTopBar();
  setInterval(tickTopBar, 10000);
  mediaWatch.onUpdate(() => tickTopBar());
  initPetInteractions();
  scheduleHomeMeasure(true);
  setTimeout(() => scheduleHomeMeasure(true), 350);
  setTimeout(() => scheduleHomeMeasure(true), 1200);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => scheduleHomeMeasure(true));
  const homeResizeObserver = new ResizeObserver(() => scheduleHomeMeasure(true));
  homeResizeObserver.observe($('.topbar'));
  homeResizeObserver.observe($('.dock'));
  $('#pet').addEventListener('a2d-layout', () => scheduleHomeMeasure(true));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleHomeMeasure(true); });
  initTts();
  if (isElectron) {
    // 桌面端后台语音陪伴：接住主进程的识别文本/状态，开关偏好由主进程自行恢复
    desktopVoice.configureDesktopVoice({ toast, addMsg, say });
    desktopVoice.initDesktopVoice().catch(() => {});
  }
  setSystemUi({ confirm: confirmAction });

  // 媒体监听陪伴：按上次开关恢复（桌面启动 SMTC 轮询；安卓等系统服务推送）
  if (mediaWatch.watchSupported() && mediaWatch.watchEnabled()) {
    mediaWatch.setWatch(true).catch(() => {});
  }
  // 把当前 LLM 配置和聊天同款人设/记忆同步到原生层，供后台 Service 直调
  syncNativePersona();
  startTelegramSync();
  bindLinkMediaEvents();
  setTimeout(consumeLinkPrompt, 900);
  // 从系统设置授权回来 / App 回前台：主动拉一次快照校正授权与播放状态
  document.addEventListener('visibilitychange', () => {
    syncNativePersona();
    if (document.hidden || !mediaWatch.watchEnabled() || !mediaWatch.watchSupported()) return;
    mediaWatch.watchStatus().then(st => {
      mediaAuthInfo = { granted: st.granted !== false };
      if ($('#mediaSwitch') || $('#mediaAuthBtn')) refreshMediaSheet();
    }).catch(() => {});
  });

  if (PET_ONLY) {
    document.body.classList.add('pet-only');
    const dock = $('#petDock');
    dock.hidden = false;
    const setMenu = on => {
      dock.classList.toggle('open', on);
      $('#petDotBtn').setAttribute('aria-expanded', String(on));
      $('#petMenu').setAttribute('aria-hidden', String(!on));
      setTimeout(syncOverlayClip, 300);
    };
    $('#petDotBtn').onclick = () => setMenu(!dock.classList.contains('open'));
    document.addEventListener('pointerdown', e => {
      if (dock.classList.contains('open') && !e.target.closest('#petDock')) setMenu(false);
    });
    $('#petChatBtn').onclick = () => {
      setMenu(false);
      // 浮窗里不再开迷你聊天：写个待办标记，直接跳主界面的完整聊天
      if (isElectron) {
        store.set('pendingChat', true);
        showMainWindow();
      } else if ((isCapApp || isOverlayWeb) && nativeBridge && nativeBridge.openApp) {
        store.set('pendingChat', true);
        // 浮窗不收会盖住聊天输入框；用临时收起，退出主 App 时她自动回到桌面
        try { (nativeBridge.hidePetTemp || nativeBridge.hidePet).call(nativeBridge); } catch {}
        nativeBridge.openApp();
      } else {
        enterTab('chat');
      }
    };
    const lockBtn = $('#petLockBtn');
    const syncLock = () => { lockBtn.querySelector('span').textContent = dockLock ? '解锁位置' : '锁定位置'; };
    syncLock();
    lockBtn.onclick = () => {
      dockLock = !dockLock; store.set('dockLock', dockLock);
      syncLock(); setMenu(false); applyOverlayPrefs();
      const sw = $('#ovLockSwitch'); if (sw) sw.checked = dockLock;
      toast(dockLock ? '位置锁定了：我不动、不缩放、拖不走' : '好啦，可以拖动和缩放我了');
    };
    if (isElectron) $('#petBackBtn').onclick = () => { setMenu(false); showMainWindow(); };
    else if (nativeBridge && nativeBridge.openApp) $('#petBackBtn').onclick = () => { setMenu(false); nativeBridge.openApp(); };
    else $('#petBackBtn').hidden = true;

    // 关闭悬浮层：停掉原生浮窗服务；桌面端只收起桌宠，不打开主窗口
    const closeBtn = $('#petCloseBtn');
    if (closeBtn) closeBtn.onclick = async () => {
      setMenu(false);
      if (isCapApp || isOverlayWeb) {
        const r = await androidOverlay(false);
        toast(r && r.ok ? '悬浮层已关闭' : '关闭失败，请在设置里关');
      } else if (isElectron) {
        closePetWindow();
      } else {
        toast('当前环境不支持关闭悬浮层');
      }
    };

    initOverlayHandles();
  }
  if (DESKTOP_APP) {
    document.body.classList.add('desktop-app');
    const deskBtn = $('#deskBtn'), deskText = $('#deskBtnText');
    deskBtn.hidden = false;
    let desktopOn = false;
    const syncDesk = on => {
      desktopOn = !!on;
      deskBtn.classList.toggle('on', desktopOn);
      deskText.textContent = desktopOn ? '回到桌面' : '放到桌面';
      const sw = $('#desktopSwitch'); if (sw) sw.checked = desktopOn;
    };
    deskBtn.onclick = () => enterDesktopPet();
    getDesktopMode().then(syncDesk);
    onPetState(s => {
      syncDesk(s.desktop);
      if (s && s.background != null) {
        bgModeRevision++;
        syncBackgroundModeState(!!s.background, true);
      }
    });

    // 订阅内部浏览器状态 → 注入 AI 陪伴上下文
    window.__browserState = null;
    try {
      window.wanwanDesktop.onBrowserState(s => { window.__browserState = s || null; });
      window.wanwanDesktop.browserInit().then(s => { if (s) window.__browserState = s; }).catch(()=>{});
    } catch {}
  }
  if (isCapApp && !PET_ONLY) {
    androidServiceStart();
    // 启动时把心跳开关同步给原生，确保 AlarmManager 排好定时器
    try { nvoice.setHeartbeat(store.get('heartbeat', true)); } catch {}
    // 已开启后台运行模式时，确保原生前台服务与心跳调度处于工作状态
    if (backgroundModeSupported()) {
      getBackgroundMode().then(on => {
        if (on) { try { nvoice.setHeartbeat(store.get('heartbeat', true)); } catch {} }
      }).catch(() => {});
    }
    // 浮窗开关以原生 SharedPreferences 为准（主 WebView 清缓存也不会改变它）。
    // 旧版 localStorage 的 wwp-overlayOn 只在首次升级时迁移一次。
    setTimeout(async () => {
      try {
        let s = await androidOverlayState();
        if (!s.migrated) {
          await migrateAndroidOverlayState(store.get('overlayOn', false));
          s = await androidOverlayState();
        }
        store.set('overlayOn', !!s.enabled);
        // 主界面此时在前台，只需保证 Service 存活；真正显示由 onPause 按 enabled 决定。
      } catch {}
    }, 500);

    // Android 端：每 2s 轮询内部浏览器状态（两个 Activity 不共享 WebView，只能 poll static 字段）
    window.__browserState = null;
    setInterval(() => {
      if (!nativeBridge || !nativeBridge.browserState) return;
      try {
        const raw = nativeBridge.browserState();
        if (!raw || raw === 'null') { window.__browserState = null; return; }
        const j = JSON.parse(raw);
        if (j && j.ok) window.__browserState = { url: j.url, title: j.title };
        else window.__browserState = null;
      } catch {}
    }, 2000);
  }
  if (isElectron) window.wanwanDesktop.onReminder(r => {
    if (r && String(r.key).startsWith('one-')) {
      const id = r.key.slice(4);
      const o = ONE_SHOTS.find(x => x.id === id);
      if (o) fireOneShot(o);
      else if (r.body && markOneFired(id)) { say(r.body, 'happy', 8000, { tap: true }); wakePet(); }
      return;
    }
    fireReminder(REMINDERS.find(x => x.key === r.key));
  });
  // 原生侧改锁后回推给本页面：浮窗/桌宠各自持有一份 dockLock 变量，不会自动同步
  window.__wanwanLock = on => { dockLock = !!on; applyLockUi(); };
  window.__wanwanFire = (key, body) => {
    // 使用时长守护：原生按当前时段挑好了文案，这里只负责让桌宠开口 + 敲屏幕
    if (key === 'usage') {
      knockOnGlass();
      pet?.setExpression('pout', 9000);
      say(body || '玩了这么久啦，早点休息好不好？', 'pout', 9000, { tap: true });
      return;
    }
    // 一次性提醒到点（通知已由原生弹出），这里负责让桌宠开口并把它从列表销掉
    if (String(key).startsWith('one-')) {
      const id = key.slice(4);
      if (!markOneFired(id)) return;
      if (ONE_SHOTS.some(x => x.id === id)) {
        ONE_SHOTS = ONE_SHOTS.filter(x => x.id !== id);
        saveOneShots();
      }
      knockOnGlass();
      say(body || '时间到啦', 'happy', 8000, { tap: true });
      return;
    }
    const r = REMINDERS.find(x => x.key === key);
    if (!r) return;
    knockOnGlass();
    say(life.composeReminder(key) || r.line, r.expr, 8000, { tap: true });
    if (r.expr === 'happy') hearts(4);
  };

  bindGlobalControls();
  if (!PET_ONLY && backgroundModeSupported()) refreshBackgroundModeState();
  // pc_set_alarm 到点时让她开口说话（而不是只弹个冷通知）
  setPcAlarmCb(msg => {
    try {
      if (isElectron && window.wanwanDesktop) {
        window.wanwanDesktop.notify('晚晚叫你啦', msg);
        window.wanwanDesktop.wake();
      }
      wakePet();
      pet?.playGesture('knock');
      say(msg, 'happy', 5000, { tap: true });
      pop();
      hearts(3);
    } catch {}
  });
  setUiToolHandler(async (name, args) => {
    // -------- 她主动发东西 / 发起互动 --------
    if (name === 'send_voice') {
      const text = String(args.text || '').trim();
      if (!text) return JSON.stringify({ ok: false, error: 'empty-text', note: 'text 参数不能为空' });
      const r = await sendVoiceMsg(text).catch(() => null);
      if (!r) return JSON.stringify({ ok: false, error: 'synth-failed', note: '离线语音合成失败，可能没下载 TTS 模型' });
      return JSON.stringify({ ok: true, durationMs: r.durationMs, note: '语音气泡已发出' });
    }
    if (name === 'send_selfie') {
      const caption = String(args.caption || '').trim();
      if (avatarMode !== '3d' || !pet3d || !pet3d.snapshot) {
        // 2D 或网页端退化：发文字+语音，说明拍不了自拍
        addMsg(caption || '我现在这个形象拍不了自拍呢，等你开 3D 我就拍给你看～', 'her');
        return JSON.stringify({ ok: false, error: 'mode-no-3d', note: '当前不是 3D 形象模式，已退化发送文字说明。切到 3D 形象后就能真的拍了' });
      }
      const shot = pet3d.snapshot();
      if (!shot) return JSON.stringify({ ok: false, error: 'snapshot-failed', note: '截图失败' });
      let saved = { ok: false };
      try { saved = nvoice.savePhoto(shot); } catch {}
      if (saved.ok && nativeBridge) { try { nvoice.notifyPicture('晚晚', caption || '给你拍了张自拍', saved.path); } catch {} }
      addMsg(caption || '给你拍了张自拍～', 'her', true, null, { photo: shot });
      if (caption) say(caption, 'happy', 4000, { noVoice: true });
      return JSON.stringify({ ok: true, note: '自拍已发出' });
    }
    if (name === 'send_image_url') {
      const url = String(args.url || '').trim();
      const caption = String(args.caption || '').trim();
      if (!/^https?:\/\//i.test(url)) return JSON.stringify({ ok: false, error: 'bad-url', note: '必须是 http(s) 图片直链' });
      let src;
      try { src = await wardrobe.urlToDataURL(url, 1024, 0.8); }
      catch { return JSON.stringify({ ok: false, error: 'download-failed', note: '图片下载失败（可能防盗链），换一张试试' }); }
      if (!src) return JSON.stringify({ ok: false, error: 'download-failed', note: '图片下载失败（可能防盗链）' });
      // 先 caption 文字气泡（有配文的话），再单独发图片气泡作为她发来的附件
      // 用 atts 走 addMsg 的图片渲染通路，给个合理的 name
      addMsg(caption || '', 'her', true, [{ kind: 'image', name: '图片.jpg', thumb: src }]);
      if (caption) say(caption, 'happy', 4000, { noVoice: true });
      return JSON.stringify({ ok: true, note: '图片已发出' });
    }
    if (name === 'send_file') {
      const filename = String(args.filename || '').trim();
      const content = args.content != null ? String(args.content) : '';
      const caption = String(args.caption || '').trim();
      if (!filename || !content) return JSON.stringify({ ok: false, error: 'missing-param', note: 'filename 和 content 都不能为空' });
      // 文件名做个基础的合法性过滤
      const safeName = filename.replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
      // 小游戏先验再发：静态检查 + 离屏 iframe 真跑一遍。
      // 没通过就不落库、不进聊天，把错误和原代码回给模型修，避免把白屏当成品。
      if (/\.html?$/i.test(safeName)) {
        setGameStage('verify');
        let verdict;
        try {
          verdict = await gameVerify.verifyGame(content);
        } catch (e) {
          verdict = { ok: false, stage: 'verify', errors: ['校验过程出错：' + String(e && e.message || e)] };
        }
        if (!verdict.ok) {
          const errors = gameVerify.formatGameErrors(verdict.errors, 6);
          return JSON.stringify({
            ok: false,
            error: 'game-verify-failed',
            stage: verdict.stage,
            errors,
            code: content,
            note: '这个游戏没通过启动校验，还没有保存，也没有发给他。请基于 code 修复后重新调用 send_file；不要只把代码贴在聊天里，也不要假装已经完成。',
          });
        }
      }
      const att = { kind: 'file', name: safeName, text: content };
      addMsg(caption || '', 'her', true, [att]);
      if (caption) say(caption, 'happy', 4000, { noVoice: true });
      // 归档进她的"创作柜"（自动推断类型：html → 游戏，md/txt → 故事，其他 → 杂项）
      try { creations.addCreation(creations.guessType(safeName, content), safeName.replace(/\.[^.]+$/, ''), content, { filename: safeName, caption }); } catch {}
      return JSON.stringify({ ok: true, note: '文件已发出，也存进她的柜子了' });
    }
    // -------- 创作柜：读/改柜子里已有的作品（基于原版改，不新建重复条目）--------
    if (name === 'list_creations') {
      const list = creations.listCreations();
      if (!list.length) return JSON.stringify({ ok: true, count: 0, note: '柜子还是空的，没有可以改的作品。' });
      const items = list.map(c => ({
        id: c.id, title: c.title, type: c.type,
        chars: String(c.content || '').length,
        createdAt: c.createdAt, updatedAt: c.updatedAt || null,
        filename: c.meta?.filename || null,
      }));
      return JSON.stringify({ ok: true, count: items.length, items, note: '这是柜子里的作品列表。找到目标后用 read_creation 读它的完整内容，再基于原版改。' });
    }
    if (name === 'read_creation') {
      const id = String(args.id || '').trim();
      const entry = creations.getCreation(id);
      if (!entry) return JSON.stringify({ ok: false, error: 'not-found', note: '柜子里没有这个 id 的作品。先用 list_creations 看有哪些。' });
      return JSON.stringify({ ok: true, id: entry.id, title: entry.title, type: entry.type, filename: entry.meta?.filename || null, content: String(entry.content || ''), note: '已读到原版完整内容。请基于它修改，再用 update_creation 覆盖更新，不要另写一个新的。' });
    }
    if (name === 'update_creation') {
      const id = String(args.id || '').trim();
      const content = args.content != null ? String(args.content) : '';
      const caption = String(args.caption || '').trim();
      if (!id || !content) return JSON.stringify({ ok: false, error: 'missing-param', note: 'id 和 content 都不能为空' });
      const entry = creations.getCreation(id);
      if (!entry) return JSON.stringify({ ok: false, error: 'not-found', note: '柜子里没有这个 id 的作品，无法更新。先用 list_creations 确认。' });
      // 小游戏覆盖前同样做启动校验，避免把跑不起来的版本写回柜子
      const isHtml = entry.type === 'html-game' || /\.html?$/i.test(String(entry.meta?.filename || ''));
      if (isHtml) {
        setGameStage('verify');
        let verdict;
        try { verdict = await gameVerify.verifyGame(content); }
        catch (e) { verdict = { ok: false, stage: 'verify', errors: ['校验过程出错：' + String(e && e.message || e)] }; }
        if (!verdict.ok) {
          const errors = gameVerify.formatGameErrors(verdict.errors, 6);
          return JSON.stringify({
            ok: false, error: 'game-verify-failed', stage: verdict.stage, errors, code: content,
            note: '改好的版本没通过启动校验，原条目没有被覆盖。请基于 code 修复后重新调用 update_creation；不要只把代码贴在聊天里。',
          });
        }
      }
      const updated = creations.updateCreation(id, content, caption ? { caption } : {});
      if (!updated) return JSON.stringify({ ok: false, error: 'update-failed', note: '更新失败，原条目没动。' });
      // 聊天里发一条说明气泡，让她"改好了"这件事看得见
      if (caption) addMsg(caption, 'her', true, null, { kind: 'creation-update' });
      return JSON.stringify({ ok: true, id, title: updated.title, note: '已基于原版改好并覆盖更新了柜子里那条（没有新增重复）。' });
    }
    if (name === 'send_link') {
      const url = String(args.url || '').trim();
      const title = String(args.title || '').trim() || url;
      const desc = String(args.desc || '').trim();
      const caption = String(args.caption || '').trim();
      if (!/^https?:\/\//i.test(url)) return JSON.stringify({ ok: false, error: 'bad-url', note: '必须是完整的 http(s) 链接' });
      // 渲染成 link-card 气泡
      renderLinkCard(url, title, desc, caption);
      if (caption) say(caption, 'happy', 4000, { noVoice: true });
      return JSON.stringify({ ok: true, note: '链接卡片已发出' });
    }
    if (name === 'start_call') {
      if (!isCapApp || !nvoice.nativeVoiceAvailable()) {
        return JSON.stringify({ ok: false, error: 'not-on-android', note: '只有安卓手机端才能打电话。桌面版和网页版没有电话能力，温柔地告诉他' });
      }
      const st = nvoice.voiceStatus();
      if (!st.ttsReady || !st.asrReady) {
        return JSON.stringify({ ok: false, error: 'voice-not-ready', note: '离线语音模型还没下载好，让用户去设置里先下载' });
      }
      if (!brain.anyModelReady()) {
        return JSON.stringify({ ok: false, error: 'no-brain', note: '还没配 AI 模型，通话需要她有脑子' });
      }
      startCallFlow();
      return JSON.stringify({ ok: true, note: '已发起通话' });
    }
    if (name === 'media_watch_status') {
      if (!mediaWatch.watchSupported()) {
        return JSON.stringify({ ok: false, error: 'unsupported', note: '当前平台不支持系统媒体监听，安卓 App 和 Windows 桌面版支持' });
      }
      if (!mediaWatch.watchEnabled()) {
        return JSON.stringify({ ok: true, enabled: false, active: false, note: '陪伴开关还没开。可以告诉他：在聊天 ＋ 面板的"陪伴"里打开开关，之后你就能知道他在听什么、看什么了' });
      }
      const st = await mediaWatch.watchStatus();
      if (isCapApp && st.granted === false) {
        return JSON.stringify({ ok: true, enabled: true, granted: false, active: false, note: '安卓通知使用权还没授予。引导他打开聊天 ＋ 面板的"陪伴"，点"去系统设置授权"' });
      }
      const cur = mediaWatch.currentMediaState();
      if (!cur || !cur.active || !cur.media) {
        return JSON.stringify({ ok: true, enabled: true, active: false, note: '当前没有检测到音乐或视频在播放' });
      }
      const m = cur.media;
      // art 是大体积 dataURL，不能回灌给 LLM，剥离掉
      return JSON.stringify({
        ok: true, enabled: true, active: true,
        media: {
          kind: m.kind, title: m.title, artist: m.artist, album: m.album,
          appName: m.appName, state: m.state,
          positionMs: Math.round(mediaWatch.livePosition()),
          durationMs: m.duration,
          hasCover: !!m.art,
        },
        note: '系统媒体会话实时信息，依据它回答即可，没给出的字段不要编造',
      });
    }
    // 主动控制媒体播放：本机或对方设备。AI 用来"帮他换首歌"、"暂停一下视频"、"让手机上的 B 站视频播完下一集"。
    if (name === 'media_control') {
      const ALLOWED = ['play-pause', 'play', 'pause', 'next', 'previous', 'seek'];
      const action = String(args.action || 'play-pause');
      const device = String(args.device || 'local');   // 'local' 本机 / 'remote' 对方设备
      const positionMs = Math.round(Number(args.positionMs) || 0);
      if (!ALLOWED.includes(action)) {
        return JSON.stringify({ ok: false, error: 'bad-action', allowed: ALLOWED });
      }
      if (action === 'seek' && positionMs <= 0) {
        return JSON.stringify({ ok: false, error: 'seek-needs-positionMs', hint: 'seek 时必须给正数 positionMs' });
      }
      if (device === 'remote') {
        if (!mediaWatch.remoteMediaControl) {
          return JSON.stringify({ ok: false, error: 'no-remote-control-api', note: '远端媒体控制 API 没加载' });
        }
        const r = await mediaWatch.remoteMediaControl(action, positionMs);
        return JSON.stringify(r);
      }
      if (device === 'local') {
        if (!mediaWatch.mediaControl) {
          return JSON.stringify({ ok: false, error: 'no-control-api', note: '当前平台不支持媒体控制' });
        }
        const r = await mediaWatch.mediaControl(action, positionMs);
        return JSON.stringify(r);
      }
      return JSON.stringify({ ok: false, error: 'bad-device', allowed: ['local', 'remote'] });
    }
    if (name === 'manage_reminder') {
      const action = String(args.action || 'list');
      if (action === 'list') {
        const list = REMINDERS.map(r => ({
          key: r.key, time: r.t, title: r.title,
          line: r.line, action: r.action || 'voice',
          on: r.on !== false,
          builtin: !String(r.key).startsWith('u'), // 系统自带的是 builtin，用户加的是 u*
        }));
        return JSON.stringify({ ok: true, count: list.length, reminders: list });
      }
      if (action === 'add') {
        const h = Math.round(args.hour);
        const m = Math.round(args.minute ?? 0);
        const msg = String(args.message || '').trim();
        const title = String(args.title || '').trim();
        const action_type = ['voice', 'text-only', 'emoji', 'photo', 'call', 'file'].includes(args.action_type) ? args.action_type : 'voice';
        const ACTION_LABEL = { voice: '发语音', 'text-only': '开口叫你', emoji: '换个表情', photo: '发自拍', call: '打电话', file: '写个文件' };
        if (isNaN(h) || h < 0 || h > 23) return JSON.stringify({ ok: false, error: 'bad-hour', note: 'hour 要 0-23' });
        if (isNaN(m) || m < 0 || m > 59) return JSON.stringify({ ok: false, error: 'bad-minute', note: 'minute 要 0-59' });
        if (!msg) return JSON.stringify({ ok: false, error: 'empty-message', note: 'message 不能为空' });
        const r = addDailyReminder({ hour: h, minute: m, msg, title: title || msg.slice(0, 10), action: action_type });
        return JSON.stringify({ ok: true, reminder: r, note: `已加入每天 ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}，到点她会${ACTION_LABEL[action_type] || '叫你'}。可以用 manage_reminder action="list" 查所有提醒` });
      }
      if (action === 'remove') {
        const key = String(args.key || '').trim();
        if (!key) return JSON.stringify({ ok: false, error: 'empty-key', note: 'key 不能为空，先 list 一下拿到 key 再删' });
        const before = REMINDERS.length;
        const idx = REMINDERS.findIndex(x => x.key === key);
        if (idx < 0) return JSON.stringify({ ok: false, error: 'not-found', note: '找不到这条提醒，key 对吗？' });
        const gone = REMINDERS.splice(idx, 1)[0];
        saveReminders();
        return JSON.stringify({ ok: true, removed: { key: gone.key, time: gone.t, title: gone.title }, count: REMINDERS.length });
      }
      return JSON.stringify({ ok: false, error: 'bad-action', note: 'action 只能是 list / add / remove' });
    }
    // -------- 自主学习 / 知识库 --------
    if (name === 'kb_add_entry') {
      const title = String(args.title || '').trim().slice(0, 60);
      const content = String(args.content || '').trim().slice(0, 8000);
      const note = String(args.note || '').trim().slice(0, 120);
      if (!title || !content) return JSON.stringify({ ok: false, error: 'missing-param', note: 'title 和 content 都不能为空' });
      const cats = kb.listCategories();
      const requestedCategory = String(args.category || '').trim();
      const resolved = requestedCategory ? kb.resolveCategory(requestedCategory, cats) : { id: '', name: '未分类' };
      const cfg = brain.getEmbeddingApi();
      const r = await kb.addDoc(note ? `${title}（${note}）` : title, content, cfg,
        { categoryId: resolved?.id || '', source: 'ai' });
      if (!r.ok) return JSON.stringify({ ok: false, error: 'kb-add-failed', note: r.msg || '存进知识库失败了' });
      const parts = [`已存进知识库「${title}」`, `分类：${kb.categoryName(r.categoryId, cats)}`];
      if (!resolved && requestedCategory) parts.push(`没有找到分类「${requestedCategory}」，已先放入未分类`);
      if (r.chunks) parts.push(`分 ${r.chunks} 段`);
      if (r.vectorized) parts.push('已做语义向量化');
      else if (r.embedError) parts.push('（未向量化，关键词检索兜底）');
      return JSON.stringify({
        ok: true, id: r.id, chunks: r.chunks, vectorized: r.vectorized,
        categoryId: r.categoryId, categoryName: kb.categoryName(r.categoryId, cats),
        categories: cats.map(c => ({ id: c.id, name: c.name })), note: parts.join('，'),
      });
    }
    if (name === 'kb_list_entries') {
      try {
        const cats = kb.listCategories();
        if (args.id) {
          const doc = await kb.getDoc(String(args.id));
          if (!doc) return JSON.stringify({ ok: false, error: 'not-found', note: '找不到这个条目，先用 kb_list_entries 核对 id' });
          const limit = 12000;
          return JSON.stringify({
            ok: true, categories: cats.map(c => ({ id: c.id, name: c.name })),
            entry: {
              id: doc.id, name: doc.name, categoryId: doc.categoryId,
              categoryName: kb.categoryName(doc.categoryId, cats), content: doc.content.slice(0, limit),
              truncated: doc.content.length > limit, chars: doc.chars, at: doc.at, updatedAt: doc.updatedAt,
              daysSinceAdded: doc.daysSinceAdded, daysSinceLastHit: doc.daysSinceLastHit,
            },
            note: '这是资料正文，只用于查看和判断是否需要清理；你不能修改正文。需要调整分类用 kb_move_entry，删除用 kb_del_entry。',
          });
        }
        const requestedCategory = String(args.category || '').trim();
        const resolved = requestedCategory ? kb.resolveCategory(requestedCategory, cats) : null;
        if (requestedCategory && !resolved) {
          return JSON.stringify({ ok: false, error: 'unknown-category', categories: cats.map(c => ({ id: c.id, name: c.name })), note: '没有这个分类，请使用已有分类 id 或名称；也可以不传 category 查看全部' });
        }
        const query = String(args.query || '').trim().slice(0, 100);
        const docs = await kb.listDocs({ categoryId: resolved ? resolved.id : undefined, query });
        return JSON.stringify({
          ok: true, count: docs.length,
          categories: [{ id: '', name: '未分类' }, ...cats.map(c => ({ id: c.id, name: c.name }))],
          entries: docs.map(d => ({
            id: d.id, name: d.name, categoryId: d.categoryId,
            categoryName: kb.categoryName(d.categoryId, cats), chars: d.chars, chunks: d.chunks,
            vectorized: d.vectorized, at: d.at, updatedAt: d.updatedAt,
            daysSinceAdded: d.daysSinceAdded, daysSinceLastHit: d.daysSinceLastHit,
          })),
          note: '可传 category（id 或名称）筛选、query 搜索标题和正文、id 查看某条正文。清理过期内容用 kb_del_entry，调整分类用 kb_move_entry。',
        });
      } catch (e) {
        return JSON.stringify({ ok: false, error: 'kb-list-failed', note: String(e && e.message || e) });
      }
    }
    if (name === 'kb_move_entry') {
      const id = String(args.id || '').trim();
      if (!id) return JSON.stringify({ ok: false, error: 'empty-id', note: 'id 不能为空，先 kb_list_entries 拿到 id' });
      const cats = kb.listCategories();
      const resolved = kb.resolveCategory(String(args.category || ''), cats);
      if (!resolved) return JSON.stringify({ ok: false, error: 'unknown-category', categories: cats.map(c => ({ id: c.id, name: c.name })), note: '只能移动到已有分类或未分类，不能新建分类' });
      try {
        const r = await kb.updateDoc(id, { categoryId: resolved.id });
        return JSON.stringify({ ok: true, id, categoryId: r.categoryId, categoryName: kb.categoryName(r.categoryId, cats), note: `已把「${r.name}」移到${kb.categoryName(r.categoryId, cats)}` });
      } catch (e) {
        return JSON.stringify({ ok: false, error: 'kb-move-failed', note: String(e && e.message || e) });
      }
    }
    if (name === 'kb_del_entry') {
      const id = String(args.id || '').trim();
      if (!id) return JSON.stringify({ ok: false, error: 'empty-id', note: 'id 不能为空，先 kb_list_entries 拿到 id 再删' });
      try {
        await kb.delDoc(id);
        return JSON.stringify({ ok: true, removedId: id, note: '已从知识库移除，之后不会再检索到这条内容了' });
      } catch (e) {
        return JSON.stringify({ ok: false, error: 'kb-del-failed', note: String(e && e.message || e) });
      }
    }
    // -------- 原有的 UI 工具 --------
    if (name === 'set_scene') {
      const id = String(args.scene || '').trim();
      if (id === 'list') return JSON.stringify({ ok: true, current: scene, scenes: SCENES });
      if (!SCENES.some(s => s.id === id)) return JSON.stringify({ ok: false, error: 'unknown-scene', available: SCENES.map(s => s.id) });
      setScene(id);
      return JSON.stringify({ ok: true, scene: id, name: (SCENES.find(s => s.id === id) || {}).cn, note: id === 'rain' || id === 'snow' ? '这个场景有环境声（跟随提示音开关）' : '' });
    }
    if (name === 'knock') { knockOnGlass(); return JSON.stringify({ ok: true, note: '她抬手敲了三下屏幕' }); }
    if (name === 'find_new_outfit' || name === 'find_new_scene') {
      const kind = name === 'find_new_outfit' ? 'outfit' : 'scene';
      if (kind === 'outfit' && avatarMode !== '2d') return JSON.stringify({ ok: false, error: 'mode-3d', note: '3D 模式不支持新立绘换装，让用户先在设置里切到 2D 形象' });
      const hint = String(args.hint || '').trim();
      const url = String(args.url || '').trim();
      let item;
      if (url) {
        // AI 自己挑好的图（search_images / web_fetch / 用户发的链接）：直接下载入库候选
        if (!/^https?:\/\//i.test(url)) return JSON.stringify({ ok: false, error: 'bad-url', note: 'url 必须是完整的 http(s) 图片直链' });
        try {
          const src = await wardrobe.urlToDataURL(url, kind === 'outfit' ? 768 : 1600, kind === 'outfit' ? 0.8 : 0.85);
          item = { id: 'url-' + Date.now().toString(36), name: hint || '网上找的图', src, from: 'url' };
        } catch {
          return JSON.stringify({ ok: false, error: 'url-download-failed', note: '这张图下载失败（可能防盗链），换一张或改用只传 hint 让她自己搜' });
        }
      } else {
        item = await findLookItem(kind, hint);
      }
      if (item.error) return JSON.stringify({ ok: false, error: item.error, note: item.note + '。如实告诉用户，不要假装找到了' });
      const r = await proposeLook(kind, item);
      return JSON.stringify(r);
    }
    const list = avatarMode === '2d'
      ? OUTFITS2D.concat(CUSTOM2D.map(c => ({ id: c.id, name: c.name, tag: '自定义' })))
      : Object.entries(OUT_TINTS).map(([id, o]) => ({ id, name: o.name }));
    const id = String(args.outfit || '');
    if (id === 'list') return JSON.stringify({ ok: true, mode: avatarMode, outfits: list.map(o => ({ id: o.id, name: o.name })) });
    const hit = list.find(o => o.id === id);
    if (!hit) return JSON.stringify({ ok: false, error: 'unknown-outfit', available: list.map(o => o.id) });
    if (avatarMode === '2d') { store.set('outfit2d', id); pet2d?.setOutfit(id); } else setOutfit(id);
    return JSON.stringify({ ok: true, worn: hit.name });
  });
  // 2D 立绘不依赖 WebGL：先挂载形象并撤掉遮罩，首屏立即可见
  if (avatarMode === '2d') {
    applyAvatarMode();
    hideLoader();
  }

  try {
    if (avatarMode === '3d') {
      await ensurePet3D();
      applyAvatarMode();
      hideLoader();
    }

    // 开场白全局冷却：主界面和浮窗是各自独立的 WebView，浮窗每次回桌面都会
    // 重建并重新 boot，不加冷却的话切几次后台就打招呼几次（且兜底文案固定，
    // 听起来就是同一句话连说三遍）。localStorage 两边互通，用它记全局时间戳。
    const GREET_GAP = 30 * 60000;
    if (!BG_WEBVIEW_HOST && Date.now() - (store.get('lastGreetAt', 0) || 0) > GREET_GAP) {
      const g = greeting();
      if (g) {
        store.set('lastGreetAt', Date.now());
        say(g.t, g.e, 6500, { tap: true });
      }
    }
    if (!BG_WEBVIEW_HOST) checkHoliday();

    const today = dateKey();
    const fired = store.get('fired', {});
    const missed = REMINDERS.filter(r => {
      if (r.on === false) return false;
      const [h, m] = r.t.split(':').map(Number);
      const t = new Date(); t.setHours(h, m, 0, 0);
      const diff = (Date.now() - t) / 60000;
      return diff > 0 && diff < 25 && !fired[`${today}:${r.key}`];
    });
    if (!BG_WEBVIEW_HOST && missed.length) setTimeout(() => fireReminder(missed[missed.length - 1]), 4200);

    // 安卓上原生已处理掉的一次性提醒，页面重载后直接清掉，避免回推重排过期闹钟
    if (isCapApp) {
      const cut = Date.now() - 60000;
      const before = ONE_SHOTS.length;
      ONE_SHOTS = ONE_SHOTS.filter(o => o.at > cut);
      if (ONE_SHOTS.length !== before) saveOneShots();
    }
    setInterval(checkReminders, 15000);
    setInterval(checkOneShots, 10000);
    checkOneShots();
    // 隐藏后台承载页只负责心跳/提醒回调，不重复跑 UI 主动闲聊（避免与主界面双发）
    if (!BG_WEBVIEW_HOST) {
      proactiveLoop();
      startMediaProactive();
      kbCleanupLoop();
    }
    // 用户活跃度追踪：主动消息引擎用它判断"你多久没理她了"
    ['pointerdown', 'keydown', 'touchstart', 'wheel'].forEach(ev =>
      document.addEventListener(ev, markActive, { passive: true }));
    // 把当天的提醒文案预置给原生，熄屏通知也不再是同一句
    const syncRem = () => {
      if (nativeBridge && nativeBridge.setReminderLines) {
        try { nativeBridge.setReminderLines(JSON.stringify(life.reminderLinesForNative())); } catch {}
      }
    };
    syncRem();
    syncRemindersToNative();
    setInterval(syncRem, 6 * 3600000);

    // 天气驱动：启动时试一次，之后每 30 分钟刷新（内部 15 分钟缓存）
    const applyWeather = async () => {
      try {
        const w = await wxApi.getWeather();
        if (w) {
          renderPetWeather(w);
          pet?.playGesture(wxApi.gestureForTemp(w));
          if (applyAutoScene(w)) markSceneSafe();
        }
      } catch (e) {
        // 超时/失败时回退到时间场景，保证自动模式不会因为网络问题卡住
        if (autoScene) { applyAutoScene(null); markSceneSafe(); }
        if (!wxApi.getCached()) renderPetWeather(null);
      }
    };
    // 先用 15 分钟内的缓存把气温/地区点亮，不必等 GPS + 网络
    const cachedWx = wxApi.getCached();
    if (cachedWx) renderPetWeather(cachedWx);
    // 没配置天气/定位失败时，也按本地时间给个场景氛围
    if (autoScene && !cachedWx) { applyAutoScene(null); markSceneSafe(); }
    setTimeout(applyWeather, 1200);
    setInterval(applyWeather, 30 * 60 * 1000);
    // 整点附近再按时间校正一次（没有实时天气时日出/日落才准确）
    setInterval(() => { if (autoScene && !wxApi.getCached()) { applyAutoScene(null); markSceneSafe(); } }, 10 * 60 * 1000);
  } catch (err) {
    console.error(err);
    // 3D 失败也要有形象：回退 2D 并撤掉遮罩，不再让首页空白
    if (avatarMode !== '2d') {
      avatarMode = '2d';
      applyAvatarMode();
      toast('3D 没加载出来，先用 2D 形象陪你');
    }
    hideLoader();
  }
}

// ---------- settings: API / voice / memory / desktop ----------
function promptCenterInnerHtml() {
  const cfg = brain.getPromptConfig();
  const scenes = brain.PROMPT_SCENE_OPTIONS;
  return `
    <b>人格与提示词</b>
    <p class="sheet-sub">自定义她的称呼、性格、回复长度和工作规则。追加规则不会删除时间、记忆、知识库与工具说明；保存后对下一轮对话生效。</p>
    <label class="field">
      <span>自定义规则（追加到系统提示词末尾） <em id="pAppendCount">${cfg.append.length}/${brain.PROMPT_LIMITS.append}</em></span>
      <textarea class="prompt-text" id="pAppend" rows="6" maxlength="${brain.PROMPT_LIMITS.append}" placeholder="例如：叫我哥哥；日常回复尽量不超过两行；处理 MES/PLC 点表时严格按照模板顺序，地址小数点后的 0 省略。">${esc(cfg.append)}</textarea>
    </label>
    <b class="set-subtitle">生效场景</b>
    <div class="prompt-scenes">
      ${scenes.map(s => `<label class="prompt-scene"><input type="checkbox" data-prompt-scene="${s.id}" ${cfg.scenes[s.id] ? 'checked' : ''}><span>${s.label}</span></label>`).join('')}
    </div>
    <p class="sheet-sub">关闭某个场景后，追加规则不会进入该场景；高级核心覆盖仍对所有这些场景生效。开启“精简人设与上下文”的模型只会保留精简核心和最多 1200 字追加规则；工具调用请求会保留完整工具协议。</p>
    <details class="prompt-advanced" id="pAdvanced" ${cfg.advanced ? 'open' : ''}>
      <summary>高级：覆盖默认核心人设</summary>
      <div class="switch-row prompt-core-switch">
        <div><b>启用自定义核心</b><span>只替换人设正文，不删除运行时上下文和工具安全规则。</span></div>
        <label class="switch"><input type="checkbox" id="pCoreOn" ${cfg.advanced ? 'checked' : ''}><i></i></label>
      </div>
      <label class="field">
        <span>核心人设正文 <em id="pCoreCount">${cfg.core.length}/${brain.PROMPT_LIMITS.core}</em></span>
        <textarea class="prompt-text prompt-core" id="pCore" rows="10" maxlength="${brain.PROMPT_LIMITS.core}" ${cfg.advanced ? '' : 'disabled'} placeholder="留空并启用时仍使用默认核心。">${esc(cfg.core)}</textarea>
      </label>
      <div class="sheet-actions">
        <button class="ghost" id="pFillDefault" type="button">填入当前默认核心</button>
      </div>
    </details>
    <div class="sheet-actions">
      <button class="solid" id="pSave" type="button">保存提示词</button>
      <button class="ghost" id="pReset" type="button">恢复默认</button>
    </div>
    <p class="sheet-sub" id="pStatus" role="status"></p>
    <b class="set-subtitle">最终提示词预览</b>
    <label class="field"><span>预览场景</span><select id="pPreviewScene">
      ${scenes.map(s => `<option value="${s.id}" ${s.id === 'chat' ? 'selected' : ''}>${s.label}</option>`).join('')}
    </select></label>
    <div class="sheet-actions prompt-preview-actions">
      <button class="ghost" id="pPreviewBtn" type="button">预览当前编辑</button>
      <button class="ghost" id="pCopyPreview" type="button">复制预览</button>
    </div>
    <p class="sheet-sub" id="pTokenCount"></p>
    <pre class="prompt-preview" id="pPreview">点击“预览当前编辑”查看实际提示词结构。预览不调用模型、不消耗 API 次数；动态记忆和知识库内容以实际请求为准。</pre>
  `;
}

function promptDraftFromUi() {
  const cfg = brain.getPromptConfig();
  const scenes = { ...cfg.scenes };
  $$('#promptCenterCard [data-prompt-scene]').forEach(el => { scenes[el.dataset.promptScene] = el.checked; });
  return {
    version: 1,
    append: $('#pAppend').value,
    advanced: $('#pCoreOn').checked,
    core: $('#pCore').value,
    scenes,
  };
}

function bindPromptCenter() {
  const append = $('#pAppend');
  const core = $('#pCore');
  const updateCounts = () => {
    $('#pAppendCount').textContent = `${append.value.length}/${brain.PROMPT_LIMITS.append}`;
    $('#pCoreCount').textContent = `${core.value.length}/${brain.PROMPT_LIMITS.core}`;
  };
  append.oninput = updateCounts;
  core.oninput = updateCounts;
  updateCounts();
  $('#pCoreOn').onchange = () => {
    core.disabled = !$('#pCoreOn').checked;
    if ($('#pCoreOn').checked && !core.value.trim()) core.value = brain.getDefaultPromptCore();
    updateCounts();
  };
  $('#pFillDefault').onclick = () => {
    core.value = brain.getDefaultPromptCore();
    updateCounts();
    $('#pStatus').textContent = '已填入默认核心；保存后才会生效。';
  };
  $('#pSave').onclick = () => {
    try {
      brain.savePromptConfig(promptDraftFromUi());
      syncNativePersona();
      $('#pStatus').textContent = '已保存并同步。主聊天下一轮生效，安卓后台与 Telegram 会同步更新。';
      toast('提示词已保存');
    } catch {
      $('#pStatus').textContent = '保存失败：本机存储空间可能不足或被浏览器禁用。请缩短内容后重试。';
      toast('提示词保存失败');
    }
  };
  $('#pReset').onclick = async () => {
    if (!confirm('确定清空追加规则和自定义核心，恢复全部默认提示词吗？')) return;
    brain.resetPromptConfig();
    syncNativePersona();
    $('#promptCenterCard').innerHTML = promptCenterInnerHtml();
    bindPromptCenter();
    toast('已恢复默认提示词');
  };
  const renderPreview = () => {
    const scene = $('#pPreviewScene').value;
    const text = brain.previewSystemPrompt(scene, promptDraftFromUi());
    $('#pPreview').textContent = text;
    $('#pTokenCount').textContent = `约 ${brain.estimatePromptTokens(text)} tokens；字符数 ${text.length}。仅为估算，实际以模型分词器为准。`;
  };
  $('#pPreviewBtn').onclick = renderPreview;
  $('#pPreviewScene').onchange = renderPreview;
  $('#pCopyPreview').onclick = async () => {
    const text = $('#pPreview').textContent || '';
    try {
      await navigator.clipboard.writeText(text);
      toast('预览已复制');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast('预览已复制');
    }
  };
}

function skillsCenterInnerHtml() {
  const list = skills.listSkills();
  const enabled = list.filter(s => s.enabled).length;
  return `
    <b>Skills 技能包</b>
    <p class="sheet-sub">导入兼容 SKILL.md 的指令型技能。平时只把名称和简介交给她，匹配任务或输入 /技能名 时才读取完整正文；第一期不会执行技能附带的脚本。</p>
    <p class="sheet-sub" id="skillsStatus">已安装 ${list.length} 个，启用 ${enabled} 个。正文保存在本机 IndexedDB，最多 60000 字。</p>
    <div class="skill-list" id="skillList">
      ${list.length ? list.map(s => `
        <div class="skill-row ${s.enabled ? 'on' : ''}" data-skill-id="${esc(s.id)}">
          <label class="switch skill-switch"><input type="checkbox" data-skill-toggle="${esc(s.id)}" ${s.enabled ? 'checked' : ''} aria-label="启用 ${esc(s.name)}"><i></i></label>
          <div class="skill-info">
            <b>/${esc(s.name)}</b>
            <span>${esc(s.description || '未提供简介')}</span>
          </div>
          <div class="skill-ops">
            <button type="button" data-skill-use="${esc(s.id)}" ${s.enabled ? '' : 'disabled'}>使用</button>
            <button type="button" data-skill-edit="${esc(s.id)}">编辑</button>
            <button type="button" class="danger" data-skill-del="${esc(s.id)}">删除</button>
          </div>
        </div>`).join('') : '<p class="skill-empty">还没有技能。可以导入 SKILL.md，或新建一个“点表整理规范”之类的常用流程。</p>'}
    </div>
    <div class="sheet-actions">
      <button class="solid" id="skillImport" type="button">导入 SKILL.md</button>
      <button class="ghost" id="skillCreate" type="button">新建技能</button>
    </div>
    <input type="file" id="skillFiles" accept=".md,.markdown,text/markdown,text/plain" multiple hidden>
    <div class="skill-editor" id="skillEditor" hidden>
      <b class="set-subtitle" id="skillEditorTitle">编辑技能</b>
      <label class="field"><span>SKILL.md 全文</span><textarea class="prompt-text skill-markdown" id="skillMarkdown" rows="16" maxlength="${skills.BODY_MAX + 4000}" placeholder="---&#10;name: mes-plc-points&#10;description: 按模板整理 MES/PLC 交互点表时使用&#10;---&#10;&#10;# 操作规范&#10;1. 严格按模板顺序……">${esc('')}</textarea></label>
      <p class="sheet-sub">名称建议使用小写字母、数字和连字符，也支持中文与斜杠命令。description 写清“什么时候使用”，有助于她自动匹配。</p>
      <div class="sheet-actions">
        <button class="solid" id="skillSave" type="button">保存技能</button>
        <button class="ghost" id="skillCancel" type="button">取消</button>
      </div>
    </div>
  `;
}

function bindSkillsCenter() {
  const status = msg => { const el = $('#skillsStatus'); if (el) el.textContent = msg; };
  const refresh = () => {
    const card = $('#skillsCenterCard');
    if (!card) return;
    card.innerHTML = skillsCenterInnerHtml();
    bindSkillsCenter();
  };
  $$('#skillList [data-skill-toggle]').forEach(el => {
    el.onchange = async () => {
      try {
        await skills.setSkillEnabled(el.dataset.skillToggle, el.checked);
        toast(el.checked ? '技能已启用' : '技能已停用');
        refresh();
      } catch (e) { toast(e.message); refresh(); }
    };
  });
  $$('#skillList [data-skill-edit]').forEach(btn => {
    btn.onclick = async () => {
      try {
        const record = await skills.getSkillBody(btn.dataset.skillEdit);
        if (!record) throw new Error('正文不存在');
        const editor = $('#skillEditor');
        editor.hidden = false;
        editor.dataset.editing = record.id;
        $('#skillEditorTitle').textContent = `编辑 /${record.name}`;
        $('#skillMarkdown').value = `---\nname: ${record.name}\ndescription: ${record.description}\n---\n\n${record.body}`;
        editor.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (e) { toast(e.message); }
    };
  });
  $$('#skillList [data-skill-del]').forEach(btn => {
    btn.onclick = async () => {
      const meta = skills.listSkills().find(s => s.id === btn.dataset.skillDel);
      if (!meta) return;
      if (!confirm(`删除技能「/${meta.name}」？正文和设置会一起删除，此操作不能撤销。`)) return;
      try {
        await skills.deleteSkill(meta.id);
        toast('技能已删除');
        refresh();
      } catch (e) { toast(e.message || '删除失败'); }
    };
  });
  $$('#skillList [data-skill-use]').forEach(btn => {
    btn.onclick = () => {
      const meta = skills.listSkills().find(s => s.id === btn.dataset.skillUse);
      if (!meta || !meta.enabled) return;
      // 不能先 closeSheet 再立刻 openChat：旧弹层 280ms 后的清理会清空新聊天 DOM。
      openChat();
      setTimeout(() => {
        const inp = $('#chatInput');
        if (!inp) return;
        inp.value = `/${meta.name} `;
        inp.focus();
        try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch {}
        syncComposer();
      }, 350);
    };
  });
  $('#skillImport').onclick = () => $('#skillFiles').click();
  $('#skillFiles').onchange = async ev => {
    const files = [...(ev.target.files || [])];
    if (!files.length) return;
    let ok = 0;
    const errors = [];
    for (const file of files) {
      try {
        if (file.size > 250000) throw new Error('文件超过 250KB');
        const text = await file.text();
        await skills.saveSkill(text, { fallbackName: file.name.replace(/\.md$/i, ''), source: file.name });
        ok++;
      } catch (e) { errors.push(`${file.name}：${e.message || e}`); }
    }
    ev.target.value = '';
    if (ok) toast(`已导入 ${ok} 个技能${errors.length ? `，${errors.length} 个失败` : ''}`);
    else toast('导入失败：' + (errors[0] || '没有文件'));
    if (errors.length) status(errors.join('；').slice(0, 500));
    refresh();
  };
  $('#skillCreate').onclick = () => {
    const editor = $('#skillEditor');
    editor.hidden = false;
    delete editor.dataset.editing;
    $('#skillEditorTitle').textContent = '新建技能';
    $('#skillMarkdown').value = '';
    editor.scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('#skillMarkdown').focus();
  };
  $('#skillCancel').onclick = () => {
    $('#skillEditor').hidden = true;
    $('#skillMarkdown').value = '';
    delete $('#skillEditor').dataset.editing;
  };
  $('#skillSave').onclick = async () => {
    try {
      const editor = $('#skillEditor');
      const id = editor.dataset.editing || null;
      const record = await skills.saveSkill($('#skillMarkdown').value, { id });
      toast(`已保存 /${record.name}`);
      refresh();
    } catch (e) { toast(e.message || '技能保存失败'); }
  };
}

function memListHtml() {
  const mem = brain.getMem();
  if (!mem.length) return '<p class="sheet-foot">她还没记下关于你的事。聊天时说说你自己，或者讲"记住……"。</p>';
  return '<ul class="mem-list">' + mem.slice().reverse().map(m =>
    `<li><span>${m.t.replace(/</g, '&lt;')}</span><button data-mem="${m.at}" aria-label="忘记">×</button></li>`
  ).join('') + '</ul>';
}

// ---------- 后台运行模式（统一开关：Electron 主进程 / 安卓原生前台服务） ----------
let bgModeState = { on: false, loaded: false };
let bgModeRevision = 0;

function renderBackgroundModeUi() {
  const sw = $('#backgroundModeSwitch');
  if (sw) sw.checked = !!bgModeState.on;
  const st = $('#backgroundModeStatus');
  if (!st) return;
  if (!bgModeState.loaded) { st.textContent = '正在读取状态…'; return; }
  if (isElectron) {
    st.textContent = bgModeState.on
      ? '已开启：关闭主窗口后仍会隐藏运行，主动消息、提醒和后台语音照常工作；提醒时只弹系统通知，不会弹出窗口抢焦点。'
      : '未开启：关闭主窗口后仍驻留托盘，但提醒时可能弹出窗口。开启后保持真正的静默后台运行。';
    return;
  }
  const s = backgroundModeStatus();
  if (!bgModeState.on) {
    st.textContent = '未开启：划掉应用后，提醒仍由系统闹钟调度，但主动找你的心跳和常驻后台服务可能被系统回收。';
    return;
  }
  let text = (s && s.running === false)
    ? '已开启：正在唤起后台服务…'
    : '已开启：划掉应用后前台服务与隐藏渲染层会继续运行，提醒、主动消息和后台语音按原开关继续工作。';
  if (s && s.batteryIgnoring === false) {
    text += ' 建议点击“电池优化设置”把晚晚设为不限制，避免被系统省电策略拦截。';
  }
  st.textContent = text;
}

function syncBackgroundModeState(on, loaded = true) {
  bgModeState = { on: !!on, loaded: !!loaded };
  renderBackgroundModeUi();
}

async function refreshBackgroundModeState() {
  if (!backgroundModeSupported()) return;
  const rev = ++bgModeRevision;
  const on = await getBackgroundMode();
  if (rev !== bgModeRevision) return;
  syncBackgroundModeState(on, true);
}

function bindBackgroundModeSettings() {
  const sw = $('#backgroundModeSwitch');
  if (!sw) return;
  renderBackgroundModeUi();
  refreshBackgroundModeState();
  sw.onchange = async () => {
    const want = sw.checked;
    sw.disabled = true;
    const r = await setBackgroundMode(want);
    sw.disabled = false;
    if (!r || r.ok === false) {
      sw.checked = !want;
      toast('后台运行模式切换失败');
      bgModeRevision++;
      syncBackgroundModeState(bgModeState.on, true);
      return;
    }
    const next = r.background != null ? !!r.background : (r.enabled != null ? !!r.enabled : want);
    if (isCapApp) {
      try { nvoice.setHeartbeat(store.get('heartbeat', true)); } catch {}
    }
    bgModeRevision++;
    syncBackgroundModeState(next, true);
    if (isCapApp && next) {
      // 原生服务是异步拉起的，稍后再刷新一次 running / 电池优化状态
      setTimeout(() => { refreshBackgroundModeState(); }, 900);
    }
    toast(next ? '后台运行模式已开启' : '后台运行模式已关闭');
  };
  const batteryBtn = $('#bgBatteryBtn');
  if (batteryBtn) batteryBtn.onclick = () => {
    const ok = openBatteryOptimizationSettings();
    toast(ok ? '已打开电池优化设置，请把晚晚设为“不限制”' : '打不开电池优化设置，请手动到系统设置里调整');
  };
  const autoBtn = $('#bgAutoStartBtn');
  if (autoBtn) autoBtn.onclick = () => {
    let opened = false;
    try { opened = !!nativeBridge.openAutoStartSettings(); } catch {}
    toast(opened ? '已打开系统设置页，请允许晚晚自启动和后台运行' : '打不开厂商自启动页，请手动到应用管理里设置');
  };
}

function bindStartupSettings() {
  const sw = $('#startupSwitch');
  const status = $('#startupStatus');
  if (sw && isElectron) {
    let busy = false;
    const renderState = st => {
      if (!st || !st.ok) {
        sw.checked = false;
        if (status) status.textContent = '暂时读取不到系统登录项，仍可尝试切换；也可以在任务管理器 → 启动应用里管理。';
        return;
      }
      sw.checked = !!st.openAtLogin;
      if (!status) return;
      if (st.registered && st.startupApproved === false) {
        status.textContent = '启动项已注册，但被 Windows 或任务管理器禁用了；请在任务管理器 → 启动应用中允许“晚晚”。';
      } else if (st.openAtLogin) {
        status.textContent = '已开启。可在任务管理器 → 启动应用或 Windows 设置 → 应用 → 启动中停用。';
      } else {
        status.textContent = '当前未随 Windows 登录启动。修改后会写入当前用户的登录项，不需要管理员权限。';
      }
    };
    desktopLoginItem('get').then(renderState).catch(() => renderState(null));
    sw.onchange = async () => {
      if (busy) return;
      busy = true;
      sw.disabled = true;
      const want = sw.checked;
      try {
        const st = await desktopLoginItem(want ? 'set' : 'clear');
        renderState(st);
        if (!st || !st.ok) {
          sw.checked = !want;
          toast('开机启动设置失败，请检查系统启动项权限');
        } else if (want && !st.openAtLogin && st.registered && st.startupApproved === false) {
          toast('已注册，但系统启动项处于禁用状态');
        } else {
          toast(want ? '已设置开机自动运行' : '已取消开机自动运行');
        }
      } catch {
        sw.checked = !want;
        toast('开机启动设置失败');
      } finally {
        busy = false;
        sw.disabled = false;
      }
    };
  }
  const bootSw = $('#bootRestoreSwitch');
  if (bootSw) {
    bootSw.onchange = () => {
      let saved = false;
      try { saved = nativeBridge.setBootRestoreEnabled(bootSw.checked); } catch {}
      if (!saved) {
        bootSw.checked = !bootSw.checked;
        toast('保存失败，请稍后重试');
        return;
      }
      toast(bootSw.checked ? '重启后会按原开关恢复后台服务' : '重启后不自动恢复后台服务；提醒仍会重新安排');
    };
  }
  const autoBtn = $('#bootAutoStartBtn');
  if (autoBtn) autoBtn.onclick = () => {
    let opened = false;
    try { opened = !!nativeBridge.openAutoStartSettings(); } catch {}
    toast(opened ? '已打开系统设置页，请找到晚晚并允许自启动、后台运行' : '打不开厂商自启动页，请手动到应用管理里设置');
  };
  const batteryBtn = $('#bootBatteryBtn');
  if (batteryBtn) batteryBtn.onclick = () => {
    try { nativeBridge.openSettings('battery-optimization'); } catch {}
  };
  const detailsBtn = $('#bootAppDetailsBtn');
  if (detailsBtn) detailsBtn.onclick = () => {
    try { nativeBridge.openSettings('app-details'); } catch {}
  };
}

function openSettings() {
  const ttsCfg = getTtsConfig();
  const imgApiCfg = store.get('imgApi', {});
  const q = v => (v || '').replace(/"/g, '&quot;');
  const startupSupported = isElectron || (isCapApp && nativeBridge && nativeBridge.bootRestoreEnabled);
  openSheet('设置', `
    ${startupSupported ? `
    <div class="set-block" id="startupSettings">
      <b>开机自动运行</b>
      ${isElectron ? `
      <div class="switch-row">
        <div><b>登录 Windows 后启动晚晚</b><span id="startupHint">开机后安静驻留托盘，不主动弹出窗口；桌面模式下会恢复桌宠。</span></div>
        <label class="switch"><input type="checkbox" id="startupSwitch"><i></i></label>
      </div>
      <p class="sheet-sub" id="startupStatus">正在读取系统登录项…</p>
      ` : `
      <div class="switch-row">
        <div><b>重启后恢复后台服务</b><span>按原开关恢复设备互联、Telegram、悬浮桌宠和使用守护；提醒闹钟始终会重新安排。后台语音受安卓麦克风限制，会发通知让你点开恢复。</span></div>
        <label class="switch"><input type="checkbox" id="bootRestoreSwitch" ${nativeBridge.bootRestoreEnabled() ? 'checked' : ''}><i></i></label>
      </div>
      <p class="sheet-sub">手机厂商还可能单独拦截“自启动”和“后台运行”。如果重启后没有反应，请允许晚晚自启动，并把省电策略改为无限制；不要在最近任务里手动划掉或强行停止。</p>
      <div class="sheet-actions">
        <button class="ghost" id="bootAutoStartBtn">允许自启动 / 后台运行</button>
        <button class="ghost" id="bootBatteryBtn">电池优化设置</button>
        <button class="ghost" id="bootAppDetailsBtn">应用详情</button>
      </div>
      <p class="sheet-sub">厂商页面可能因系统版本不同而不存在；打不开时请在「设置 → 应用管理 → 晚晚」里检查自启动、耗电管理和后台弹出界面。</p>
      `}
    </div>` : ''}
    <div class="set-block">
      <b>语音与通话</b>
      <div class="switch-row">
        <div><b>提示音</b><span>提醒和互动时的小小的声音。</span></div>
        <label class="switch"><input type="checkbox" id="soundSwitch" ${soundOn ? 'checked' : ''}><i></i></label>
      </div>
      <div class="switch-row">
        <div><b>女声语音</b><span>回复和提醒时，她会开口说话。</span></div>
        <label class="switch"><input type="checkbox" id="voiceSwitch" ${voiceOn ? 'checked' : ''}><i></i></label>
      </div>
      <div class="switch-row" id="quietRow" hidden>
        <div><b>通话时保持安静</b><span>打电话期间，浮窗和主页的其它语音都不播报，只保留通话声音。</span></div>
        <label class="switch"><input type="checkbox" id="quietSwitch"><i></i></label>
      </div>
      <div id="callRecordSettings" hidden>
        <div class="switch-row">
          <div><b>保存通话录音和完整文字</b><span>仅保存在本机，可在通话记录里回放、分享或删除。</span></div>
          <label class="switch"><input type="checkbox" id="callRecordSwitch" checked><i></i></label>
        </div>
        <button type="button" class="cr-settings-entry" id="callRecordEntry"><span><b>通话记录</b><small>查看录音和每一句对话</small></span><i>›</i></button>
      </div>
      <div id="phoneSystemBlock" hidden>
        <b class="set-subtitle">系统电话（实验）</b>
        ${phoneSystem.phoneSettingsHtml()}
      </div>
      <b class="set-subtitle">语音引擎</b>
      <p class="sheet-sub">默认用系统语音，离线可用。云端引擎声音更自然，失败时自动回退系统语音。</p>
      <label class="field"><span>引擎</span><select id="ttsEngine">
        <option value="system">系统语音（默认 · 离线）</option>
        <option value="azure">微软 Azure · 晓晓（需 Key）</option>
        <option value="edge">微软 Edge 免费接口</option>
        <option value="volc">火山引擎（需代理）</option>
      </select></label>
      <div id="ttsAzureFields" hidden>
        <label class="field"><span>API Key</span><input id="ttsAzureKey" type="password" placeholder="Azure 语音密钥" value="${q(ttsCfg.azure.key)}"></label>
        <label class="field"><span>区域</span><input id="ttsAzureRegion" placeholder="eastasia" value="${q(ttsCfg.azure.region)}"></label>
      </div>
      <p class="sheet-sub" id="ttsEdgeHint" hidden>无需密钥，声音和 Azure 一样。非官方免费接口，可能随时失效。</p>
      <p class="sheet-sub" id="ttsNeuralHint" hidden>用安卓系统语音引擎里的高质量/神经声线，完全离线、不耗流量。有哪些声线取决于系统引擎（如 Google 语音服务），下面可以切换。</p>
      <div id="ttsVolcFields" hidden>
        <label class="field"><span>AppID</span><input id="ttsVolcAppid" placeholder="火山语音 AppID" value="${q(ttsCfg.volc.appid)}"></label>
        <label class="field"><span>Token</span><input id="ttsVolcToken" type="password" placeholder="Access Token" value="${q(ttsCfg.volc.token)}"></label>
        <label class="field"><span>Cluster</span><input id="ttsVolcCluster" placeholder="volcano_tts" value="${q(ttsCfg.volc.cluster)}"></label>
        <label class="field"><span>代理地址</span><input id="ttsVolcProxy" placeholder="http://电脑IP:8787" value="${q(ttsCfg.volc.proxy)}"></label>
        <p class="sheet-sub">浏览器直连火山会被跨域拦截：电脑运行 node tts-proxy.mjs，手机连同一 Wi-Fi，再填代理地址。</p>
      </div>
      <label class="field" id="ttsVoiceRow" hidden><span>声线</span><select id="ttsVoice"></select></label>
      <div class="sheet-actions">
        <button class="ghost" id="ttsSave">保存</button>
        <button class="solid" id="ttsTest">试听</button>
      </div>
      <div id="offlineVoiceBlock" ${nvoice.nativeVoiceAvailable() ? '' : 'hidden'}>
        <b class="set-subtitle">离线语音 · 中文女声</b>
        <p class="sheet-sub">模型不打包在安装包里，首次下载一次（约 320MB，可中断续传），之后打电话、发语音完全离线不耗流量。</p>
        <p class="sheet-sub" id="ovStatus">正在读取状态…</p>
        <div class="ov-prog" id="ovProg" hidden><i id="ovProgBar"></i></div>
        <p class="sheet-sub" id="ovFile"></p>
        <label class="field"><span>下载源</span><select id="ovMirror">
          <option value="https://hf-mirror.com">hf-mirror.com（国内快）</option>
          <option value="https://huggingface.co">huggingface.co（官方）</option>
        </select></label>
        <div class="sheet-actions">
          <button class="solid" id="ovDownload">下载语音模型</button>
          <button class="ghost" id="ovCancel">取消</button>
        </div>
      </div>
      <div class="switch-row" ${nvoice.nativeVoiceAvailable() ? '' : 'hidden'}>
        <div><b>语音消息气泡</b><span>她的回复变成微信式语音条，点开才播放（需离线模型）。</span></div>
        <label class="switch"><input type="checkbox" id="voiceMsgSwitch" ${store.get('voiceMsg', false) ? 'checked' : ''}><i></i></label>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="look">
    <div class="set-block">
      <b>形象与换装</b>
      <div class="switch-row">
        <div><b>2D 插画形象</b><span>关掉就是 3D 模型；聊天里也能随时切。</span></div>
        <label class="switch"><input type="checkbox" id="avatarSwitch" ${avatarMode === '2d' ? 'checked' : ''}><i></i></label>
      </div>
      <b class="set-subtitle">人物尺寸</b>
      <label class="field"><span>模型大小<em id="lookPetWVal"></em></span>
        <input type="range" id="lookPetW" min="70" max="150" step="5">
      </label>
      <label class="field"><span>模型高度 · 拉长<em id="lookPetHVal"></em></span>
        <input type="range" id="lookPetH" min="70" max="170" step="5">
      </label>
      <b class="set-subtitle">2D 立绘</b>
      <div class="field">
        <div class="sheet-actions">
          <button class="ghost" id="portraitPick">导入立绘…</button>
          <button class="ghost" id="portraitClear">移除导入的立绘</button>
        </div>
        <input type="file" id="portraitFile" accept="image/*" hidden>
      </div>
      <b class="set-subtitle">3D 模型</b>
      <div class="field">
        <div class="model3d-list" id="model3dList"></div>
        <p class="sheet-sub">支持 GLB 与 VRM。VRM 可保留眨眼和表情；点一个作为默认模型，导入的模型可以删除，内置模型不能删。</p>
        <div class="sheet-actions">
          <button class="ghost" id="model3dPick">导入 GLB / VRM…</button>
        </div>
        <input type="file" id="model3dFile" accept=".glb,.vrm,model/gltf-binary" multiple hidden>
      </div>
      <b class="set-subtitle">服装包</b>
      <div class="field">
        <input id="packUrl" type="url" placeholder="https://.../pack.json" value="${q(String(store.get('packUrl', '') || ''))}">
        <p class="sheet-sub">放一个 manifest JSON（outfits/scenes 两组图片），她会从里面挑新衣服、新场景发给你确认。格式见 packs/example.json。</p>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="ui">
    <div class="set-block">
      <b>界面与背景</b>
      <p class="sheet-sub">调整应用窗口的透明度和房间背景，都保存在本机。</p>
      <label class="field"><span>应用透明度<em id="lookOpVal"></em></span>
        <input type="range" id="lookOpacity" min="20" max="100" step="1">
      </label>
      <div class="field"><span>背景颜色</span>
        <div class="color-row">
          <input type="color" id="lookBg" value="#f1e3d3">
          <button class="ghost mini" id="lookBgClear">恢复默认色</button>
        </div>
      </div>
      <div class="field"><span>背景图片</span>
        <div class="sheet-actions">
          <button class="ghost" id="lookImgPick">选择图片…</button>
          <button class="ghost" id="lookImgClear">移除图片</button>
        </div>
        <input type="file" id="lookImgFile" accept="image/*" hidden>
      </div>
      <div class="sheet-actions">
        <button class="ghost" id="lookReset">恢复默认外观</button>
        <button class="ghost" id="resetPos">把她放回原位</button>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="weather">
    <div class="set-block">
      <b>天气与场景</b>
      <b class="set-subtitle">天气 · 让她的动作跟着气温变</b>
      <p class="sheet-sub">用 Open-Meteo 免费天气接口读取体感温度，冷了抱臂、热了扇风。默认免密钥、可直接改接口地址换成你自己的服务。</p>
      <label class="field"><span>天气接口地址</span><input id="wxUrl" placeholder="${q(wxApi.DEFAULT_CONFIG.forecastUrl)}" value="${q(wxApi.getConfig().forecastUrl)}"></label>
      <label class="field"><span>城市搜索接口（可选）</span><input id="wxGeoUrl" placeholder="${q(wxApi.DEFAULT_CONFIG.geoUrl)}" value="${q(wxApi.getConfig().geoUrl)}"></label>
      <label class="field"><span>坐标反查城市接口（可选）</span><input id="wxReverseUrl" placeholder="${q(wxApi.DEFAULT_CONFIG.reverseUrl)}" value="${q(wxApi.getConfig().reverseUrl)}"></label>
      <label class="field"><span>位置来源</span>
        <select id="wxMode">
          <option value="gps" ${wxApi.getConfig().mode === 'gps' ? 'selected' : ''}>GPS 定位（安卓）</option>
          <option value="city" ${wxApi.getConfig().mode === 'city' ? 'selected' : ''}>手动选城市</option>
        </select>
      </label>
      <div id="wxCityRow" ${wxApi.getConfig().mode === 'city' ? '' : 'hidden'}>
        <label class="field"><span>搜索城市</span><input id="wxCityInput" placeholder="输入城市名，如：上海"></label>
        <div class="chip-row" id="wxCityResults"></div>
        <p class="sheet-sub" id="wxCityNow">${wxApi.getConfig().city ? ('当前：' + wxApi.getConfig().city.name) : '还没选城市'}</p>
      </div>
      <div class="sheet-actions">
        <button class="ghost" id="wxTest">测试天气</button>
        <button class="solid" id="wxSave">保存设置</button>
      </div>
      <p class="sheet-sub" id="wxStatus"></p>
      <b class="set-subtitle">房间场景</b>
      <p class="sheet-sub">有天气时按实时天气切换（晴/阴/雨/雨夹雪/雪/冰雹），没有时按时间切换（清晨日出、傍晚日落）。手动选场景会自动关掉"跟随天气"。</p>
      <div class="switch-row">
        <div><b>跟随天气 / 时间</b><span>自动换场景，每 30 分钟更新一次。</span></div>
        <label class="switch"><input type="checkbox" id="autoSceneSwitch" ${autoScene ? 'checked' : ''}><i></i></label>
      </div>
      <div class="chip-row" id="sceneChips">${SCENES.map(s => `<button class="chip-toggle${s.id === scene ? ' on' : ''}" data-scene="${s.id}">${s.cn}</button>`).join('')}</div>
    </div>
    <div class="set-block" id="promptCenterCard">
      ${promptCenterInnerHtml()}
    </div>
    <div class="set-block" id="skillsCenterCard">
      ${skillsCenterInnerHtml()}
    </div>
    <div class="set-block">
      <b>AI 模型</b>
      <p class="sheet-sub">添加 OpenAI 兼容接口（DeepSeek、智谱、PocketPal、Ollama 等），点“使用”切换。聊天、通话和后台共用当前模型；未配置时使用本地规则回复。</p>
      <div id="modelList">${modelListHtml()}</div>
      <div class="sheet-actions"><button class="ghost" id="modelAdd">添加模型</button></div>
      <div id="modelForm" hidden>
        <div class="model-tabs">
          <button data-tab="preset" class="on">选服务商快速导入</button>
          <button data-tab="custom">手动填写</button>
        </div>
        <!-- 预设服务商面板 -->
        <div class="model-tab-panel active" data-panel="preset">
          <label class="field"><span>服务商</span><select id="mProvider"></select></label>
          <div id="mProviderHint" class="model-provider-hint"></div>
          <label class="field"><span>模型</span>
            <select id="mModelPreset"></select>
            <input id="mModelPresetCustom" placeholder="（列表里没有？直接填模型名）" hidden>
          </label>
          <label class="field"><span>API Key</span><input id="mKeyPreset" type="password" placeholder="sk-…（本地服务可留空）"></label>
          <label class="field"><span>名称（可选）</span><input id="mNamePreset" placeholder="不填就用模型名"></label>
          <button class="ghost" id="mFetchModels" style="font-size:11px;padding:4px 10px;margin-top:4px;">从服务商拉取可用模型</button>
        </div>
        <!-- 手动填写面板 -->
        <div class="model-tab-panel" data-panel="custom">
          <label class="field"><span>名称</span><input id="mName" placeholder="如：家里的模型（可不填）"></label>
          <label class="field"><span>接口地址</span><input id="mBase" placeholder="https://api.example.com/v1"></label>
          <label class="field"><span>API Key</span><input id="mKey" type="password" placeholder="sk-…（本地服务可留空）"></label>
          <label class="field"><span>模型 ID</span><input id="mModel" placeholder="填写服务商提供的模型名称"></label>
          <div class="switch-row model-local-row">
            <div><b>本地部署 / 自托管</b><span>允许 Key 留空，且不计入云端请求额度。</span></div>
            <label class="switch"><input type="checkbox" id="mLocal"><i></i></label>
          </div>
        </div>
        <details class="prompt-advanced model-advanced">
          <summary>模型能力与高级参数</summary>
          <div class="caps-row">
            <span>这个模型实际支持</span>
            <label><input type="checkbox" id="mCapTools"> 工具调用</label>
            <label><input type="checkbox" id="mCapImage"> 图片</label>
            <label><input type="checkbox" id="mCapVideo"> 视频</label>
            <label><input type="checkbox" id="mCapFile"> 文件</label>
            <label><input type="checkbox" id="mCapMemory"> 记忆整理</label>
          </div>
          <label class="field"><span>向量模型（可选）</span><input id="mEmbed" placeholder="如 embedding-3 / bge-m3"></label>
          <p class="sheet-sub">能力开关按模型和服务的实际情况填写。视频会抽帧；文件会先提取文字。向量模型留空或不可用时，知识库改用关键词检索。</p>
          <div class="switch-row">
            <div><b>精简人设与上下文</b><span>只保留核心人设和近期消息；PocketPal 上下文为 2048 时建议开启，最好在 PocketPal 调到 4096。</span></div>
            <label class="switch"><input type="checkbox" id="mCompact"><i></i></label>
          </div>
          <div class="switch-row">
            <div><b>关闭思考模式</b><span>DeepSeek 思考模型发送 thinking.type=disabled；本地 Qwen/llama.cpp 发送 enable_thinking=false、reasoning_format=auto 和 /no_think；避免思考占满输出额度。</span></div>
            <label class="switch"><input type="checkbox" id="mNoThink"><i></i></label>
          </div>
          <label class="field"><span>保留最近消息条数（0 = 不截断）</span><input id="mHistory" type="number" min="0" max="100" step="1" inputmode="numeric"></label>
          <label class="field"><span>输出 Token 上限（0 = 按场景默认；调大或调小都生效）</span><input id="mMaxTokens" type="number" min="0" max="32000" step="64" inputmode="numeric"></label>
          <div class="token-quick" id="mMaxTokensQuick">
            <button type="button" data-tok="0">默认</button>
            <button type="button" data-tok="512">512</button>
            <button type="button" data-tok="2048">2K</button>
            <button type="button" data-tok="4096">4K</button>
            <button type="button" data-tok="8000">8K</button>
            <button type="button" data-tok="16000">16K</button>
          </div>
          <p class="sheet-sub">例如调到 4000 普通回复最多 4000 token；工具调用最低保持 8000，调到 8000 以上时工具输出也可更长。DeepSeek Flash 建议配合「关闭思考模式」使用。</p>
          <label class="field"><span>本地模型超时秒数（0 = 默认 180 秒；仅「本地部署」生效）</span><input id="mLocalTimeout" type="number" min="0" max="1800" step="10" inputmode="numeric"></label>
          <div class="token-quick" id="mLocalTimeoutQuick">
            <button type="button" data-sec="0">默认</button>
            <button type="button" data-sec="60">60s</button>
            <button type="button" data-sec="180">180s</button>
            <button type="button" data-sec="300">300s</button>
            <button type="button" data-sec="600">600s</button>
          </div>
          <p class="sheet-sub">本地模型推理慢时可调大（如 600 秒）；想更快触发故障备用可调小（最低 10 秒）。云端模型不受此项影响。</p>
        </details>
        <div class="sheet-actions">
          <button class="solid" id="mSave">保存并测试</button>
          <button class="ghost" id="mCancel">取消</button>
        </div>
      </div>
      <details class="prompt-advanced model-advanced">
        <summary>故障备用与费用上限</summary>
        <label class="field"><span>故障备用模型</span><select id="mFallback">${fallbackOptionsHtml()}</select></label>
        <p class="sheet-sub">当前模型连接失败、超时、429 或服务端错误时，首轮回复可尝试备用模型；已执行工具后不切换，避免重复操作。</p>
        <label class="field"><span>每月云端对话请求上限（0 = 不限）</span><input id="mPaidLimit" type="number" min="0" step="10" inputmode="numeric" value="${brain.getPaidLimit()}" placeholder="如 300"></label>
        <p class="sheet-sub" id="mUsage">${paidUsageText()}</p>
        <p class="sheet-sub">次数按对话请求轮次记录，不是 Token 或金额；同一轮工具续答不重复计数。实际费用以模型服务商账单为准。</p>
      </details>
      <b class="set-subtitle">文生图接口（可选）</b>
      <div class="field">
        <input id="imgApiBase" type="url" placeholder="base，如 https://api.example.com/v1" value="${q(String(imgApiCfg.base || ''))}">
        <input id="imgApiKey" type="password" placeholder="key（可空）" value="${q(String(imgApiCfg.key || ''))}">
        <input id="imgApiModel" placeholder="模型名，如 cogview-3-plus" value="${q(String(imgApiCfg.model || ''))}">
        <p class="sheet-sub">OpenAI 兼容的 /images/generations 接口。服装包没有合适衣服时她用来现画；留空则只能从服装包里挑。</p>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="behavior">
    ${backgroundModeSupported() ? `
    <div class="set-block" id="backgroundModeSettings">
      <b>后台运行模式</b>
      <div class="switch-row">
        <div><b>关闭窗口 / 划掉后继续运行</b><span>${isElectron ? '关闭主窗口后保留隐藏渲染层，主动消息、提醒和后台语音继续工作；提醒时只发系统通知，不再弹出窗口抢焦点。' : '划掉最近任务后前台服务与隐藏渲染层继续运行，提醒、主动消息和后台语音按原开关继续工作。'}</span></div>
        <label class="switch"><input type="checkbox" id="backgroundModeSwitch"><i></i></label>
      </div>
      <p class="sheet-sub" id="backgroundModeStatus">正在读取状态…</p>
      ${isCapApp ? `
      <div class="sheet-actions">
        <button class="ghost" id="bgBatteryBtn">电池优化设置</button>
        <button class="ghost" id="bgAutoStartBtn">允许自启动 / 后台运行</button>
      </div>
      <p class="sheet-sub">国产系统可能额外拦截后台：建议同时开启上面的“开机自动运行”恢复，并允许自启动、把省电策略设为“无限制”。</p>` : ''}
    </div>` : ''}
    <div class="set-block">
      <b>互动与主动</b>
      <div class="switch-row">
        <div><b>她主动惦记你</b><span>每 30~60 分钟她可能主动发消息、发语音、发自拍，偶尔还会打电话。</span></div>
        <label class="switch"><input type="checkbox" id="heartbeatSwitch" ${store.get('heartbeat', true) ? 'checked' : ''}><i></i></label>
      </div>
      <div class="switch-row">
        <div><b>自主学习</b><span>允许晚晚把聊天和网页里有价值的内容自己存进知识库。关掉后她只能查看、清理，不能再添加；你在知识库里手动添加不受影响。</span></div>
        <label class="switch"><input type="checkbox" id="kbAutoSwitch" ${kbAutoLearnEnabled() ? 'checked' : ''}><i></i></label>
      </div>
      <div class="switch-row">
        <div><b>写小游戏</b><span>允许晚晚用 send_file 给你写 HTML5 小游戏。写一个要输出几千 token，聊天里也容易顺嘴触发；关着她就不会写，也不会主动提。</span></div>
        <label class="switch"><input type="checkbox" id="gameWriteSwitch" ${gameWriteEnabled() ? 'checked' : ''}><i></i></label>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="connect">
    <div class="set-block" id="telegramSettings">
      <b>Telegram Bot 同步</b>
      <p class="sheet-sub">在 Telegram 找 @BotFather 创建 Bot，把 Token 粘贴到这里。只同步你本人私聊发给 Bot 的文字和她由这些消息产生的回复；群聊、图片、语音和文件暂不接入。</p>
      <label class="field"><span>Bot Token</span><input id="tgToken" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="123456789:AA…"></label>
      <div class="sheet-actions tg-actions">
        <button class="solid" id="tgSave">保存 Token</button>
        <button class="ghost" id="tgTest">测试连接</button>
      </div>
      <div class="switch-row tg-enable-row">
        <div><b>本机后台轮询</b><span id="tgBotName">安卓和桌面不要同时开启同一个 Bot；窗口隐藏或 App 退到后台后仍可接收。</span></div>
        <label class="switch"><input type="checkbox" id="tgEnabled"><i></i></label>
      </div>
      <div class="sheet-actions tg-actions">
        <button class="ghost" id="tgPair">生成 / 刷新配对码</button>
        <button class="ghost" id="tgCopyPair" hidden>复制 /start</button>
      </div>
      <div class="tg-pair-code" id="tgPairCode" hidden></div>
      <p class="sheet-sub tg-status" id="tgStatus">正在读取 Telegram 状态…</p>
      <p class="sheet-sub">配对码 10 分钟有效。向你的 Bot 私聊发送显示的 <b>/start 配对码</b>，绑定后其他账号的消息会被忽略。Token、绑定和 offset 均保存在本机；更换 Token 后需重新配对。</p>
    </div>
    </section>
    <section class="set-pane" data-pane="device">
    <div class="set-block">
      <b>桌面宠物</b>
      <p class="sheet-sub" id="desktopHint"></p>
      <div class="switch-row" id="desktopSwitchRow" hidden>
        <div><b>让她住在桌面上</b><span>开启后她常驻桌面、置顶在所有窗口之上。打开这个窗口配置时她会先藏起来，关掉窗口就回到桌面。</span></div>
        <label class="switch"><input type="checkbox" id="desktopSwitch"><i></i></label>
      </div>
      <div class="sheet-actions"><button class="ghost" id="desktopBtn" hidden></button></div>
      <label class="field"><span>浮窗透明度<em id="ovAlphaVal"></em></span>
        <input type="range" id="ovAlpha" min="30" max="100" step="5">
      </label>
      <div class="switch-row">
        <div><b>锁定位置</b><span>锁定后她不动、不缩放，浮窗/窗口也拖不走。和圆形按钮菜单里的"锁定位置"是同一个开关。</span></div>
        <label class="switch"><input type="checkbox" id="ovLockSwitch"><i></i></label>
      </div>
      <div class="sheet-actions"><button class="ghost" id="pinHomeBtn" hidden>添加桌面快捷方式</button></div>
    </div>
    <div class="set-block">
      <b>权限与系统操作</b>
      <p class="sheet-sub" id="sysOpsHint"></p>
      <div class="switch-row">
        <div><b>让她帮我操作设备</b><span>当前设备：${deviceLabel()}</span></div>
        <label class="switch"><input type="checkbox" id="sysOpsSwitch" ${sysOpsEnabled() ? 'checked' : ''}><i></i></label>
      </div>
    </div>
    </section>
    <section class="set-pane" data-pane="memory">
    <div class="set-block">
      <b>记忆与知识库</b>
      <b class="set-subtitle">她记得的事</b>
      <div id="memWrap">${memListHtml()}</div>
      <div class="sheet-actions">
        <button class="ghost" id="memExport">导出记忆</button>
        <button class="ghost" id="memClear">全部忘记</button>
      </div>
      <b class="set-subtitle">知识库</b>
      <p class="sheet-sub">把资料交给她：你提问时她会先检索这里，再结合资料回答。支持 txt / md / 代码 / CSV / PDF / Word(docx)，全部存在本机。</p>
      <div class="kbm-settings-entry">
        <span id="kbSettingsCount">正在读取知识库…</span>
        <button class="solid" id="kbOpenManager">管理知识库 · 分类 / 搜索 / 编辑</button>
      </div>
    </div>
    </section>
  `, 'settings-sheet full-sheet');

  bindPromptCenter();
  bindSkillsCenter();
  bindModelList();
  bindTelegramSettings();
  bindStartupSettings();
  bindBackgroundModeSettings();
  $('#mPaidLimit').onchange = () => {
    brain.setPaidLimit($('#mPaidLimit').value);
    syncNativePersona();
    $('#mUsage').textContent = paidUsageText();
  };
  $('#mFallback').onchange = () => {
    brain.setFallbackId($('#mFallback').value);
    syncNativePersona();
    $('#modelList').innerHTML = modelListHtml();
    bindModelList();
    toast($('#mFallback').value ? '已设置故障备用模型' : '已关闭故障备用');
  };
  $('#modelAdd').onclick = () => openModelForm(null);
  $('#mCancel').onclick = () => { $('#modelForm').hidden = true; $('#modelAdd').hidden = false; };

  // ---- Tab 切换 ----
  $$('#modelForm .model-tabs button').forEach(b => {
    b.onclick = () => {
      const tab = b.dataset.tab;
      $$('#modelForm .model-tabs button').forEach(x => x.classList.toggle('on', x === b));
      $$('#modelForm .model-tab-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab));
    };
  });

  // ---- 预设服务商下拉 ----
  function initProviderSelect() {
    const sel = $('#mProvider');
    if (!sel || sel._inited) return;
    sel._inited = true;
    // 按类型分组:云端 / 本地 / 自定义
    const groups = [
      { label: '国内云服务商', ids: ['deepseek', 'zhipu', 'kimi', 'dashscope', 'tencent', 'volcengine', 'siliconflow'] },
      { label: '境外服务商', ids: ['openrouter', 'google'] },
      { label: '本地自托管', ids: ['ollama', 'pocketpal', 'llamacpp'] },
      { label: '通用', ids: ['custom'] },
    ];
    const html = groups.map(g => {
      const opts = g.ids.map(id => {
        const p = brain.PRESET_PROVIDERS.find(x => x.id === id);
        if (!p) return '';
        return `<option value="${p.id}" data-base="${p.base}" data-provider="${p.provider}" data-local="${p.local ? 1 : 0}" data-embed="${p.embedModel || ''}">${p.label}</option>`;
      }).join('');
      return `<optgroup label="${g.label}">${opts}</optgroup>`;
    }).join('');
    sel.innerHTML = html;
    sel.onchange = () => onProviderChange();
  }
  initProviderSelect();

  function onProviderChange() {
    const sel = $('#mProvider');
    const id = sel.value;
    const p = brain.PRESET_PROVIDERS.find(x => x.id === id);
    if (!p) return;
    // 提示文字
    const hint = $('#mProviderHint');
    hint.textContent = p.hint || '';
    // 填充 base URL 到隐藏字段 (自定义面板的 #mBase 可能还没显示)
    $('#mBase').value = p.base || '';
    $('#mBase').disabled = !!p.base; // 预设有 base 时不让改
    // 填充本地开关
    $('#mLocal').checked = !!(p.local);
    // 模型下拉
    const mSel = $('#mModelPreset');
    const mCustom = $('#mModelPresetCustom');
    if (p.models && p.models.length) {
      mSel.innerHTML = p.models.map(m => `<option value="${m}">${m}</option>`).join('');
      mSel.hidden = false;
      mCustom.hidden = true;
    } else {
      mSel.hidden = true;
      mCustom.hidden = false;
      mCustom.value = '';
    }
    // 默认填第一个模型到隐藏的 #mModel
    $('#mModel').value = (p.models && p.models[0]) || '';
    // 填 embedModel 建议值
    $('#mEmbed').value = p.embedModel || '';
    // 自动勾选默认能力 (不覆盖用户已手动勾过的)
    if (!capsTouched) {
      $('#mCapTools').checked = p.caps.tools !== false;
      $('#mCapImage').checked = !!p.caps.image;
      $('#mCapVideo').checked = !!p.caps.video;
      $('#mCapFile').checked = p.caps.file !== false;
      $('#mCapMemory').checked = p.caps.memory !== false;
    }
    // 本地部署默认值
    if (p.local) {
      $('#mCompact').checked = true;
      $('#mNoThink').checked = true;
      $('#mHistory').value = 6;
      $('#mMaxTokens').value = 512;
      $('#mKey').placeholder = '本地服务通常留空';
      $('#mKeyPreset').placeholder = '本地服务通常留空';
    } else {
      $('#mKey').placeholder = 'sk-…';
      $('#mKeyPreset').placeholder = 'sk-…';
      // 新建 DeepSeek Flash 档案默认关闭思考，避免思考吃光输出额度。
      if (!p.local && !$('#modelForm').dataset.editing && /^deepseek-(?:flash|v4-flash)/i.test($('#mModel').value || '')) {
        $('#mNoThink').checked = true;
      }
    }
  }

  $('#mMaxTokens').oninput = syncMaxTokenQuick;
  $('#mMaxTokensQuick').onclick = e => {
    const b = e.target.closest('button[data-tok]');
    if (!b) return;
    $('#mMaxTokens').value = b.dataset.tok;
    syncMaxTokenQuick();
  };
  $('#mLocalTimeout').oninput = syncLocalTimeoutQuick;
  $('#mLocalTimeoutQuick').onclick = e => {
    const b = e.target.closest('button[data-sec]');
    if (!b) return;
    $('#mLocalTimeout').value = b.dataset.sec;
    syncLocalTimeoutQuick();
  };

  // 预设模型下拉变更 → 同步到隐藏的 #mModel
  $('#mModelPreset').onchange = () => {
    $('#mModel').value = $('#mModelPreset').value;
    if (!$('#modelForm').dataset.editing && /^deepseek-(?:flash|v4-flash)/i.test($('#mModel').value || '')) {
      $('#mNoThink').checked = true;
    }
    if (!capsTouched) {
      const g = brain.guessCaps($('#mModel').value);
      $('#mCapTools').checked = g.tools;
      $('#mCapImage').checked = g.image;
      $('#mCapVideo').checked = g.video;
      $('#mCapFile').checked = g.file;
      $('#mCapMemory').checked = g.memory;
    }
  };
  $('#mModelPresetCustom').oninput = () => {
    $('#mModel').value = $('#mModelPresetCustom').value.trim();
  };
  $('#mKeyPreset').oninput = () => { $('#mKey').value = $('#mKeyPreset').value; };
  $('#mNamePreset').oninput = () => { $('#mName').value = $('#mNamePreset').value; };

  // 从服务商拉取可用模型
  $('#mFetchModels').onclick = async () => {
    toast('正在从服务商拉取模型…');
    const cfg = {
      base: $('#mBase').value.trim(),
      key: ($('#mKeyPreset').value || $('#mKey').value).trim(),
      provider: $('#mProvider').selectedOptions[0]?.dataset.provider || 'openai',
    };
    const models = await brain.fetchRemoteModels(cfg);
    if (models && models.length) {
      const sel = $('#mModelPreset');
      sel.innerHTML = models.map(m => `<option value="${m}">${m}</option>`).join('');
      sel.hidden = false;
      $('#mModelPresetCustom').hidden = true;
      $('#mModel').value = models[0];
      toast(`拉到 ${models.length} 个模型`);
    } else {
      toast('拉不到（服务商可能不支持或 Key 不对），手动填吧');
    }
  };

  $('#mLocal').onchange = () => {
    const local = $('#mLocal').checked;
    $('#mKey').placeholder = local ? '本地服务通常留空' : 'sk-…';
    $('#mKeyPreset').placeholder = local ? '本地服务通常留空' : 'sk-…';
    if (local && !$('#modelForm').dataset.editing) {
      $('#mCompact').checked = true;
      $('#mNoThink').checked = true;
      $('#mHistory').value = 6;
      $('#mMaxTokens').value = 512;
    }
  };
  ['#mCapTools', '#mCapImage', '#mCapVideo', '#mCapFile', '#mCapMemory'].forEach(s => {
    $(s).onchange = () => { capsTouched = true; };
  });
  $('#mModel').onchange = () => {
    if (capsTouched) return;
    const g = brain.guessCaps($('#mModel').value);
    $('#mCapTools').checked = g.tools;
    $('#mCapImage').checked = g.image;
    $('#mCapVideo').checked = g.video;
    $('#mCapFile').checked = g.file;
    $('#mCapMemory').checked = g.memory;
  };
  $('#mSave').onclick = async () => {
    // 根据当前 Tab 把预设面板的值同步到隐藏字段
    const activePanel = $$('#modelForm .model-tab-panel').find(p => p.classList.contains('active'));
    const isPreset = activePanel?.dataset.panel === 'preset';
    if (isPreset) {
      const providerId = $('#mProvider').value;
      const p = brain.PRESET_PROVIDERS.find(x => x.id === providerId);
      // base URL：仅当为空时才用预设默认值，尊重用户在预设 tab 里改过的地址（修 4）
      if (!$('#mBase').value.trim()) $('#mBase').value = p?.base || '';
      // model: 优先用下拉，其次用自定义输入
      const sel = $('#mModelPreset');
      const custom = $('#mModelPresetCustom');
      $('#mModel').value = !sel.hidden && sel.value ? sel.value : (custom.value.trim() || $('#mModel').value);
      // key 和 name
      $('#mKey').value = $('#mKeyPreset').value || $('#mKey').value;
      $('#mName').value = $('#mNamePreset').value.trim() || $('#mName').value;
      // local 状态
      $('#mLocal').checked = !!(p?.local) || $('#mLocal').checked;
    }
    const providerId = $('#mProvider').value;
    const providerPreset = brain.PRESET_PROVIDERS.find(x => x.id === providerId);
    // 来源标记与 provider 都统一由「当前 tab」决定：
    // 预设 tab → 记 presetId + 预设 provider；手动 tab → 清空 presetId、provider 交给 normalizeProfile 自动检测。
    // 这样编辑自定义模型即使误落到预设 tab，也不会被悄悄改写成预设的 provider（修 3）。
    const presetId = isPreset ? (providerPreset?.id || '') : '';
    const provider = isPreset ? (providerPreset?.provider || undefined) : undefined;
    const p = {
      id: $('#modelForm').dataset.editing || undefined,
      presetId,
      name: $('#mName').value.trim() || $('#mModel').value.trim(),
      base: $('#mBase').value.trim(),
      key: $('#mKey').value.trim(),
      model: $('#mModel').value.trim(),
      local: $('#mLocal').checked,
      provider,
      caps: {
        tools: $('#mCapTools').checked,
        image: $('#mCapImage').checked,
        video: $('#mCapVideo').checked,
        file: $('#mCapFile').checked,
        memory: $('#mCapMemory').checked,
      },
      embedModel: $('#mEmbed').value.trim(),
      compact: $('#mCompact').checked,
      disableThinking: $('#mNoThink').checked,
      historyLimit: Math.max(0, Math.min(100, parseInt($('#mHistory').value, 10) || 0)),
      maxTokens: Math.max(0, Math.min(32000, parseInt($('#mMaxTokens').value, 10) || 0)),
      localTimeout: Math.max(0, Math.min(1800, parseInt($('#mLocalTimeout').value, 10) || 0)),
    };
    if (!p.base || !p.model) return toast('接口地址和模型要填');
    const saved = brain.upsertProfile(p);
    syncNativePersona();
    $('#modelForm').dataset.editing = saved.id;
    $('#modelList').innerHTML = modelListHtml();
    bindModelList();
    refreshFallbackSelect();
    toast('正在连接…');
    const r = await brain.testApi(saved);
    toast(r.msg);
  };

  refreshKbSettingsCount();
  $('#kbOpenManager').onclick = () => openKbManager($('#sheetBody').scrollTop || 0);
  $('#voiceSwitch').onchange = e => {
    voiceOn = e.target.checked; store.set('voice', voiceOn);
    toast(voiceOn ? '语音已开' : '语音已关');
  };
  // 通话静音开关只在安卓端有意义（通话是原生能力），状态存原生 SharedPreferences 两端共享
  if (nvoice.nativeVoiceAvailable()) {
    const quietRow = $('#quietRow');
    if (quietRow) {
      quietRow.hidden = false;
      $('#quietSwitch').checked = nvoice.getQuietInCall();
      $('#quietSwitch').onchange = e => {
        nvoice.setQuietInCall(e.target.checked);
        toast(e.target.checked ? '通话时其它语音会保持安静' : '通话时其它语音不再受限');
      };
    }
    const recordBlock = $('#callRecordSettings');
    if (recordBlock) {
      recordBlock.hidden = false;
      const pref = nvoice.callRecordPref();
      $('#callRecordSwitch').checked = !pref || pref.ok !== false ? pref.on !== false : true;
      $('#callRecordSwitch').onchange = e => {
        const r = nvoice.setCallRecordPref(e.target.checked);
        if (r && r.ok === false) {
          e.target.checked = !e.target.checked;
          toast('录音设置保存失败');
        }
      };
      $('#callRecordEntry').onclick = () => openCallRecords({ fromSettings: true });
    }
    phoneSystem.initPhoneSettings();
  }

  const MS_VOICES = [
    ['zh-CN-XiaoxiaoNeural', '晓晓 · 温柔女声'],
    ['zh-CN-XiaoyiNeural', '晓伊 · 活泼少女'],
    ['zh-CN-XiaohanNeural', '晓涵 · 冷静御姐'],
    ['zh-CN-XiaomengNeural', '晓梦 · 甜妹'],
  ];
  const VOLC_VOICES = [
    ['zh_female_tianmeixiaoyuan_moon_bigtts', '甜美小源'],
    ['zh_female_wanwanxiaohe_moon_bigtts', '湾湾小何'],
  ];
  const ttsSel = $('#ttsEngine');
  if (nvoice.nativeVoiceAvailable()) {
    const opt = document.createElement('option');
    opt.value = 'native';
    opt.textContent = '离线中文女声（安卓 · 需先下载模型）';
    ttsSel.insertBefore(opt, ttsSel.children[0]);
  }
  if (neuralAvailable()) {
    const opt = document.createElement('option');
    opt.value = 'neural';
    opt.textContent = '端侧神经语音（本机离线 · 高质量声线）';
    ttsSel.insertBefore(opt, ttsSel.children[1]);
  }
  ttsSel.value = ttsCfg.engine;
  const ttsSync = () => {
    const e = ttsSel.value;
    $('#ttsAzureFields').hidden = e !== 'azure';
    $('#ttsEdgeHint').hidden = e !== 'edge';
    $('#ttsVolcFields').hidden = e !== 'volc';
    $('#ttsNeuralHint').hidden = e !== 'neural';
    $('#ttsVoiceRow').hidden = e === 'system' || e === 'native';
    let list, cur;
    if (e === 'neural') {
      const nv = neuralVoices();
      list = nv.voices.map(v => [v.name, `${v.name}（${v.quality >= 400 ? '神经' : v.quality >= 300 ? '高质量' : '普通'}${v.offline ? ' · 端侧离线' : ' · 需联网'}）`]);
      if (!list.length) list = [['', '没有可用声线']];
      cur = ttsCfg.neural.voice || nv.current;
    } else {
      list = e === 'volc' ? VOLC_VOICES : MS_VOICES;
      cur = e === 'volc' ? ttsCfg.volc.voice : e === 'edge' ? ttsCfg.edge.voice : ttsCfg.azure.voice;
    }
    $('#ttsVoice').innerHTML = list.map(([v, n]) => `<option value="${v}">${n}</option>`).join('');
    $('#ttsVoice').value = list.some(([v]) => v === cur) ? cur : list[0][0];
  };
  ttsSel.onchange = ttsSync;
  ttsSync();
  const ttsRead = () => {
    const c = getTtsConfig();
    const e = ttsSel.value, voice = $('#ttsVoice').value;
    c.engine = e;
    c.neural = { voice: e === 'neural' ? voice : c.neural.voice };
    c.azure = { key: $('#ttsAzureKey').value.trim(), region: $('#ttsAzureRegion').value.trim() || 'eastasia', voice: e === 'azure' ? voice : c.azure.voice };
    c.edge = { voice: e === 'edge' ? voice : c.edge.voice };
    c.volc = {
      appid: $('#ttsVolcAppid').value.trim(), token: $('#ttsVolcToken').value.trim(),
      cluster: $('#ttsVolcCluster').value.trim() || 'volcano_tts', proxy: $('#ttsVolcProxy').value.trim(),
      voice: e === 'volc' ? voice : c.volc.voice,
    };
    return c;
  };
  $('#ttsSave').onclick = () => { setTtsConfig(ttsRead()); toast('语音引擎已保存'); };
  $('#ttsTest').onclick = async () => {
    const c = ttsRead();
    setTtsConfig(c);
    toast('正在试听…');
    const r = await testTts(c);
    toast(r.msg);
  };

  // ---------- 离线语音（Kokoro）设置块 ----------
  const ovBlock = $('#offlineVoiceBlock');
  if (ovBlock && !ovBlock.hidden) {
    const fmtMB = b => (b / 1048576).toFixed(0) + 'MB';
    const renderOv = st => {
      const el = $('#ovStatus');
      if (!st || !st.ok) { el.textContent = '读不到原生语音状态'; return; }
      const mark = (name, on) => name + ' ' + (on ? '✓' : '✗');
      el.textContent = mark('TTS', st.ttsReady) + ' · ' + mark('通话识别', st.asrReady) + ' · ' + mark('VAD', st.vadReady)
        + '（已下载 ' + fmtMB(st.sizeBytes || 0) + '）';
      $('#ovDownload').disabled = !!st.downloading;
      $('#ovDownload').textContent = st.downloading ? '下载中…' : (st.ttsReady && st.asrReady && st.vadReady ? '重新下载' : '下载语音模型');
      $('#ovCancel').hidden = !st.downloading; // 只在下载中显示取消按钮
      if (!st.downloading) {
        $('#ovProg').hidden = true;
        if (st.state === 'cancelled') $('#ovFile').textContent = '已暂停（已下载的 .part 文件可续传）';
        else if (st.error && st.state === 'error') $('#ovFile').textContent = '上次失败：' + st.error;
        else $('#ovFile').textContent = '';
      }
    };
    nvoice.onModelEvent(o => {
      if (o.event === 'progress') {
        $('#ovProg').hidden = false;
        const pct = o.total > 0 ? Math.min(100, Math.round(o.done * 100 / o.total)) : 0;
        $('#ovProgBar').style.width = pct + '%';
        $('#ovFile').textContent = o.group + '/' + o.file + ' ' + fmtMB(o.done) + (o.total ? ' / ' + fmtMB(o.total) : '');
      } else {
        renderOv(o);
        if (o.event === 'group-done') toast('模型组 ' + o.group + ' 下载完成');
        if (o.state === 'done') toast('离线语音模型就绪，可以打电话了');
      }
    });
    const st0 = nvoice.voiceStatus();
    renderOv(st0);
    $('#ovDownload').onclick = () => { nvoice.startDownload('', $('#ovMirror').value); toast('开始下载，杀掉应用也不会断，会续传'); };
    $('#ovCancel').onclick = () => { nvoice.cancelDownload(); toast('已暂停下载'); };
  }
  const vmSwitch = $('#voiceMsgSwitch');
  if (vmSwitch) vmSwitch.onchange = e => { store.set('voiceMsg', e.target.checked); toast(e.target.checked ? '她会发语音条了' : '语音气泡已关'); };
  const hbSwitch = $('#heartbeatSwitch');
  if (hbSwitch) hbSwitch.onchange = e => {
    store.set('heartbeat', e.target.checked);
    nvoice.setHeartbeat(e.target.checked);
    toast(e.target.checked ? '她开始主动惦记你了' : '她不会再主动找你了');
  };
  $('#avatarSwitch').onchange = e => setAvatarMode(e.target.checked ? '2d' : '3d');

  const wxCfg = wxApi.getConfig();
  const wxMode = $('#wxMode'), wxCityRow = $('#wxCityRow');
  const syncWxCityRow = () => { wxCityRow.hidden = wxMode.value !== 'city'; };
  wxMode.onchange = syncWxCityRow;
  syncWxCityRow();
  const wxSave = () => {
    const city = $('#wxCityNow').dataset.city;
    let parsed = null;
    if (city) { try { parsed = JSON.parse(city); } catch {} }
    wxApi.saveConfig({
      enabled: true,
      mode: wxMode.value,
      forecastUrl: $('#wxUrl').value.trim() || wxApi.DEFAULT_CONFIG.forecastUrl,
      geoUrl: $('#wxGeoUrl').value.trim() || wxApi.DEFAULT_CONFIG.geoUrl,
      reverseUrl: $('#wxReverseUrl').value.trim() || wxApi.DEFAULT_CONFIG.reverseUrl,
      city: wxMode.value === 'city' ? (parsed || wxCfg.city) : wxCfg.city,
    });
    toast('天气设置已保存');
  };
  $('#wxSave').onclick = wxSave;
  $('#wxTest').onclick = async () => {
    wxSave();
    const st = $('#wxStatus');
    st.textContent = '正在获取位置与天气…';
    try {
      const w = await wxApi.getWeather();
      if (!w) { st.textContent = '没拿到位置，请选城市或检查 GPS 权限'; return; }
      renderPetWeather(w);
      const changed = applyAutoScene(w);
      markSceneSafe();
      const sc = (SCENES.find(s => s.id === scene) || {}).cn || scene;
      st.textContent = `${w.city} ${w.temp}℃（体感 ${w.feel}℃）· 场景：${sc}${changed ? '（已切换）' : ''}`;
      pet?.playGesture(wxApi.gestureForTemp(w));
    } catch (e) { st.textContent = '获取失败：' + ((e && e.message) || e); }
  };
  let wxSearchTimer = 0;
  $('#wxCityInput').oninput = e => {
    clearTimeout(wxSearchTimer);
    const name = e.target.value.trim();
    const box = $('#wxCityResults');
    if (name.length < 2) { box.innerHTML = ''; return; }
    wxSearchTimer = setTimeout(async () => {
      box.innerHTML = '<span class="sheet-sub">搜索中…</span>';
      try {
        const list = await wxApi.searchCity(name);
        box.innerHTML = list.map((c, i) =>
          `<button class="chip-toggle" data-wx-city="${i}">${esc(c.name)}${c.admin1 ? ' · ' + esc(c.admin1) : ''}</button>`
        ).join('') || '<span class="sheet-sub">没找到，试试别的名字</span>';
        box.querySelectorAll('[data-wx-city]').forEach(b => {
          b.onclick = () => {
            const c = list[+b.dataset.wxCity];
            const now = $('#wxCityNow');
            now.dataset.city = JSON.stringify(c);
            now.textContent = '当前：' + c.name + (c.admin1 ? ' · ' + c.admin1 : '');
          };
        });
      } catch (err) { box.innerHTML = '<span class="sheet-sub">搜索失败：' + esc(String(err.message || err)) + '</span>'; }
    }, 350);
  };

  const markScene = () => $$('#sceneChips [data-scene]').forEach(b => b.classList.toggle('on', b.dataset.scene === scene));
  const autoSw = $('#autoSceneSwitch');
  if (autoSw) autoSw.onchange = e => {
    autoScene = e.target.checked; store.set('autoScene', autoScene);
    if (autoScene) { applyAutoScene(wxApi.getCached()); markScene(); toast('场景开始跟随天气和时间'); }
    else toast('已固定为手动场景');
  };
  $$('#sceneChips [data-scene]').forEach(b => b.onclick = () => {
    if (autoScene) { autoScene = false; store.set('autoScene', false); if (autoSw) autoSw.checked = false; }
    setScene(b.dataset.scene);
    markScene();
    toast((SCENES.find(s => s.id === scene) || SCENES[0]).cn + '场景已换上');
  });

  const look = store.get('look', {});
  const saveLook = patch => { store.set('look', { ...store.get('look', {}), ...patch }); applyLook(); };
  const lookOp = $('#lookOpacity');
  lookOp.value = look.opacity ?? 100;
  $('#lookOpVal').textContent = lookOp.value + '%';
  lookOp.oninput = () => { $('#lookOpVal').textContent = lookOp.value + '%'; saveLook({ opacity: +lookOp.value }); };
  const lookW = $('#lookPetW'), lookH = $('#lookPetH');
  lookW.value = look.petW ?? 100; lookH.value = look.petH ?? 100;
  $('#lookPetWVal').textContent = lookW.value + '%';
  $('#lookPetHVal').textContent = lookH.value + '%';
  lookW.oninput = () => { $('#lookPetWVal').textContent = lookW.value + '%'; saveLook({ petW: +lookW.value }); };
  lookH.oninput = () => { $('#lookPetHVal').textContent = lookH.value + '%'; saveLook({ petH: +lookH.value }); };
  $('#lookBg').value = look.bg || '#f1e3d3';
  $('#lookBg').oninput = e => saveLook({ bg: e.target.value });
  $('#lookBgClear').onclick = () => { saveLook({ bg: '' }); $('#lookBg').value = '#f1e3d3'; };
  $('#lookImgPick').onclick = () => $('#lookImgFile').click();
  $('#lookImgFile').onchange = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, 1600 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(img.src);
      const px = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
      let ar = 0, ag = 0, ab = 0, cnt = 0;
      for (let i = 0; i < px.length; i += 400) { ar += px[i]; ag += px[i + 1]; ab += px[i + 2]; cnt++; }
      const imgTint = '#' + [ar, ag, ab].map(v => Math.round(v / cnt).toString(16).padStart(2, '0')).join('');
      const url = cv.toDataURL('image/jpeg', .85);
      try { localStorage.setItem('wwp-look', JSON.stringify({ ...store.get('look', {}), img: url, imgTint })); }
      catch { toast('图片太大了，换一张小一点的'); return; }
      applyLook();
      toast('背景已换好');
    };
    img.onerror = () => { URL.revokeObjectURL(img.src); toast('这张图读不出来，换一张试试'); };
    img.src = URL.createObjectURL(f);
  };
  $('#lookImgClear').onclick = () => { saveLook({ img: '' }); toast('背景图已移除'); };
  $('#portraitPick').onclick = () => $('#portraitFile').click();
  $('#portraitFile').onchange = e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const img = new Image();
    img.onload = async () => {
      const s = Math.min(1, 900 / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(img.src);
      const item = { id: 'custom-' + Date.now().toString(36), name: '你送的立绘', src: cv.toDataURL('image/jpeg', .85) };
      try { await wardrobe.saveImg('look-' + item.id, item.src); item.srcKey = 'look-' + item.id; } catch {}
      registerCustom2D(item);
      persistPortraits2D();
      if (avatarMode === '2d') { store.set('outfit2d', item.id); pet2d?.setOutfit(item.id); }
      toast('立绘已放进她的衣柜');
    };
    img.onerror = () => { URL.revokeObjectURL(img.src); toast('这张图读不出来'); };
    img.src = URL.createObjectURL(f);
  };
  $('#portraitClear').onclick = () => {
    CUSTOM2D.filter(c => c.srcKey).forEach(c => wardrobe.delImg(c.srcKey).catch(() => {}));
    CUSTOM2D.length = 0;
    store.set('portraits2d', []);
    if (String(store.get('outfit2d', '')).startsWith('custom-')) {
      store.set('outfit2d', 'casual');
      pet2d?.setOutfit('casual');
    }
    toast('导入的立绘已移除');
  };
  $('#packUrl').oninput = e => store.set('packUrl', e.target.value.trim());
  const saveImgApi = () => store.set('imgApi', {
    base: $('#imgApiBase').value.trim(),
    key: $('#imgApiKey').value.trim(),
    model: $('#imgApiModel').value.trim(),
  });
  ['#imgApiBase', '#imgApiKey', '#imgApiModel'].forEach(sel => { $(sel).oninput = saveImgApi; });
  const fmtMB = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  const reloadSoon = () => setTimeout(() => location.reload(), 900);
  const renderModel3dList = async () => {
    const box = $('#model3dList');
    const scene3d = await loadScene3d();
    const cur = scene3d.getModelDefault();
    let models = [];
    try { models = await scene3d.listModels(); } catch { models = []; }
    box.innerHTML = models.map(m => `
      <div class="model3d-row${m.id === cur ? ' on' : ''}" data-id="${esc(m.id)}" role="button" tabindex="0">
        <div class="model3d-info">
          <b>${esc(m.name)}</b>
          <span>${m.builtin ? '内置模型' : '导入 · ' + fmtMB(m.size || 0)}</span>
        </div>
        ${m.id === cur ? '<span class="model3d-tag">当前</span>' : ''}
        ${m.builtin ? '' : `<button class="model3d-del" data-del="${esc(m.id)}">删除</button>`}
      </div>`).join('') || '<p class="sheet-sub">模型列表读取失败，请重试。</p>';
  };
  $('#model3dList').onclick = async e => {
    const scene3d = await loadScene3d();
    const del = e.target.closest('[data-del]');
    if (del) {
      const id = del.dataset.del;
      try {
        const wasDefault = await scene3d.deleteCustomModel(id);
        toast(wasDefault ? '已删除，恢复为内置模型，正在重启…' : '模型已删除');
        if (wasDefault) reloadSoon(); else renderModel3dList();
      } catch { toast('删除失败，重试一下'); }
      return;
    }
    const row = e.target.closest('[data-id]');
    if (!row || row.dataset.id === scene3d.getModelDefault()) return;
    scene3d.setModelDefault(row.dataset.id);
    toast('已设为默认模型，正在重启…');
    reloadSoon();
  };
  $('#model3dPick').onclick = () => $('#model3dFile').click();
  $('#model3dFile').onchange = async e => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    const scene3d = await loadScene3d();
    try {
      // 多选时全部存入，最后一个设为默认
      for (const f of files) await scene3d.saveCustomModel(await f.arrayBuffer(), f.name.replace(/\.(glb|vrm)$/i, ''));
      toast(files.length > 1 ? `已导入 ${files.length} 个模型，正在重启…` : '模型已导入并设为默认，正在重启…');
      reloadSoon();
    } catch { toast('这个文件读不了'); }
  };
  renderModel3dList();
  $('#lookReset').onclick = () => {
    store.set('look', {}); applyLook();
    lookOp.value = 100; $('#lookOpVal').textContent = '100%'; $('#lookBg').value = '#f1e3d3';
    $('#lookPetW').value = 100; $('#lookPetWVal').textContent = '100%';
    $('#lookPetH').value = 100; $('#lookPetHVal').textContent = '100%';
    toast('外观已恢复默认');
  };

  const ovA = store.get('ovAlpha', 100);
  $('#ovAlpha').value = ovA;
  $('#ovAlphaVal').textContent = ovA + '%';
  $('#ovLockSwitch').checked = dockLock;
  $('#ovAlpha').oninput = e => { $('#ovAlphaVal').textContent = e.target.value + '%'; store.set('ovAlpha', +e.target.value); applyOverlayPrefs(); };
  $('#ovLockSwitch').onchange = e => {
    dockLock = e.target.checked; store.set('dockLock', dockLock); applyOverlayPrefs();
    const lb = $('#petLockBtn'); if (lb) lb.querySelector('span').textContent = dockLock ? '解锁位置' : '锁定位置';
    toast(dockLock ? '锁定了：她不动、不缩放、拖不走' : '解锁啦，可以拖动和缩放');
  };

  $('#memExport').onclick = () => {
    const mem = brain.getMem();
    if (!mem.length) { toast('还没有记忆可以导出'); return; }
    const data = {
      app: '晚晚', exportedAt: new Date().toISOString(),
      memories: mem.map(m => ({ text: m.t, time: new Date(m.at).toLocaleString('zh-CN') })),
    };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = `晚晚记忆-${dateKey()}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`已导出 ${mem.length} 条记忆`);
  };
  $('#memClear').onclick = () => { brain.clearMem(); syncNativePersona(); $('#memWrap').innerHTML = memListHtml(); bindMem(); toast('她忘光了，重新认识你'); };
  bindMem();

  $('#sysOpsHint').textContent = isElectron
    ? '她可以查系统信息、看你当前活动窗口、执行命令（含管理员提权）、打开文件/应用/网页、读写剪贴板、调音量、截图、麦克风录音、订闹钟提醒、看文件夹、读文件、列出/卸载/安装软件、查看/结束进程、锁屏/关机/重启。卸载/安装/结束进程/执行命令/电源/录音会先弹窗征求你同意。'
    : (isCapApp
      ? '她可以查手机信息和电量、看你在用什么App、订系统闹钟/倒计时、列出/打开/卸载/安装应用、看应用详情、结束后台进程、打开网页和设置页、调音量亮度、开关手电筒、截图、麦克风录音、读写剪贴板、拨号、写短信、震动。安卓非 root：卸载/安装走系统确认框，不能直接开关 WiFi。截图和应用使用需系统授权，卸载/录音/拨号/短信会先征求你同意。'
      : '网页版没有底层权限。装桌面版或安卓 App 后，她才能帮你操作设备。');
  $('#sysOpsSwitch').onchange = e => {
    setSysOpsEnabled(e.target.checked);
    toast(e.target.checked ? '系统操作能力已开' : '系统操作能力已关');
  };

  const btn = $('#desktopBtn'), hint = $('#desktopHint');
  if (isElectron) {
    hint.textContent = '把她放到桌面上：只留下她一个人，置顶在所有窗口之上，提醒时她会开口说话。';
    const row = $('#desktopSwitchRow'), sw = $('#desktopSwitch');
    row.hidden = false;
    getDesktopMode().then(on => { sw.checked = on; });
    sw.onchange = () => {
      setDesktopMode(sw.checked);
      if (!sw.checked) { closeSheet(); toast('桌面模式已关，她回到这个窗口里了'); }
    };
  } else if (isCapApp) {
    hint.textContent = '开启悬浮桌宠：她在其它应用之上陪你，到点会弹通知并开口提醒。需要"显示在其它应用上层"权限。';
    btn.hidden = false;
    androidOverlayState().then(s => { btn.textContent = s.enabled ? '关闭悬浮桌宠' : '开启悬浮桌宠'; });
    btn.onclick = async () => {
      const s = await androidOverlayState();
      const next = !s.enabled;
      const r = await androidOverlay(next);
      if (!r.ok) toast(r.reason === 'denied' ? '没拿到悬浮窗权限' : '这个版本不带悬浮组件');
      else {
        toast(next ? '她到桌面上陪你了' : '悬浮桌宠已关');
        store.set('overlayOn', next);
      }
      const s2 = await androidOverlayState();
      store.set('overlayOn', !!s2.enabled);
      btn.textContent = s2.enabled ? '关闭悬浮桌宠' : '开启悬浮桌宠';
    };
    // 钉到主屏：快捷方式 + 只在桌面显示
    const pinBtn = $('#pinHomeBtn');
    pinBtn.hidden = false;
    pinBtn.onclick = () => {
      try {
        const j = JSON.parse((nativeBridge && nativeBridge.pinToHome()) || '{}');
        toast(j.ok ? '系统会问你要不要添加，点"添加"就好' : ('钉选没成功：' + (j.error || '未知')));
      } catch (e) { toast('钉选失败：' + e); }
    };
  } else {
    hint.textContent = '网页版没有悬浮能力。电脑装桌面版、安卓装 APK 后，这里会出现桌面模式开关。';
  }
}

function bindMem() {
  $$('#memWrap [data-mem]').forEach(b => {
    b.onclick = () => {
      brain.delMem(Number(b.dataset.mem));
      syncNativePersona();
      $('#memWrap').innerHTML = memListHtml();
      bindMem();
    };
  });
}

function paidUsageText() {
  const u = brain.getPaidUsage();
  const limit = brain.getPaidLimit();
  const month = u.month ? u.month.replace('-', ' 年 ') + ' 月' : '本月';
  return `${month}付费对话已记录 ${u.count} 次` + (limit ? ` / 上限 ${limit} 次` : '（未设次数上限）') + '。此计数用于控制调用频率，不等于实际扣费。';
}

function fallbackOptionsHtml() {
  const active = brain.getActiveId();
  const selected = brain.getFallbackId();
  const list = brain.getProfiles().filter(p => p.id !== active && brain.profileReady(p));
  return '<option value="">不启用备用模型</option>' + list.map(p =>
    `<option value="${esc(p.id)}"${p.id === selected ? ' selected' : ''}>${esc(p.name || p.model)}${p.local ? '（本地）' : ''}</option>`
  ).join('');
}

function refreshFallbackSelect() {
  const sel = $('#mFallback');
  if (!sel) return;
  const value = brain.getFallbackId();
  sel.innerHTML = fallbackOptionsHtml();
  sel.value = value;
}

function modelListHtml() {
  const list = brain.getProfiles();
  if (!list.length) return '<p class="sheet-foot">还没配模型，她现在用本地规则回复。</p>';
  const active = brain.getActiveId();
  const fallback = brain.getFallbackId();
  return '<ul class="model-list">' + list.map(p => `
    <li class="${p.id === active ? 'active' : ''}">
      <div class="m-info">
        <b>${esc(p.name || p.model)}</b>
        <span>${esc(p.model)}</span>
        <em class="m-badges">${p.local ? '<i>本地部署</i>' : ''}${p.id === fallback ? '<i>故障备用</i>' : ''}</em>
      </div>
      <div class="m-ops">
        ${p.id === active ? '<span class="m-using">使用中</span>' : `<button data-use="${p.id}">使用</button>`}
        <button data-edit="${p.id}">编辑</button>
        <button data-del="${p.id}">删除</button>
      </div>
    </li>`).join('') + '</ul>';
}

function syncMaxTokenQuick() {
  const v = String(Math.max(0, parseInt($('#mMaxTokens').value, 10) || 0));
  $$('#mMaxTokensQuick button').forEach(b => b.classList.toggle('on', b.dataset.tok === v));
}

function syncLocalTimeoutQuick() {
  const v = String(Math.max(0, parseInt($('#mLocalTimeout').value, 10) || 0));
  $$('#mLocalTimeoutQuick button').forEach(b => b.classList.toggle('on', b.dataset.sec === v));
}

let capsTouched = false;
function openModelForm(p) {
  capsTouched = !!p;
  $('#modelForm').hidden = false;
  $('#modelAdd').hidden = true;
  $('#modelForm').dataset.editing = p ? p.id : '';

  // 始终同步到隐藏字段(保存时统一读取)
  $('#mName').value = p ? (p.name || '') : '';
  $('#mBase').value = p ? (p.base || '') : '';
  $('#mKey').value = p ? (p.key || '') : '';
  $('#mModel').value = p ? (p.model || '') : '';
  $('#mLocal').checked = !!(p && p.local);

  const guessed = brain.guessCaps(p ? p.model : '');
  const caps = p ? (p.caps || {}) : guessed;
  $('#mCapTools').checked = caps.tools !== false;
  $('#mCapImage').checked = !!caps.image;
  $('#mCapVideo').checked = !!caps.video;
  $('#mCapFile').checked = caps.file !== false;
  $('#mCapMemory').checked = caps.memory !== false;
  $('#mEmbed').value = p ? (p.embedModel || '') : '';
  $('#mCompact').checked = p ? !!p.compact : false;
  $('#mNoThink').checked = p ? !!p.disableThinking : false;
  $('#mHistory').value = p ? (p.historyLimit || 0) : 0;
  $('#mMaxTokens').value = p ? (p.maxTokens || 0) : 0;
  $('#mLocalTimeout').value = p ? (p.localTimeout || 0) : 0;
  syncMaxTokenQuick();
  syncLocalTimeoutQuick();
  $('#mKey').placeholder = p && p.local ? '本地服务通常留空' : 'sk-…';

  // 决定落在哪个 tab：优先用来源标记 presetId 精确还原（新数据）；
  // 旧数据没有标记时才用 base URL 精确匹配回退。避免「自定义接入却被当成预设」（修 1/4）。
  const sourceId = p?.presetId || '';
  const bySource = sourceId && brain.PRESET_PROVIDERS.find(x => x.id === sourceId);
  const baseNorm = (p?.base || '').replace(/\/+$/, '');
  // 老数据回退：base 命中还不够，模型名也必须在该预设的推荐列表里。
  // 否则「手动接入但用了预设 base」的老模型仍会被误判成预设（修 1）。
  const byBase = !bySource && baseNorm
    && brain.PRESET_PROVIDERS.find(x =>
         x.base && x.base.replace(/\/+$/, '') === baseNorm
         && (x.models || []).includes(p?.model));
  const matchedPreset = bySource || byBase || null;

  // 每次打开都先复位接口地址输入框，清掉上一次编辑残留的 disabled 状态（修 2）
  $('#mBase').disabled = false;

  // 同步预设面板
  $('#mKeyPreset').value = $('#mKey').value;
  $('#mNamePreset').value = $('#mName').value;

  // 初始化 provider 下拉(可能还没 onchange)
  initProviderSelect();

  if (matchedPreset) {
    // 来源就是预设 → 显示预设 Tab
    $('#mProvider').value = matchedPreset.id;
    // 只有档案地址与预设默认完全一致时才锁定；用户改过地址则保持可编辑，避免地址被改写（修 4）
    const presetBaseNorm = (matchedPreset.base || '').replace(/\/+$/, '');
    $('#mBase').disabled = !!presetBaseNorm && baseNorm === presetBaseNorm;
    $('#mModelPreset').innerHTML = (matchedPreset.models || []).map(m => `<option value="${m}">${m}</option>`).join('');
    const modelMatch = (matchedPreset.models || []).find(m => m === p?.model);
    if (modelMatch) {
      $('#mModelPreset').value = modelMatch;
      $('#mModelPreset').hidden = false;
      $('#mModelPresetCustom').hidden = true;
    } else {
      $('#mModelPreset').hidden = true;
      $('#mModelPresetCustom').hidden = false;
      $('#mModelPresetCustom').value = p?.model || '';
    }
    $('#mProviderHint').textContent = matchedPreset.hint || '';
    switchModelTab('preset');
  } else if (p) {
    // 编辑一个不属于预设的模型 → 显示手动填写 Tab
    $('#mBase').disabled = false;
    switchModelTab('custom');
  } else {
    // 新建 → 默认选第一个预设(或 ollama 如果用户本地跑),显示预设 Tab
    const defaultProvider = brain.PRESET_PROVIDERS.find(x => x.id === 'ollama') || brain.PRESET_PROVIDERS[0];
    $('#mProvider').value = defaultProvider.id;
    onProviderChange();
    switchModelTab('preset');
  }

  $('#modelForm').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function switchModelTab(name) {
  $$('#modelForm .model-tabs button').forEach(x => x.classList.toggle('on', x.dataset.tab === name));
  $$('#modelForm .model-tab-panel').forEach(x => x.classList.toggle('active', x.dataset.panel === name));
}

function bindModelList() {
  const refresh = () => { $('#modelList').innerHTML = modelListHtml(); bindModelList(); };
  $$('#modelList [data-use]').forEach(b => {
    b.onclick = () => {
      brain.setActiveId(b.dataset.use);
      syncNativePersona();
      refreshFallbackSelect();
      refresh();
      toast('换成 ' + activeModelName() + ' 了');
    };
  });
  $$('#modelList [data-edit]').forEach(b => {
    b.onclick = () => {
      const p = brain.getProfiles().find(x => x.id === b.dataset.edit);
      if (p) openModelForm(p);
    };
  });
  $$('#modelList [data-del]').forEach(b => {
    b.onclick = () => {
      const p = brain.getProfiles().find(x => x.id === b.dataset.del);
      if (!p) return;
      if (!confirm(`删除模型配置「${p.name || p.model}」？`)) return;
      brain.delProfile(p.id);
      syncNativePersona();
      refreshFallbackSelect();
      refresh();
      toast('已删除');
    };
  });
}

async function refreshKbSettingsCount() {
  const el = $('#kbSettingsCount');
  if (!el) return;
  try {
    const docs = await kb.listDocs();
    el.textContent = `共 ${docs.length} 条资料 · ${kb.listCategories().length} 个分类`;
  } catch {
    el.textContent = '暂时无法读取知识库';
  }
}

// ---------- 知识库独立管理页 ----------
const KB_ALL = 'all';
const KB_NONE = 'uncategorized';

function kbCfg() {
  return brain.getEmbeddingApi();
}

function kbDate(ts) {
  if (!ts) return '';
  const d = new Date(ts), now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  return sameDay
    ? `今天 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function kbCategoryOptions(cats, selected) {
  return `<option value=""${!selected ? ' selected' : ''}>未分类</option>` + cats.map(c =>
    `<option value="${esc(c.id)}"${selected === c.id ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
}

function kbCategoryMatches(categoryId, filter) {
  if (!filter || filter === KB_ALL) return true;
  if (filter === KB_NONE) return !categoryId;
  return categoryId === filter;
}

async function openKbManager(settingsScroll = 0) {
  openSheet('知识库', '<div class="kbm-root" id="kbmRoot"><p class="sheet-sub">正在读取资料…</p></div>', 'kb-manager-sheet full-sheet');
  kbSession = {
    view: 'list', filter: KB_ALL, query: '', cats: kb.listCategories(),
    docs: [], matched: [], detail: null, busy: false, searchTimer: 0, detailRequest: 0, searchComposing: false, renamingCat: '',
    request: 0, settingsScroll: settingsScroll || 0,
  };
  const head = $('#sheet .sheet-head');
  head.classList.add('kbm-head');
  const back = document.createElement('button');
  back.id = 'kbBackSettings';
  back.className = 'kbm-back';
  back.type = 'button';
  back.setAttribute('aria-label', '返回设置');
  back.textContent = '‹';
  back.onclick = () => {
    const s = kbSession;
    if (!s || s.busy) return;
    if (s.view === 'detail' || s.view === 'edit') { if (kbLeaveDetail()) showKbList(); }
    else if (s.view === 'cats') { s.view = 'list'; s.renamingCat = ''; renderKbManager(); }
    else closeKbManagerToSettings();
  };
  head.insertBefore(back, head.firstChild);
  _sheetBackHandler = () => {
    const s = kbSession;
    if (!s) return false;
    if (s.busy) return true;
    if (s.view === 'edit' || s.view === 'detail') {
      if (!kbLeaveDetail()) return true;
      showKbList();
      return true;
    }
    if (s.view === 'cats') {
      s.view = 'list';
      renderKbManager();
      return true;
    }
    if (document.activeElement?.id === 'kbSearch') document.activeElement.blur();
    closeKbManagerToSettings();
    return true;
  };
  await refreshKbDocs();
}

async function closeKbManagerToSettings() {
  const scroll = kbSession?.settingsScroll || 0;
  kbSession = null;
  _sheetBackHandler = null;
  openSettings();
  requestAnimationFrame(() => { const body = $('#sheetBody'); if (body) body.scrollTop = scroll; });
}

async function refreshKbDocs() {
  const s = kbSession;
  if (!s) return;
  const request = ++s.request;
  let matched;
  try {
    matched = await kb.listDocs({ query: s.query });
  } catch (e) {
    matched = [];
    toast('读取知识库失败：' + String((e && e.message) || e));
  }
  // 快速切换分类/搜索时，只允许最后一次请求写回界面状态。
  if (request !== s.request || kbSession !== s) return;
  s.matched = matched;
  s.docs = matched.filter(d => kbCategoryMatches(d.categoryId, s.filter));
  renderKbManager();
}

function renderKbManager() {
  const s = kbSession;
  const root = $('#kbmRoot');
  if (!s || !root) return;
  $('#sheetTitle').textContent = s.view === 'detail' ? '资料详情' : s.view === 'edit' ? '编辑资料' : s.view === 'cats' ? '分类管理' : '知识库';
  if (s.view === 'detail' || s.view === 'edit') renderKbDetail();
  else if (s.view === 'cats') renderKbCategories();
  else renderKbListManager();
}

async function showKbDetail(id, edit = false) {
  const s = kbSession;
  if (!s || s.busy) return;
  clearTimeout(s.searchTimer);
  const request = ++s.detailRequest;
  try {
    const detail = await kb.getDoc(id);
    if (!detail) return toast('这条资料已经不存在了');
    if (kbSession !== s || request !== s.detailRequest || s.view !== 'list') return;
    s.detail = detail;
    s.view = edit ? 'edit' : 'detail';
    renderKbManager();
  } catch (e) { toast(String((e && e.message) || e)); }
}

function kbLeaveDetail() {
  const s = kbSession;
  if (!s) return true;
  if (s.view !== 'edit') return true;
  const title = $('#kbEditTitle')?.value.trim() || '';
  const content = $('#kbEditContent')?.value || '';
  const categoryId = $('#kbEditCategory')?.value || '';
  const original = s.detail;
  const changed = title !== original.name || content !== original.content || categoryId !== original.categoryId;
  return !changed || confirm('放弃这次未保存的修改？');
}

function showKbList() {
  const s = kbSession;
  if (!s) return;
  clearTimeout(s.searchTimer);
  s.detailRequest++;
  s.view = 'list';
  s.detail = null;
  renderKbManager();
}

function renderKbListManager() {
  const s = kbSession;
  const root = $('#kbmRoot');
  const counts = new Map();
  let uncategorized = 0;
  for (const d of s.matched) {
    counts.set(d.categoryId, (counts.get(d.categoryId) || 0) + 1);
    if (!d.categoryId) uncategorized++;
  }
  const total = s.docs.length;
  const matchedTotal = s.matched.length;
  const active = document.activeElement;
  const searchWasFocused = active?.id === 'kbSearch';
  const searchSelection = searchWasFocused ? [active.selectionStart, active.selectionEnd] : null;
  const chip = (id, label, count) => `<button type="button" class="kbm-chip${s.filter === id ? ' on' : ''}" data-kbfilter="${esc(id)}">${esc(label)}<span>${count}</span></button>`;
  root.innerHTML = `
    <div class="kbm-search-wrap">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg>
      <input id="kbSearch" type="search" value="${esc(s.query)}" placeholder="搜索标题或正文" autocomplete="off" autocapitalize="off">
      ${s.query ? '<button type="button" id="kbSearchClear" aria-label="清空搜索">×</button>' : ''}
    </div>
    <div class="kbm-cats">
      ${chip(KB_ALL, '全部', matchedTotal)}
      ${chip(KB_NONE, '未分类', uncategorized)}
      ${s.cats.map(c => chip(c.id, c.name, counts.get(c.id) || 0)).join('')}
      <button type="button" class="kbm-chip kbm-cat-manage" id="kbManageCats">管理分类</button>
    </div>
    <div class="kbm-toolbar">
      <span>${s.query || s.filter !== KB_ALL ? `当前 ${total} 条` : `共 ${total} 条资料`}</span>
      <div><button type="button" class="kbm-text-btn" id="kbAddText">＋ 文本</button><button type="button" class="kbm-text-btn" id="kbAddFile">＋ 文件</button></div>
    </div>
    <div class="kbm-file-cat"><span>文件导入到</span><select id="kbFileCategory" aria-label="导入文件的分类">${kbCategoryOptions(s.cats, s.filter !== KB_ALL && s.filter !== KB_NONE ? s.filter : '')}</select></div>
    <div id="kbTextForm" class="kbm-editor kbm-add-form" hidden>
      <label class="field"><span>标题</span><input id="kbTitle" maxlength="60" placeholder="如：我的作息表"></label>
      <label class="field"><span>分类</span><select id="kbNewCategory">${kbCategoryOptions(s.cats, s.filter !== KB_ALL && s.filter !== KB_NONE ? s.filter : '')}</select></label>
      <textarea id="kbText" rows="7" maxlength="200000" placeholder="把文字粘贴到这里…"></textarea>
      <div class="sheet-actions">
        <button class="solid" id="kbTextSave">存入知识库</button>
        <button class="ghost" id="kbTextCancel">取消</button>
      </div>
    </div>
    <div class="kbm-list" id="kbList">
      ${s.docs.length ? s.docs.map(d => `
        <article class="kbm-card" data-kbopen="${esc(d.id)}" role="button" tabindex="0">
          <div class="kbm-card-top"><b>${esc(d.name)}</b><span class="kbm-chevron">›</span></div>
          <p>${esc(d.preview || '（没有可显示的正文）')}</p>
          <div class="kbm-meta">
            <span>${esc(kb.categoryName(d.categoryId, s.cats))}</span>
            <span>${d.chars || 0} 字 · ${d.chunks} 段</span>
            <span>${d.vectorized ? '语义检索' : '关键词检索'}</span>
            <span>${esc(kbDate(d.updatedAt))}</span>
          </div>
        </article>`).join('') : `
        <div class="kbm-empty">
          <b>${s.query ? '没有找到匹配资料' : s.filter === KB_ALL ? '知识库还是空的' : '这个分类还没有资料'}</b>
          <p>${s.query ? '换个关键词，或清空搜索后再试。' : '添加文件或粘贴文本，她回答问题时会先查这里。'}</p>
        </div>`}
    </div>`;

  const search = $('#kbSearch');
  if (searchWasFocused) {
    search.focus({ preventScroll: true });
    try { search.setSelectionRange(searchSelection[0], searchSelection[1]); } catch {}
  }
  search.addEventListener('compositionstart', () => {
    s.searchComposing = true;
    clearTimeout(s.searchTimer);
  });
  search.addEventListener('compositionend', () => {
    s.searchComposing = false;
    clearTimeout(s.searchTimer);
    s.query = search.value.trim();
    refreshKbDocs();
  });
  search.oninput = () => {
    clearTimeout(s.searchTimer);
    if (s.searchComposing || search.isComposing) return;
    s.searchTimer = setTimeout(() => {
      if (kbSession !== s || s.searchComposing) return;
      s.query = search.value.trim();
      refreshKbDocs();
    }, 180);
  };
  $('#kbSearchClear')?.addEventListener('click', () => {
    s.query = '';
    renderKbManager();
    refreshKbDocs();
    $('#kbSearch')?.focus();
  });
  $$('#kbmRoot [data-kbfilter]').forEach(b => {
    b.onclick = () => { s.filter = b.dataset.kbfilter; refreshKbDocs(); };
  });
  $('#kbManageCats').onclick = () => { s.view = 'cats'; renderKbManager(); };
  $('#kbAddText').onclick = () => {
    const form = $('#kbTextForm');
    form.hidden = !form.hidden;
    if (!form.hidden) setTimeout(() => $('#kbTitle')?.focus(), 50);
  };
  $('#kbTextCancel').onclick = () => { $('#kbTextForm').hidden = true; };
  $('#kbTextSave').onclick = () => saveKbNewText();
  $('#kbAddFile').onclick = () => importKbFiles();
  $$('#kbList [data-kbopen]').forEach(card => {
    const open = () => showKbDetail(card.dataset.kbopen);
    card.onclick = open;
    card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } };
  });
}

async function saveKbNewText() {
  const s = kbSession;
  if (!s || s.busy) return;
  const titleEl = $('#kbTitle'), textEl = $('#kbText'), catEl = $('#kbNewCategory');
  const title = titleEl.value.trim() || '未命名资料';
  const text = textEl.value.trim();
  if (!text) return toast('先粘贴点内容');
  s.busy = true;
  const btn = $('#kbTextSave');
  if (btn) { btn.disabled = true; btn.textContent = '正在保存…'; }
  try {
    const r = await kb.addDoc(title, text, kbCfg(), { categoryId: catEl.value, source: 'manual' });
    if (!r.ok) return toast(r.msg || '保存失败');
    s.filter = r.categoryId || KB_NONE;
    s.query = '';
    toast(r.vectorized ? '已入库，语义检索就绪' : '已保存，使用关键词检索');
    await refreshKbDocs();
    if (kbSession === s) { const form = $('#kbTextForm'); if (form) form.hidden = true; }
    refreshKbSettingsCount();
  } catch (e) {
    toast(String((e && e.message) || e));
  } finally {
    s.busy = false;
    if (btn?.isConnected) { btn.disabled = false; btn.textContent = '存入知识库'; }
  }
}

async function importKbFiles() {
  const s = kbSession;
  if (!s || s.busy) return;
  const files = await pickFiles(FILE_ACCEPT, true);
  if (!files?.length || kbSession !== s) return;
  const select = $('#kbFileCategory');
  const categoryId = select?.value || '';
  s.busy = true;
  try {
    for (const f of files) {
      if (f.size > 20 * 1024 * 1024) { toast(f.name + ' 超过 20MB，太大了'); continue; }
      toast('正在读 ' + f.name + '…');
      try {
        const { text } = await readFileText(f, 200000);
        const cfg = kbCfg();
        if (cfg?.embedModel) toast('正在向量化 ' + f.name + '…');
        const r = await kb.addDoc(f.name, text, cfg, { categoryId, source: 'file' });
        if (!r.ok) { toast(r.msg); continue; }
        toast(`《${f.name}》已入库：${r.chunks} 段 · ${r.vectorized ? '向量检索' : '关键词检索'}`);
      } catch (e) { toast(String((e && e.message) || e)); }
    }
    s.filter = categoryId || KB_ALL;
    await refreshKbDocs();
    refreshKbSettingsCount();
  } finally {
    s.busy = false;
  }
}

function renderKbDetail() {
  const s = kbSession;
  const d = s.detail;
  const root = $('#kbmRoot');
  if (!d || !root) return;
  const editing = s.view === 'edit';
  if (editing) {
    root.innerHTML = `
      <div class="kbm-editor">
        <label class="field"><span>标题</span><input id="kbEditTitle" maxlength="60" value="${esc(d.name)}"></label>
        <label class="field"><span>分类</span><select id="kbEditCategory">${kbCategoryOptions(s.cats, d.categoryId)}</select></label>
        <label class="field"><span>正文 <em>修改正文后会重新分块和检索</em></span><textarea id="kbEditContent" rows="16" maxlength="200000">${esc(d.content)}</textarea></label>
        <div class="sheet-actions">
          <button class="solid" id="kbEditSave">保存</button>
          <button class="ghost" id="kbEditCancel">取消</button>
        </div>
        <div class="sheet-actions"><button class="kbm-danger" id="kbDetailDelete">删除这条资料</button></div>
      </div>`;
    $('#kbEditCancel').onclick = () => { if (kbLeaveDetail()) { s.view = 'detail'; renderKbManager(); } };
    $('#kbEditSave').onclick = () => saveKbDetail();
  } else {
    root.innerHTML = `
      <div class="kbm-detail">
        <div class="kbm-detail-title"><h2>${esc(d.name)}</h2><span>${esc(kb.categoryName(d.categoryId, s.cats))}</span></div>
        <div class="kbm-meta">
          <span>${d.chars || 0} 字 · ${d.chunks} 段</span>
          <span>${d.vectorized ? '语义检索' : '关键词检索'}</span>
          <span>更新于 ${esc(kbDate(d.updatedAt))}</span>
        </div>
        ${d.legacyContent ? '<p class="kbm-legacy-tip">旧版资料只保存了分块，以下为按顺序合并的正文，可能存在少量重复；编辑保存后会保留完整原文。</p>' : ''}
        ${d.embedError ? `<p class="kbm-legacy-tip">向量模型本次不可用（${esc(d.embedError)}），资料已保存，可使用关键词检索。</p>` : ''}
        <pre class="kbm-content">${esc(d.content || '（没有可显示的正文）')}</pre>
        <div class="sheet-actions">
          <button class="solid" id="kbDetailEdit">编辑</button>
          <button class="ghost" id="kbDetailMove">调整分类</button>
        </div>
        <label class="field kbm-move-field" id="kbMoveField" hidden><span>移动到分类</span><select id="kbMoveCategory">${kbCategoryOptions(s.cats, d.categoryId)}</select></label>
        <div class="sheet-actions" id="kbMoveActions" hidden><button class="solid" id="kbMoveSave">确认移动</button><button class="ghost" id="kbMoveCancel">取消</button></div>
        <div class="sheet-actions"><button class="kbm-danger" id="kbDetailDelete">删除这条资料</button></div>
      </div>`;
    $('#kbDetailEdit').onclick = () => { s.view = 'edit'; renderKbManager(); };
    $('#kbDetailMove').onclick = () => {
      $('#kbMoveField').hidden = false;
      $('#kbMoveActions').hidden = false;
    };
    $('#kbMoveCancel').onclick = () => {
      $('#kbMoveField').hidden = true;
      $('#kbMoveActions').hidden = true;
    };
    $('#kbMoveSave').onclick = () => moveKbDetail();
  }
  $('#kbDetailDelete').onclick = () => deleteKbDoc(d.id, d.name);
}

async function saveKbDetail() {
  const s = kbSession;
  if (!s || s.busy || !s.detail) return;
  const name = $('#kbEditTitle')?.value.trim();
  const content = $('#kbEditContent')?.value;
  const categoryId = $('#kbEditCategory')?.value || '';
  if (!name) return toast('标题不能为空');
  if (!content?.trim()) return toast('正文不能为空');
  s.busy = true;
  const btn = $('#kbEditSave');
  if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
  try {
    const r = await kb.updateDoc(s.detail.id, { name, content, categoryId }, kbCfg());
    s.detail = r;
    s.view = 'detail';
    toast(r.vectorized ? '已保存并完成语义索引' : '已保存，使用关键词检索');
    await refreshKbDocs();
    if (kbSession === s && s.view === 'detail') renderKbManager();
    refreshKbSettingsCount();
  } catch (e) {
    toast(String((e && e.message) || e));
  } finally {
    s.busy = false;
    if (btn?.isConnected) { btn.disabled = false; btn.textContent = '保存'; }
  }
}

async function moveKbDetail() {
  const s = kbSession;
  if (!s || s.busy || !s.detail) return;
  const categoryId = $('#kbMoveCategory')?.value || '';
  s.busy = true;
  try {
    const r = await kb.updateDoc(s.detail.id, { categoryId });
    s.detail = r;
    toast('分类已调整');
    await refreshKbDocs();
    if (kbSession === s) renderKbManager();
  } catch (e) { toast(String((e && e.message) || e)); }
  finally { s.busy = false; }
}

async function deleteKbDoc(id, name) {
  const s = kbSession;
  if (!s || s.busy) return;
  if (!confirm(`确定删除《${name}》？删除后不会再被检索到，且不能恢复。`)) return;
  s.busy = true;
  try {
    await kb.delDoc(id);
    toast('已从知识库移除');
    s.detail = null;
    s.view = 'list';
    await refreshKbDocs();
    refreshKbSettingsCount();
  } catch (e) { toast(String((e && e.message) || e)); }
  finally { s.busy = false; }
}

function renderKbCategories() {
  const s = kbSession;
  const root = $('#kbmRoot');
  if (!s || !root) return;
  root.innerHTML = `
    <p class="sheet-sub">分类只用于整理和筛选。删除分类时，其中的资料会移到「未分类」，不会删除正文。</p>
    <div class="kbm-cat-list">
      ${s.cats.map(c => s.renamingCat === c.id ? `
        <div class="kbm-cat-row editing" data-kbcat="${esc(c.id)}">
          <input id="kbRenameCatInput" maxlength="16" value="${esc(c.name)}" aria-label="分类名称">
          <div><button type="button" data-kbcat-rename-save="${esc(c.id)}">保存</button><button type="button" data-kbcat-rename-cancel="${esc(c.id)}">取消</button></div>
        </div>` : `
        <div class="kbm-cat-row" data-kbcat="${esc(c.id)}">
          <b>${esc(c.name)}</b>
          <div><button type="button" data-kbcat-rename="${esc(c.id)}">重命名</button><button type="button" class="danger" data-kbcat-delete="${esc(c.id)}">删除</button></div>
        </div>`).join('')}
    </div>
    <div class="kbm-cat-add">
      <input id="kbNewCatName" maxlength="16" placeholder="新分类名称，如：健康记录">
      <button class="solid" id="kbAddCategory">新增分类</button>
    </div>
    <div class="sheet-actions"><button class="ghost" id="kbCatsDone">完成</button></div>`;
  $('#kbCatsDone').onclick = () => { s.view = 'list'; renderKbManager(); };
  $('#kbAddCategory').onclick = () => {
    const input = $('#kbNewCatName');
    try {
      kb.createCategory(input.value);
      s.cats = kb.listCategories();
      renderKbCategories();
      refreshKbSettingsCount();
    } catch (e) { toast(String((e && e.message) || e)); }
  };
  $$('#kbmRoot [data-kbcat-rename]').forEach(btn => {
    btn.onclick = () => {
      s.renamingCat = btn.dataset.kbcatRename;
      renderKbCategories();
      setTimeout(() => {
        const input = $('#kbRenameCatInput');
        input?.focus();
        input?.select();
      }, 30);
    };
  });
  $$('#kbmRoot [data-kbcat-rename-cancel]').forEach(btn => {
    btn.onclick = () => { s.renamingCat = ''; renderKbCategories(); };
  });
  const saveRename = id => {
    const input = $('#kbRenameCatInput');
    if (!input) return;
    try {
      kb.renameCategory(id, input.value);
      s.cats = kb.listCategories();
      s.renamingCat = '';
      renderKbCategories();
      refreshKbSettingsCount();
    } catch (e) { toast(String((e && e.message) || e)); }
  };
  $$('#kbmRoot [data-kbcat-rename-save]').forEach(btn => {
    btn.onclick = () => saveRename(btn.dataset.kbcatRenameSave);
  });
  $('#kbRenameCatInput')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); saveRename(s.renamingCat); }
  });
  $$('#kbmRoot [data-kbcat-delete]').forEach(btn => {
    btn.onclick = async () => {
      const cat = s.cats.find(c => c.id === btn.dataset.kbcatDelete);
      if (!cat || s.busy) return;
      if (!confirm(`删除分类「${cat.name}」？该分类下的资料会移到「未分类」，不会被删除。`)) return;
      s.busy = true;
      try {
        const moved = await kb.deleteCategory(cat.id);
        s.cats = kb.listCategories();
        if (s.filter === cat.id) s.filter = KB_NONE;
        toast(moved ? `分类已删除，${moved} 条资料已移到未分类` : '分类已删除');
        await refreshKbDocs();
        if (kbSession === s) { s.view = 'cats'; renderKbCategories(); }
        refreshKbSettingsCount();
      } catch (e) { toast(String((e && e.message) || e)); }
      finally { s.busy = false; }
    };
  });
}

// ---------- 设备互联（配对 + 任务 + 文件/媒体 + 投屏 + 远程触控） ----------
let linkSnapshot = null;
let linkPanelOpen = false;
let linkBusy = false;
// 局域网发现到的电脑列表（手机端用），元素含 host / port / desktopName / matched。
let linkDiscovered = [];
let linkUnsubDesktop = null;
let linkUnsubMirror = null;
let linkUnsubPcScreen = null;
let linkUnsubPhone = null;
let linkPendingPromptBusy = false;
let linkMediaState = null;
let linkIncomingOffers = [];
let linkOutgoingOffers = new Set();
let linkOfferFiles = new Map();
let linkTransfers = [];
let linkReceived = store.get('linkReceived', []);
let linkRelayUnsub = null;
let linkPresentation = null;
let linkContinuity = null;
let linkLocalMediaState = null;
let linkPresentationSession = { active: false, file: null, page: 1, pages: 0, leader: false, deviceId: '' };
let linkMirrorViewer = null;
let linkMirrorDevice = '';
let linkMirrorStarting = false;
let linkMirrorGeneration = 0;
let linkPcViewer = null;
let linkPcDevice = '';
let linkPcStarting = false;
let linkPcGeneration = 0;
let linkPcScreen = null;

function linkFmtTime(ms) {
  const n = Math.max(0, Math.round(Number(ms) / 1000) || 0);
  return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`;
}

function linkMediaCardHtml() {
  const m = linkMediaState;
  if (!m) return '<p class="sheet-sub">读取当前媒体会话…需要通知使用权；没有播放时只显示“无活动会话”。</p>';
  return `<div class="link-now">
    <div class="link-now-info"><b>${esc(m.title || '未知内容')}</b><span>${esc(m.appName || m.appPkg || '未知 App')}${m.artist ? ' · ' + esc(m.artist) : ''}</span>
    <small>${m.state === 'playing' ? '播放中' : m.state === 'paused' ? '已暂停' : '状态未知'} · ${linkFmtTime(m.position)} / ${linkFmtTime(m.duration)}</small></div>
    <div class="link-media-controls"><button data-media="previous" aria-label="上一首">⏮</button><button data-media="play-pause" class="main" aria-label="播放或暂停">${m.state === 'playing' ? '⏸' : '▶'}</button><button data-media="next" aria-label="下一首">⏭</button></div>
  </div>
  <p class="sheet-sub">这里只能同步系统公开的标题、进度和播放控制，不能直接搬运任意 App 的画面、声音或 DRM 内容。要实际接续播放，请选择本地视频、音乐或图片。</p>`;
}

function linkMirrorSession(deviceId = '') {
  const list = linkSnapshot?.mirrors || [];
  if (deviceId) return list.find(m => m.deviceId === deviceId) || null;
  return list.find(m => m.deviceId === linkMirrorDevice) || null;
}

function linkMirrorStateText(m) {
  if (!m) return '未开始';
  if (m.state === 'waiting') return '等待手机屏幕录制授权';
  if (m.state === 'streaming') return `正在传输 · ${m.width || '?'}×${m.height || '?'}`;
  if (m.state === 'error') return m.error || '投屏失败';
  if (m.state === 'stopped') return '已停止';
  return '准备中';
}

function linkMirrorCardHtml() {
  if (!isElectron) {
    const active = !!(linkSnapshot?.mirrorActive ?? link.phoneMirrorActive());
    const c = linkSnapshot
      ? { enabled: !!linkSnapshot.controlEnabled, connected: !!linkSnapshot.controlConnected }
      : link.phoneControlStatus();
    return `<div class="link-mirror-row">
      <div class="link-mirror-info"><b>${active ? '正在向电脑投屏' : '未在投屏'}</b><span>${active ? '屏幕画面正在经设备连接上传，可随时停止。' : '也可以在电脑的“设备互联”页发起投屏，手机会弹出系统授权。'}</span></div>
      ${active ? '<button class="ghost mini" id="linkMirrorStopPhone">停止投屏</button>' : ''}
    </div>
    <div class="link-control-row">
      <span>${c.connected ? '电脑远程触控已连接' : c.enabled ? '无障碍已授权，等待系统连接' : '远程触控未开启'}</span>
      <button class="ghost mini" id="linkPhoneControlSettings">${c.connected ? '查看无障碍设置' : '开启远程触控'}</button>
    </div>`;
  }
  const devices = (linkSnapshot?.devices || []).filter(d => d.online);
  const target = targetDeviceId() || linkMirrorDevice;
  const m = linkMirrorSession(target);
  const c = linkDeviceControl(target);
  const running = m && (m.state === 'waiting' || m.state === 'streaming');
  return `<div class="link-mirror-row">
    <div class="link-mirror-info"><b>${esc(linkMirrorStateText(m))}</b><span>${m?.frames ? `${m.frames} 帧已接收 · ${linkMedia.formatBytes(m.bytes || 0)}` : '需要手机在线，并在手机上确认屏幕录制授权。'}</span></div>
    <div class="link-mirror-actions">
      ${running
        ? '<button class="ghost mini" id="linkMirrorStop">停止</button><button class="solid mini" id="linkMirrorWatch">打开画面</button>'
        : `<button class="solid mini" id="linkMirrorStart" ${devices.length ? '' : 'disabled'}>${linkMirrorStarting ? '正在请求…' : '开始投屏'}</button>`}
    </div>
  </div>
  <div class="link-control-row">
    <span>${c.connected ? '远程触控已就绪，可在画面中点击、滑动和输入' : c.enabled ? '手机无障碍已授权，等待服务连接' : '远程触控需在手机无障碍设置中单独开启'}</span>
    <button class="ghost mini" id="linkControlSettings" ${target ? '' : 'disabled'}>${c.connected ? '重新打开设置' : '在手机上开启'}</button>
  </div>`;
}

function linkPcScreens() {
  return Array.isArray(linkSnapshot?.pcScreens) ? linkSnapshot.pcScreens : [];
}

function currentPcScreen(deviceId = '') {
  const list = linkPcScreens();
  if (deviceId) return list.find(s => s.deviceId === deviceId) || (linkPcScreen?.deviceId === deviceId ? linkPcScreen : null);
  return list[0] || linkPcScreen;
}

function linkPcStateText(s) {
  if (!s) return '未开启';
  if (s.removed) return '已结束';
  if (s.state === 'starting') return '正在采集电脑画面';
  if (s.state === 'streaming') return `手机正在操控电脑 · ${s.width || '?'}×${s.height || '?'}`;
  if (s.state === 'error') return s.error || '电脑画面采集异常';
  return '准备中';
}

function linkPcControlCardHtml() {
  if (isElectron) {
    const s = currentPcScreen(targetDeviceId());
    const active = s && !s.removed && ['starting', 'streaming'].includes(s.state);
    return `<div class="link-mirror-row link-pc-host-row">
      <div class="link-mirror-info"><b>${esc(linkPcStateText(s))}</b><span>${active ? '手机可以查看并控制这台电脑；断开连接或点击右侧按钮会立即结束。' : '手机端可发起“远程操控电脑”，无需在电脑上开启无障碍或安装额外驱动。'}</span></div>
      ${s && !s.removed ? '<div class="link-mirror-actions"><button class="ghost mini" id="linkPcHostStop">立即停止</button></div>' : ''}
    </div>`;
  }
  const active = !!(linkPcScreen && !linkPcScreen.removed && ['starting', 'streaming'].includes(linkPcScreen.state));
  return `<div class="link-mirror-row">
    <div class="link-mirror-info"><b>${active ? '电脑远程控制已开启' : '远程操控电脑'}</b><span>${active ? `${esc(linkPcStateText(linkPcScreen))}，可随时断开。` : '查看电脑屏幕，用手机点按、拖拽、输入文字和发送快捷键。电脑端会显示会话并可强制停止。'}</span></div>
    <div class="link-mirror-actions">
      ${active
        ? '<button class="ghost mini" id="linkPcStopPhone">断开</button><button class="solid mini" id="linkPcWatchPhone">打开画面</button>'
        : `<button class="solid mini" id="linkPcStartPhone" ${linkPcStarting ? 'disabled' : ''}>${linkPcStarting ? '正在连接…' : '开始操控电脑'}</button>`}
    </div>
  </div>`;
}

function renderLinkPcCard() {
  const card = $('#linkPcControlCard');
  if (!card) return;
  card.innerHTML = linkPcControlCardHtml();
  const start = $('#linkPcStartPhone');
  if (start) start.onclick = startPhonePcControl;
  const stop = $('#linkPcStopPhone');
  if (stop) stop.onclick = () => stopPhonePcControl();
  const watch = $('#linkPcWatchPhone');
  if (watch) watch.onclick = () => {
    if (linkPcScreen?.streamUrl) openPhonePcViewer(linkPcScreen);
    else toast('电脑画面还在准备中');
  };
  const hostStop = $('#linkPcHostStop');
  if (hostStop) hostStop.onclick = async () => {
    const deviceId = currentPcScreen(targetDeviceId())?.deviceId || targetDeviceId();
    if (!deviceId) return;
    await link.desktopLink('pc-stop', { deviceId });
    linkSnapshot = await link.desktopLink('status');
    renderLinkPanel();
  };
}

function renderLinkMirrorCard() {
  const card = $('#linkMirrorCard');
  if (!card) return;
  card.innerHTML = linkMirrorCardHtml();
  const start = $('#linkMirrorStart');
  if (start) start.onclick = startLinkMirror;
  const stop = $('#linkMirrorStop');
  if (stop) stop.onclick = stopLinkMirror;
  const watch = $('#linkMirrorWatch');
  if (watch) watch.onclick = () => {
    const m = linkMirrorSession(targetDeviceId()) || linkMirrorSession();
    openLinkMirrorViewer(m);
  };
  const stopPhone = $('#linkMirrorStopPhone');
  if (stopPhone) stopPhone.onclick = () => {
    link.phoneMirrorStop();
    toast('已停止手机投屏');
    setTimeout(renderLinkMirrorCard, 400);
  };
  const controlSettings = $('#linkControlSettings');
  if (controlSettings) controlSettings.onclick = () => openPhoneControlSettings(targetDeviceId() || linkMirrorDevice);
  const phoneControlSettings = $('#linkPhoneControlSettings');
  if (phoneControlSettings) phoneControlSettings.onclick = () => {
    if (!link.phoneOpenAccessibilitySettings()) toast('无法打开系统设置，请手动进入：设置 → 无障碍 → 已下载的应用 → 晚晚 → 远程触控');
    else toast('在列表中找到“晚晚”，开启“远程触控”后返回');
    setTimeout(renderLinkMirrorCard, 1500);
  };
}

async function startLinkMirror() {
  const deviceId = targetDeviceId();
  if (!deviceId) return toast('请先选择在线手机');
  if (linkMirrorStarting) return;
  linkMirrorStarting = true;
  renderLinkMirrorCard();
  const r = await link.desktopLink('send', {
    deviceId, action: 'phone.mirrorStart', args: { fps: 30, maxWidth: 1920, quality: 70, transport: 'auto' },
  });
  linkMirrorStarting = false;
  if (!r.ok && r.error !== 'timeout') {
    toast(r.message || r.error || '投屏启动失败', 8000);
    linkSnapshot = await link.desktopLink('status');
    renderLinkPanel();
    return;
  }
  linkMirrorDevice = deviceId;
  toast(r.message || '已请求投屏，请在手机上确认屏幕录制授权', 7000);
  linkSnapshot = await link.desktopLink('status');
  renderLinkPanel();
  openLinkMirrorViewer(linkMirrorSession(deviceId));
}

async function sendMirrorStop(deviceId) {
  if (!deviceId) return;
  try {
    const r = await link.desktopLink('send', { deviceId, action: 'phone.mirrorStop', args: {} });
    if (!r.ok && r.error !== 'device-offline') toast(r.message || '停止失败');
  } catch {}
}

async function stopLinkMirror() {
  const deviceId = linkMirrorDevice || targetDeviceId();
  const viewer = linkMirrorViewer;
  linkMirrorGeneration++;
  linkMirrorViewer = null;
  linkMirrorDevice = '';
  if (viewer) {
    // 代际已递增，close 钩子会识别为非当前实例而跳过停止；这里统一发送一次。
    try { viewer.close(); } catch {}
  }
  await sendMirrorStop(deviceId);
  if (isElectron) {
    linkSnapshot = await link.desktopLink('status');
    if (linkPanelOpen) renderLinkPanel();
  }
}

function openLinkMirrorViewer(session) {
  if (!session?.streamUrl) return toast('投屏还未就绪，请先开始投屏');
  const deviceId = session.deviceId || linkMirrorDevice;
  const generation = ++linkMirrorGeneration;
  if (linkMirrorViewer) {
    // 主动替换查看器属于同一轮投屏的内部切换，不能让旧 onClose 停掉新会话。
    const oldViewer = linkMirrorViewer;
    linkMirrorViewer = null;
    try { oldViewer.close(); } catch {}
  }
  linkMirrorDevice = deviceId;
  linkMirrorViewer = linkViewer.openMirrorViewer(session, {
    deviceId,
    control: linkDeviceControl(deviceId),
    onControl: (action, args) => link.desktopControl(deviceId, action, args),
    onEnableControl: () => openPhoneControlSettings(deviceId),
    onClose: () => {
      // 旧查看器被新查看器替换时，generation 已变化；只有当前实例的用户关闭才停投。
      if (generation !== linkMirrorGeneration) return;
      linkMirrorViewer = null;
      linkMirrorDevice = '';
      linkMirrorGeneration++;
      sendMirrorStop(deviceId);
      if (isElectron) link.desktopLink('status').then(s => {
        linkSnapshot = s;
        if (linkPanelOpen) renderLinkPanel();
      });
    },
  });
  const current = linkMirrorSession(deviceId);
  if (current) linkMirrorViewer.update(current);
}

function syncMirrorViewer() {
  if (!linkMirrorViewer) return;
  const m = linkMirrorSession(linkMirrorDevice);
  if (m) linkMirrorViewer.update(m);
  linkMirrorViewer.updateControl(linkDeviceControl(linkMirrorDevice));
}

async function startPhonePcControl() {
  if (!isPhoneAppLike() || linkPcStarting) return;
  const status = link.phoneStatus();
  if (!status.connected) return toast('请先连接电脑并完成配对');
  linkPcStarting = true;
  renderLinkPcCard();
  try {
    const r = await link.sendPhoneTask('desktop.pcControlStart', { fps: 30, maxWidth: 1920, quality: 72, transport: 'auto' });
    if (!r.ok) {
      toast(r.message || '无法开启电脑远程控制', 8000);
      return;
    }
    toast('电脑已接受控制请求，正在接入画面…');
  } finally {
    linkPcStarting = false;
    if (linkPanelOpen) renderLinkPcCard();
  }
}

function isPhoneAppLike() {
  return !isElectron && link.linkSupported;
}

async function sendPcStopSilently() {
  if (!isPhoneAppLike()) return;
  try { await link.sendPhoneTask('desktop.pcControlStop', {}); } catch {}
}

async function stopPhonePcControl() {
  const viewer = linkPcViewer;
  linkPcViewer = null;
  linkPcDevice = '';
  linkPcScreen = null;
  linkPcGeneration++;
  if (viewer) { try { viewer.close(); } catch {} }
  await sendPcStopSilently();
  if (linkPanelOpen) renderLinkPcCard();
}

function openPhonePcViewer(session) {
  if (!session?.streamUrl) return toast('电脑画面还未就绪');
  const generation = ++linkPcGeneration;
  const old = linkPcViewer;
  linkPcViewer = null;
  if (old) { try { old.close(); } catch {} }
  const deviceId = session.deviceId || linkPcDevice || '';
  linkPcDevice = deviceId;
  linkPcScreen = session;
  _sheetBackHandler = () => {
    if (!linkViewer.linkViewerOpen()) return false;
    linkViewer.closeLinkViewer();
    return true;
  };
  linkPcViewer = linkViewer.openPcDesktopViewer(session, {
    deviceId,
    onControl: (requestId, action, args) => link.sendPcControl(requestId, action, args),
    onQuality: async preset => {
      const r = await link.sendPhoneTask('desktop.pcControlStart', preset);
      if (r?.ok && linkPcScreen) linkPcScreen = { ...linkPcScreen, ...preset };
      return r;
    },
    onClose: () => {
      if (generation !== linkPcGeneration) return;
      linkPcViewer = null;
      linkPcDevice = '';
      linkPcScreen = null;
      linkPcGeneration++;
      sendPcStopSilently();
      if (linkPanelOpen) renderLinkPcCard();
    },
  });
}

function handlePcScreenMessage(msg) {
  const state = msg?.state || msg;
  if (!state || !state.deviceId) return;
  if (state.removed) {
    const list = linkPcScreens().filter(s => s.deviceId !== state.deviceId);
    if (linkSnapshot) linkSnapshot = { ...linkSnapshot, pcScreens: list };
    if (linkPcScreen?.deviceId === state.deviceId || linkPcViewer) {
      const viewer = linkPcViewer;
      linkPcScreen = { ...(linkPcScreen || {}), ...state };
      linkPcViewer = null;
      linkPcDevice = '';
      linkPcGeneration++;
      // 远端会话已经移除；这里只关闭本地画面，关闭钩子因代际变化不会重复发停止任务。
      if (viewer) { try { viewer.close(); } catch {} }
      linkPcScreen = null;
    }
  } else {
    const list = linkPcScreens().slice();
    const idx = list.findIndex(s => s.deviceId === state.deviceId);
    if (idx >= 0) list[idx] = { ...list[idx], ...state };
    else list.push(state);
    if (linkSnapshot) linkSnapshot = { ...linkSnapshot, pcScreens: list };
    if (!isElectron && (!linkPcScreen || linkPcScreen.deviceId === state.deviceId)) {
      linkPcScreen = { ...(linkPcScreen || {}), ...state };
      if (!linkPcViewer && linkPcScreen.streamUrl && linkPcScreen.state !== 'error') openPhonePcViewer(linkPcScreen);
      else linkPcViewer?.update(linkPcScreen);
    }
  }
  if (linkPanelOpen) renderLinkPcCard();
}

function linkDeviceControl(deviceId) {
  const d = (linkSnapshot?.devices || []).find(x => x.id === deviceId);
  return d?.control || { enabled: false, connected: false };
}

async function openPhoneControlSettings(deviceId) {
  if (!deviceId) return;
  toast('正在打开手机无障碍设置，请找到“晚晚”并启用“远程触控”', 7000);
  const r = await link.desktopLink('send', { deviceId, action: 'phone.openControlSettings', args: {} });
  if (!r.ok) toast(r.message || r.error || '无法打开手机无障碍设置', 7000);
}

function linkOffersHtml() {
  if (!linkIncomingOffers.length) return '';
  return linkIncomingOffers.map(o => `<div class="link-offer" data-offer="${esc(o.offerId)}">
    <div><b>${esc(o.name)}</b><span>${linkMedia.formatBytes(o.size)} · ${o.direction === 'in' ? (esc(o.deviceName || '手机发来')) : '等待对方接收'}</span></div>
    ${o.direction === 'in' ? `<div class="link-offer-actions"><button class="ghost mini" data-offer-reject="${esc(o.offerId)}">拒绝</button><button class="solid mini" data-offer-accept="${esc(o.offerId)}">接收</button></div>` : '<span class="link-wait">等待确认…</span>'}
  </div>`).join('');
}

function linkTransfersHtml() {
  if (!linkTransfers.length && !linkReceived.length) return '<p class="sheet-sub link-empty">还没有传输过文件。</p>';
  const active = linkTransfers.map(t => `<div class="link-transfer"><div><b>${esc(t.name)}</b><span>${esc(t.status || '')}${t.total ? ' · ' + Math.round(100 * t.done / t.total) + '%' : ''}</span></div><progress max="100" value="${t.total ? Math.min(100, 100 * t.done / t.total) : 0}"></progress></div>`).join('');
  const recent = linkReceived.slice(0, 8).map((f, i) => `<div class="link-received-row"><div><b>${esc(f.name)}</b><span>${linkMedia.formatBytes(f.size)} · ${f.kind || '文件'}</span></div>${isElectron && f.kind === 'ppt' ? `<button class="ghost mini" data-link-convert-received="${i}">转 PDF 演示</button>` : ''}<button class="ghost mini" data-link-open-received="${i}">打开</button></div>`).join('');
  return active + recent;
}

function saveLinkReceived() {
  linkReceived = linkReceived.slice(0, 30);
  store.set('linkReceived', linkReceived);
}

function rememberReceived(file) {
  const row = {
    id: file.requestId || file.fileId || '',
    name: file.name || '接收的文件',
    path: file.path || '',
    url: file.url || '',
    size: file.size || 0,
    mime: file.mime || '',
    kind: linkMedia.kindOf(file.name || '', file.mime),
    at: Date.now(),
  };
  linkReceived.unshift(row);
  saveLinkReceived();
  return row;
}

function renderLinkMediaPanel() {
  if (!linkPanelOpen || !$('#linkMediaCard')) return;
  $('#linkMediaCard').innerHTML = linkMediaCardHtml();
  $$('[data-media]').forEach(btn => {
    btn.onclick = async () => {
      btn.disabled = true;
      const r = await linkMedia.mediaStatus(btn.dataset.media, linkMediaState?.position || 0);
      if (r.state) { linkMediaState = r.state; renderLinkMediaPanel(); }
      else toast(r.error === 'notification-permission-required' ? '请先在媒体陪伴里授予通知使用权' : '当前没有可控制的媒体会话');
      btn.disabled = false;
    };
  });
  const offers = $('#linkOffers');
  if (offers) offers.innerHTML = linkOffersHtml();
  $$('[data-offer-accept]').forEach(btn => { btn.onclick = () => acceptLinkOffer(btn.dataset.offerAccept, true); });
  $$('[data-offer-reject]').forEach(btn => { btn.onclick = () => acceptLinkOffer(btn.dataset.offerReject, false); });
  const transfers = $('#linkTransfers');
  if (transfers) transfers.innerHTML = linkTransfersHtml();
  $$('[data-link-open-received]').forEach(btn => {
    btn.onclick = () => openReceivedByIndex(Number(btn.dataset.linkOpenReceived));
  });
  $$('[data-link-convert-received]').forEach(btn => {
    btn.onclick = () => {
      const f = linkReceived[Number(btn.dataset.linkConvertReceived)];
      if (f?.path) convertAndOfferPpt({ path: f.path, name: f.name, file: { type: 'application/vnd.ms-powerpoint' } });
    };
  });
}

async function refreshLinkMedia() {
  if (!link.linkSupported) return;
  const r = await linkMedia.mediaStatus('status');
  if (r && r.ok && r.state) linkMediaState = r.state;
  else linkMediaState = null;
  renderLinkMediaPanel();
}

function targetDeviceId() {
  if (!isElectron) return 'desktop';
  return $('#linkTarget')?.value || linkSnapshot?.devices?.find(d => d.online)?.id || '';
}

async function sendPickedLinkFiles(files, options = {}) {
  const deviceId = options.deviceId || targetDeviceId();
  if (!deviceId) return toast('请先选择在线设备');
  for (const picked of files.slice(0, 4)) {
    const file = picked.file;
    const name = picked.name || file?.name || '文件';
    const size = picked.size || file?.size || 0;
    if (!size) { toast('不能发送空文件'); continue; }
    const t = { id: linkMedia.nextRequestId('transfer'), name, done: 0, total: size, status: '等待对方确认' };
    linkTransfers.unshift(t);
    let offeredId = '';
    renderLinkMediaPanel();
    try {
      const r = isElectron
        ? await link.desktopLink('offer-file', { deviceId, file: { path: picked.path, name, size, mime: file?.type || '', origin: options.origin || 'file' } })
        : await new Promise(resolve => {
            const offerId = linkMedia.nextRequestId('offer');
            offeredId = offerId;
            linkOutgoingOffers.add(offerId);
            const onEvent = msg => {
              if (msg.type !== 'file-decision' || msg.offerId !== offerId) return;
              unsub();
              resolve(msg.accepted ? { ok: true, file: msg.file } : { ok: false, error: 'rejected' });
            };
            const unsub = linkMedia.onLinkMedia(onEvent);
            linkMedia.rawSend({ type: 'file-offer', offerId, file: { name, size, mime: file?.type || '', origin: options.origin || 'file' } });
            setTimeout(() => { unsub(); resolve({ ok: false, error: 'offer-timeout' }); }, 65000);
          });
      if (!r.ok) throw new Error(r.message || r.error || '对方未接收');
      if (options.afterAccepted) options.afterAccepted(r);
      if (isElectron) {
        t.status = '等待手机下载'; t.done = 0;
      } else {
        t.status = '正在上传';
        await linkMedia.uploadToGrant(file, r.file.uploadUrl, (done, total) => {
          t.done = done; t.total = total; t.status = '正在上传'; renderLinkMediaPanel();
        });
        t.status = '已上传到电脑'; t.done = size;
        if (options.afterUploaded) options.afterUploaded(r);
      }
      if (offeredId) linkOutgoingOffers.delete(offeredId);
      if (options.playAfter) openPickedLocal(picked);
      return r;
    } catch (e) {
      t.status = '失败：' + (e.message || e);
      if (offeredId) linkOutgoingOffers.delete(offeredId);
    }
    renderLinkMediaPanel();
  }
}

async function acceptLinkOffer(offerId, accepted) {
  const offer = linkIncomingOffers.find(o => o.offerId === offerId);
  if (!offer) return;
  if (!accepted) {
    await linkMedia.respondFileOffer(offerId, false);
    linkIncomingOffers = linkIncomingOffers.filter(o => o.offerId !== offerId);
    renderLinkMediaPanel();
    return;
  }
  if (isElectron) {
    const r = await link.desktopLink('accept-file', { offerId, accepted: true });
    if (!r.ok) return toast('接收失败：' + (r.error || ''));
    linkIncomingOffers = linkIncomingOffers.filter(o => o.offerId !== offerId);
    const t = { id: offerId, name: offer.name, done: 0, total: offer.size, status: '等待上传' };
    linkTransfers.unshift(t);
    renderLinkMediaPanel();
    return;
  }
  await linkMedia.respondFileOffer(offerId, true, false);
  linkIncomingOffers = linkIncomingOffers.filter(o => o.offerId !== offerId);
  toast('已允许接收，等待电脑开始传输');
  renderLinkMediaPanel();
}

async function openReceivedByIndex(index) {
  const f = linkReceived[index];
  if (!f) return;
  if (isElectron) {
    if (f.path && /\.(pptx?|docx?|xlsx?|zip|txt|md)$/i.test(f.name)) {
      await window.wanwanDesktop.linkMedia('open-local', { path: f.path });
    } else if (f.path) {
      const r = await window.wanwanDesktop.linkMedia('prepare-view', { path: f.path, name: f.name, mime: f.mime });
      if (!r.ok) return toast('无法打开这个文件');
      openLinkContent({ ...r.file, kind: f.kind, path: f.path });
    }
    return;
  }
  if (f.path && /\.(pptx?|docx?|xlsx?|zip)$/i.test(f.name)) {
    linkMedia.openAndroidFile(f.path, f.name);
    return;
  }
  if (f.url && (f.kind === 'video' || f.kind === 'audio' || f.kind === 'image' || f.kind === 'pdf')) {
    openLinkContent(f, {});
    return;
  }
  if (f.path && (f.kind === 'video' || f.kind === 'audio' || f.kind === 'image' || f.kind === 'pdf')) {
    // 授权地址过期或电脑离线时，退回安卓系统应用打开已下载的本地副本。
    linkMedia.openAndroidFile(f.path, f.name);
    return;
  }
  if (f.path) linkMedia.openAndroidFile(f.path, f.name);
}

function openLinkContent(file, options = {}) {
  if (!document.querySelector('.link-sheet')) openDeviceLink();
  _sheetBackHandler = () => {
    if (!linkViewer.linkViewerOpen()) return false;
    linkViewer.closeLinkViewer();
    return true;
  };
  const kind = options.kind || linkMedia.kindOf(file.name, file.mime);
  if (kind === 'ppt') {
    if (isElectron && file.path) window.wanwanDesktop.linkMedia('open-local', { path: file.path });
    else if (file.path) linkMedia.openAndroidFile(file.path, file.name);
    return;
  }
  if (kind === 'pdf') {
    linkViewer.openPdfPresentation(file, {
      leader: !!options.leader,
      page: options.page || 1,
      onPageChange: (page, pages) => {
        linkPresentation.page = page; linkPresentation.pages = pages;
        if (linkPresentation.active && linkPresentation.deviceId) {
          linkMedia.relay(linkPresentation.deviceId, 'presentation-sync', {
            sessionId: linkPresentation.sessionId, fileId: file.fileId || '', page, pages, type: 'page',
          });
        }
      },
    }).catch(e => toast('PDF 打开失败：' + (e.message || e)));
  } else {
    linkViewer.openMediaViewer(file, {
      position: options.position || 0,
      autoplay: false,
      onMediaState: state => {
        linkLocalMediaState = state;
        if (linkContinuity?.leader && linkContinuity.deviceId) {
          linkMedia.relay(linkContinuity.deviceId, 'media-sync', {
            type: 'state', sessionId: linkContinuity.sessionId, ...state,
          });
        }
      },
    });
  }
}

async function openPickedLocal(picked) {
  const name = picked.name || picked.file?.name || '';
  const kind = linkMedia.kindOf(name, picked.file?.type);
  if (kind === 'ppt') {
    toast('PPT 请选择“转为 PDF 演示”或“发送原文件”');
    return;
  }
  if (isElectron && picked.path) {
    const r = await window.wanwanDesktop.linkMedia('prepare-view', { path: picked.path, name, mime: picked.file?.type || '', fromPicker: true });
    if (r.ok) openLinkContent({ ...r.file, kind }, { position: 0 });
  } else if (picked.file) {
    const url = URL.createObjectURL(picked.file);
    openLinkContent({ name, url, kind }, {});
  }
}

async function startLocalContinuity(picked) {
  const deviceId = targetDeviceId();
  if (!deviceId) return toast('请先选择在线设备');
  const name = picked.name || picked.file?.name || '';
  if (!['video', 'audio'].includes(linkMedia.kindOf(name, picked.file?.type))) {
    return toast('接续播放请选择视频或音乐');
  }
  await openPickedLocal(picked);
  const sessionId = 'av_' + Date.now().toString(36);
  const sendStart = file => {
    if (!file?.url) return;
    linkContinuity = { active: true, leader: true, deviceId, sessionId };
    linkMedia.relay(deviceId, 'media-sync', {
      type: 'start', sessionId, file,
      position: linkLocalMediaState?.position || 0, state: 'paused',
    });
  };
  const sent = await sendPickedLinkFiles([picked], {
    origin: 'continuity',
    afterAccepted: result => { if (isElectron) sendStart(result.file); },
    afterUploaded: result => {
      const f = result.file || {};
      let url = f.url || f.downloadUrl || '';
      if (url && url.startsWith('/')) {
        const s = link.phoneStatus();
        url = `http://${s.host}:${s.port || 47820}${url}`;
      }
      sendStart({ ...f, url, name, mime: picked.file?.type || '', size });
    },
  });
  if (!sent?.ok) toast('文件还没送达，暂时不能跨设备接续');
}

async function convertAndOfferPpt(picked) {
  if (!isElectron || !picked.path) return toast('手机端暂不能直接转换 PPT，可发送原文件到电脑转换');
  const deviceId = targetDeviceId();
  if (!deviceId) return toast('请先选择在线手机');
  toast('正在用 PowerPoint 导出 PDF，复杂动画不会保留…', 0);
  const r = await window.wanwanDesktop.linkMedia('convert-ppt', { input: picked.path });
  if (!r.ok) {
    toast('转换失败，可改用“发送原文件”。请确认电脑安装了 PowerPoint', 9000);
    return;
  }
  const converted = { path: r.path, name: r.name, size: r.size, file: { type: 'application/pdf' } };
  const sessionId = 'ppt_' + Date.now().toString(36);
  let receiverFile = null;
  const sent = await sendPickedLinkFiles([converted], {
    origin: 'presentation',
    afterAccepted: result => { receiverFile = result.file; },
  });
  const view = await window.wanwanDesktop.linkMedia('prepare-view', { path: r.path, name: r.name });
  if (view.ok) {
    linkPresentation = { active: true, sessionId, file: view.file, page: 1, pages: 0, leader: true, deviceId };
    openLinkContent({ ...view.file, kind: 'pdf' }, { leader: true, page: 1 });
    if (sent && sent.ok && receiverFile?.url) {
      linkMedia.relay(deviceId, 'presentation-sync', {
        type: 'start', sessionId, page: 1,
        file: { name: r.name, size: r.size, mime: 'application/pdf', url: receiverFile.url, fileId: receiverFile.fileId },
      });
    }
  }
}

function bindLinkMediaEvents() {
  if (linkRelayUnsub) return;
  linkRelayUnsub = linkMedia.onLinkMedia(msg => {
    if (msg.type === 'file-offer') {
      const outgoing = linkOutgoingOffers.has(msg.offerId);
      if (outgoing) {
        linkOfferFiles.set(msg.offerId, { ...msg.file, direction: 'out' });
      } else if (!linkIncomingOffers.some(o => o.offerId === msg.offerId)) {
        linkIncomingOffers.push({
          ...msg,
          direction: 'in',
          name: msg.file?.name || msg.name || '文件',
          size: Number(msg.file?.size ?? msg.size) || 0,
          mime: msg.file?.mime || '',
        });
        linkOfferFiles.set(msg.offerId, msg.file || msg);
        renderLinkMediaPanel();
        if (linkPanelOpen) toast(`收到文件：${msg.file?.name || msg.name || ''}`);
      }
    } else if (msg.type === 'file-decision') {
      const outgoing = linkOutgoingOffers.has(msg.offerId);
      if (!msg.accepted) {
        if (outgoing) linkOutgoingOffers.delete(msg.offerId);
        linkTransfers.unshift({ id: msg.offerId, name: '文件', status: '对方拒绝或已超时' });
      } else if (outgoing && msg.file?.uploadUrl) {
        const t = linkTransfers.find(x => x.id === msg.offerId);
        if (t) t.status = '对方已接受，等待上传';
      } else if (!outgoing && msg.file?.url && !isElectron) {
        linkOfferFiles.set(msg.offerId, { ...(linkOfferFiles.get(msg.offerId) || {}), ...msg.file });
        const offered = linkOfferFiles.get(msg.offerId) || {};
        const requestId = msg.offerId;
        const streamOnly = offered.origin === 'presentation' || offered.origin === 'continuity';
        if (!streamOnly && !linkTransfers.some(t => t.id === requestId)) {
          linkTransfers.unshift({ id: requestId, name: msg.file.name || offered.name || '文件', done: 0, total: msg.file.size || offered.size || 0, status: '开始下载' });
          linkMedia.startDownload(requestId, msg.file);
        }
      }
      renderLinkMediaPanel();
    } else if (msg.type === 'download-progress') {
      let t = linkTransfers.find(x => x.id === msg.requestId);
      if (!t) { t = { id: msg.requestId, name: '接收文件' }; linkTransfers.unshift(t); }
      t.done = msg.done; t.total = msg.total; t.status = '正在下载';
      renderLinkMediaPanel();
    } else if (msg.type === 'download-done') {
      let t = linkTransfers.find(x => x.id === msg.requestId);
      if (t) { t.done = t.total; t.status = msg.ok ? '已接收' : '接收失败'; }
      if (msg.ok) {
        const offered = linkOfferFiles.get(msg.requestId) || {};
        rememberReceived({ ...msg, url: offered.url || '', mime: offered.mime || msg.mime || '' });
      }
      saveLinkReceived();
      renderLinkMediaPanel();
    } else if (msg.type === 'file-uploaded') {
      const row = rememberReceived(msg);
      row.path = msg.path;
      saveLinkReceived();
      renderLinkMediaPanel();
    } else if (msg.type === 'pc-screen') {
      handlePcScreenMessage(msg);
    } else if (msg.type === 'relay') {
      const event = isElectron ? msg : msg;
      const kind = event.kind;
      const payload = event.payload || {};
      if (kind === 'presentation-sync') {
        if (payload.type === 'start' && payload.file?.url) {
          linkPresentation.deviceId = event.deviceId || targetDeviceId();
          linkPresentation.active = true;
          openLinkContent(payload.file, { leader: false, page: payload.page || 1 });
        } else if (payload.type === 'page' && linkViewer.linkViewerOpen()) {
          linkPresentation.page = payload.page;
          window.dispatchEvent(new CustomEvent('ww-link-page', { detail: payload.page }));
        }
      } else if (kind === 'pc-screen') {
        handlePcScreenMessage(payload);
      } else if (kind === 'media-sync') {
        if (payload.type === 'start' && (payload.file?.url || payload.file?.path)) {
          linkContinuity = { active: true, leader: false, deviceId: event.deviceId || targetDeviceId(), sessionId: payload.sessionId };
          const incoming = payload.file;
          if (isElectron && incoming.path) {
            window.wanwanDesktop.linkMedia('prepare-view', { path: incoming.path, name: incoming.name, mime: incoming.mime }).then(r => {
              if (r.ok) openLinkContent(r.file, { position: payload.position || 0 });
            });
          } else if (incoming.url) {
            openLinkContent(incoming, { position: payload.position || 0 });
          }
          toast('已收到跨设备媒体，点击播放器开始播放');
        } else if (payload.position != null) {
          window.dispatchEvent(new CustomEvent('ww-link-media-seek', { detail: payload }));
        }
      }
    }
  });
}

function linkStatusLine() {
  if (!link.linkSupported) return '当前环境不支持后台设备连接，请使用 Windows 桌面版或安卓 App。';
  if (isElectron) {
    if (!linkSnapshot) return '正在读取电脑连接状态…';
    if (!linkSnapshot.enabled) return '连接服务已关闭。启用后，手机可以在同一 Wi-Fi 或 Tailscale 中连接这台电脑。';
    const online = linkSnapshot.devices.filter(d => d.online).length;
    return `服务运行中 · 端口 ${linkSnapshot.port} · ${online} 台手机在线`;
  }
  const s = linkSnapshot || link.phoneStatus();
  if (!s.paired) return '尚未配对。先在电脑上打开“更多 → 设备互联”生成配对码。';
  const trustedNote = s.trusted ? ' · 已启用免码连接' : '';
  if (s.connected) return (s.status || '已连接电脑') + trustedNote;
  if (s.enabled) return (s.status || '正在连接电脑…') + trustedNote;
  return '连接已关闭；配对信息会保留，重新开启即可连接。' + trustedNote;
}

function linkDeviceRows() {
  if (!linkSnapshot || !Array.isArray(linkSnapshot.devices) || !linkSnapshot.devices.length) {
    return '<p class="sheet-sub link-empty">还没有已配对的手机。</p>';
  }
  return linkSnapshot.devices.map(d => `
    <div class="link-device" data-device="${esc(d.id)}">
      <div class="link-device-main">
        <b>${esc(d.name || '安卓手机')}</b>
        <span><i class="link-dot ${d.online ? 'on' : ''}"></i>${d.online ? '在线' : '离线'}${d.model ? ' · ' + esc(d.model) : ''}</span>
      </div>
      <button class="ghost mini" data-link-unpair="${esc(d.id)}">移除</button>
    </div>`).join('');
}

/** 桌面端「可信设备」列表：显示指纹与每台设备的权限开关。 */
function linkTrustedRows() {
  const devices = (linkSnapshot?.devices || []).filter(d => d.trusted);
  if (!devices.length) {
    return '<p class="sheet-sub link-empty">还没有可信设备。手机完成一次 6 位配对码配对（并交换设备公钥）后会自动出现在这里。</p>';
  }
  return devices.map(d => {
    const perms = d.permissions || {};
    const on = key => perms[key] === false ? '' : 'checked';
    return `
    <div class="link-trust-card" data-trust-device="${esc(d.id)}">
      <div class="link-device-main">
        <b>${esc(d.name || '安卓手机')}</b>
        <span><i class="link-dot ${d.online ? 'on' : ''}"></i>${d.online ? '在线' : '离线'} · 指纹 ${esc(d.publicKeyFingerprint || '-')}</span>
      </div>
      <div class="link-trust-perms">
        <label><input type="checkbox" data-trust-perm="tasks" ${on('tasks')}>任务</label>
        <label><input type="checkbox" data-trust-perm="mcp" ${on('mcp')}>MCP</label>
        <label><input type="checkbox" data-trust-perm="files" ${on('files')}>文件</label>
        <label><input type="checkbox" data-trust-perm="control" ${on('control')}>投屏远控</label>
      </div>
    </div>`;
  }).join('');
}

/** 手机端「已配对电脑」卡片：已登记信任的电脑可以直接免码连接。 */
function linkPhoneTrustedRows(s) {
  const st = s || {};
  if (!st.paired) {
    return '<p class="sheet-sub link-empty">还没有配对过电脑。展开下方“IP + 6 位配对码”连接一次，之后就能免码连接。</p>';
  }
  if (!st.trusted) {
    return '<p class="sheet-sub link-empty">这台电脑还没登记免码信任。展开下方“IP + 6 位配对码”重新配对一次，之后就能免码连接。</p>';
  }
  const rows = [`
    <div class="link-trust-card">
      <div class="link-device-main">
        <b>${esc(st.desktopName || '已配对的电脑')}</b>
        <span>${st.connected ? '已连接' : '可免码连接'}${st.sessionValid ? ' · 凭证有效' : ''}${st.lastPeerIp ? ' · ' + esc(st.lastPeerIp) : ''}</span>
      </div>
      <button class="solid mini" id="linkTrustedConnect" ${linkBusy ? 'disabled' : ''}>免码连接</button>
    </div>`];
  for (const d of linkDiscovered) {
    rows.push(`
    <div class="link-device">
      <div class="link-device-main">
        <b>${esc(d.desktopName || '电脑')}${d.matched ? ' · 已配对' : ''}</b>
        <span>${esc(d.host)} · 端口 ${esc(String(d.port || 47820))}</span>
      </div>
      <button class="ghost mini" data-discover-host="${esc(d.host)}" data-discover-port="${esc(String(d.port || 47820))}">连接</button>
    </div>`);
  }
  return rows.join('');
}

/** 走完挑战 → 签名 → 换 token 三步（异步桥，不阻塞界面）。 */
async function doTrustedConnect(host, port, deviceId) {
  const challenge = await link.phoneTrustChallengeAsync(host, port, deviceId);
  if (!challenge.ok) { toast(link.pairErrorText(challenge.error), 9000); return false; }
  const connected = await link.phoneTrustedConnectAsync(host, port, deviceId, challenge.nonce);
  if (!connected.ok) { toast(link.pairErrorText(connected.error), 9000); return false; }
  linkSnapshot = link.phoneStatus();
  toast('免码连接成功');
  return true;
}

/** 用已登记信任的设备免码连上电脑。host 省略时用上次成功的地址。 */
async function phoneTrustedConnectFlow(host, port) {
  const st = link.phoneStatus();
  const deviceId = st.deviceId || '';
  if (!deviceId) { toast('还没有配对记录，请先用 6 位配对码连接一次', 8000); return; }
  const h = String(host || st.lastPeerIp || '').trim();
  if (!h) { toast('还没有电脑地址，请先点“查找同一网络的电脑”', 8000); return; }
  const p = Number(port || st.port || 47820) || 47820;
  linkBusy = true;
  renderLinkPanel();
  try {
    await doTrustedConnect(h, p, deviceId);
  } finally {
    linkBusy = false;
    renderLinkPanel();
  }
}

/** 局域网发现：找到电脑后自动免码连接。
 *  手机开热点时广播不可用，所以优先走「等电脑端 announce」，没有再扫 /24 网段兜底。 */
async function phoneDiscoverFlow() {
  linkBusy = true;
  renderLinkPanel();
  try {
    let r = await link.phoneDiscoverWideAsync();
    let rows = Array.isArray(r.devices) ? r.devices : [];
    // announce 也没结果时，再单独跑一次 /24 扫描兜底。
    if (!rows.length) {
      const s = await link.phoneScanAsync();
      if (Array.isArray(s.devices)) rows = s.devices;
    }
    const st = link.phoneStatus();
    const deviceId = st.deviceId || '';
    // 电脑端每 2.5s 广播一次 announce，扫描兜底也会命中同一台电脑，
    // 同一 host:port 必须合并，否则列表会出现重复条目。
    const merged = new Map();
    for (const row of rows) {
      const host = String(row.host || '');
      if (!host) continue;
      const port = Number(row.port) || 47820;
      const key = `${host}:${port}`;
      const known = merged.get(key);
      const devices = Array.isArray(row.devices) ? row.devices : [];
      const matched = !!row.matched
        || !!(deviceId && devices.some(d => d.id === deviceId));
      if (!known) {
        merged.set(key, {
          host,
          port,
          desktopName: String(row.desktopName || '电脑'),
          source: String(row.source || ''),
          bridgeUrl: String(row.bridgeUrl || ''),
          devices,
          matched,
        });
      } else {
        if (!known.desktopName && row.desktopName) known.desktopName = String(row.desktopName);
        if (!known.source && row.source) known.source = String(row.source);
        if (!known.bridgeUrl && row.bridgeUrl) known.bridgeUrl = String(row.bridgeUrl);
        known.matched = known.matched || matched;
        known.devices = known.devices.concat(devices);
      }
    }
    linkDiscovered = [...merged.values()];
    // 顺手把解析桥地址带给片源面板：发现报文里已中继 bridgeUrl，没中继时也记下电脑 IP 作候选。
    for (const row of linkDiscovered) {
      if (cmsBridgeUi.saveDiscoveredBridge(row)) break;
    }
    if (!linkDiscovered.length) {
      toast('没找到电脑。确认两台设备连在同一个 Wi-Fi（或电脑连手机热点），或展开下方手动填写地址', 9000);
      return;
    }
    const hit = linkDiscovered.find(x => x.matched) || (linkDiscovered.length === 1 ? linkDiscovered[0] : null);
    if (hit) {
      await doTrustedConnect(hit.host, hit.port, deviceId);
    } else {
      toast(`找到 ${linkDiscovered.length} 台电脑，点“连接”选择一台`, 7000);
    }
    linkSnapshot = link.phoneStatus();
  } finally {
    linkBusy = false;
    renderLinkPanel();
  }
}

function linkHistoryRows() {
  const rows = linkSnapshot?.history || [];
  if (!rows.length) return '<p class="sheet-sub link-empty">还没有任务记录。</p>';
  const actionName = a => ({
    'desktop.openUrl': '电脑打开网页', 'desktop.openBrowser': '电脑打开浏览器', 'desktop.notify': '电脑通知',
    'phone.openUrl': '手机打开网页', 'phone.notify': '手机通知', 'phone.speak': '手机播报', 'phone.forwardToWanwan': '交给手机晚晚',
    'phone.mirrorStart': '开启手机投屏', 'phone.mirrorStop': '停止手机投屏',
    'desktop.pcControlStart': '开启手机控制电脑', 'desktop.pcControlStop': '停止手机控制电脑',
  })[a] || a;
  const statusName = s => ({ completed: '已完成', failed: '失败', timeout: '超时', sent: '等待回应', running: '执行中' })[s] || s;
  return rows.slice(0, 12).map(h => `
    <div class="link-history-row">
      <div><b>${h.direction === 'in' ? '手机 → 电脑' : '电脑 → 手机'} · ${esc(actionName(h.action))}</b>
      <span>${esc(h.deviceName || '')} · ${esc(statusName(h.status))}${h.message ? ' · ' + esc(h.message) : ''}</span></div>
      <time>${new Date(h.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</time>
    </div>`).join('');
}

function renderLinkPanel() {
  if (!linkPanelOpen || !$('#linkStatus')) return;
  $('#linkStatus').textContent = linkStatusLine();
  if (isElectron) {
    const s = linkSnapshot;
    const on = !!s?.enabled;
    const sw = $('#linkEnabled');
    if (sw) sw.checked = on;
    const pairBtn = $('#linkPairCode');
    if (pairBtn) pairBtn.disabled = !on || linkBusy;
    const portLine = $('#linkDesktopPort');
    if (portLine) portLine.textContent = `当前服务端口：${s?.port || 47820}${s?.running ? '（运行中）' : '（未启动）'}；手机端必须填写同一个端口。`;
    const codeBox = $('#linkCodeBox');
    if (codeBox) {
      const pairing = s?.pairing;
      codeBox.hidden = !pairing;
      if (pairing) codeBox.innerHTML = `<span>手机配对码</span><strong>${esc(pairing.code)}</strong><small>10 分钟内有效</small>`;
    }
    const addr = $('#linkAddresses');
    if (addr) {
      const list = s?.addresses || [];
      addr.innerHTML = list.length ? list.map(a => `<button type="button" class="link-address" data-copy="${esc(a.address)}"><code>${esc(a.address)}</code><span>${esc(a.name)} · 复制</span></button>`).join('') : '<p class="sheet-sub">未发现可用 IPv4 地址。</p>';
    }
    const devices = $('#linkDevices');
    if (devices) devices.innerHTML = linkDeviceRows();
    const trust = s?.trust || {};
    const autoSw = $('#linkTrustAuto');
    if (autoSw) autoSw.checked = trust.autoConnect !== false;
    const lanSw = $('#linkTrustLanOnly');
    if (lanSw) lanSw.checked = trust.lanOnly !== false;
    const confirmSw = $('#linkTrustConfirm');
    if (confirmSw) confirmSw.checked = !!trust.highRiskConfirm;
    const trustedBox = $('#linkTrustedDevices');
    if (trustedBox) trustedBox.innerHTML = linkTrustedRows();
    const target = $('#linkTarget');
    if (target) {
      const old = target.value;
      target.innerHTML = (s?.devices || []).map(d => `<option value="${esc(d.id)}" ${d.online ? '' : 'disabled'}>${esc(d.name)}${d.online ? '' : '（离线）'}</option>`).join('');
      if (old && [...target.options].some(o => o.value === old)) target.value = old;
      target.onchange = () => { renderLinkMirrorCard(); renderLinkPcCard(); };
    }
    const hist = $('#linkHistory');
    if (hist) hist.innerHTML = linkHistoryRows();
    $$('[data-link-unpair]').forEach(btn => {
      btn.onclick = async () => {
        if (!(await confirmAction('移除这台手机的配对？移除后需要重新输入配对码。'))) return;
        const r = await link.desktopLink('remove', { deviceId: btn.dataset.linkUnpair });
        if (r.ok) linkSnapshot = r;
        renderLinkPanel();
      };
    });
    $$('[data-copy]').forEach(btn => {
      btn.onclick = () => copyLinkText(btn.dataset.copy, '电脑地址已复制，填到手机的“电脑地址”里');
    });
    $$('[data-trust-perm]').forEach(box => {
      box.onchange = async () => {
        const card = box.closest('[data-trust-device]');
        const deviceId = card?.dataset.trustDevice;
        const perm = box.dataset.trustPerm;
        if (!deviceId || !perm) return;
        const r = await link.desktopLink('trust-options', { permissions: { [deviceId]: { [perm]: !!box.checked } } });
        if (r.ok) { linkSnapshot = r; toast('权限已更新'); }
        else toast('权限修改失败');
        renderLinkPanel();
      };
    });
  } else {
    const s = linkSnapshot || link.phoneStatus();
    const sw = $('#linkPhoneEnabled');
    if (sw) sw.checked = !!s.enabled;
    const st = $('#linkPhoneState');
    if (st) st.textContent = s.connected ? '已连接' : s.enabled ? '等待连接' : '未连接';
    const host = $('#linkHost');
    if (host && document.activeElement !== host) host.value = s.host || store.get('linkHost', '');
    const port = $('#linkPort');
    if (port && document.activeElement !== port) port.value = s.port || store.get('linkPort', 47820);
    const err = $('#linkPhoneError');
    if (err) err.textContent = s.lastError ? link.pairErrorText(s.lastError) : '';
    const unpaired = !s.paired;
    const pairBtn = $('#linkPairSubmit');
    if (pairBtn) pairBtn.textContent = unpaired ? '配对并连接' : '重新配对';
    const trustedBox = $('#linkTrustedList');
    if (trustedBox) trustedBox.innerHTML = linkPhoneTrustedRows(s);
    const discoverBtn = $('#linkDiscover');
    if (discoverBtn) {
      discoverBtn.disabled = !!linkBusy;
      discoverBtn.textContent = linkBusy ? '正在查找…' : '查找同一网络的电脑';
    }
    const trustedBtn = $('#linkTrustedConnect');
    if (trustedBtn) trustedBtn.onclick = () => phoneTrustedConnectFlow();
    $$('[data-discover-host]').forEach(btn => {
      btn.onclick = () => phoneTrustedConnectFlow(btn.dataset.discoverHost, btn.dataset.discoverPort);
    });
  }
  renderLinkMirrorCard();
  renderLinkPcCard();
  syncMirrorViewer();
}

async function copyLinkText(text, okText) {
  try {
    await navigator.clipboard.writeText(text);
    toast(okText || '已复制');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast(okText || '已复制'); }
    catch { toast('复制失败，请手动选择文本'); }
    ta.remove();
  }
}

function linkTaskHint(action, result) {
  return result?.message || (result?.ok ? '任务已完成' : '任务失败');
}

function bindLinkPanel() {
  if (!isElectron && !link.linkSupported) return;
  bindLinkMediaEvents();
  const refreshBtn = $('#linkMediaRefresh');
  if (refreshBtn) refreshBtn.onclick = refreshLinkMedia;
  const pickSend = $('#linkPickSend');
  if (pickSend) pickSend.onclick = async () => {
    const files = await linkMedia.pickLocalFiles('video/*,audio/*,image/*,.pdf,.ppt,.pptx,.txt,.md');
    if (files.length) sendPickedLinkFiles(files);
  };
  const pickPlay = $('#linkPickPlay');
  if (pickPlay) pickPlay.onclick = async () => {
    const files = await linkMedia.pickLocalFiles('video/*,audio/*');
    if (files[0]) startLocalContinuity(files[0]);
  };
  const pickPpt = $('#linkPickPpt');
  if (pickPpt) pickPpt.onclick = async () => {
    const files = await linkMedia.pickLocalFiles('.ppt,.pptx,.pps,.ppsx');
    if (files[0]) convertAndOfferPpt(files[0]);
  };
  const pickPptOriginal = $('#linkPickPptOriginal');
  if (pickPptOriginal) pickPptOriginal.onclick = async () => {
    const files = await linkMedia.pickLocalFiles('.ppt,.pptx,.pps,.ppsx');
    if (files[0]) sendPickedLinkFiles(files);
  };
  renderLinkMediaPanel();
  refreshLinkMedia();
  if (isElectron) {
    $('#linkEnabled').onchange = async e => {
      if (linkBusy) return;
      linkBusy = true;
      try {
        const r = await link.desktopLink(e.target.checked ? 'start' : 'stop');
        if (!r.ok) {
          toast(r.error === 'port-in-use' ? '连接端口被占用，请关闭占用 47820 的程序后重试' : '启动设备连接失败');
          e.target.checked = !e.target.checked;
        } else { linkSnapshot = r; toast(e.target.checked ? '设备连接服务已开启' : '设备连接服务已关闭'); }
      } finally { linkBusy = false; renderLinkPanel(); }
    };
    $('#linkPairCode').onclick = async () => {
      const r = await link.desktopLink('pair-code');
      if (r.ok) { linkSnapshot = r; renderLinkPanel(); }
      else toast('生成配对码失败，请先开启连接服务');
    };
    $('#linkRefresh').onclick = async () => {
      linkSnapshot = await link.desktopLink('status');
      renderLinkPanel();
    };
    $('#linkSendUrl').onclick = async () => {
      const deviceId = $('#linkTarget').value;
      const url = $('#linkUrl').value.trim();
      if (!/^https?:\/\//i.test(url)) return toast('请输入完整的 http:// 或 https:// 网址');
      const r = await link.desktopLink('send', { deviceId, action: 'phone.openUrl', args: { url } });
      toast(linkTaskHint('phone.openUrl', r), r.ok ? 4200 : 8000);
      linkSnapshot = await link.desktopLink('status'); renderLinkPanel();
    };
    $('#linkSendNotify').onclick = async () => {
      const deviceId = $('#linkTarget').value;
      const body = $('#linkMessage').value.trim();
      if (!body) return toast('先填写要发送的内容');
      const r = await link.desktopLink('send', { deviceId, action: 'phone.notify', args: { title: '来自电脑', body } });
      toast(linkTaskHint('phone.notify', r), r.ok ? 4200 : 8000);
      linkSnapshot = await link.desktopLink('status'); renderLinkPanel();
    };
    $('#linkSendPrompt').onclick = async () => {
      const deviceId = $('#linkTarget').value;
      const text = $('#linkMessage').value.trim();
      if (!text) return toast('先填写要交给晚晚的话');
      const r = await link.desktopLink('send', { deviceId, action: 'phone.forwardToWanwan', args: { text } });
      toast(linkTaskHint('phone.forwardToWanwan', r), r.ok ? 4200 : 8000);
      linkSnapshot = await link.desktopLink('status'); renderLinkPanel();
    };
    $('#linkClearHistory').onclick = async () => {
      linkSnapshot = await link.desktopLink('clear-history'); renderLinkPanel();
    };
    const trustSwitch = (sel, key) => {
      const box = $(sel);
      if (!box) return;
      box.onchange = async () => {
        const r = await link.desktopLink('trust-options', { [key]: !!box.checked });
        if (r.ok) { linkSnapshot = r; toast('安全设置已更新'); }
        else toast('安全设置修改失败');
        renderLinkPanel();
      };
    };
    trustSwitch('#linkTrustAuto', 'autoConnect');
    trustSwitch('#linkTrustLanOnly', 'lanOnly');
    trustSwitch('#linkTrustConfirm', 'highRiskConfirm');
  } else {
    $('#linkPhoneEnabled').onchange = e => {
      const s = link.phoneSetEnabled(e.target.checked);
      linkSnapshot = s;
      renderLinkPanel();
      toast(e.target.checked ? '已开启后台连接' : '已关闭设备连接');
    };
    const discoverBtn = $('#linkDiscover');
    if (discoverBtn) discoverBtn.onclick = () => phoneDiscoverFlow();
    $('#linkPairSubmit').onclick = async () => {
      if (linkBusy) return;
      const host = $('#linkHost').value.trim();
      const port = Number($('#linkPort').value) || 47820;
      const code = $('#linkCode').value.trim();
      if (!host) return toast('请填写电脑的 IPv4 或 Tailscale 地址');
      if (!/^[0-9]{6}$/.test(code)) return toast('请输入电脑上显示的 6 位配对码');
      linkBusy = true;
      $('#linkPairSubmit').disabled = true;
      $('#linkPairSubmit').textContent = '正在配对…';
      store.set('linkHost', host); store.set('linkPort', port);
      try {
        await new Promise(resolve => setTimeout(resolve, 60));
        const r = link.phonePair(host, port, code);
        if (r.ok) {
          linkSnapshot = link.phoneStatus();
          $('#linkCode').value = '';
          toast('配对成功，正在连接电脑');
        } else {
          toast(link.pairErrorText(r.error), 9000);
          const err = $('#linkPhoneError');
          if (err) err.textContent = link.pairErrorText(r.error);
        }
      } finally {
        linkBusy = false;
        const btn = $('#linkPairSubmit');
        if (btn) btn.disabled = false;
        renderLinkPanel();
      }
    };
    $('#linkSendPcUrl').onclick = async () => {
      const url = $('#linkPcUrl').value.trim();
      if (!/^https?:\/\//i.test(url)) return toast('请输入完整的 http:// 或 https:// 网址');
      const r = await link.sendPhoneTask('desktop.openUrl', { url });
      toast(linkTaskHint('desktop.openUrl', r), r.ok ? 4200 : 8000);
    };
    $('#linkSendPcNotify').onclick = async () => {
      const body = $('#linkPcMessage').value.trim();
      if (!body) return toast('先填写要显示在电脑上的通知内容');
      const r = await link.sendPhoneTask('desktop.notify', { title: '来自手机', body });
      toast(linkTaskHint('desktop.notify', r), r.ok ? 4200 : 8000);
    };
    $('#linkUnpair').onclick = async () => {
      if (!(await confirmAction('解除这台手机与当前电脑的配对？'))) return;
      linkSnapshot = link.phoneUnpair();
      renderLinkPanel();
      toast('已解除配对');
    };
  }
}

function openDeviceLink() {
  linkSnapshot = isElectron ? null : link.phoneStatus();
  const desktop = isElectron;
  openSheet('设备互联', `
    <div class="link-panel">
      <div class="link-hero">
        <div><b>${desktop ? '这台电脑' : '这台手机'}</b><span id="linkStatus">正在读取状态…</span></div>
        ${desktop
          ? '<label class="switch"><input type="checkbox" id="linkEnabled"><i></i></label>'
          : '<label class="switch"><input type="checkbox" id="linkPhoneEnabled"><i></i></label>'}
      </div>
      <b class="set-subtitle">${desktop ? '手机画面投屏' : '双向远程控制'}</b>
      <div id="linkMirrorCard">${linkMirrorCardHtml()}</div>
      <p class="sheet-sub">电脑端可查看并操控手机画面。投屏需在手机系统弹窗中允许“屏幕录制”；点击、滑动、返回和文字输入还需单独开启“晚晚远程触控”无障碍服务。画面只经当前局域网传输，不录制、不落盘。</p>
      <b class="set-subtitle">${desktop ? '手机反向控制电脑' : '远程操控电脑'}</b>
      <div id="linkPcControlCard">${linkPcControlCardHtml()}</div>
      <p class="sheet-sub">电脑画面通过同一已配对的设备连接传输到手机，仅显示主屏幕。手机点按对应鼠标左键，长按对应右键，拖动可框选；中文通过 Unicode 输入。电脑端可随时停止，手机断开连接后也会自动结束。</p>
      <b class="set-subtitle">正在播放</b>
      <div id="linkMediaCard">${linkMediaCardHtml()}</div>
      <div class="sheet-actions">
        <button class="ghost" id="linkMediaRefresh">刷新媒体状态</button>
      </div>
      <b class="set-subtitle">文件与本地接续</b>
      <p class="sheet-sub">选择视频、音乐、图片、PDF 或普通文件，经局域网发给另一台设备。对方确认后才开始传输；大文件会显示进度。网页视频只发送链接，续播进度取决于平台。</p>
      <div class="sheet-actions link-file-actions">
        <button class="solid" id="linkPickSend">选择文件发送</button>
        <button class="ghost" id="linkPickPlay">选本地媒体接续</button>
      </div>
      <div id="linkOffers"></div>
      <div id="linkTransfers"></div>
      <b class="set-subtitle">PPT 演示</b>
      <p class="sheet-sub">兼容版会调用本机 PowerPoint 转成 PDF，保留排版、图片和字体并同步翻页，但不保留动画、嵌入视频和复杂切换。也可以发送原始 .ppt/.pptx，由接收方的 PowerPoint/WPS 打开。</p>
      <div class="sheet-actions link-file-actions">
        ${desktop ? '<button class="solid" id="linkPickPpt">转 PDF 并同步演示</button>' : ''}
        <button class="ghost" id="linkPickPptOriginal">发送 PPT 原文件</button>
      </div>
      ${desktop ? `
        <b class="set-subtitle">1. 手机配对</b>
        <p class="sheet-sub">手机和电脑连同一 Wi-Fi，或都登录同一个 Tailscale。手机填写下方任一电脑地址；首次配对需要 6 位配对码。</p>
        <div class="sheet-actions"><button class="solid" id="linkPairCode">生成 / 刷新配对码</button><button class="ghost" id="linkRefresh">刷新</button></div>
        <p class="sheet-sub" id="linkDesktopPort"></p>
        <div class="link-code-box" id="linkCodeBox" hidden></div>
        <div class="link-addresses" id="linkAddresses"></div>
        <b class="set-subtitle">2. 已配对手机</b>
        <div id="linkDevices"></div>
        <b class="set-subtitle">3. 可信设备与安全开关</b>
        <p class="sheet-sub">可信设备已经交换过设备密钥：以后同一网段内，手机不用 6 位配对码就能连上。IP 只用来找路，授权始终靠设备密钥。</p>
        <div class="link-trust-switches">
          <label class="link-trust-switch"><input type="checkbox" id="linkTrustAuto" checked><span>允许可信设备免配对码</span></label>
          <label class="link-trust-switch"><input type="checkbox" id="linkTrustLanOnly" checked><span>仅允许同网段使用</span></label>
          <label class="link-trust-switch"><input type="checkbox" id="linkTrustConfirm"><span>高风险操作需要确认</span></label>
        </div>
        <div id="linkTrustedDevices"></div>
        <b class="set-subtitle">4. 向手机发任务</b>
        <label class="field"><span>目标设备</span><select id="linkTarget"></select></label>
        <label class="field"><span>打开网页</span><input id="linkUrl" type="url" placeholder="https://www.bilibili.com"></label>
        <div class="sheet-actions"><button class="solid" id="linkSendUrl">在手机打开</button></div>
        <label class="field"><span>通知 / 交给晚晚的文字</span><textarea id="linkMessage" rows="3" placeholder="例如：提醒我下班带伞"></textarea></label>
        <div class="sheet-actions"><button class="ghost" id="linkSendNotify">只显示通知</button><button class="solid" id="linkSendPrompt">交给手机晚晚</button></div>
        <div class="link-history-head"><b>最近任务</b><button class="ghost mini" id="linkClearHistory">清空</button></div>
        <div id="linkHistory"></div>
      ` : link.linkSupported ? `
        <b class="set-subtitle">1. 连接电脑</b>
        <p class="sheet-sub" id="linkTrustedHint">已配对过的电脑不需要 6 位配对码，直接点“免码连接”即可。换到新的 Wi-Fi 也能连，只要两台设备还在同一网段。</p>
        <div id="linkTrustedList"></div>
        <div class="sheet-actions"><button class="ghost" id="linkDiscover">查找同一网络的电脑</button></div>
        <details class="link-fold" id="linkManualFold">
          <summary>没找到电脑？用 IP + 6 位配对码连接</summary>
          <p class="sheet-sub">首次连接或换了新电脑时使用。电脑在“更多 → 设备互联”里生成 6 位配对码。</p>
          <div class="link-host-row">
            <label class="field"><span>电脑地址</span><input id="linkHost" placeholder="如 192.168.1.20 或 100.x.x.x" autocapitalize="off" autocorrect="off" spellcheck="false"></label>
            <label class="field link-port"><span>端口</span><input id="linkPort" type="number" min="1" max="65535" value="47820"></label>
          </div>
          <label class="field"><span>6 位配对码</span><input id="linkCode" inputmode="numeric" maxlength="6" placeholder="电脑上生成"></label>
          <div class="sheet-actions"><button class="solid" id="linkPairSubmit">配对并连接</button></div>
        </details>
        <p class="sheet-sub" id="linkPhoneError"></p>
        <div class="link-phone-state"><span id="linkPhoneState">未连接</span><button class="ghost mini" id="linkUnpair">解除配对</button></div>
        <b class="set-subtitle">2. 让电脑执行任务</b>
        <label class="field"><span>在电脑打开网页</span><input id="linkPcUrl" type="url" placeholder="https://www.bilibili.com"></label>
        <div class="sheet-actions"><button class="solid" id="linkSendPcUrl">打开电脑浏览器</button></div>
        <label class="field"><span>电脑通知</span><textarea id="linkPcMessage" rows="3" placeholder="发一条通知到电脑"></textarea></label>
        <div class="sheet-actions"><button class="solid" id="linkSendPcNotify">发送电脑通知</button></div>
        <p class="sheet-sub">退到后台后由原生前台服务保持连接。被系统强行停止、限制自启动或省电回收后，需要重新打开 App；小米手机请允许自启动并将省电策略设为无限制。</p>
      ` : '<p class="sheet-sub">普通浏览器没有原生后台连接能力，请使用安卓 App 或 Windows 桌面版。</p>'}
    </div>
  `, 'settings-sheet full-sheet link-sheet');
  linkPanelOpen = true;
  bindLinkPanel();
  renderLinkPanel();
  if (isElectron) {
    link.desktopLink('status').then(s => { if (linkPanelOpen) { linkSnapshot = s; renderLinkPanel(); } });
    if (!linkUnsubDesktop) linkUnsubDesktop = link.onDesktopUpdate(s => {
      linkSnapshot = s;
      if (linkPanelOpen) renderLinkPanel();
      else if (linkMirrorViewer) linkMirrorViewer.updateControl(linkDeviceControl(linkMirrorDevice));
    });
    if (!linkUnsubMirror) linkUnsubMirror = link.onDesktopMirror(m => {
      if (!m?.deviceId) return;
      const list = Array.isArray(linkSnapshot?.mirrors) ? [...linkSnapshot.mirrors] : [];
      const idx = list.findIndex(x => x.deviceId === m.deviceId);
      if (m.removed) { if (idx >= 0) list.splice(idx, 1); }
      else if (idx >= 0) list[idx] = { ...list[idx], ...m };
      else list.push(m);
      if (linkSnapshot) linkSnapshot = { ...linkSnapshot, mirrors: list };
      if (linkMirrorViewer && m.deviceId === linkMirrorDevice) linkMirrorViewer.update(m);
      if (linkPanelOpen) renderLinkMirrorCard();
    });
    if (!linkUnsubPcScreen) linkUnsubPcScreen = link.onDesktopPcScreen(session => {
      handlePcScreenMessage(session);
    });
  } else if (!linkUnsubPhone) {
    linkUnsubPhone = link.onPhoneUpdate(s => {
      if (s && s.connected === false && linkPcViewer) {
        const viewer = linkPcViewer;
        linkPcViewer = null;
        linkPcDevice = '';
        linkPcScreen = null;
        linkPcGeneration++;
        // 已断线，关闭钩子不再发送停止任务。
        try { viewer.close(); } catch {}
      }
      if (!linkPanelOpen) return;
      linkSnapshot = s; renderLinkPanel();
    });
    setTimeout(() => {
      if (!linkPanelOpen) return;
      linkSnapshot = link.phoneStatus(); renderLinkPanel();
    }, 400);
  }
}

/** 电脑转发来的文字：只消费一次，并复用现有聊天/模型链路。 */
async function consumeLinkPrompt() {
  if (PET_ONLY || linkPendingPromptBusy) return;
  const p = link.takePendingPrompt();
  if (!p || !p.text) return;
  linkPendingPromptBusy = true;
  try {
    link.clearPendingPrompt(p.id);
    if (!document.querySelector('.chat-sheet')) openChat();
    setTimeout(() => sendToHer(p.text), 350);
  } finally {
    setTimeout(() => { linkPendingPromptBusy = false; }, 1200);
  }
}

window.__wanwanLinkResume = () => { setTimeout(consumeLinkPrompt, 300); };
window.__wanwanLinkPrompt = () => { setTimeout(consumeLinkPrompt, 120); };
window.__wanwanPcControlResult = msg => {
  linkPcViewer?.handleResult?.(msg);
};

let codeWorkspaceLoader = null;
function ensureCodeWorkspace() {
  if (!DESKTOP_APP) return Promise.reject(new Error('代码工作区仅支持桌面主窗口'));
  if (window.WanwanCodeWorkspace) return Promise.resolve(window.WanwanCodeWorkspace);
  if (codeWorkspaceLoader) return codeWorkspaceLoader;
  codeWorkspaceLoader = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'assets3d/code-workspace.js?v=3';
    script.async = true;
    script.onload = () => {
      if (window.WanwanCodeWorkspace) resolve(window.WanwanCodeWorkspace);
      else reject(new Error('代码工作区初始化失败'));
    };
    script.onerror = () => { codeWorkspaceLoader = null; reject(new Error('代码工作区资源加载失败')); };
    document.head.appendChild(script);
  });
  return codeWorkspaceLoader;
}
window.ensureCodeWorkspace = ensureCodeWorkspace;
window.__wwCodeToast = message => toast(String(message || ''));
window.__wwCreationToast = message => toast(String(message || ''));
window.__wwCodeSendToChat = text => {
  if (!document.querySelector('.chat-sheet')) openChat();
  setTimeout(() => sendToHer(String(text || '')), 320);
};
async function openCodeWorkspace() {
  closeSheet();
  try {
    const workspace = await ensureCodeWorkspace();
    await workspace.show({
      notify: message => toast(String(message || '')),
      sendToHer: text => window.__wwCodeSendToChat(text),
    });
  } catch (err) {
    toast(String(err && err.message || err));
  }
}
window.__wwOpenCodeWorkspace = openCodeWorkspace;

// 「更多」弹层的行卡片：设置页改成 SETTINGS_PANES 面板时这四个辅助函数被误删，
// openMore 里仍在调用，点「更多」会直接 ReferenceError（手机上表现为点了没反应），这里补回。
function menuRow(act, icon, title, sub) {
  return `<button class="menu-row" data-act="${act}">
      <i class="menu-ico">${ICON[icon] || ICON.plus}</i>
      <span class="menu-txt"><b>${esc(title)}</b><span>${esc(sub)}</span></span>
      <i class="menu-chev">${ICON.chevronR}</i>
    </button>`;
}

function nextReminderText() {
  if (!store.get('remindOn', true)) return '每日提醒已关闭';
  const list = upcoming();
  const ones = ONE_SHOTS.length;
  const base = list.length ? `下一条 ${list[0].t} · ${list[0].title}` : '今天没有更多提醒';
  return ones ? `${base} · 还有 ${ones} 个一次性提醒` : base;
}

function mediaMenuText() {
  if (!mediaWatch.watchEnabled()) return '未开启 · 一起听歌、看剧';
  const cur = mediaWatch.currentMediaState();
  if (cur && cur.active && cur.media && cur.media.state === 'playing') return `正在听《${cur.media.title}》`;
  return '已开启 · 现在没在播放';
}

function creationsMenuText() {
  const n = creations.listCreations().length;
  return n ? `${n} 件她自己写的小东西` : '还空着';
}

function openBackupSheet() {
  openSheet('数据备份', `
    <div class="set-block">
      <b>导出全部数据</b>
      <p class="sheet-sub">包含聊天、记忆、知识库、创作柜、外观、提醒与片源配置。API Key、Token 等敏感字段会被清空，不会写进备份文件。</p>
      <div class="sheet-actions"><button class="ghost" id="bkExport">导出备份文件</button></div>
      <p class="tiny" id="bkExportInfo"></p>
    </div>
    <div class="set-block">
      <b>从备份恢复</b>
      <p class="sheet-sub">合并：只补上本机没有的内容；覆盖：用备份里的同名项替换本机内容。两种模式都不会删除备份里没有的现有数据。</p>
      <input type="file" id="bkFile" accept="application/json,.json" class="ww-bk-file">
      <div class="sheet-actions ww-bk-modes">
        <label class="tiny"><input type="radio" name="bkMode" value="merge" checked> 合并</label>
        <label class="tiny"><input type="radio" name="bkMode" value="replace"> 覆盖</label>
      </div>
      <div class="sheet-actions"><button class="ghost" id="bkImport">开始恢复</button></div>
      <p class="tiny" id="bkMsg"></p>
    </div>
  `, 'backup-sheet');
  const info = $('#bkExportInfo');
  const msg = $('#bkMsg');
  $('#bkExport').onclick = async () => {
    try {
      const appVersion = document.querySelector('meta[name="app-version"]')?.content || '';
      const data = await backupRestore.exportAll(appVersion);
      const dbCount = Object.values(data.indexedDB || {}).reduce((n, stores) =>
        n + Object.values(stores || {}).reduce((m, rows) => m + (rows ? rows.length : 0), 0), 0);
      backupRestore.downloadBackup(data, `晚晚备份-${new Date().toISOString().slice(0, 10)}.json`);
      if (info) info.textContent = `已导出 ${Object.keys(data.localStorage).length} 项本机设置 / 记录、${dbCount} 条知识库与素材，脱敏字段 ${data.redactedFields.length} 类。`;
      toast('备份文件已开始下载');
    } catch (err) {
      toast('导出失败：' + (err && err.message || err));
    }
  };
  $('#bkImport').onclick = async () => {
    const file = $('#bkFile')?.files?.[0];
    if (!file) { toast('先选一个备份文件'); return; }
    if (!confirm('恢复会写入本机数据。建议先导出当前数据做保险，确定继续吗？')) return;
    const mode = $('input[name="bkMode"]:checked')?.value || 'merge';
    try {
      const data = await backupRestore.readBackupFile(file);
      const r = await backupRestore.importAll(data, mode);
      if (msg) msg.textContent = `恢复完成：写入 ${r.localStorage} 项本机数据、${r.indexedDB} 条 IndexedDB 记录（${mode === 'merge' ? '合并' : '覆盖'}模式）。重启晚晚后生效。`;
      toast('恢复完成，建议重启晚晚');
    } catch (err) {
      if (msg) msg.textContent = '恢复失败：' + (err && err.message || err);
      toast('恢复失败：' + (err && err.message || err));
    }
  };
}

function openMore() {
  const quick = [
    menuRow('remind', 'bell', '提醒与时间表', nextReminderText()),
    menuRow('media', 'music', '陪伴 · 听歌看剧', mediaMenuText()),
    menuRow('creations', 'box', '晚晚的柜子', creationsMenuText()),
  ];
  if (!DESKTOP_APP) quick.push(menuRow('mini', 'window', '小窗模式', '收起成小窗，只留「今天」'));
  openSheet('更多', `
    <div class="menu-group">
      <p class="menu-group-title">常用</p>
      <div class="menu-card">${quick.join('')}</div>
    </div>
    <div class="switch-row">
      <div><b>自主学习</b><span>允许晚晚把聊天和网页里有价值的内容自己存进知识库。关掉后她只能查看、清理，不能再添加；你在设置里手动添加不受影响。</span></div>
      <label class="switch"><input type="checkbox" id="kbAutoSwitch" ${kbAutoLearnEnabled() ? 'checked' : ''}><i></i></label>
    </div>
    <div class="switch-row">
      <div><b>写小游戏</b><span>允许晚晚用 send_file 给你写 HTML5 小游戏。写一个要输出几千 token，聊天里也容易顺嘴触发；关着她就不会写，也不会主动提。</span></div>
      <label class="switch"><input type="checkbox" id="gameWriteSwitch" ${gameWriteEnabled() ? 'checked' : ''}><i></i></label>
    </div>
    <div class="sheet-actions col">
      <button class="ghost" id="openSettings">设置 · 模型 / 知识库 / 语音 / 外观 / 记忆 / 桌面模式</button>
      <button class="ghost" id="openBackup">数据备份 · 导出 / 恢复</button>
      ${DESKTOP_APP ? '<button class="ghost" id="openCodeWorkspace">代码工作区 · 和晚晚一起改项目</button>' : ''}
      <button class="ghost" id="openDeviceLink">设备互联 · 手机 ↔ 电脑</button>
      <button class="ghost" id="openMedia">陪伴 · 一起听歌 / 看剧</button>
      <button class="ghost" id="openCreations">📦 晚晚的柜子 · 她自己写的小游戏/故事</button>
      <button class="ghost" id="resetPos">把她放回原位</button>
      <button class="ghost" id="clearCache">清空今天的提醒状态</button>
    </div>
    <details class="about-fold">
      <summary>关于晚晚</summary>
      <div class="about">
        <p>22 岁的插画师，住在你的手机里。会换衣服、会闹脾气，也会准时叫你下班睡觉。</p>
        <p class="tiny">3D 模式下：滚轮 / 双指捏合缩放，Shift+拖拽 / 双指横拖转身，双击复位视角。</p>
        <p class="tiny">3D 形象 "Alina Ip, realistic Asian woman (Animated)" by Jungle Jim，Sketchfab，CC BY 4.0；本地渲染。2D 插画为 AI 生成。默认本地规则回复；在设置里填入你自己的 AI 接口后才会联网，对话只发往你填的接口。</p>
      </div>
    </details>
  `, 'more-sheet');
  // 行卡片点击必须在这里重新绑：openSheet 会重建 sheetBody 的 innerHTML
  $$('#sheetBody .menu-row').forEach(b => {
    b.onclick = () => {
      const act = b.dataset.act || '';
      if (act === 'remind') { openSchedule(); return; }
      if (act === 'media') { openMediaSheet(); return; }
      if (act === 'creations') { creations.openCreationsSheet(openSheet); return; }
      if (act === 'mini') { closeSheet(); setMini(true); }
    };
  });
  // 注意：声音开关在设置页（#soundSwitch 只在 openSettings 里），这里不能再绑，否则取到 null 抛错、
  // 后面所有按钮的 onclick 都绑不上（表现为弹层能开但点哪都没反应）。
  $('#kbAutoSwitch').onchange = e => {
    store.set('kbAutoLearn', e.target.checked);
    toast(e.target.checked ? '自主学习已开启，她可以自己积累知识了' : '自主学习已关闭，她不能再自己添加知识了');
  };
  $('#gameWriteSwitch').onchange = e => {
    store.set('gameWrite', e.target.checked);
    // 立即把开关状态同步给安卓后台，后台语音/通知的人设提示词也会随之增减写游戏段落
    syncNativePersona();
    toast(e.target.checked ? '写小游戏已开启，你开口让她写她才会写' : '写小游戏已关闭，写游戏相关的提示词也已省掉');
  };
  $('#openSettings').onclick = openSettings;
  $('#openBackup').onclick = openBackupSheet;
  const codeBtn = $('#openCodeWorkspace');
  if (codeBtn) codeBtn.onclick = openCodeWorkspace;
  $('#openDeviceLink').onclick = openDeviceLink;
  $('#openMedia').onclick = openMediaSheet;
  $('#openCreations').onclick = () => creations.openCreationsSheet(openSheet);
  $('#resetPos').onclick = () => {
    store.set('pos', { dx: 0, dy: 0 });
    petPos.dx = 0; petPos.dy = 0;
    $('#pet').style.setProperty('--dx', '0px');
    $('#pet').style.setProperty('--dy', '0px');
    toast('回到原位了');
  };
  $('#clearCache').onclick = () => { store.set('fired', {}); toast('已清空今天的提醒记录'); };
}

boot().then(takePendingChat);

// ---------- postMessage 监听：接住晚晚写的 HTML5 游戏回传结果 ----------
// 一次性注册（boot 之后、模块末尾），游戏 iframe 里调 parent.postMessage({type:'game-result', score, name}) 就会落到这里
// 加了"是否有游戏遮罩在跑"的作用域守卫（经验：避免污染其他聊天场景），只在 creations.js 创建的 game-preview-mask 存在时才响应
window.addEventListener('message', ev => {
  const data = ev.data;
  if (!data || typeof data !== 'object' || data.type !== 'game-result') return;
  // 作用域守卫：只在有游戏遮罩（creations.openHtmlGame 创建的）时响应
  if (!document.querySelector('.game-preview-mask')) return;
  const score = Number(data.score);
  const name = String(data.name || '小游戏');
  if (!Number.isFinite(score)) return; // 非法分数不响应

  // 关闭游戏遮罩（让用户看到聊天窗口里晚晚的回应）；统一走 closeHtmlGame，收掉返回键监听和历史记录
  creations.closeHtmlGame();

  // 自动把用户分数说出来，触发晚晚的 AI 回应链路
  const text = `我在你写的${name}里拿了${score}分！`;
  // sendToHer 是内部 async 函数，这里 fire-and-forget（不要 await，消息发出去就行）
  sendToHer(text).catch(() => {
    // sendToHer 失败（比如没配 AI）时兜底：本地说一句话
    addMsg(text, 'me');
    addMsg(`哇 ${score} 分……不错嘛。`, 'her');
    say('哇 不错嘛。', 'happy', 3000, { noVoice: true });
  });
});
