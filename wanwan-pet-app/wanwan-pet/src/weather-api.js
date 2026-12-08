// 天气驱动：默认 Open-Meteo（免 key、支持 CORS），API 地址可在设置里改。
// 位置来源两种：GPS（安卓用 @capacitor/geolocation）/ 手动搜索城市。
import { Geolocation } from '@capacitor/geolocation';

const DEFAULT_FORECAST = 'https://api.open-meteo.com/v1/forecast';
const DEFAULT_GEO = 'https://geocoding-api.open-meteo.com/v1/search';
// 反向地理编码：GPS 坐标 → 城市名。BigDataCloud 免费、免 key、支持 CORS。
const DEFAULT_REVERSE = 'https://api.bigdatacloud.net/data/reverse-geocode-client';
const PREFIX = 'wwx-';

const get = (k, d) => {
  try { const v = localStorage.getItem(PREFIX + k); return v == null ? d : JSON.parse(v); }
  catch { return d; }
};
const set = (k, v) => {
  try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); } catch {}
};

export const DEFAULT_CONFIG = {
  enabled: true,
  mode: 'gps',            // gps | city
  forecastUrl: DEFAULT_FORECAST,
  geoUrl: DEFAULT_GEO,
  reverseUrl: DEFAULT_REVERSE,
  city: null,
};

export function getConfig() {
  return { ...DEFAULT_CONFIG, ...get('config', {}) };
}

export function saveConfig(patch) {
  const c = { ...getConfig(), ...patch };
  set('config', c);
  set('cache', null);
  return c;
}

export function getCached() {
  const c = get('cache', null);
  return c && Date.now() - c.at < 15 * 60 * 1000 ? c.data : null;
}

export async function searchCity(name) {
  if (!name || name.length < 2) return [];
  const cfg = getConfig();
  const base = cfg.geoUrl || DEFAULT_GEO;
  const r = await fetchWithTimeout(`${base}?name=${encodeURIComponent(name)}&count=8&language=zh&format=json`);
  if (!r.ok) throw new Error('城市搜索失败：HTTP ' + r.status);
  const j = await r.json();
  return (j.results || []).map(x => ({
    name: x.name, admin1: x.admin1, country: x.country,
    lat: x.latitude, lon: x.longitude,
    timezone: x.timezone || 'auto',
  }));
}

// 系统原生定位（WebView 自带）优先：Capacitor Geolocation 插件在部分 Android 16
// 设备（如小米 15 Ultra）上会返回 "location unavailable"，但 navigator.geolocation 正常。
function nativeLocate(timeout = 12000) {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) { reject(new Error('无系统定位')); return; }
    let done = false;
    const timer = setTimeout(() => {
      if (done) return; done = true; reject(new Error('系统定位超时'));
    }, timeout + 500);
    try {
      navigator.geolocation.getCurrentPosition(
        pos => {
          if (done) return; done = true; clearTimeout(timer);
          resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude });
        },
        err => {
          if (done) return; done = true; clearTimeout(timer);
          reject(new Error('系统定位失败：' + (err && err.message ? err.message : err?.code)));
        },
        { enableHighAccuracy: false, timeout, maximumAge: 60000 }
      );
    } catch (e) { if (!done) { done = true; clearTimeout(timer); reject(e); } }
  });
}

// 坐标反查城市名：同一坐标缓存 7 天，失败不阻断天气（退回「当前位置」）
// 反向地理编码：国内网络屏蔽 Nominatim (OSM)，只用 BigDataCloud
// 返回 { title: '街道名/区', addr: '省 市 区 街道' }
async function reverseGeocode(lat, lon) {
  const key = `rev3-${Number(lat).toFixed(3)}-${Number(lon).toFixed(3)}`;
  const cached = get(key, null);
  if (cached && cached.title && cached.addr && Date.now() - cached.at < 7 * 24 * 60 * 60 * 1000) return { title: cached.title, addr: cached.addr };

  const cfg = getConfig();
  const base = cfg.reverseUrl || DEFAULT_REVERSE;
  try {
    const r = await fetchWithTimeout(`${base}?latitude=${lat}&longitude=${lon}&localityLanguage=zh`, 5000);
    if (!r.ok) return null;
    const j = await r.json();
    // 从 localityInfo.administrative 取最细一级的名称（街道/区）
    const admin = j.localityInfo?.administrative || [];
    // 按 order 倒序排，最细的排最前面
    const sortedAdmin = [...admin].sort((a, b) => (b.order || 0) - (a.order || 0));
    const street = sortedAdmin.find(a => a.adminLevel >= 8 && a.adminLevel <= 10)?.name || '';
    const district = sortedAdmin.find(a => a.adminLevel >= 6 && a.adminLevel <= 7)?.name || j.locality || '';
    const city = j.city || j.locality || '';
    const prov = j.principalSubdivision || '';
    // title：优先街道，其次区，再其次市
    const title = street || district || city || '当前位置';
    // addr：完整地址，按 adminLevel 从粗到细拼接，去重
    const addrParts = [prov, city, district, street].filter(Boolean);
    const unique = [];
    for (const p of addrParts) { if (p && p !== unique[unique.length - 1]) unique.push(p); }
    const addr = unique.join(' ');
    if (title && addr) {
      set(key, { title, addr, at: Date.now() });
      return { title, addr };
    }
    return null;
  } catch (e) { return null; }
}

export async function locate() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'auto';
  let p = null;
  // 1) 首选系统 WebView 定位
  try { p = await nativeLocate(); } catch (e) { /* 继续试 Capacitor 插件 */ }
  // 2) 回退 Capacitor 定位插件
  if (!p) {
    try {
      const perm = await Geolocation.requestPermissions();
      const granted = perm.location || perm.coarseLocation;
      if (granted === 'granted' || granted === 'prompt') {
        const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: false, timeout: 12000 });
        p = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      }
    } catch (e) { /* 插件也失败，继续往下 */ }
  }
  if (!p) throw new Error('定位不可用');
  const rev = await reverseGeocode(p.lat, p.lon);
  const title = rev?.title || '当前位置';
  const addr = rev?.addr || '';
  return { lat: p.lat, lon: p.lon, timezone: tz, name: title, title, addr };
}

export async function getLocation() {
  const cfg = getConfig();
  if (cfg.mode === 'city') return cfg.city || null;
  try { return await locate(); }
  catch (e) {
    if (cfg.city) return cfg.city;   // GPS 失败时回退到手动城市
    throw e;
  }
}

// 单次请求超时：首次冷连接可能要 3~5 秒，给 8 秒余量；超时后由上层回退到时间场景
const FETCH_TIMEOUT = 8000;

async function fetchWithTimeout(url, ms = FETCH_TIMEOUT) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timer = 0;
  const t = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (ctrl) ctrl.abort();
      reject(new Error('接口超时'));
    }, ms);
  });
  try {
    const init = {
      signal: ctrl ? ctrl.signal : undefined,
      headers: { 'User-Agent': 'wanwan-pet/1.0 (android)' },
    };
    const p = fetch(url, init);
    return await Promise.race([p, t]);
  } finally {
    clearTimeout(timer);
  }
}

export async function getWeather() {
  const cfg = getConfig();
  if (!cfg.enabled) return null;
  const cached = getCached();
  if (cached) return cached;
  const loc = await getLocation();
  if (!loc) return null;
  const base = cfg.forecastUrl || DEFAULT_FORECAST;
  const u = `${base}?latitude=${loc.lat}&longitude=${loc.lon}`
    + `&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code`
    + `&timezone=${encodeURIComponent(loc.timezone || 'auto')}`;
  const r = await fetchWithTimeout(u);
  if (!r.ok) throw new Error('天气查询失败：HTTP ' + r.status);
  const j = await r.json();
  if (!j.current) throw new Error('天气接口返回格式不对（缺少 current）');
  const data = {
    temp: j.current.temperature_2m,
    feel: j.current.apparent_temperature,
    humidity: j.current.relative_humidity_2m,
    code: j.current.weather_code,
    city: loc.name || '当前位置',
  };
  set('cache', { at: Date.now(), data });
  return data;
}

// WMO weather_code → 中文天气描述 + emoji 图标
// 参考 https://open-meteo.com/en/docs
export function weatherDesc(code) {
  const c = Number(code);
  if (!Number.isFinite(c)) return { text: '', icon: '' };
  const map = {
    0:  { text: '晴',     icon: '☀️' },
    1:  { text: '大部晴朗', icon: '🌤️' },
    2:  { text: '局部多云', icon: '⛅' },
    3:  { text: '阴',     icon: '☁️' },
    45: { text: '雾',     icon: '🌫️' },
    48: { text: '冻雾',   icon: '🌫️' },
    51: { text: '小毛毛雨', icon: '🌦️' },
    53: { text: '毛毛雨',  icon: '🌦️' },
    55: { text: '大毛毛雨', icon: '🌧️' },
    56: { text: '冻毛毛雨', icon: '🌧️' },
    57: { text: '强冻毛毛雨', icon: '🌧️' },
    61: { text: '小雨',   icon: '🌦️' },
    63: { text: '中雨',   icon: '🌧️' },
    65: { text: '大雨',   icon: '🌧️' },
    66: { text: '冻雨',   icon: '🌧️' },
    67: { text: '强冻雨', icon: '🌧️' },
    68: { text: '雨夹雪', icon: '🌨️' },
    69: { text: '强雨夹雪', icon: '🌨️' },
    71: { text: '小雪',   icon: '🌨️' },
    73: { text: '中雪',   icon: '❄️' },
    75: { text: '大雪',   icon: '❄️' },
    77: { text: '雪粒',   icon: '🌨️' },
    80: { text: '阵雨',   icon: '🌦️' },
    81: { text: '强阵雨', icon: '🌧️' },
    82: { text: '暴雨',   icon: '⛈️' },
    85: { text: '阵雪',   icon: '🌨️' },
    86: { text: '强阵雪', icon: '❄️' },
    95: { text: '雷暴',   icon: '⛈️' },
    96: { text: '雷暴伴冰雹', icon: '⛈️' },
    99: { text: '强雷暴冰雹', icon: '⛈️' },
  };
  return map[c] || { text: '', icon: '' };
}

// 体感温度映射肢体动作；返回 null 表示舒适、不触发
export function gestureForTemp(w) {
  if (!w) return null;
  const t = Number.isFinite(w.feel) ? w.feel : w.temp;
  if (!Number.isFinite(t)) return null;
  if (t <= 5) return 'shiver';
  if (t <= 12) return 'hug';
  if (t <= 20) return 'collar';
  if (t >= 30) return 'fan';
  if (t >= 26) return 'wipe';
  return null;
}
