import * as nvoice from './native-voice.js';
import { nativeBridge } from './platform.js';

function eventText(s) {
  const map = {
    idle: '还没有收到来电',
    armed: '已就绪，等待响铃',
    'missing-phone-permission': '缺少电话状态权限',
    'answer-requested-telecom': '已请求系统接听，实际结果以电话界面为准',
    'answer-unavailable': '系统接听接口未成功，请检查权限和厂商后台限制',
  };
  return map[s] || s || '未知';
}

/** 设置页里的系统电话卡片；只在安卓新桥存在时由 main.js 取消 hidden。 */
export function phoneSettingsHtml() {
  return `
    <div class="switch-row">
      <div><b>接入系统通话界面</b><span>让大肥鱼的网络通话出现在 Telecom/蓝牙通话控制中；不是 SIM 拨号，兼容情况因手机而异。</span></div>
      <label class="switch"><input type="checkbox" id="telecomSwitch"><i></i></label>
    </div>
    <div class="switch-row">
      <div><b>SIM 来电自动代接（实验）</b><span>响铃后尝试接听普通电话。第三方 App 通常听不到对方、不能替她对话，也不能内录蜂窝通话；不会读取来电号码。</span></div>
      <label class="switch"><input type="checkbox" id="simAnswerSwitch"><i></i></label>
    </div>
    <p class="sheet-sub" id="phoneSystemStatus">正在读取电话权限…</p>
    <div class="sheet-actions">
      <button class="ghost" id="phonePermissionBtn">授予电话权限</button>
      <button class="ghost" id="phoneAppDetailsBtn">后台运行 / 应用设置</button>
    </div>`;
}

export function initPhoneSettings() {
  const root = document.querySelector('#phoneSystemBlock');
  if (!root) return;
  const status = nvoice.phoneSystemStatus();
  if (!status || status.ok === false && status.error === 'phone-system-unavailable') {
    root.hidden = true;
    return;
  }
  root.hidden = false;
  const telecom = document.querySelector('#telecomSwitch');
  const sim = document.querySelector('#simAnswerSwitch');
  const text = document.querySelector('#phoneSystemStatus');
  const permit = document.querySelector('#phonePermissionBtn');
  const details = document.querySelector('#phoneAppDetailsBtn');
  if (telecom) {
    telecom.checked = status.telecomOn === true;
    telecom.disabled = status.telecomSupported === false;
    telecom.onchange = () => {
      const r = nvoice.setTelecomIntegration(telecom.checked);
      if (!r || r.ok === false) telecom.checked = !telecom.checked;
      refresh();
    };
  }
  if (sim) {
    sim.checked = !!status.on;
    sim.onchange = () => {
      const on = sim.checked;
      if (on && status.canTryAnswer === false) nvoice.requestPhonePermissions();
      const r = nvoice.setSimAutoAnswer(on);
      if (!r || r.ok === false) sim.checked = !on;
      setTimeout(refresh, 500);
    };
  }
  if (permit) permit.onclick = () => nvoice.requestPhonePermissions();
  if (details) details.onclick = () => {
    try { nativeBridge.openSettings('app-details'); } catch {}
  };
  function refresh() {
    const s = nvoice.phoneSystemStatus();
    if (!text || !s || s.ok === false) return;
    const missing = [];
    if (s.answerSupported === false) missing.push('当前系统版本不支持接口代接');
    else if (!s.answerPermission) missing.push('接听电话');
    if (!s.phonePermission) missing.push('电话状态');
    text.textContent = (missing.length ? '待处理：' + missing.join('、') + '。' : '电话权限已授予。')
      + ' 最近状态：' + eventText(s.lastEvent)
      + '。蜂窝通话声音桥接：不支持；录音仅适用于大肥鱼 App 内通话。';
  }
  refresh();
  window.__wanwanPhonePermissions = refresh;
}
