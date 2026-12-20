'use strict';
// 端到端验证：用真实 TVBox 订阅跑一遍晚晚的导入流程。
// 依赖外网，不进 npm test 门禁（手动跑：node tests/tvbox-live.js）
//
// 验证点：
//   1) fetchSubscription 能吃下真实订阅，5 个 type:1 采集接口被提取；
//   2) 29 个 csp_ 插件被识别为插件，不被当成死源；
//   3) headers 规则落库并真正作用于该 host 的请求；
//   4) ads 黑名单落库；
//   5) lives 里的 M3U 直播清单能被晚晚的 m3u 解析器解析出条目。

const path = require('node:path');
const Module = require('node:module');
const esbuild = require('esbuild');

const SUB_URL = process.argv[2] || 'https://ysc.tengxuntaobao.win/';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    get length() { return map.size; },
    key(i) { return [...map.keys()][i] ?? null; },
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

function loadModule(relPath) {
  const built = esbuild.buildSync({
    entryPoints: [path.join(__dirname, '..', 'wanwan-pet', 'src', relPath)],
    bundle: true, platform: 'node', format: 'cjs', write: false,
  });
  const mod = new Module(relPath.replace(/\//g, '_') + '.cjs');
  mod._compile(built.outputFiles[0].text, relPath.replace(/\//g, '_') + '.cjs');
  return mod.exports;
}

async function main() {
  // Node 22 的 fetch 默认不读环境代理；本机外网需走 HTTP(S)_PROXY。
  // CMS 站大多禁直连，代理不通会误判成「站点挂了」，所以这里显式启用。
  if (process.env.HTTPS_PROXY && !process.env.NODE_USE_ENV_PROXY) {
    process.env.NODE_USE_ENV_PROXY = '1';
    try {
      const { setGlobalDispatcher, EnvHttpProxyAgent } = require('undici');
      setGlobalDispatcher(new EnvHttpProxyAgent());
    } catch (e) { console.log('（undici 代理不可用：' + e.message + '）'); }
  }
  globalThis.window = {};
  Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'node' }, configurable: true });
  globalThis.location = { search: '' };
  globalThis.localStorage = makeStorage();

  const cms = loadModule('cms-source.js');
  const headers = loadModule('http-headers.js');
  let pass = 0, fail = 0;
  const check = (name, cond, extra) => {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else { fail++; console.log('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
  };

  console.log('订阅地址：' + SUB_URL);
  console.log('\n[1] 拉取并导入');
  const r = await cms.fetchSubscription(SUB_URL, { timeout: 25000 });
  check('导入成功', r.ok, r.error);
  if (!r.ok) { console.log('外网不通，跳过其余验证'); process.exit(fail ? 1 : 0); }
  check('提取到采集接口', r.total >= 5, 'total=' + r.total);
  check('识别出插件源', (r.plugins || []).length > 0, 'plugins=' + (r.plugins || []).length);
  check('识别为 TVBox 配置', !!(r.tvbox && r.tvbox.ok));

  console.log('\n[2] 请求头规则');
  const tv = r.tvbox;
  check('配置里含 headers 段', tv && tv.headers.length > 0, 'headers=' + (tv && tv.headers.length));
  const rules = headers.loadHeaderRules();
  check('请求头规则已落库', rules.length > 0, 'stored=' + rules.length);
  if (rules.length) {
    const hit = headers.headersForUrl('https://' + rules[0].host + '/x', rules);
    check('规则能命中对应 host', Object.keys(hit).length > 0, JSON.stringify(hit));
  }

  console.log('\n[3] 广告黑名单');
  check('ads 段已落库', cms.loadAdDomains().length > 0, 'ads=' + cms.loadAdDomains().length);
  if (cms.loadAdDomains().length) {
    const ad = cms.loadAdDomains()[0];
    const cleaned = cms.filterAdUrls(['https://' + ad + '/ad.m3u8', 'https://good.com/a.m3u8'], cms.loadAdDomains());
    check('广告直链被剔除', cleaned.length === 1 && !cleaned[0].includes(ad));
  }

  console.log('\n[4] 直播清单');
  check('提取到 lives', tv && tv.lives.length > 0, 'lives=' + (tv && tv.lives.length));
  if (tv && tv.lives.length) {
    const liveUrl = tv.lives[0].url;
    const txt = await cms.fetchList({ id: 'live_test', name: '直播', api: liveUrl, type: 'm3u' }, { timeout: 20000 })
      .then(x => ({ ok: !x.error, list: x.list, error: x.error }))
      .catch(e => ({ ok: false, list: [], error: String(e.message || e) }));
    check('M3U 直播清单可解析', txt.ok && txt.list.length > 0, 'error=' + txt.error + ' count=' + txt.list.length);
    if (txt.list.length) {
      const s = txt.list[0];
      check('条目含名称', !!s.vod_name, s.vod_name);
      check('条目含播放地址', /https?:\/\//.test(s.vod_play_url || ''), (s.vod_play_url || '').slice(0, 80));
      check('条目含分组', !!s.vod_remarks, s.vod_remarks);
    }
  }

  console.log('\n[5] 真实采集接口连通');
  const srcs = cms.loadSources();
  check('本地已存片源', srcs.length > 0, 'count=' + srcs.length);
  for (const s of srcs.slice(0, 5)) {
    const p = await cms.probeSource(s, { timeout: 12000 });
    check(`「${s.name}」可连通（${p.count} 条，${p.latency}ms）`, p.ok, p.error);
  }

  console.log('\n[6] 详情与剧集');
  const first = cms.loadSources()[0];
  if (first) {
    const list = await cms.fetchList(first, { pagesize: 3, timeout: 15000 });
    if (list.list && list.list.length) {
      const vod = list.list[0];
      const det = await cms.fetchDetail(first, String(vod.vod_id), { timeout: 15000 });
      check('详情可取到', !!det.info, det.error);
      if (det.info) {
        const eps = (det.info.sources || []).flatMap(x => x.episodes || []);
        check('详情含剧集', eps.length > 0, 'episodes=' + eps.length);
        check('剧集地址为 http', eps.every(e => /^https?:\/\//.test(e.url)));
      }
    } else {
      check('列表可取到', false, list.error);
    }
  }

  console.log(`\n结果：通过 ${pass}，失败 ${fail}`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => { console.error(err); process.exit(1); });
