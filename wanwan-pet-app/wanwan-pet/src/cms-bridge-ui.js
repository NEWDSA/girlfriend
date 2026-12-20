// 片源解析桥 · 前端 UI 模块
//
// 作用：把「电脑端自建解析桥」和「晚晚片源」接起来。
//   · 桌面端：从托盘菜单启动桥服务，这里读取状态并给出手机端可用的地址；
//   · 手机端 / 网页端：手动填桥地址，把桥上的站点加成片源；
//   · 清单导入时发现的 csp_ 爬虫插件源：列出来，由用户决定是否挂到桥上。
//
// 与 cms-source.js 的关系：bridge 协议已由 cms-source.js 实现（type='bridge'），
// 本模块只负责 UI 与地址拼接，不改动解析逻辑。
import { isElectron } from './platform.js';

const PLUGIN_STORE_KEY = 'wwp-cms-plugins';   // 最近一次导入发现的插件源
const BRIDGE_URL_KEY = 'wwp-cms-bridge-url';  // 上次填写/测试通过的解析桥地址

/** 读取上次使用的桥地址（换面板/重启后仍保留，手机端不用每次重填）。 */
export function loadBridgeUrl() {
  try { return String(localStorage.getItem(BRIDGE_URL_KEY) || '').trim(); } catch { return ''; }
}

/** 记住桥地址；传空字符串表示清除。 */
export function saveBridgeUrl(url) {
  try {
    const v = String(url || '').trim();
    if (v) localStorage.setItem(BRIDGE_URL_KEY, v);
    else localStorage.removeItem(BRIDGE_URL_KEY);
  } catch {}
}

/** 保存最近一次导入发现的插件源，供「挂到解析桥」使用。 */
export function saveDetectedPlugins(list) {
  try {
    const arr = Array.isArray(list) ? list.slice(0, 200) : [];
    localStorage.setItem(PLUGIN_STORE_KEY, JSON.stringify(arr));
  } catch {}
}

/** 读取最近一次导入发现的插件源。 */
export function loadDetectedPlugins() {
  try {
    const arr = JSON.parse(localStorage.getItem(PLUGIN_STORE_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch { return []; }
}

/** 桥服务地址 → 某个站点的完整地址（站点标识放路径，不放 query）。 */
export function bridgeSiteUrl(base, key) {
  const b = String(base || '').trim().replace(/\/+$/, '');
  const k = String(key || '').trim();
  if (!b || !k) return '';
  return `${b}/site/${encodeURIComponent(k)}/`;
}

/** 桌面端：读取桥服务状态。返回 null 表示当前不在桌面端。 */
export async function bridgeStatus() {
  if (!isElectron || !window.wanwanDesktop?.cmsBridge) return null;
  try {
    return await window.wanwanDesktop.cmsBridge.status();
  } catch { return null; }
}

/** 桌面端：启动 / 停止桥服务。 */
export async function bridgeToggle(running) {
  if (!isElectron || !window.wanwanDesktop?.cmsBridge) return { ok: false, error: 'unsupported' };
  try {
    return running
      ? await window.wanwanDesktop.cmsBridge.stop()
      : await window.wanwanDesktop.cmsBridge.start();
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  }
}

/**
 * 把插件源挂到解析桥：每个插件对应桥上的一个站点标识。
 * @param base  桥服务根地址，如 http://192.168.1.10:8899
 * @param items [{ key, name }]，key 为桥上的站点标识
 * @param addSource (name, api, opts) => { ok, error }  —— 复用 cms-source.addSource
 */
export function attachPluginsToBridge(base, items, addSource) {
  const out = { ok: true, added: 0, skipped: 0, failed: [] };
  for (const it of items || []) {
    const key = String(it && it.key || '').trim();
    if (!key) continue;
    const url = bridgeSiteUrl(base, key);
    if (!url) { out.failed.push({ name: it.name, error: '地址无效' }); continue; }
    const r = addSource(String(it.name || key).slice(0, 30), url, { type: 'bridge' });
    if (r && r.ok) out.added++;
    else if (r && r.error === '这个地址已经加过了') out.skipped++;
    else out.failed.push({ name: it.name, error: (r && r.error) || '添加失败' });
  }
  if (out.failed.length) out.ok = false;
  return out;
}
