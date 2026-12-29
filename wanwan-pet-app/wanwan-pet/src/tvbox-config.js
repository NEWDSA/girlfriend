// TVBox / 猫饭 配置格式解析
//
// 背景：大肥鱼支持 5 种片源格式（苹果CMS JSON / XML / 聚合 JSON / M3U / 解析桥），
// 但 TVBox 这类配置是「一个 JSON 里塞了所有东西」，除 sites 段外还有几块内容
// 以前被整段丢掉：
//
//   spider  —— 爬虫插件 jar（加密 dex）。本程序不执行第三方插件，只提示不静默丢弃。
//   sites   —— 站点列表。其中 api 为 http(s) 的是标准采集接口（走 cms）；
//               api 为 csp_XXX / jar:xxx 的是爬虫插件标识，本程序无法执行。
//   parses  —— 解析接口（?key=&url= 形式），用于把播放页地址换成直链。
//   lives   —— 直播清单地址，多为 M3U（带 #EXTINF / #genre#），正好命中本程序的 m3u 类型。
//   headers —— 给特定域名指定专用请求头（如某些站要专用 UA）。
//   ads     —— 广告域名黑名单，用于过滤详情页里混进来的广告直链。
//   rules   —— 嗅探规则（hosts + regex），本程序不做嗅探，不使用。
//
// 设计约束：
//   - 不内置任何站点地址；全部来自使用者自己提供的配置。
//   - 不执行 spider 插件、不嗅探、不访问网络；只做结构化提取与归一化。
//   - 与 cms-source.js 无循环依赖（本模块不 import 它）。

/** 判断一个值是不是爬虫插件标识（csp_XXX / jar:xxx） */
export function isPluginApi(v) {
  const s = String(v || '').trim();
  if (!s) return false;
  return /^(csp_|jar:)/i.test(s);
}

/** 判断是不是 http(s) 链接 */
export function isHttpUrl(v) {
  return /^https?:\/\//i.test(String(v || '').trim());
}

/**
 * 解析 TVBox 配置。
 * @param {string|object} input 配置 JSON 文本或已解析对象
 * @returns {{
 *   ok: boolean, error?: string,
 *   spider: string,
 *   sites: Array<{key,name,api,type,ext,searchable}>,
 *   plugins: Array<{key,name,api}>,
 *   parses: Array<{name,url}>,
 *   lives: Array<{name,url}>,
 *   headers: Array<{host,header}>,
 *   ads: string[],
 *   rules: Array<{name,hosts,regex}>
 * }}
 */
export function parseTvboxConfig(input) {
  let data = input;
  if (typeof input === 'string') {
    const s = input.trim().replace(/^\ufeff/, '');
    if (!s) return { ok: false, error: '配置是空的', spider: '', sites: [], plugins: [], parses: [], lives: [], headers: [], ads: [], rules: [] };
    try { data = JSON.parse(s); }
    catch { return { ok: false, error: '不是合法的 JSON', spider: '', sites: [], plugins: [], parses: [], lives: [], headers: [], ads: [], rules: [] }; }
  }
  const empty = { spider: '', sites: [], plugins: [], parses: [], lives: [], headers: [], ads: [], rules: [] };
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: '不是 TVBox 配置结构（顶层应为对象）', ...empty };
  }

  // spider：可能是字符串，也可能是数组（多 jar）
  let spider = '';
  if (typeof data.spider === 'string') spider = data.spider.trim();
  else if (Array.isArray(data.spider) && data.spider.length) spider = String(data.spider[0] || '').trim();

  // sites
  const sites = [];
  const plugins = [];
  for (const raw of Array.isArray(data.sites) ? data.sites : []) {
    if (!raw || typeof raw !== 'object') continue;
    const key = String(raw.key || raw.id || '').trim();
    const name = String(raw.name || raw.key || '').trim().slice(0, 40);
    const api = String(raw.api || raw.api_json || raw.url || '').trim();
    if (!api) continue;
    if (isPluginApi(api)) {
      plugins.push({ key: key || name || api, name: name || key || '插件源', api });
      continue;
    }
    if (!isHttpUrl(api)) continue;
    sites.push({
      key: key || name || api,
      name: name || key || '未命名源',
      api,
      type: Number(raw.type) || 0,     // 0=未知 1=JSON型采集接口 3=插件
      ext: raw.ext && typeof raw.ext === 'object' ? raw.ext : (typeof raw.ext === 'string' ? raw.ext : ''),
      searchable: raw.searchable !== 0,
    });
  }

  // parses：解析接口，形如 http://host/api/?key=xxx&url=
  const parses = [];
  for (const raw of Array.isArray(data.parses) ? data.parses : []) {
    if (!raw || typeof raw !== 'object') continue;
    const url = String(raw.url || raw.api || '').trim();
    if (!url || !isHttpUrl(url)) continue;
    parses.push({ name: String(raw.name || raw.key || '解析接口').trim().slice(0, 30), url });
  }

  // lives：直播清单地址，多为 M3U
  const lives = [];
  for (const raw of Array.isArray(data.lives) ? data.lives : []) {
    if (!raw || typeof raw !== 'object') continue;
    const url = String(raw.url || raw.api || '').trim();
    if (!url || !isHttpUrl(url)) continue;
    lives.push({ name: String(raw.name || raw.key || '直播').trim().slice(0, 30), url });
  }

  // headers：per-host 自定义请求头
  const headers = [];
  for (const raw of Array.isArray(data.headers) ? data.headers : []) {
    if (!raw || typeof raw !== 'object') continue;
    const host = String(raw.host || '').trim().toLowerCase();
    const header = raw.header && typeof raw.header === 'object' ? raw.header : null;
    if (!host || !header) continue;
    const clean = {};
    for (const [k, v] of Object.entries(header)) {
      const hk = String(k).trim();
      if (!hk || v == null) continue;
      const hv = String(v).trim();
      if (!hv) continue;
      clean[hk] = hv;
    }
    if (Object.keys(clean).length) headers.push({ host, header: clean });
  }

  // ads：广告域名黑名单
  const ads = [];
  for (const raw of Array.isArray(data.ads) ? data.ads : []) {
    if (typeof raw !== 'string') continue;
    const d = raw.trim().toLowerCase();
    if (d) ads.push(d);
  }

  // rules：嗅探规则（本程序不用，只做记录，便于展示「这份配置里有多少条规则」）
  const rules = [];
  for (const raw of Array.isArray(data.rules) ? data.rules : []) {
    if (!raw || typeof raw !== 'object') continue;
    rules.push({
      name: String(raw.name || '').trim().slice(0, 30),
      hosts: Array.isArray(raw.hosts) ? raw.hosts.map(String) : [],
      regex: Array.isArray(raw.regex) ? raw.regex.map(String) : [],
    });
  }

  return { ok: true, spider, sites, plugins, parses, lives, headers, ads, rules };
}

/**
 * 从配置里挑出「大肥鱼能直接当片源用」的那些 sites（http 型采集接口）。
 * @returns [{name, api, type:'cms'}]
 */
export function usableSites(tvbox) {
  if (!tvbox || !tvbox.ok) return [];
  return tvbox.sites
    .filter(s => isHttpUrl(s.api))
    .map(s => ({ name: s.name, api: s.api, type: 'cms' }));
}

/**
 * 判断某个 host 是否命中广告黑名单。
 * 支持精确域名、'.example.com' 形式与子域匹配。
 */
export function isAdHost(url, ads) {
  const list = Array.isArray(ads) ? ads : [];
  if (!list.length) return false;
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return false; }
  if (!host) return false;
  for (const raw of list) {
    const d = String(raw || '').trim().toLowerCase();
    if (!d) continue;
    if (host === d) return true;
    if (d.startsWith('.') && (host === d.slice(1) || host.endsWith(d))) return true;
    // "example.com" 也匹配其子域 "a.example.com"
    if (!d.startsWith('.') && host.endsWith('.' + d)) return true;
  }
  return false;
}

/** 从候选直链里剔除广告域名，返回过滤后的新数组 */
export function filterAdUrls(urls, ads) {
  const list = Array.isArray(urls) ? urls : [];
  if (!list.length) return [];
  const hasAds = Array.isArray(ads) && ads.length;
  if (!hasAds) return list.slice();
  return list.filter(u => !isAdHost(u, ads));
}
