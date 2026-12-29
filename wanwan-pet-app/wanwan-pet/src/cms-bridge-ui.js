// 片源解析桥 · 前端 UI 模块
//
// 作用：把「电脑端自建解析桥」和「大肥鱼片源」接起来。
//   · 桌面端：从托盘菜单启动桥服务，这里读取状态并给出手机端可用的地址；
//   · 手机端：地址由设备互联的发现结果自动带出（电脑端 announce 报文里中继），
//     也可手动填；桌面端直接读本机桥状态；
//   · 清单导入时发现的 csp_ 爬虫插件源：列出来，由用户决定是否挂到桥上。
//
// 与 cms-source.js 的关系：bridge 协议已由 cms-source.js 实现（type='bridge'），
// 本模块只负责 UI 与地址拼接，不改动解析逻辑。
import { isElectron } from './platform.js';

const PLUGIN_STORE_KEY = 'wwp-cms-plugins';   // 最近一次导入发现的插件源
const BRIDGE_URL_KEY = 'wwp-cms-bridge-url';  // 上次填写/自动获取成功的解析桥地址
const PEER_HOST_KEY = 'wwp-cms-bridge-peer-host'; // 设备互联最近一次发现的电脑 IP（换网络时作候选）

/** 解析桥默认端口；桌面端 cms-bridge-manager 固定用它启动，不会顺延。 */
export const DEFAULT_BRIDGE_PORT = 8899;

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

// ---------- 自动获取解析桥地址 ----------
// 背景：设备互联已经能靠「电脑端 announce + /24 扫描」自动找到电脑，解析桥没必要再让人手填 IP。
// 地址来源按可靠性排序：桌面端本机状态 → 上次成功地址（先验证）→ 发现报文中继的 bridgeUrl
// → 发现到的电脑 IP + 桥默认端口（再验证）。任何候选都要过 /v1/health 才写入，避免填进死地址。

/** 记住设备互联最近一次发现的电脑 IP，片源面板可用它直接拼桥地址。 */
export function saveBridgePeer(host) {
  try {
    const v = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (v) localStorage.setItem(PEER_HOST_KEY, v);
  } catch {}
}

export function loadBridgePeer() {
  try { return String(localStorage.getItem(PEER_HOST_KEY) || '').trim(); } catch { return ''; }
}

function hostOfUrl(u) {
  try { return new URL(u).hostname || ''; } catch { return ''; }
}

/**
 * 发现结果 → 桥地址。
 * 注意：row.port 是设备互联的 TCP 端口（被占用会顺延到 47826 等），**不能**当桥端口用；
 * 桥端口固定 8899，可靠地址由电脑端通过 bridgeUrl 中继。
 */
export function bridgeUrlFromRow(row) {
  if (!row) return '';
  const relayed = String(row.bridgeUrl || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(relayed)) return relayed;
  const host = String(row.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  if (!host) return '';
  return `http://${host}:${DEFAULT_BRIDGE_PORT}`;
}

/** 设备互联发现到电脑时顺手记下桥地址：有中继用中继，没有就只记 IP。 */
export function saveDiscoveredBridge(row) {
  if (!row) return '';
  const relayed = String(row.bridgeUrl || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(relayed)) {
    saveBridgeUrl(relayed);
    const h = hostOfUrl(relayed);
    if (h) saveBridgePeer(h);
    return relayed;
  }
  const host = String(row.host || '').trim();
  if (host) saveBridgePeer(host);
  return '';
}

/** 校验桥地址是否真的可用：/v1/health 必须返回 ok + sites 数组。 */
export async function checkBridgeUrl(base, timeoutMs = 2500, fetchImpl = null) {
  const b = String(base || '').trim().replace(/\/+$/, '');
  if (!b || !/^https?:\/\//i.test(b)) return false;
  const doFetch = fetchImpl || (typeof fetch === 'function' ? fetch : null);
  if (!doFetch) return false;
  const ctl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => { try { ctl.abort(); } catch {} }, timeoutMs) : null;
  try {
    const res = await doFetch(b + '/v1/health', ctl ? { signal: ctl.signal, cache: 'no-store' } : { cache: 'no-store' });
    const j = await res.json();
    return !!(j && j.ok && Array.isArray(j.sites));
  } catch { return false; }
  finally { if (timer) clearTimeout(timer); }
}

/**
 * 自动获取解析桥地址。
 * @param deps 可注入依赖（便于测试）：{ bridgeStatus, discoverWide, scan, phoneStatus, check }
 * @param opts { force: true } 跳过缓存地址、重新走一遍发现（「自动获取」按钮用）
 * @returns { url, source }；找不到时 url 为空并给 reason
 */
export async function autoDetectBridgeUrl(deps = {}, opts = {}) {
  const check = deps.check || checkBridgeUrl;
  const getStatus = deps.bridgeStatus || bridgeStatus;
  const force = !!opts.force;

  // ① 桌面端：桥跑在本机，状态里直接带局域网地址
  try {
    const st = await getStatus();
    if (st && st.running) {
      const urls = Array.isArray(st.urls) ? st.urls : [];
      const url = urls.find(u => !/127\.0\.0\.1|localhost/.test(u)) || urls[0] || '';
      if (url && await check(url)) {
        saveBridgeUrl(url);
        return { url, source: 'desktop' };
      }
    }
  } catch {}

  // ② 上次成功的地址：换网络后 IP 可能变，先快速验证，通就不必再发现
  const cached = loadBridgeUrl();
  if (!force && cached && await check(cached)) return { url: cached, source: 'cache' };

  // ③ 复用设备互联的发现链路（异步桥，不阻塞 WebView 主线程）
  const rows = [];
  const seen = new Set();
  const pushRow = r => {
    if (!r || !r.host) return;
    const k = String(r.host);
    if (seen.has(k)) return;
    seen.add(k);
    rows.push(r);
  };
  try {
    const wide = deps.discoverWide ? await deps.discoverWide() : null;
    for (const r of (wide && Array.isArray(wide.devices) ? wide.devices : [])) pushRow(r);
    if (!rows.length && deps.scan) {
      const s = await deps.scan();
      for (const r of (s && Array.isArray(s.devices) ? s.devices : [])) pushRow(r);
    }
  } catch {}
  // 互联面板上次发现的电脑 IP / 原生层缓存的上次地址，都作为候选，无需再广播
  if (loadBridgePeer()) pushRow({ host: loadBridgePeer() });
  try {
    const stt = deps.phoneStatus ? deps.phoneStatus() : null;
    if (stt && stt.lastPeerIp) pushRow({ host: stt.lastPeerIp });
  } catch {}

  const candidates = [];
  for (const row of rows) {
    const b = bridgeUrlFromRow(row);
    if (b && !candidates.includes(b)) candidates.push(b);
  }
  if (force && cached && !candidates.includes(cached)) candidates.push(cached);

  for (const b of candidates.slice(0, 8)) {
    if (await check(b)) {
      saveBridgeUrl(b);
      const h = hostOfUrl(b);
      if (h) saveBridgePeer(h);
      return { url: b, source: 'discovery' };
    }
  }
  return { url: '', reason: candidates.length ? 'bridge-unreachable' : 'no-peer' };
}
