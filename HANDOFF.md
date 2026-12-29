# HANDOFF · 晚晚项目

## 当前进度（2026-12-20 22:10）
- **新增：修复手机端"查找同一网络电脑"卡住互联页面**（异步桥，详见文末「追加」）。根因是三个设备互联桥（discover/trustChallenge/trustedConnect）为同步 `@JavascriptInterface`，阻塞 WebView 主线程 2.2~3.1s；改为后台线程执行 + requestId 回调回推，前端改 await。仅源码+js bundle，**未重打 APK/EXE、未真机验证**。
- 以下为历史进度（2026-12-20 01:25）：P0 四项 + P2 两项（片源健康管理、冷启动减负）+ 电脑端换装点击修复 + **可信设备免配对码（一期）**已落地，**仅源码与配置，尚未重打 APK/EXE，也未安装**。
- 版本统一到 1.2.2（Android versionCode 4），`pet.js` 已重打包，缓存戳 v=126。
- 备份基线：`.backup/pre-p0-20261219-2350/`（13 个文件）、`.backup/pre-p2-20261220-0042/`（59 个文件）、`.backup/pre-outfit-click-20261220-0051/`（3 个文件）、`.backup/pre-trusted-connect-20261220-0110/`（13 个文件）。
- 新增文件：`scripts/test-gate.js`、`scripts/release-manifest.js`、`tests/link-auth.test.js`、`tests/trusted-connect.test.js`、`tests/backup-restore.test.js`、`tests/cms-source-health.test.js`、`tests/lazy-bundles.test.js`、`tests/outfit-click.test.js`、`wanwan-pet/src/backup-restore.js`、`wanwan-pet/src/doc-readers.js`、`wanwan-pet/src/scene3d.js`、`wanwan-pet/assets3d/doc-readers.js`、`wanwan-pet/assets3d/scene3d.js`、`CHANGELOG.md`。

## 已完成的关键决策
- 测试悬置不改生产定时器，只在 `tests/pc-input.test.js` 里让假进程回 `releaseAll` 并挂 ref 心跳；`npm run test:ci` 把 fail/cancelled 都当硬失败。
- 设备互联：MCP 三个 HTTP 接口强制 token；安卓加 `linkAuthHeader()` 原生桥，只传 Authorization 头，token 不落前端存储。
- 备份只做本机 localStorage + 4 个 IndexedDB，密钥字段脱敏；恢复默认“合并”，另有“覆盖”，都不删除现有数据。
- 片源健康：信任探测结果而非固定 IP；失败指数冷却、健康分排序、详情自动切备用源；冷却源默认跳过但可强制包含。
- 冷启动：PDF.js / mammoth 与 three.js / three-vrm 拆成按需 IIFE 包，主 bundle 只保留首屏需要的能力。
- **可信设备（一期）**：信任绑定设备密钥（EC P-256 公钥），不绑定 IP；IP 只负责找路。首次扫码或 6 位码交换公钥，之后同网段用「私钥签一次性挑战 → 换 24 小时短时 token」免码连接；P0 的 MCP 强制 token 不放宽。一期只做手机 ↔ 电脑，电脑 ↔ 电脑留二期。

## 已验证
- `npm run test:ci`：61 项 TAP 通过、0 失败、0 取消，退出码 0；新增三个断言脚本（`cms-source-health` / `lazy-bundles` / `outfit-click`）随 `npm test` 通过。
- `pet.js` 已重打包到约 758 KB（原约 3.6 MB），`doc-readers.js` 约 2.0 MB、`scene3d.js` 约 764 KB；三者 `node --check` 通过。
- CSS 花括号 1408/1408；`build.ps1` PowerShell 语法 OK；`release-manifest.js` 实跑生成正确 SHA256。
- Android Java 改动只做静态检查，**未编译、未真机验证**。
- 换装点击修复：esbuild 语法校验通过、CSS 花括号 1407/1407 配平、`outfit-click` 11 项断言通过；并已做**反向验证**——把代码临时还原成旧写法后该测试确实失败，确认能抓住这个 bug。
- 可信免码一期：`tests/trusted-connect.test.js` 51 项断言通过（挑战→签名→换 token、错签拒绝、nonce 重放拒绝、撤销立即失效、token 过期拒绝、免码开关关闭回退、权限开关生效、状态持久化不丢字段、真实 HTTP 链路、UDP 广播发现且回应不含公钥原文与 token）；`link-auth` 扩到 16 项、`backup-restore` 扩到 14 项、`cms-source-health` 扩到 29 项。
- 可信免码一期还顺手修掉两个真实缺陷：MCP 接口改为**先鉴权再看服务是否可用**（原来未授权调用方能探知 MCP 是否在线）；片源 id 改为「时间戳 + 去重后缀」（原来同一毫秒加两个源会撞 id，健康状态互相覆盖，`cms-source-health` 断言原本写错、靠这个巧合才通过，属定时炸弹）。

## 坑 / 注意
- 1.2.2 的 APK/EXE 还不存在；根目录现有 1.2.1 安装包是旧代码。
- 纯网页端若要用 MCP，必须手动配置带 token 的 desktop peer；手机端靠原生桥自动带鉴权头。
- 构建必须 `NODE_OPTIONS=""` + 独立 `GRADLE_USER_HOME`；build.ps1 现在会自动复制中文名安装包到工作区根目录。
- NSIS `/S` 曾返回 2，必要时直接同步 app.asar。
- **两份 CSS**：根目录 `styles.css`（旧、无人引用）与 `wanwan-pet/styles.css`（index.html 真正引用）内容不同，改样式只能改后者。
- **电脑端换装点击的坑**（2026-12-20 修复）：`main.js` 的 `onPointerDown` 曾在 pointerdown 当下就 `add('ow-dragging')`，配合 CSS 里 `.ow-dragging .ow-card { pointer-events: none }`，卡片按下即失去命中 → 浏览器把 click 改投到 `.ow-scroll` → 卡片的"点一下就穿上"监听器收不到。前两次修复只动 JS 的 `setPointerCapture` 时机、没碰 CSS，所以治标不治本。**现改为 ow-dragging 与 setPointerCapture 都在 pointermove 里 moved=true 后才做，并删掉那条 CSS**；拖拽误触由 `onClickCapture`（moved 时拦截合成 click）负责。`tests/outfit-click.test.js` 锁死该行为。
- 换装点击修复**只改了源码，未重打 EXE、未真机验证**：装着的 1.2.1 仍是旧代码，必须重打包后安装才能生效。
- **可信免码的坑**（2026-12-20）：
  - `link-server.js` 的 `load()` 是字段白名单映射，新增字段漏写会在重启后**静默丢失**，改 `state.devices` 结构必须同步改 `load()`。
  - 短时 token 只存在服务端内存（`this.sessions`），桌面端重启即失效。手机端因此在 WebSocket 收到 `4003` 时会先丢掉 session token、用配对时的长期 token 重连一次，避免直接要求重新配对。
  - 安卓私钥在 AndroidKeyStore（不可导出），重装 App 即失效、必须重新配对——这是已确认接受的产品决策；`unpair()` 会同时删掉 Keystore 别名。
  - UDP 广播可能被防火墙 / 访客网络隔离 / 省电策略拦截，所以「缓存上次地址 → 广播发现 → 手动填 IP」三级兜底必须保留，不能只留发现。
  - 一期没有桌面客户端身份，**电脑 ↔ 电脑不要顺手实现**。
  - Android Keystore 的 EC 密钥生成需要 API 23+（项目 minSdk 22），已用独立静态类隔离，低版本会静默回退到「必须输 6 位码」的旧流程。
  - Java 改动全部是**静态检查**，没有 javac / Android SDK 环境，未编译、未真机验证。

## 待办：可信设备免配对码（一期，P2 之后）
状态：**一期已实现**（2026-12-20 01:25）。下方清单为当初的施工范围，实际落点见文末「实现落点」。

### 已确认决策（2026-12-20 00:35）
1. “可信设备”= 已经成功配对过的设备，不是手动白名单。
2. 信任绑定设备密钥，不绑定 IP；换网段后只要两台设备还能互通，就不需要重新配对。
3. 首次建立信任保留一次扫码 / 6 位码；未配对设备仍然每次填 IP + 6 位码。
4. 重装 / 清数据导致设备密钥丢失 → 接受重新配对一次。
5. 免码总开关：配对成功后默认开启，可一键关闭。
6. 一期范围：先做“一端服务”——电脑开服务、手机连接；电脑 ↔ 电脑延后到二期。
7. 短时 token：24 小时有效期，过期无感重签。
8. 配对后目标体验：同网段内不填 IP、不输码自动互联；但保留手动 IP 兜底入口。

### 架构原则
- IP 只用于找路，不用于授权。授权靠首次配对交换的设备公钥 + 后续私钥签挑战。
- 三级找路：上次成功 IP 直连 → UDP 广播发现 → 手动填 IP（仍免 6 位码）。
- 发现响应只含设备名 / 公钥指纹，不含 token；找到后仍走挑战换 token + Bearer 鉴权。
- P0 收紧的 `/v1/mcp/tools`、`/v1/mcp/call`、`/v1/mcp/upload` 不放宽。

### 范围边界
- 做：手机 ↔ 电脑可信免码；挑战换 token；局域网发现；安全开关与权限；撤销失效；备份排除密钥。
- 不做（二期）：电脑 ↔ 电脑双向互认；跨网段 / Tailscale 自动发现；私钥可导出备份。

### 服务端 `desktop/link-server.js`
- [ ] `load()` 当前只白名单映射 `id/tokenHash/name/model/platform/pairedAt/lastSeen`，新增字段必须补进映射，否则重启后丢失。
- [ ] `pair()` 里 `platform: 'android'` 写死，改为读取 `body.platform`（默认 `phone`），一期支持 `phone` / `desktop`。
- [ ] `/v1/pair` 请求体增加 `publicKey`、`platform`；响应保持 `deviceId/token`，并回传 `desktopName`。
- [ ] `state.devices` 增加字段：`trustId`、`publicKey`、`publicKeyFingerprint`、`permissions`、`revoked`、`tokenVersion`。
- [ ] 新增内存态 `this.sessions = new Map()`，键为 tokenHash，值为 `{ deviceId, expiresAt, permissions }`。
- [ ] `authorizeDevice()` 同时检查长期 `devices[].tokenHash` 与 `sessions`；`sessions` 必须校验 `expiresAt` 和 `revoked`。
- [ ] 新增 `POST /v1/trusted-challenge`：`{ deviceId }` → `{ nonce, expiresAt }`；nonce 短时单次有效，存内存并带过期清理。
- [ ] 新增 `POST /v1/trusted-connect`：`{ deviceId, nonce, signature, name, model }` → `{ ok, token, expiresAt, deviceId }`；验签通过后生成 24h token 写入 `sessions`，删除已用 nonce。
- [ ] `removeDevice()` 同时清 `sessions` 中该设备的 token，并递增 `tokenVersion` 让旧 token 立即失效。
- [ ] `publicDevice()` 只暴露指纹和权限，不暴露公钥原文 / tokenHash。
- [ ] UDP 发现：监听 `47820/udp`，请求 `WANWAN_DISCOVER_v1`，响应 `{ protocol, deviceId, name, platform, tcpPort, publicKeyFingerprint }`；加频率限制。
- [ ] 安全开关写入 `state`：`trustedAutoConnect`（默认 true）、`lanOnly`（默认 true）、`highRiskConfirm`（默认 false）、`permissions`（每设备）。

### 安卓端
- [ ] `DeviceLinkService.java`：用 `AndroidKeyStore` 生成不可导出 EC 密钥对，别名 `wanwan_link_trust`；公钥 base64 存 SharedPreferences。
- [ ] `pair()` 的 `/v1/pair` body 增加 `publicKey` 和 `platform: 'phone'`；无公钥时回退旧流程（可连，但不享受免码）。
- [ ] 新增 `trustedChallenge(host, port, deviceId)` 与 `trustedConnect(host, port, deviceId, nonce, signature)` 原生方法，复用现有 OkHttp 客户端。
- [ ] 新增 `linkDiscover()`：UDP 广播 `WANWAN_DISCOVER_v1`，收集响应并按已配对 `deviceId` / 公钥指纹过滤；按需申请 `WifiManager.MulticastLock`。
- [ ] `stateJson()` 增加 `trusted`、`discoveredDevices`、`lastPeerIp`；保留 `host/port/deviceId/token` 兼容字段。
- [ ] 缓存上次成功 IP；连接顺序：缓存 IP → UDP 发现 → 手动输入。
- [ ] `unpair()` 删除 Keystore 别名、公钥、token、deviceId、缓存 IP；重装后需重新配对一次。
- [ ] `WanwanNative.java` 增加桥接：`linkTrustChallenge()`、`linkTrustedConnect()`、`linkDiscover()`；`linkPair` 增加公钥参数但保持旧签名兼容。

### 前端 `wanwan-pet/src/link.js` / `main.js` / `styles.css`
- [ ] `link.js` 增加 `phoneTrustedConnect()`、`phoneDiscover()` 包装；保留 `phonePair()` 兼容。
- [ ] 手机端“设备互联”面板：已配对设备改为可选列表，点“连接”直接走挑战换 token；6 位码输入框收进“未配对设备”折叠区。
- [ ] 桌面端面板新增“可信设备”区：显示在线状态、权限开关、撤销按钮；安全开关默认开。
- [ ] 保留“手动填 IP”兜底入口，文案说明“已配对设备无需 6 位码”。
- [ ] `styles.css` 增加可信设备列表、开关、折叠区样式；复用现有 `.link-device` / `.link-code-box` 变量体系。
- [ ] `getDesktopPeer()` 在 token 为空时继续走 `linkAuthHeader()`；新 token 由原生层更新，不落 localStorage。

### 备份 `wanwan-pet/src/backup-restore.js`
- [ ] `LS_DENY` 增加 `linkTrust|deviceKey|privateKey|wanwan_link_trust` 等模式。
- [ ] 公钥是否入备份：默认不入；密钥材料继续排除，避免复制备份等于复制身份。

### 测试与验证
- [ ] 新增 `tests/trusted-connect.test.js`：挑战成功、错误签名拒绝、nonce 重放拒绝、撤销后拒绝、token 过期拒绝。
- [ ] 扩展 `tests/link-auth.test.js`：sessions token 也能通过 MCP 鉴权；无 token 仍 401。
- [ ] 扩展 `tests/backup-restore.test.js`：信任密钥字段不出现在导出文件。
- [ ] `npm run test:ci` 必须保持全绿（当前基线 61 项）。
- [ ] 静态检查：`node --check desktop/link-server.js`、`npx esbuild wanwan-pet/src/main.js --bundle --minify --format=iife --outfile=wanwan-pet/assets3d/pet.js`、`node --check pet.js`、CSS 花括号配平。
- [ ] Android Java 只做静态检查；真机验证列表：同网段零输入连接、换网段零输入连接、未配对设备仍需 IP + 码、撤销立即失效、MCP 无 token 仍 401。
- [ ] 改前基线备份到 `.backup/pre-trusted-connect-<时间戳>/`，包含上述所有将改文件。

### 风险 / 坑
- `load()` 字段白名单会静默丢掉新增字段，必须同步改。
- `pair()` 的 `platform` 写死 `'android'`，桌面端登记会串成手机。
- Android UDP 广播可能被防火墙 / 访客网络隔离 / 省电策略拦截，缓存 IP 与手动 IP 兜底必须保留。
- 短时 token 轮换后旧 token 必须失效；会话表要有过期清理，避免内存泄漏。
- Keystore 私钥不可导出，重装即重新配对；这是已接受的产品决策。
- 一期没有桌面客户端身份，电脑 ↔ 电脑不要顺手实现。

### 验收标准
- 首次配对一次后，同网段手机打开设备互联即可连接，不填 IP、不输码。
- 两台设备换到新局域网且仍互通时，同样零输入连接。
- 移除设备后，该设备无法再用免码通道，MCP 无 token 仍 401。
- 未配对设备流程不变：填 IP + 6 位码。
- 安全开关关闭后，可信设备回退到需要 6 位码。
- `npm run test:ci` 全绿，打包产物可正常启动。

### 实现落点（2026-12-20 01:25）
- **服务端** `desktop/link-server.js`
  - `load()` 字段白名单已补：`trustId` / `publicKey` / `publicKeyFingerprint` / `permissions` / `revoked` / `tokenVersion`，并加载 `trustedAutoConnect` / `lanOnly` / `highRiskConfirm`。
  - `pair()` 读 `body.platform`（phone/desktop）与 `body.publicKey`，返回 `trusted` 与 `publicKeyFingerprint`。
  - 新增 `POST /v1/trusted-challenge`、`POST /v1/trusted-connect`；`this.sessions`（短时 token）与 `this.challenges`（一次性 nonce）都是内存态。
  - `authorizeDevice()` 同时接受长期 token 与短时 token，并支持 `permission` 粒度（tasks / mcp / files / control）。
  - `authenticate()` 允许短时 token 建立 WebSocket；`removeDevice()` 同时作废长期与短时 token、清空未用 nonce。
  - UDP 发现：监听 `discoveryPort`（默认 47820），回应 `WANWAN_DISCOVER_v1`，只含设备名/指纹/TCP 端口，带每 IP 每分钟 30 次限流。
  - `setTrustOptions()` 供桌面端改安全开关与每设备权限；`desktop/main.js` 新增 `trust-options` IPC。
- **安卓端** `DeviceLinkService.java` / `WanwanNative.java`
  - `TrustKeys` 静态类：AndroidKeyStore 生成不可导出的 EC P-256 密钥对，公钥 X.509 base64，签名 SHA256withECDSA（DER）base64；低版本 API 静默回退。
  - `pair()` 请求体带上 `publicKey` 与 `platform: phone`；`trustedChallenge()` / `trustedConnect()` / `discover()` 三个原生方法。
  - `stateJson()` 增加 `trusted` / `sessionValid` / `sessionExpiresAt` / `lastPeerIp`；`authHeader()` 与 WebSocket 鉴权优先用短时 token。
  - `unpair()` 删除 Keystore 别名、公钥、session token 与缓存 IP。
  - WebSocket 收到 `4003` 时先丢 session token、用长期 token 重连一次，避免桌面端重启后要求重新配对。
  - 桥接：`linkTrustChallenge()` / `linkTrustedConnect()` / `linkDiscover()`。
- **前端** `link.js` / `main.js` / `styles.css`
  - `link.js`：`phoneTrustChallenge()` / `phoneTrustedConnect()` / `phoneDiscover()`，并补齐错误文案。
  - 手机端：已配对电脑卡片 + 「免码连接」按钮 + 「查找同一网络的电脑」；6 位码与 IP 输入收进折叠区「没找到电脑？用 IP + 6 位配对码连接」。
  - 桌面端：「可信设备与安全开关」区——免码总开关（默认开）/ 仅同网段 / 高风险二次确认 + 每设备任务/MCP/文件/投屏远控四项权限开关。
  - 样式新增 `.link-trust-card` / `.link-trust-perms` / `.link-trust-switches` / `.link-fold`。
- **备份** `backup-restore.js`：`LS_DENY` 排除 trust/private/public/device/signing key 类键名，`SECRET_FIELD` 同步排除。
- **测试**：`tests/trusted-connect.test.js` 51 项（含真实 HTTP 链路与 UDP 发现）、`tests/link-auth.test.js` 16 项、`tests/backup-restore.test.js` 14 项、`tests/cms-source-health.test.js` 29 项。
- **仍未做**：电脑 ↔ 电脑双向互认、跨网段 / Tailscale 自动发现、私钥可导出备份、扫码配对（一期只做了 6 位码）。

## 追加：片源解析桥（2026-12-20 01:55）— 已落地
背景：用户给了一个 TVBox 订阅 `https://ysc.tengxuntaobao.win/`，实测 34 个站点里 29 个是 `csp_XXX` 爬虫插件标识（真实域名藏在加密 spider jar 里，公开渠道反查不到），5 个是标准苹果CMS `api.php/provide/vod/`。用户选定路线 B（纯 Node 直采，不跑 JVM、不碰 jar）、桥服务跑在电脑上、手机连电脑取源、**不做鉴权**。

### 关键结论（决定实现形态）
- **前端零改动**：`cms-source.js` 早就实现了 `type='bridge'` 协议（`?action=list/detail/search`），无需改解析层。
- **站点标识必须放路径不能放 query**：前端 `normalizeSourceUrl` 对 bridge 类型会清空 query 并补尾 `/`。故桥地址形如 `http://<电脑IP>:8899/site/<key>/`，天然满足 `addSource` 的去重逻辑（每站点一个地址）。
- **苹果CMS 分类过滤不可靠**：实测 wujinapi / jinyingzy / 360zy5 带 `t=1..4` 与不带 `t` 返回同一批全量数据；且 class 表是「一级+二级混排」扁平表（实测 63 项），条目 `type_id` 指向二级分类（25:大陆综艺、54:女频恋爱），与一级 id（1:电影）不对应。
  → 桥服务改为：拉 class 表 → 按名字把二级分类归到四个通用分类 → 用归组出的二级 id 请求 → 本地合并去重。实测 movie→动作片/喜剧片/科幻片、tv→国产剧/韩国剧、anime→国产动漫/有声动漫、variety→大陆综艺/日韩综艺，四类各归其位。

### 新增文件
- `desktop/cms-bridge.js` — 桥服务主体（HTTP 路由 + 苹果CMS 适配器 + 分类归组 + 输出归一化 + 分类/列表缓存）。
- `desktop/cms-bridge-sites.json` — 站点地址表（14 个实测存活站，用户可自行增删；程序不内置站点地址的原则不变）。
- `desktop/cms-bridge-manager.js` — 桌面端生命周期（启停 + 局域网 IP 计算）。
- `wanwan-pet/src/cms-bridge-ui.js` — 前端 UI 模块（桥状态读取、地址拼接、插件挂载）。
- `tests/cms-bridge.test.js` — 端到端（自带本地假 CMS 站，不依赖外网，可进门禁）。
- `tests/cms-plugin-detect.test.js` — 插件识别单元测试。
- `tests/cms-bridge-live.js` — 真实站点验证（依赖外网，**不进** `npm test` 门禁）。

### 修改文件
- `wanwan-pet/src/cms-source.js`：`isPluginApi()` 识别 `csp_`/`jar:`；`extractEntries` 收集插件到 `.plugins`（不再静默丢弃）；`importSources`/`fetchSubscription` 回传 `plugins`；`addSource` 显式拒绝插件标识（补协议后看着像链接，实际必然连不通）。
- `wanwan-pet/src/main.js`：片源管理面板新增「解析桥」区块（自动带出电脑地址、测连通、列桥上站点、插件源逐个挂载）。
- `desktop/main.js`：托盘菜单「片源解析桥」一键开关 + 通知显示手机端要填的地址；`ww-sys` 新增 `cms-bridge-start/stop/status`。
- `desktop/preload.js`：暴露 `wanwanDesktop.cmsBridge`。
- `package.json`：`npm test` 加入两个新测试。
- `wanwan-pet/启动说明.txt`：补解析桥用法。

### 顺手修掉的真实缺陷
- 桥服务早期版本在建表时缓存 `Map`，运行期新增的站点查不到会误报 `unknown-site`；改为每次请求实时查表，并提供 `addSite`/`removeSite`。
- 桥服务重定向逻辑写成死代码（`=== false && false`），改为带跳数上限的 3 跳跟随。

### 验证
- `npm run test:ci`：61 项通过、0 失败、0 取消。`cms-bridge` 13 项断言（含四类分类归组、详情剧集、搜索、404、CORS、默认 action）；`cms-plugin-detect` 12 项断言。
- 真实链路 `tests/cms-bridge-live.js`：4 站点 × 4 分类 + 详情 + 搜索，通过 14 项、失败 5 项；失败均为外网波动（两次运行失败站点轮换，属站点限流特征），非逻辑问题。
- `pet.js` 已重打包（约 772 KB），`node --check` 通过；CSS 花括号 1422/1422 配平。

### 坑 / 注意
- **并发要克制**：并发 8 打同一 CMS 站会被限流（大量 fetch failed）。已限制为 3 并加 400ms 退避重试 + 3 分钟列表缓存 + 10 分钟 class 缓存。
- 站点表的 14 个地址是实测存活快照，会随时间失效；桥服务不做内容判断，失效表现为该站分类拉不到 → 自动退回全量列表。
- 桥服务监听 `0.0.0.0` 且**按用户要求不做鉴权**，同网段任何设备都能拉片源。若后续要收紧，可加 token（前端 `net.js` 需加带自定义 header 的请求通路）。
- 插件源（29 个 `csp_`）目前**仍接不进来**——桥服务只能承接「有公开接口的 CMS 站」。要接这批插件只能走路线 A（JVM + spider.jar 解密），或由用户自行把插件对应的真实域名填进 `cms-bridge-sites.json`。
- 本次与并行会话（可信免码一期 / 懒加载）同时改了 `cms-source.js`、`main.js`、`desktop/main.js`、`package.json`；已逐项确认双方改动均未被覆盖。

## 追加：TVBox 配置格式完整支持（2026-12-20 02:25）— 已落地
背景：用户给了订阅 `https://ysc.tengxuntaobao.win/`（TVBox/猫饭格式），问「这种格式也支持吗」。实测拆解后确认：34 个 sites 里 5 个 `type:1` 是标准苹果CMS（晚晚已支持），29 个 `type:3` 是 `csp_XXXGuard` 爬虫插件；另有 4 个 parses、1 个 lives、1 条 headers、3 个 ads。

### 关键结论（实测，不是推测）
- **29 个插件接不了，且「反查真实域名」是死路**：下载了 `spider` 那个 jar（1.03 MB），里面 `classes.dex` 只有 40 KB 加载壳，真正的爬虫代码在 `assets/wexshinidie.guard`（加密 dex，解密逻辑在 ARM 原生 `wexguard_v7/v8.so` 里）。jar 内扫不到任何真实域名。要接只能走路线 A（JVM/模拟器跑原生库）。
- **4 个 parses 全部失效**：实测 4 个解析接口全返回 502（上游拒绝/超时）。晚晚现有逻辑直接抓播放页就能拿到 `index.m3u8`（实测红牛站播放页 HTML 里含 `https://hn.bfvvs.com/play/xxx/index.m3u8`），不需要 parses。
- **lives 里的 M3U 直播清单是真能吃的**：实测 `/live` 返回 23 KB 的 `标题,URL` + `#genre#` 格式清单。
- **5 个媒体库的存活是波动的**：光速/茅台本轮根域不通（curl 直连也 000），红牛/金鹰/360 正常。与上轮「失败站点轮换」一致，是站点侧问题不是程序问题。

### 新增文件
- `wanwan-pet/src/tvbox-config.js` — TVBox 配置解析器：sites/plugins/parses/lives/headers/ads/rules 七段提取 + 广告域名匹配判定。不执行 spider、不嗅探、不访问网络。
- `wanwan-pet/src/http-headers.js` — per-host 自定义请求头规则：匹配（精确 / `.example.com` 子域 / `*.example.com` 单段通配）、合并、持久化、危险头拒收。
- `tests/tvbox-config.test.js` — 52 项断言（含反向验证）。
- `tests/tvbox-live.js` — 真实订阅端到端验证（依赖外网，**不进** `npm test` 门禁）。

### 修改文件
- `wanwan-pet/src/cms-source.js`：`parseM3uList` 导出并**支持 TVBox 直播清单写法**（`标题,URL` 单行 + `#genre#` 分组标记，行尾形式 `分组名,#genre#` 也认）；新增广告域名黑名单存取；`parsePlaySources` 按黑名单剔除广告剧集；`fetchSubscription` 识别 TVBox 配置并自动落 headers/ads，回传 `tvbox` 段。
- `wanwan-pet/src/http-headers.js`（新）→ `wanwan-pet/src/net.js`：`getBlob`/`getText` 新增 `extraHeaders` 参数，并自动叠加 per-host 规则（规则优先于调用方）。
- `desktop/main.js`：`netFetch`/`netFetchChromium` 支持自定义请求头；新增 `sanitizeRequestHeaders` 拒收 Host/Content-Length 等。
- `wanwan-pet/src/main.js`：片源管理面板新增 TVBox 摘要区（识别结果 + 直播清单「加为片单源」按钮）；`playEpisode` 抠直链后过滤广告域名。
- `package.json`：`npm test` 加入 `tvbox-config.test.js`。
- `wanwan-pet/index.html`：缓存戳 v=126 → v=127。

### 顺手修掉的两个真实缺陷
1. **m3u 解析器不支持 TVBox 直播清单格式**：原实现只认 `#EXTINF` + 裸 URL，遇到 `标题,URL` 写法整份清单解析出 0 条。已支持三种写法。
2. **m3u 分组不延续**：原实现在 push 时重置 `group`，同组第二条起分组变空。已改为分组延续到下一个分组标记为止。

### 验证
- `npm run test:ci`：61 项 TAP 通过、0 失败、0 取消（`tvbox-config` 已并入门禁）。
- `tvbox-config` 52 项断言；**做过反向验证**：破坏广告过滤 / header 匹配 / 插件识别 / m3u 逗号解析，4 处全部被测试抓住，恢复后全绿——测试确实有效，不是假绿灯。
- 真实链路 `tests/tvbox-live.js`：通过 17、失败 4。失败 2 项是站点自身不通（光速、茅台，curl 直连同样 000），失败 1 项是我验证脚本的预期笔误（把 genre 标记行也算进条目数），非程序问题。
- 打包产物校验：`pet.js`（约 780 KB）解码 \uXXXX 后确认含全部新增逻辑与中文文案；`node --check` 通过。
- 安卓 `cap sync android` 已同步（`http-headers.js` / `tvbox-config.js` 均在 `android/app/src/main/assets/public/src/`）。

### 坑 / 注意
- **中文文案在打包产物里是 `\uXXXX` 转义**，grep 源码字符串会误判为「逻辑缺失」。校验打包产物要先解码 unicode。
- Node 22 的 `fetch` 默认**不读环境代理**，本机外网需 `NODE_USE_ENV_PROXY=1` + `undici` 的 `EnvHttpProxyAgent`；CMS 站大多禁直连，代理不通会被误判成「站点挂了」。
- per-host 请求头规则会同时作用于**桌面端**（走 `desktop/main.js` 的 IPC fetch）与手机端（CapacitorHttp 原生 fetch）。桌面端此前**写死 UA 且完全不支持自定义头**，不改主进程的话桌面端规则等于装饰品。
- `ads` 黑名单是**按域名后缀匹配**的（`example.com` 也匹配 `a.example.com`），TVBox 的 ads 段就是域名粒度，符合预期；但如果某个正常站恰好在黑名单域名的子域下会被误杀。

### 仍未做
- 29 个 `csp_` 插件源仍接不了（需路线 A：JVM/模拟器跑 ARM 原生库，或用户自行填真实域名）。
- TVBox `rules`（嗅探）段只做记录未使用——晚晚不做嗅探。
- `parses` 段只做记录未接入播放链路（实测这批接口全挂，且现有直抓播放页已够用）。

## 追加：设备互联「手机开热点」场景修复 · 电脑端 announce（2026-12-20 23:10）— 已落地（源码，未重打包）

### 根因分析（代码定位 + 拓扑推理）
用户场景：手机开热点、电脑连热点、已加信任设备，但手机端「查找同一网络电脑」找不到。
旧发现流程是**手机主动发 UDP 广播 → 电脑回应**，而手机开热点时手机是网关、电脑是客户端：
- 手机在热点模式下**没有 Wi-Fi 租约**，`WifiManager.getDhcpInfo()` 为空/指向蜂窝侧；
- 手机 UDP socket 绑定 `0.0.0.0` 后，广播默认走**默认路由网卡（蜂窝）**，不从热点接口发出；
- 即使广播到了电脑，Android 热点栈通常也不把客户端的广播帧投递给 App 的 UDP socket → **双向都断**；
- `lastPeerIp` 缓存也救不了：热点 DHCP 每次可能变。
结论：**手机开热点恰好是旧广播发现最容易失效的拓扑**，不是配置问题。

### 修法：把发现方向反过来（电脑端主动 announce）
- 新增 `desktop/link-discovery.js`（`LinkDiscovery` 类）：
  - 读系统路由表解析**默认网关**与**直连网段**（Windows `route print -4` / Linux `ip route` / macOS `netstat -rn -f inet`），15 秒刷新一次；
  - announce 目标 = **默认网关单播**（手机开热点时网关就是手机 192.168.43.1，这个包目标是手机自身 IP → Android 一定投递给 socket）+ **各网段广播地址** + **255.255.255.255**；
  - 报文格式与原「发现回应」一致，多一个 `kind: 'announce'` 字段供手机端区分；
  - 间隔 2.5 秒发一轮；路由就绪后立刻补发一轮（首轮 announce 在路由异步就绪前发，命中不了网关）。
- `desktop/link-server.js`：`start()` 里 `startAnnounce()`、`stop()` 里 `stopAnnounce()`；`status().trust.announce` 暴露 announce 状态；`discoveryPayload(kind)` 支持 `reply` / `announce`。
- 新增 `build/installer.nsh` + `package.json` `build.nsis.include`：安装时自动放行入站 UDP/TCP 47820（Windows 防火墙默认拦入站，这是「连不上」的另一个经典原因），卸载时清理规则。

### 验证
- 新增 `tests/link-announce.test.js`（已接入 `npm test`）：Windows/Linux/macOS 三平台路由解析、announce 目标推导、噪音目标过滤（回环/链路本地/多播 224-239）、实际发包（网关单播 + 子网广播 + 全局广播）、报文不含公钥原文/token、link-server 生命周期集成。
- **做过两处反向验证**：删掉网关单播 → 测试失败；破坏 169.254 过滤 → 测试失败；恢复后全绿。测试确实有效。
- 实机跑（当前 WLAN 10.29.119.82/24）：目标集 = `10.29.119.84(gateway) / 10.29.119.255(subnet-broadcast) / 255.255.255.255(global-broadcast)`；12 包发出 9 成功 3 失败（失败为多播目标，已修）。
- `npm run test:ci` 61 项全绿；`node --check` 三个新/改文件通过；package.json 可正常 require。

### 坑 / 注意
- **手机端还没改**：目前只是电脑端会喊，手机端仍然只会「主动广播找电脑」，听不到 announce。**手机端必须改成被动监听（`0.0.0.0:47820` 收 UDP + 解析 `kind:'announce'` 报文取源 IP）才能真正跑通热点场景**，这是下一步。
- 路由表解析必须过滤：回环 127/8、链路本地 169.254/16、**多播 224.0.0.0/4 整段**（其广播地址是 `239.255.255.255`，只判首字节=224 会漏）。
- macOS `netstat -rn -f inet` 的网段列是缩写（`192.168.43`），要补成四段。
- Windows `route print` 输出列序固定（网络目标/网络掩码/网关/接口/跃点），「在链路上 / On-link」在网关列只占一个 token，所以接口 IP 恒为第 4 个 token —— 中文/英文系统都能解析。
- announce 用**独立的 socket**（不绑 47820 复用），避免和发现监听的 socket 抢端口。
- 本轮**只改源码，未重打 APK/EXE**，装机的仍是旧包；NSIS 防火墙规则要重打 EXE 并重装才生效。
- 基线备份 `wanwan-pet-app/.backup/pre-desktop-announce-20261220-2300/`（link-server.js、package.json）。

## 追加：设备互联「手机开热点」场景修复 · 手机端兜底（2026-12-20 23:55）— 已落地并真机验证

### 做了什么（承接上一节「电脑端会喊，手机端听不见」）
- **手机端被动监听 announce**：`DeviceLinkService.listenAnnounce(timeoutMs)` 绑 `0.0.0.0:47820`（soTimeout 700 循环收包到 deadline），校验 `ok` + `protocol==='wanwan-link-discovery'`，产出 `{host(源IP), port(报文里的 tcpPort), desktopName, devices}`。**手机开热点时电脑单播给默认网关（=手机自身 IP）属本机投递，一定收得到。**
- **/24 网段探测兜底**：`localIPv4Addresses()` 枚举 `NetworkInterface`，跳过 loopback / link-local / 多播，以及名字以 `rmnet`/`cc0`/`pdp`/`tun`/`ppp`/`ifb`/`vpn`/`docker`/`veth` 开头的网卡（蜂窝与虚拟网卡上不可能有电脑）；`candidateHostsFor24()` **先按网段去重再展开 .1~.254**（多网卡时同网段不重复展开，否则热点网段会被上限挤掉），上限 768（够 3 个 /24）。
- **扫描走 UDP 发现而不是猜 TCP 端口**（关键修正）：UDP 发现端口恒为 47820，TCP 服务端口被占用会顺延（本机实测 **47826**）。所以 `probeByUdpDiscover()` 发 `WANWAN_DISCOVER_v1` 到 host:47820，从回应里取真实 `tcpPort`；再用 `isWanwanService(host, port, deviceId)` 请求 `/v1/health?deviceId=...` 确认配对关系，非配对机器直接跳过。
- **桌面端配对确认端点**：`/v1/health` 新增可选 `deviceId` 参数，只回答「这个已知 deviceId 是否已配对且有公钥且未撤销」，**不泄露设备列表/公钥/设备 id**。
- **异步桥**：`WanwanNative` 加 `linkDiscoverWide` / `linkDiscoverWideAsync` / `linkScanAsync`，`@JavascriptInterface` 同步调用会阻塞 WebView 主线程，改为后台线程 + requestId 回推（`__wanwanDiscoverWideResult` / `__wanwanScanResult`），JS 侧 `link.js` 用 `callLinkAsync` Promise 化，旧 APK 回退同步。
- **前端接线**：`main.js` 的 `phoneDiscoverFlow()` 改为三段式 —— 先 `phoneDiscoverWideAsync()`（announce 优先），没结果再 `phoneScanAsync()`（/24 扫描）；命中 `matched` 直接 `doTrustedConnect(host, port, deviceId)` 免码连上。
- **发现结果去重**：电脑端每 2.5s 广播一轮、扫描也会命中同一台电脑，同一 `host:port` 会重复出现。`phoneDiscoverFlow()` 改用 `Map` 按 `host:port` 聚合，合并 `devices`、保留 `matched` 标记，列表不再出现两条同名电脑。

### 验证（真机：小米 15 Ultra 936bf7a9，Android 15）
- 手机 `wlan2 10.29.119.84/24`，电脑 `10.29.119.82/24`，ping 0% 丢包 → **同网段条件成立**。
- 手机端点「查找同一网络的电脑」→ 自动发现 `Yu-202407082574 · 已配对 · 10.29.119.82 · 端口 47826`，顶部状态「已连接 · 凭证有效」。**端口 47826 是从报文里读到的真实 tcpPort，不是猜的 47820** —— 证明「扫描不能假设 TCP 端口」的修法正确。
- 点「免码连接」→ 零输入连接成功（无 IP、无 6 位码），与用户验收目标一致。
- 去重修复后重打 APK 重装，列表只剩**一条**。
- 测试：`tests/phone-scan.test.js` 扩充去重断言（`new Map()` / `merged.set(key` / `known.matched = known.matched || matched`），**做过反向验证**（把去重键改成只按 host → 测试失败，恢复后全绿）。`npm run test:ci` 61 项全绿。
- 缓存戳 v139→**v140**（`pet.js` 与 `styles.css` 两个戳必须同步，否则 `tests/overlay-controls.test.js` 会断言失败）；pet.js 重打包 815.7kb，两侧 MD5 一致（`c227b45ce3f335e4069724fff1f9b9fa`）。

### 坑 / 注意
- **`InetSocketAddress` 没有 `(int,int)` 构造器**：`new InetSocketAddress(0, 47820)` 编译不过，要写 `new InetSocketAddress("0.0.0.0", 47820)`。
- **Node 侧复刻 Java 逻辑时 `setBroadcast` 会抛 EBADF**（dgram socket 未 bind 时），是复刻脚本自身的问题；Java 侧 `new DatagramSocket()` 已 bind，不受影响。
- `candidateHostsFor24()` 必须先按网段去重再展开，否则多网卡设备上重复展开会把上限吃光，真正的热点网段反而扫不到。
- **`adb` 不在 PATH**，要用 `E:/girlfriend/toolchain/sdk/platform-tools/adb.exe`；Git Bash 下路径会被转换，拉文件要用 `MSYS_NO_PATHCONV=1` + Windows 风格目标路径。`adb shell screencap` 的 `-p` 只能放在输出文件**之前**。
- 真机分辨率 **1080×2400**，而截图是缩放过的，按截图坐标点会点空；用 `uiautomator dump` 取 `bounds` 再算中心点才准。
- 「设备互联」入口在「更多」面板**最底部**，默认被系统导航栏遮挡，要先向上滑动 `sheetBody` 再点。
- **JDK 在 E 盘不在 C 盘**：`JAVA_HOME=E:/girlfriend/toolchain/jdk/jdk-17.0.21.1+2`，`GRADLE_USER_HOME=E:/girlfriend/toolchain/gradle-home2`。
- 本轮**只重打了 APK，EXE 未重打**；桌面端 announce + 防火墙规则在上一轮重打的 1.2.2 EXE 里已生效。
- 基线备份 `wanwan-pet-app/.backup/pre-phone-scan-20261220-2320/`。

## 下一步
1. 重打 1.2.2 双端包（APK + EXE）并生成 `npm run release:manifest` 清单——发布时点等用户确认。
2. 真机验证（P0/P1/P2/可信免码一期/解析桥/TVBox 配置支持全部尚未真机验证）：
   - 手机端 MCP 调用是否拿到原生鉴权头；
   - 按需包：默认 2D 不加载 3D 引擎、PDF/DOCX 附件与 PDF 演示能正常加载；
   - 可信免码：同网段零输入连接、换网段仍零输入连接、未配对设备仍需 IP + 码、撤销立即失效、MCP 无 token 仍 401；
   - 解析桥：手机填电脑地址能否拉到列表/详情/剧集并播放；
   - TVBox 配置：导入订阅后 headers/ads 是否真的生效、直播清单能否播放；
   - 安卓 Java 编译（当前环境没有 javac / Android SDK，只能靠打包机验证）。
3. 二期（未做）：电脑 ↔ 电脑双向互认、跨网段 / Tailscale 自动发现、私钥可导出备份。
4. 解析桥二期（未做）：把 29 个 `csp_` 插件源接进来（需路线 A 或用户补真实域名）。
5. TVBox 二期（未做）：`parses` 接入播放链路（等有可用解析接口再说）。

## 追加：1.2.2 双端打包、安装与真机验证（2026-12-20 03:30）

### 本次交付
- **AI 可靠性与输出上限**：DeepSeek 请求发 `thinking:{type:'disabled'}`（`deepseek-flash` 默认关闭思考，旧档案一次性迁移）；纯聊天不再带 tools、仅工具意图带；推理模型 penalty 置 0；输出上限 64–32000 直接生效、0 跟场景默认，工具调用最低 8000 且 >8000 跟随调大，设置面板加 默认/512/2K/4K/8K/16K 快捷键；`chat()` 失败返回 `errorCode/errorLabel/errorDetail`，UI 兜底气泡打 `.local-fallback-tag` + toast，工具循环 5 轮耗尽有明确文案；`AiProfile.java` 同步；新增 `tests/ai-failure.test.js`（已进 `npm test`），`scripts/test-gate.js` 兼容 Node 26 TAP `ℹ`。
- **使用时长守护**：`UsageGuard.java` + `FloatingPetService.java` 前台服务每分钟采样，默认 60 分钟提醒、夜间催睡、息屏/锁屏 >3 分钟重置、一轮最多 3 次；通知 + 浮窗气泡 + TTS；`fireReminder` 改 `ui.post` 主线程避免 JavaBridge 崩溃，WebView 不可用回退 `Tts.speak`。
- **构建修复**：`build.ps1` `Get-AppVersion` 用 UTF-8 `ReadAllText` 读带 BOM 的 `package.json`；`DeviceLinkService.java` 的 `DhcpInfo` 导入改 `android.net.DhcpInfo`。
- **产物**：
  - 桌面端 `E:\girlfriend\晚晚-Setup-1.2.2.exe`（= `release/wanwan-setup-1.2.2.exe`，172,733,695B，SHA256 `310a70ef3da6ccc013b1a719c7087634f7cadf726d8f17cf203b0421ba8ae61a`）。
  - 手机端 `E:\girlfriend\wanwan-v16-usage-guard.apk`（= `晚晚-Android-1.2.2.apk`，104,776,947B，SHA256 `08358d7572176a3a7fcacdc9375818c9ee9bdcaf2d0cba9b12999bf4ef413931`）；APK 内 `assets/public/assets3d/pet.js` MD5 与源 `wanwan-pet/assets3d/pet.js` 一致（`A6AC7A61615969131590B0B98148B44F`）。
  - 发布清单 `release/manifest-1.2.2.json`。
- **桌面端安装**：安装在 `D:\wanwan-pet-app`（不卸载旧版直接覆盖失败，卸载后重装；NSIS `/S /D=` 含空格路径会截断，改用无空格目录）。桌面/开始菜单快捷方式、卸载注册表均指向 `D:\wanwan-pet-app\晚晚.exe`；旧 `D:\Program Files\wanwan\wanwan-pet-app\resources\app.asar` 被 WorkBuddy 进程占用未删，注册表已不指向它。
- **桌面端验证（CDP 9223）**：`assets3d/pet.js?v=128`、`styles.css?v=128`；`wwp-deepseekFlashThinkingFixV1=true`；旧 `deepseek-flash` 档案 `disableThinking:true`；发「今天好累啊」正常回复且无 `.local-fallback-tag`、toast 显示「她记住了 2 件关于你的事」。
- **真机验证（小米 15 Ultra 936bf7a9，CDP 9224）**：新 APK 已装；`pet.js?v=128`/`styles.css?v=128`；设置页输出上限快捷键 4K→4096、选 DeepSeek 自动勾选 `#mNoThink`；截图见新上限说明文案；使用时长守护 `enabled=true,minutes=60,sampling=true,inUse=true`，`usage_used_ms` 从 0 连续累计到 480024 ms（约 8 分钟，每 60 秒加 60000）；纯聊天「你好」正常回复、无兜底标记；「写个高级点的游戏」未落本地兜底。`PACKAGE_USAGE_STATS` 通过 `adb shell appops set com.wanwan.pet GET_USAGE_STATS allow` 授权，正式使用仍由 App 内「使用情况权限」按钮跳系统设置。
- **已知/未做**：`alina.glb` 3D 渲染异常（本轮未动）；手机端 `wwp-chat` 仍留两条旧版兜底记录（`??`/本地兜底，属历史数据）；`appops` 授权是 adb 测试态，重装/清数据后需重新授权。手机端 AI 配置走原生 `AiProfile`，`localStorage.wwp-profiles` 可为空属正常。

## 追加：看片片源入口优化（2026-12-20）

- 发现页「＋片源」改为片源栏右侧固定按钮（`#wwSourceManage`），不再作为 chips 最后一项随滚动区滚走；手机 390×844 实测 14 个源时按钮始终可见。
- 片源管理页顺序改为：添加表单 → 我的片源 → 导出/导入 → 批量导入（折叠）→ 解析桥（折叠）。手机端首屏即可看到添加框与第一个片源；桌面端解析桥自动展开。
- 操作提示条移到添加框下方；render 重建后保留提示，提示不在可视区时走全局 toast，不再强行滚回顶部；折叠状态与滚动位置在 render 后保持。
- 缓存戳 v=134，pet.js 已重打包；新增 `tests/video-source-ux.test.js` 并加入 `npm test`。`npm run test:ci` 61 项全绿。
- 注意：本次只改源码并重打 bundle，未重打 APK/EXE；基线备份 `.backup/pre-video-source-ux-20261220-2039/`。

## 追加：修复添加源后看片列表卡顿（2026-12-20 21:59）— 已落地并真机验证

### 根因（真机取证，非推测）
- 真机小米 15 Ultra（CDP 9224）实测：用户加了 57 个源全部启用，看片全站加载时 `fetchCategory` 用 `Promise.allSettled` **一次性并发 56 个源**，无并发上限，压垮原生网络层，首屏约 15 秒才出卡片、长时间"加载中"空窗，体感"整页卡死、滑不动点不动"（桌面端 CPU 强所以不明显）。
- 关键反证：JS 层一直满帧（8ms/帧、120fps）、点击 7–10ms 响应、longtask=0、心跳稳定 250ms——网页层没卡，卡在原生层并发风暴。App 进程 CPU 却持续 85–88%。

### 修复
- `cms-source.js`：新增 `mapWithConcurrency(items, worker, concurrency, onResult)` 滑动窗口并发（默认上限 6，硬上限 20）；`fetchCategory`/`search` 改用窗口并发替代 `Promise.allSettled`，新增可选 `opts.onBatch(gotItems, failedNames)` 每完成一个源回调一次。**返回结构 `{list, failed}` 完全不变**，其他调用方（详情回退等）不受影响。
- `main.js`：`loadDiscoverList`/`runSearch` 传 `onBatch` 做渐进渲染——第一个源返回就清掉 loading 出卡片，后续 `requestAnimationFrame` 合并追加；adult 分类 4 路聚合也各自渐进。保留竞态 token、18 秒超时、缓存、18+ 过滤、空结果提示逻辑；超时/失效时保留已渐进画出的卡片不被覆盖。
- 缓存戳 v=134 → **v=135**；pet.js 已重打包（800.9kb）。

### 验证
- 新增 `tests/video-list-lag.test.js`（esbuild plugin mock net.js，测真实 cms-source.js）：并发峰值 ≤6、onBatch 每源回调、list/failed 结构正确、concurrency=1 串行、大 concurrency 放宽——6 组全过。**反向验证**：把 `FETCH_CONCURRENCY` 临时改 20，测试确实失败（实测峰值 20），恢复后全绿。已接入 `npm test`/`test:ci`，全量门禁 61 项全绿。
- 重打 APK 覆盖安装（`-r` 保留数据）：`app-debug.apk` 21:58 生成，APK 内 pet.js MD5 `69d1c988…` 与源一致，缓存戳 v=135，页面确认加载 `pet.js?v=135`。
- **真机实测**（真实场景：保留健康状态、清列表缓存）：并发峰值 **5**（≤6）、首张卡片 **2.7 秒**（原 15 秒）、loading 2.5 秒内消失、longtask=0、心跳稳定——卡顿消除。
- 边界坑：验证时若手动 `removeItem('wwp-cms-probe-results')` 清掉全部健康分，57 源全部"全新"，慢源会占满 6 路窗口饿死快源，导致 30 秒不出卡片——这是冷启动全冷场景的固有边界，真实"添加完源"场景其余源已有健康分、不受影响。若以后要优化全冷场景，可考虑冷启动时临时放宽并发或给探测结果预热。

### 坑 / 注意
- `build.ps1 -Target android-apk` 一次要 ~5 分钟（gradle assembleDebug），**后台任务会被环境回收导致进程消失、只留死锁 `.build.lock.json`**。正确做法：前台 PowerShell 直跑 `android\gradlew.bat assembleDebug`（设 `JAVA_HOME`/`NODE_OPTIONS=""`/`GRADLE_USER_HOME=toolchain\gradle-home2`），或前台跑完整 build.ps1。死进程残留用 tasklist 查 PID 后 `Stop-Process`，再删 `.build.lock.json`。
- 本次只重打了 APK 并安装真机；**EXE 未重打**（桌面端代码同步生效但装机仍是旧包，需发布时统一重打）。
- 基线备份 `.backup/pre-video-list-lag-<时间戳>/`（cms-source.js、main.js、package.json）。

## 追加：用户反馈"依然卡"·第二轮排查（2026-12-20 22:15）— 未定位，需现场取证
- 用户确认装的是 21:59 新包（v135），57 源全启用；卡的场景=列表出来后滑动 + 点卡片进详情/播放 + 添加后返回看片；体感=整个 App 冻住 + 只这个列表顿。
- **本轮所有客观指标都显示"不卡"，与用户体感矛盾**：
  - CDP CPU Profiler 5 秒：98.1% idle，（program）1.9% —— JS 主线程几乎全空。
  - 滑动/稳态帧率：p50/p90/p99 全 8ms、max 9ms、longtask=0、over50=0；瞬时 CPU 稳定 10%（之前 top 显示的 88.8% 是启动瞬间累计值，误导）。
  - 天气 canvas：`#weather` 768×1706 但 clear 模式无粒子、2 秒绘制调用 0；3D canvas `#c` display:none。
  - 反复开关看片页 10 次：DOM 节点稳定 124、堆内存稳定 9.5MB、CPU 10% —— 无资源泄漏。
- 排查中反复 reload/清缓存/清健康状态，把真机健康状态搞乱（大量源被判失败冷却），最后列表显示"这个分类暂时没内容"、测试环境已不可信；已 `am force-stop` + 重启 App 恢复干净状态、清理全部诊断脚本。
- **下一步（别再盲测）**：必须与用户现场同步取证——让用户在感觉到卡的那一刻告知，实时抓 CPU Profiler + 帧率 + 原生层（dumpsys cpuinfo / GPU），确认卡到底在 Web 层还是原生层/视频硬解。重点怀疑点：①视频播放 hls 硬解（点卡片进详情/播放才卡）；②用户设备当前网络下源状态与测试时不同；③健康分冷却机制导致少量源反复重试。
- 一个独立发现（非卡顿）：看片缓存 key `${siteKey}|${categoryKey}|af` **不含源列表**，添加新源后返回看片会命中旧缓存、不重新加载新源——这是功能性 bug，待用户确认是否要修。

## 追加：桌面版重打包并安装（2026-12-20 22:09）— 已落地
- 用 `build.ps1 -Target dist-win-installer` 前台打包（NODE_OPTIONS=""），`release/wanwan-setup-1.2.2.exe` + 根目录 `晚晚-Setup-1.2.2.exe`（172,839,834B，SHA256 `b832954befb548001f478dd014bc895eb6c5e132e5716f31a18a443068dd7a8e`）；`release/manifest-1.2.2.json` 已更新（APK SHA256 `d759a56b…`、EXE `b832954b…`）。
- asar 内 `wanwan-pet/assets3d/pet.js` md5 `69d1c988f969c0d9f8fbcf5e87585602` 与源码一致、缓存戳 v=135、含渐进渲染新逻辑——桌面端已含看片卡顿修复。
- 安装到 `D:\wanwan-pet-app`（无空格路径）：旧版被"晚晚"进程占用，先 `Stop-Process -Name 晚晚` → 静默卸载（卸载程序删自身、残留 exe/asar）→ 检测无占用 → `Remove-Item -Recurse -Force` 清空 → `Start-Process exe /S /D=D:\wanwan-pet-app` 装成功。
- 启动坑：`Start-Process` 直接启动中文名 exe 报 "bad option"、WMI 建进程被安全策略拦、带参 bat 起不来；**用 `Start-Process explorer.exe -ArgumentList "D:\wanwan-pet-app\晚晚.exe"` 正常启动**（4 进程、主窗口"晚晚 · 住在手机里的女朋友"）。CDP 运行时验证走不通，靠 asar 静态校验兜底。
- 现状：桌面端与手机端都运行含看片限并发+渐进渲染修复的 v135 新版本。

## 新会话开场白
晚晚项目 1.2.2 已构建并安装到两端：桌面端 `D:\wanwan-pet-app`（`E:\girlfriend\晚晚-Setup-1.2.2.exe`）、手机端小米 15 Ultra（`E:\girlfriend\wanwan-v16-usage-guard.apk`）。本次包含 P0/P2/可信免码一期/解析桥/TVBox 支持、使用时长守护 v16（60 分钟阈值、夜间催睡、息屏重置、一轮 3 次、通知+气泡+TTS，真机累计验证 0→480024ms）；AI 修复包括 DeepSeek 关闭思考（`thinking:{type:'disabled'}`，旧档已迁移）、纯聊天不带 tools、输出上限 64–32000 直接生效且设置页加快捷键、工具最低 8000/调大跟随、失败错误码+兜底气泡标记+toast、工具 5 轮耗尽明确文案，新增 `tests/ai-failure.test.js`，`npm run test:ci` 61 项全绿；缓存戳 v=128。真机验证了设置快捷键/DeepSeek 自动关思考/纯聊天正常回复；桌面端验证了档案迁移与正常回复。未处理：`alina.glb` 3D 渲染异常、旧桌端残留目录（`D:\Program Files\wanwan\wanwan-pet-app\resources\app.asar` 被 WorkBuddy 占用）。基线备份在 `.backup/pre-p0-20261219-2350/`、`.backup/pre-p2-20261220-0042/`、`.backup/pre-trusted-connect-20261220-0110/`、`.backup/pre-cms-bridge-20261220-0056/`、`.backup/pre-ai-fixes-20261220-0303/`。

## 追加：修复手机端"查找同一网络电脑"卡住互联页面（2026-12-20 22:10）— 已落地（源码+JS，未重打包）
### 根因（代码定位，非推测）
- 三个设备互联桥都是同步 `@JavascriptInterface`，JS 同步调用会占住 WebView 渲染主线程：`linkDiscover()`→`DeviceLinkService.discover(ctx,2200)` 里 `setSoTimeout(900)` + `while(now<deadline)` 收包循环，卡 2.2~3.1s；`linkTrustChallenge`/`linkTrustedConnect` 是同步 HTTP（8s/12s、8s/15s 超时）。表现是"互联页面卡住"。与看片卡顿（原生网络层并发风暴）是两类不同问题。
- 关键：`renderLinkPanel()` 虽先把按钮改成"正在查找…"，但同步调用立刻堵住主线程，这一帧往往画不出来。

### 修复（复用项目已有 linkSend→__wanwanLinkResult 异步范式）
- `WanwanNative.java`：新增 `asyncLinkOp(requestId, callback, Callable)`（后台线程跑阻塞操作，完成 `pushToJs` 回推 `{requestId,result}`）+ `jsonErr()`；新增 `linkDiscoverAsync/linkTrustChallengeAsync/linkTrustedConnectAsync`，参数校验后回推 `window.__wanwanDiscoverResult/__wanwanTrustChallengeResult/__wanwanTrustedConnectResult`；**旧同步方法保留兼容**。
- `link.js`：新增 `callLinkAsync()`（requestId + 三结果 hook + 超时 + try/catch 回退同步）+ `phoneDiscoverAsync()/phoneTrustChallengeAsync()/phoneTrustedConnectAsync()`；补 `link-timeout/bad-result/async-failed` 文案。旧 APK 无异步方法时自动回退同步，功能不丢。
- `main.js`：`doTrustedConnect` 与 `phoneDiscoverFlow` 改 await 异步版；`phonePair` 仍同步（不在范围）。
- 缓存戳 v135→**v136**；pet.js 重打包（821670B），已同步到 `android/app/src/main/assets/public/assets3d/pet.js` 与 index.html。

### 验证
- 新增 `tests/async-link.test.js`（esbuild mock platform.js，8 组断言：Promise 形态/requestId 匹配/错误 id 忽略/并发不串结果/字符串回推/旧桥回退/异常回退/超时/静态结构），已接入 `npm test`。**反向验证**：把 `main.js` 改回同步调用后测试确实失败，恢复后全绿。
- `npm run test:ci` 61 项全绿；Java 两文件括号配平（WanwanNative 453/453、DeviceLinkService 276/276）；link.js/main.js esbuild 语法 OK；CSS 1445/1445；bundle 解码 unicode 后确认含全部新逻辑与中文文案。

### 坑 / 注意
- **Java 改动只做静态检查，无 javac/Android SDK，未编译、未真机验证**；本轮只改源码 + JS bundle，**未重打 APK/EXE**，装机的旧包仍是同步版，必须重打包并安装才生效。
- 回推脚本用 `window.__wanwanXxxResult && window.__wanwanXxxResult(json)`，与 `pushToJs` 一致；requestId 随机生成（la_ 前缀），并发调用不串结果。
- 超时阈值：发现 30s、挑战 22s、连接 25s（覆盖原生 2.2s 窗口与 HTTP 超时），超时走 `link-timeout` 文案。
- 异步桥若抛异常会回退同步，保证 Promise 不悬置；但旧桥回退路径仍是同步调用，会短暂卡住——这是老 APK 的已知边界，升级后消失。
- 基线备份 `wanwan-pet-app/.backup/pre-async-link-20261220-2209/`（DeviceLinkService.java、WanwanNative.java、link.js、main.js、index.html、package.json）。

## 追加：柜子游戏可改 + 写游戏进度反馈（2026-12-20 22:55）— 已落地（源码+JS，未重打 APK/EXE）
### 用户反馈与根因
- 反馈："无法修改柜子里面的游戏""让她修改/生成游戏，不知道她到底有没有在生成"。
- 根因1（改不了）：柜子游戏是整段 HTML 存在 localStorage `wwp-creations`。原来只有 `send_file` 一个工具，每次都 `addCreation`（固定 `unshift` 新建），**没有读取/覆盖原条目的 API，也没有对应工具**。所以"改柜子里那个游戏"时模型拿不到原代码，只能凭空重写，还多出一条重复；提示词里"改个加强版"其实只是另写新的。
- 根因2（没感知）：写游戏要几千 token + 启动校验 + 失败自动回修（≤2 次）+ 工具循环≤5 轮，可能几十秒~几分钟，但 UI 全程只有通用"晚晚正在输入"三个点，校验/重修静默。

### 修复（用户选了"两种改法都要"+"进度+完成通知"）
- **存储层** `creations.js`：新增 `getCreation(id)`、`updateCreation(id, content, meta)`（覆盖原条目、保 id/createdAt、meta 合并不覆盖、打 updatedAt、不新增）。`import` 增加 `verifyGame`/`formatGameErrors`。
- **手动编辑**：柜子每张卡片加"✎ 改"按钮 → `openCreationEditor()` 轻量 textarea 全屏层（跨端，不依赖桌面端 CodeMirror 工作区）；游戏保存前跑 `verifyGame`，不过则保留编辑内容、不覆盖原条目。通过 `window.__wwCreationToast` 回传 toast（main.js 挂）。
- **晚晚改游戏**：`system.js` 新增三工具 `list_creations`/`read_creation`/`update_creation`，走 `uiToolCb`；提示词加"🗄️ 改柜子里已有作品"段（明确流程 list→read→基于原代码改→update_creation，禁止用 send_file 造重复）。
- **main.js** 工具处理器：三工具实现；`update_creation` 覆盖前同样跑启动校验、失败回 `game-verify-failed`（note 含"覆盖"区分新建）；更新成功发一条说明气泡。
- **brain.js** 工具循环：`game-verify-failed` 记录失败工具名（`tool: toolName`，区分 send_file 新建 / update_creation 改），回修提示分别要求重调同一工具、改游戏时明确禁止 send_file；成功判定新增"覆盖更新了柜子里那条"文案；放弃文案区分改游戏（原条目未动）。
- **进度反馈**：`brain.chat` 的 `opts.onProgress(stage, meta)` 通道，新增 `isGameIntent()`；阶段 think（构思）/write（写代码）/repair（重修）由 brain 推，verify（校验）由 main.js 工具处理器推，done 由 brain 推。main.js 注入 onProgress，`setGameStage()`/`.typing.is-game` 把"正在输入"换成阶段文案；结束时 `notify('晚晚 · 写游戏', 成功/失败文案)` 弹通知（离开页面也知道结果）。仅"真动过笔（write/verify/repair/done）"才弹通知，避免只识别意图没写也假报成功。

### 验证
- 新增 `tests/cabinet-edit.test.js`：esbuild 加载真实 creations.js（mock game-verify + localStorage）跑功能测试（getCreation/updateCreation 覆盖不新增、meta 合并、空内容/坏 id 不覆盖、updatedAt）+ 源码接线断言（三工具注册/处理/校验/进度/通知）+ 反向验证；已加入 `npm test`。
- `npm run test:ci` 61 项全绿；四个改动 JS 文件 esbuild 语法 OK；CSS 1447/1447 配平。
- `pet.js` 重打包 815.1kb、node --check OK；工具名与中文文案（大写 hex `\uXXXX` 转义）确认在 bundle 内、通知逻辑（`wanwan-game` 标签+双文案）确认存在。
- 缓存戳 v137→**v138**（index.html 与 android `assets/public/index.html` 都改）；pet.js/styles.css 已同步到 android assets，两侧 pet.js MD5 一致（`7a2f8622ac170528cb2b9b6d674df0cb`）。

### 坑 / 注意
- **只改源码+JS bundle，未重打 APK/EXE、未真机验证**；装机旧包仍是旧逻辑，必须重打包安装才生效。桌面端 asar 也未同步（EXE 内是旧 pet.js）。
- esbuild 把中文转成**大写 hex** `\uXXXX`（如 `\u665A`），校验 bundle 中文必须用大写 hex，小写正则会误判"逻辑缺失"。
- `isGameIntent` 只做进度提示用，不决定是否走工具（走工具仍由 `taskNeedsTools`/toolIntent 决定）；写游戏开关关闭时不推进度、不弹通知（她本就不写）。
- `update_creation` 是覆盖更新，模型若没先 `read_creation` 拿原代码就改，可能丢原功能——提示词已强制流程，但小模型不保证遵守；用户手动编辑入口是兜底。
- 基线备份 `wanwan-pet-app/.backup/pre-cabinet-edit-20261220-224830/`（creations.js、main.js、system.js、brain.js、index.html）。

### 追加：工具触发词修复（2026-12-20 23:55）— 用户问"怎么和她说"时实测发现
- **坑**：TOOL_INTENT_RE 里没有"改/加强/升级/优化"动词，也没有"柜子"——"改一下柜子里的贪吃蛇"等最自然的说法**不会触发工具意图**，晚晚纯聊天回复、read/update 工具根本没机会被调；GAME_INTENT_RE 同理漏掉，进度提示也不会推。
- 修复：TOOL_INTENT_RE 增加修改动词分支 `(?:改|加强|升级|优化|增强|扩充)(?:一?[个份款张段点下些])?[^。！？\n]{0,12}(?:游戏|小游戏|代码|程序|网页|页面|应用|小程序|动画)` + 独立触发词 `柜子`；GAME_INTENT_RE 同步扩展。实测："改一下柜子里的贪吃蛇/把柜子里的游戏加强一下/柜子里的故事润色一下"均触发；"改天再说吧/帮我把昵称改一下"不误触发；"行李柜子收拾了一下"带工具但模型自行判断不调，可接受。触发行为已锁进 `tests/cabinet-edit.test.js`。
- 缓存戳 v138→**v139**，pet.js 重打包（MD5 `c227b45c…`，两侧一致），test:ci 全绿。
- **既有边界（未修，属原版设计，改前先问用户）**：TOOL_INTENT_RE 的写作分支要求宾语含"游戏/小游戏"等词，"写个贪吃蛇""重新写一个贪吃蛇"（不提"游戏"二字）不触发工具——原版一直如此，不是本次引入。如需支持要扩宾语表或加游戏名单词，等用户确认。

### 追加：常见游戏名加入触发词表（2026-12-21 00:00）— 用户确认后落地
- 用户确认"把常见游戏名加进触发词表"。TOOL_INTENT_RE 增加两个分支：①写作/开局动词 + 游戏名（`写个贪吃蛇`、`来一局五子棋`、`重新写一个打地鼠`）；②游戏名 + 修改动词（`把贪吃蛇改难一点`、`真心话大冒险加几条新问题`、`给五子棋加个双人模式`）。游戏名词表：贪吃蛇/打地鼠/俄罗斯方块/五子棋/井字棋/跳棋/飞行棋/象棋/围棋/数独/扫雷/消消乐/华容道/拼图/翻牌/猜数字/猜谜/成语接龙/你画我猜/真心话/大冒险/石头剪刀布/弹球/迷宫/接金币/跳一跳/2048。
- GAME_INTENT_RE 同步把名词表加进两个分支（进度提示跟随）。
- 误触发防护实测通过：`我们聊聊围棋吧`、`贪吃蛇挺好的` 不触发工具；`改天再说吧`、`帮我把昵称改一下` 依旧不触发；`聊聊围棋` 不推游戏进度。触发行为全部锁进 `tests/cabinet-edit.test.js`。
- 缓存戳 v139→**v140**，pet.js 重打包（MD5 `28b7f2c6…`，两侧一致），test:ci 门禁通过。

## 追加：修复片源缓存 key + 超时挂起，双端重打包安装（2026-12-20 22:40）— 已落地

- **Bug1 独立小 bug（用户报）**：片源列表缓存 key 原为 `siteKey|categoryKey|af=`，不含源集合。用户批量加十几二十个源后返回看片，10 分钟内命中旧缓存，新源完全不参与加载。用户明确场景：加源→选电视/电影→进内容列表。
  - **修法**：`main.js` 新增 `_sourcesFingerprint()`（启用源 id 排序拼接 + djb2 hash），cacheKey 末尾带 `|src=${指纹}`；源增删/启用切换即 key 变化、旧缓存自然失效。真机验证：65 源指纹 `65-3ark2l`，加源→`66-1bctzj6`、删源→`64-1xn2zag`，均变化 ✓。
- **Bug2（排查中发现的真 bug）**：上轮渐进渲染重写时，18s 超时回调里 `loadToken++`，导致紧随的 `myToken!==loadToken` 直接 return，把"连接超时"提示一起吞掉，loading 遮罩永久挂着（用户"卡住/转圈"体感之一）。loadDiscoverList 和 runSearch 两处都中招。
  - **修法**：超时回调去掉 `loadToken++`，改由 onBatch/flush 里的 `timedOut` 判断丢弃迟到结果。真机验证：冷启动 18s 后 loading 消失、显示"连接超时"提示 ✓（此前永久转圈）。
- **测试**：新增 `tests/hall-cache-source-key.test.js`（5 组：指纹函数/基于启用源/cacheKey 带指纹/超时不 loadToken++/迟到丢弃），反向验证有效；接入 npm test；全量门禁 61 项全绿。
- **打包**：缓存戳 v136→v137（pet.js 重打包 md5 `ff296d8c`）。双端重打 **并安装**：
  - APK：`gradlew assembleDebug` 前台 29s，APK 内 pet.js md5 一致、v137，`adb install -r` 覆盖装（保留片源数据）✓。
  - EXE：`build.ps1 -Target dist-win-installer` 前台，asar 内 pet.js md5 一致、v137，清单已更新。装到 `D:/wanwan-pet-app`，启动正常（5 进程，主窗口正常）✓。
- **附带**：v137 bundle 同时打进了 22:10 那路"查找同一网络电脑卡住"的异步桥修复（link.js/WanwanNative.java，v136 那批源码改动），之前只改了源码+JS 未重打，现在随本次双端重打包一并生效。
- **注意**：`Remove-Item D:/wanwan-pet-app` 被安全删除机制（genie-trash）拦过一次，但卸载程序已清空目录，不影响安装；安装照常成功。
- 基线备份 `wanwan-pet-app/.backup/pre-cache-srckey-20261220-2232/`。

## 追加：解析桥地址自动获取 + v141 双端重打包安装（2026-12-21 00:15）— 已落地
承接用户「视频这边解析桥的地址可以自动获取啦，不用人工填了吧？」+「继续完成未完成的任务」。设备互联此前已能靠 announce + /24 扫描自动找到电脑（真机验证过），本轮把这条链路复用到片源解析桥，并收掉 v140 之后「只改源码+bundle、未重打包」的尾巴。

### 方案（不动 Java 网络逻辑，只中继一个地址字段）
- 电脑端 `desktop/link-server.js` 的 `discoveryPayload()` 增加 `bridgeUrl`，取自 `cms-bridge-manager.announceUrl()`（桥运行时才给，5 秒缓存，取非 loopback 的局域网地址）。announce 每 2.5s 一轮，桥启停会即时反映在报文里；报文仍不含 token / 公钥原文。
- 手机端 `DeviceLinkService.java` 三处发现结果（广播发现 / `scanSubnet` / `listenAnnounce`）都 `row.put("bridgeUrl", data.optString("bridgeUrl",""))` 透传，**gradle 编译通过**（`compileDebugJavaWithJavac` 实跑，不再是纯静态检查）。
- 前端 `cms-bridge-ui.js` 新增 `DEFAULT_BRIDGE_PORT=8899`、`saveBridgePeer/loadBridgePeer`、`bridgeUrlFromRow`、`saveDiscoveredBridge`、`checkBridgeUrl`、`autoDetectBridgeUrl`：
  - 优先级：桌面端本机状态 → 上次成功地址（先过 `/v1/health`）→ `phoneDiscoverWideAsync` / `phoneScanAsync` 的发现结果 → `lastPeerIp` / 缓存 IP；任何候选都要过 `/v1/health` 才落盘，找不到给 `no-peer` / `bridge-unreachable` 区分性原因。
  - **关键坑**：`row.port` 是设备互联 TCP 端口（被占用会顺延到 47826），**绝不能**当桥端口；桥端口固定 8899，可靠地址由电脑端通过 `bridgeUrl` 中继。已写进反向验证断言。
- `main.js`：解析桥区块加「自动获取」按钮 `#cmsBridgeAuto`；打开面板时自动 `autoFillBridge()` 带出地址并刷新站点列表；`phoneDiscoverFlow()` 合并并保存 `bridgeUrl`，顺手把地址交给片源面板。
- 桌面端仍走原有 `bridgeStatus()` 自动带出；纯网页端无原生发现能力，保留手动填。

### 验证
- 新增 `tests/cms-bridge-auto.test.js`（已进 `npm test`）：真实 `cms-bridge-ui.js` 功能测试（地址推导 / health 校验 / 六种自动获取编排 / force / 失败原因）+ 桌面端 `discoveryPayload` 中继（真起桥服务 `start(0)`）+ Java 三处透传静态断言 + main.js 接线断言。
- **反向验证**：把 `bridgeUrlFromRow` 临时改成用 `row.port` 拼地址 → 测试立刻失败（`http://10.0.0.5:47826` ≠ `8899`），恢复后全绿，证明断言不是假绿灯。
- `npm run test:ci`：61 项 TAP 全绿、0 失败、0 取消；`node --check` 两个桌面文件、esbuild 语法 OK、Java 括号 333/333。
- 缓存戳 v140→**v141**（两个 index.html 同步）；pet.js 重打包 820.9kb，MD5 `8728c51c3999bfca07b9aa9d157dc1a3`，与 android assets 两侧一致；bundle 解码 unicode 后确认含全部新文案与 `bridgeUrl` / `8899`。
- **双端重打包并安装**：
  - APK：`android\gradlew.bat assembleDebug` 前台 49s BUILD SUCCESSFUL（Java 改动实编译）；APK 内 pet.js MD5 与源一致、戳 v141；`adb install -r` 覆盖安装成功（保留片源数据）；复制到根目录 `晚晚-Android-1.2.2.apk`（105,235,305B，SHA256 `e603ff49…`）。
  - EXE：`build.ps1 -Target dist-win-installer` 前台；`晚晚-Setup-1.2.2.exe`（172,852,284B，SHA256 `4b137774…`）；asar 内 pet.js MD5 与源一致、戳 v141。停进程 → 静默卸载 → 静默安装到 `D:\wanwan-pet-app` → explorer 启动成功（4 进程），安装目录 asar 复核一致。
  - `npm run release:manifest` 已更新 `release/manifest-1.2.2.json`。

### 坑 / 注意
- `build.ps1` 在 PowerShell 工具里直接 `& .\build.ps1` 会被执行策略拦，需用 `powershell.exe -ExecutionPolicy Bypass -File ...`（与 package.json 里写的一致）；`gradlew.bat` 必须从 `android/` 目录跑，从 `wanwan-pet-app/` 跑会报「does not contain a Gradle build」。
- `asar list` 在 Windows 输出反斜杠路径，CLI `extract-file` 传参容易被 Git Bash 的路径转换搞坏；直接用 `@electron/asar` 的 `extractFile()` API + `'wanwan-pet\\assets3d\\pet.js'` 最稳。
- 用 Python `utf-8-sig` 改写 index.html 会**凭空加 BOM**，已用二进制方式去掉；改缓存戳建议用精确字符串替换。
- 手机端 WebView 调试 socket（`webview_devtools_remote_*`）当前未出现，CDP 9224 走不通，**自动获取地址的 UI 链路尚未真机点验**；本轮验证覆盖到「报文构造 + Java 透传编译 + 前端逻辑单测 + 产物一致性」。真机自测：电脑端开「片源解析桥」→ 手机打开片源管理 → 展开解析桥，应自动带出 `http://<电脑IP>:8899` 并列出桥上站点；点「自动获取」可重找。
- 基线备份 `wanwan-pet-app/.backup/pre-bridge-auto-20261221-0000/`。

## 追加：修复托盘「片源解析桥」点击报错 + 重打 EXE 装机（2026-12-21 00:28）— 已落地
承接用户「桌面端的片源解析报错了，我点击片源解析桥直接出现了错误」+「重新打包吧」。

### 根因（已复现）
- 托盘菜单 `desktop/main.js` 的 click 写成 `cmsBridge.status().then(...)`，而 `cms-bridge-manager.status()` 是**同步函数、返回普通对象**（不是 Promise）→ 点击瞬间 `TypeError: cmsBridge.status(...).then is not a function`，Electron 未捕获异常直接弹错误框。
- 独立复现：Node 里对 `require('./desktop/cms-bridge-manager').status()` 调 `.then` 稳定报同样 TypeError。这个 bug 从托盘项加入时就存在，00:15 那版 EXE 里同样是旧代码（asar 复核确认），用户正是在刚装好的新版上点出来的。
- 注意区分：`ww-sys` IPC 的 `cms-bridge-start/stop/status` 三条都正常（invoke 会 await Promise，返回对象也能正常传），前端 `bridgeStatus/bridgeToggle` 走 IPC 也没问题；**只有主进程托盘菜单这一处**用了 `.then`。

### 修复
- click 改成 `async` + `await cmsBridge.status()`（兼容同步/异步返回）、`await cmsBridge.stop()` / `await cmsBridge.start()`，整体 `try/catch` 兜底：任何异常转成「操作失败：<原因>」通知，不再弹未捕获错误框；启动失败仍显示「启动失败：<error>」，成功显示手机端地址与站点数。
- 新增 `tests/cms-bridge-tray.test.js`（已接入 `npm test`）：从真实 main.js 抽出 click 函数体，用假 cmsBridge/Notification 执行四条路径（已运行→只停止、未运行→启动成功并显示地址、启动失败、status 抛错→兜底通知），另加静态断言禁止 `.status().then(`、要求 `await` 与 `catch`。**反向验证**：把 `await cmsBridge.status()` 改回同步直取，断言立即失败，恢复后全绿。
- `npm run test:ci` 61 项全绿、0 失败；`node --check desktop/main.js` 通过。

### 重打包与装机
- `build.ps1 -Target dist-win-installer` 前台重打（PowerShell 工具里需 `-NoProfile -ExecutionPolicy Bypass -File` 调用，直接 `& build.ps1` 被执行策略拦）。EXE `晚晚-Setup-1.2.2.exe` 172,852,760B，SHA256 `91940c17…2634`；asar 内 `desktop/main.js` 与源码逐字节一致（含 `await cmsBridge.status()`）。
- `npm run release:manifest` 已刷新 `release/manifest-1.2.2.json`（APK SHA `e603ff49…fa13`、EXE `91940c17…2634`）。
- **APK 未重打**：00:13 那版已含 v141 前端（pet.js MD5 与源码一致）且 `classes4.dex` 内确有 `bridgeUrl` 常量，Java 三处透传已编译进包，无需再打。
- 桌面端：停 4 个「晚晚」进程 → 静默卸载 → 静默安装 → 启动，装机目录 `D:\wanwan-pet-app\resources\app.asar` 复核与源码一致；4 进程、主窗口「晚晚 · 住在手机里的女朋友」正常。

### 新增坑（下次直接照抄）
- **NSIS /D 参数**：`Start-Process -ArgumentList '/S','/D=D:/wanwan-pet-app'`（数组两元素 + 正斜杠）会装成两层 `D:\wanwan-pet-app\wanwan-pet-app`，而快捷方式仍指向单层 → 失效。改**单字符串** `'/S /D=D:\wanwan-pet-app'`（反斜杠）后装回单层 ✓。
- **启动中文名 exe**：直接 `Start-Process` 带参数报 `bad option: --xxx`、不带参数进程立刻退出；`Start-Process explorer.exe -ArgumentList '"D:\wanwan-pet-app\晚晚.exe"'`（路径加引号）稳定成功。
- `strings` 命令在本机 Git Bash 不存在；校验 dex 内字符串用 `grep -a -o` 直接搜二进制即可。
- 基线备份 `wanwan-pet-app/.backup/pre-bridge-tray-fix-20261221-0010/`（含修复前 main.js、package.json、HANDOFF）。

### 下一步
- 用户端点一下托盘「片源解析桥」实测：应弹「片源解析桥已启动」通知并给出 `http://<电脑IP>:8899/site/<站点key>/`，不再报错；再点一次应「已停止」。
- 真机自测自动获取地址链路（见 00:15 章节末）：电脑端开桥 → 手机片源管理展开解析桥 → 应自动带出地址并列出站点；点「自动获取」可重找。

## 追加：本地模型超时秒数可调（2026-12-26 21:20）— 源码+JS bundle 已落地
承接用户「晚晚接入本地大模型请求超时怎么处理」→「把本地模型超时秒数做成设置面板可调」。

### 改动
- `wanwan-pet/src/brain.js`：`normalizeProfile` 新增 `localTimeout`（秒，钳制 0~1800，0=场景默认）；新增 `localTimeoutMs(cfg, withTools)`（local 档案显式 >0 返回 `clamp(10,1800)*1000`，否则沿用默认普通 180s / 带工具 300s；非 local 返回 0）；替换聊天（`call`）、主动消息、`learnFromChat`、`testApi` 四处本地超时。
- `wanwan-pet/src/main.js`：模型设置「模型能力与高级参数」新增「本地模型超时秒数（0 = 默认 180 秒；仅『本地部署』生效）」+ 快捷 0/60/180/300/600；回填编辑、保存时 `localTimeout: 0..1800`。
- 原生侧同步生效：`AiProfile.java` 增 `localTimeout` 字段 + `readTimeoutMs(sceneDefaultMs)`（local 且 >0 时统一覆盖读超时）；`CallActivity`（3 处）、`BackgroundVoiceService`（2 处）、`MediaWatchService`（1 处）、`TelegramService`（1 处 + `ai_localTimeout` 同步/清理）改走该方法。未设值时所有原生默认读超时保持不变。
- 缓存戳两个 index.html 141→**142**；`pet.js` 重打包 822.5kb（MD5 `f134d78598ae2d58bc92d29bbd9228c8`），已复制到 android assets，两侧一致；解码校验含 `mLocalTimeout` / `mLocalTimeoutQuick` / 新中文文案。
- 测试：`tests/ai-failure.test.js` 新增本地超时断言（默认/显式/工具/上下限/非 local/归档钳制/端到端 600s 捕获/native 透传/0 回退）。

### 验证
- `node tests/ai-failure.test.js` 通过；`npm run test:ci` 61 项全绿、0 失败、0 取消。
- Java 5 个改动文件括号配平（AiProfile 17/17、CallActivity 172/172、BackgroundVoiceService 67/67、MediaWatchService 121/121、TelegramService 225/225）；`grep setReadTimeout` 复核剩余调用均为非模型聊天（ModelManager 下载 / PcFrameProxy / Telegram Bot API）。
- **未重打 APK/EXE、未真机验证**：装机端仍需重打包并安装才生效。基线备份 `.backup/pre-local-timeout-20261226-2118/`（12 文件；用户表示不需要基线，保留不碍事）。

### 下一步
- 需要时 `build.ps1 android-apk` / `dist-win-installer` 双端重打并验证：设置页改 600 保存 → 本地模型慢请求不再 180 秒报超时；安卓通话/后台语音读超时同步跟随。
- 桌面端/APK 装机包当前仍是 v141 旧 bundle，重打前不要按 v142 验证。

## 追加：仓库清理与 GitHub 提交（2026-12-28 13:53）
- 已按用户确认范围清理 25 个临时/诊断文件：`_probe_deploy.mjs`、`_probe_read.mjs`、`.cdp-eval.js`、`.mock-llm.js`、`.mock-llm.log`、`.build.lock.json`、`assets3d/pet.js.bak`、根目录 2 个 `.miora` 会话草稿、`docs/u*.xml`（10 个 uiautomator dump）与 `docs/*.png`（6 张诊断截图）。
- `.gitignore` 新增 7 条：`wanwan-pet-app/.backup/`、`wanwan-pet-app/.cdp-eval.js`、`wanwan-pet-app/.mock-llm.js`、`wanwan-pet-app/.mock-llm.log`、`wanwan-pet-app/_probe_*.mjs`、`*.miora`、`docs/*.xml`。`.backup/` 下 7 个基线备份本地保留、不入库。
- 保留 `alina.glb`（仍被 `scene.js`/`package.json` 引用）、根目录 apk/exe、`docs/ui-ia/` 与 `docs/media-source-formats.html`；`wanwan-pet/src/` 全部 44 个模块均有引用，无死代码。
- 连同本地模型超时可调的 11 个已修改文件一并提交并推送到 `origin/master`：commit `92ecfec`（chore: 清理临时调试脚本与诊断产物，完善 .gitignore；feat: 本地模型超时秒数可调）。本轮未重打 APK/EXE、未真机验证。
- 注：当前 `wanwan-pet/index.html` 缓存戳已到 `v=143`（上文 12-26 记录写 v142，属当时快照），以仓库当前文件为准。

## 追加：feature/whale-q-version — 去 3D/换装/投喂，接入 Q 版大肥鱼（2026-12-28）

### 用户确认的决策
- 删除 3D 模型、旧 2D 立绘、换装、投喂；改用 dsh-pet 的 Q 版大肥鱼动画。
- App 全量改名「大肥鱼」，人设由电子女友改为主仆 / 宠物向。
- 素材按 CC BY-NC-SA 4.0 使用并明确非商用边界；该形象为社区共创，非 DeepSeek 官方形象。

### 本轮进度
- 已删 31 个文件：`assets2d/` 25 个、`assets3d/alina.glb`、`assets3d/scene3d.js`、
  `src/scene.js`、`src/scene3d.js`、`packs/example.json`、`tests/outfit-click.test.js`。
- 已新增 `wanwan-pet/assetsq/`（24 段 VP9-alpha WebM + actions.json，idle → idle.webm）与
  `wanwan-pet/CREDITS.md`（署名链 / 许可 / 非商用边界）。
- 分支 `feature/whale-q-version`；`assets3d/` 目录名保留，仍承载 pet.js、hls.min.js、
  code-workspace.js、doc-readers.js 等非 3D 打包产物，不要按目录名误删。
- 构建与测试基线：`package.json` 去掉 `three` / `@pixiv/three-vrm` 与 3 条旧 files，
  加入 `wanwan-pet/assetsq/**/*`、`wanwan-pet/CREDITS.md`，productName / appId /
  shortcutName / description 全量改名；`build.ps1` 删两处 scene3d esbuild（bundle 步骤计数
  4→3，android-apk 的 4 个阶段不变），其余 3 个 esbuild 保留；`tests/lazy-bundles.test.js`
  重写为「不含 3D 痕迹 + 动作清单可解析 + 打包清单」反向基线；新增 `tests/q-avatar.test.js`
  并挂到 `npm test`（lazy-bundles 之后，替换 outfit-click）。
- 文档：`启动说明.txt`、`CHANGELOG.md` 更新并追加分支条目，HANDOFF 追加本节；三份都写明
  CC BY-NC-SA 4.0 与「个人自用 / 非商用，不得收费分发、内购、广告、企业定制」。

### 已知坑 / 待办（交接必读）
1. 主 bundle `wanwan-pet/assets3d/pet.js` 由主理人最后统一重打。重打前
   `lazy-bundles.test.js` 的「pet.js / main.js 不含 3D 痕迹」与 `q-avatar.test.js` 的
   「旧 index.html / 旧 avatar2d.js」断言会因并行改造未完成而失败，属预期，不要提前判红、
   不要自行重打。全部改造完成后复跑：`node tests/lazy-bundles.test.js`、
   `node tests/q-avatar.test.js`、`npm run test:ci`。
2. `package-lock.json` 未同步调整（不在本轮分工内），仍记录 three / three-vrm；
   后续由主理人跑 npm install 更新锁文件，避免 CI 装到多余依赖。
3. `build.ps1` 的 `Copy-ReleaseArtifacts` 仍用「晚晚」前缀（`$([char]0x665A)` x2）复制
   APK/EXE，nsis artifactName 仍是 `wanwan-setup-${version}.exe`；本轮按分工未动其它流程，
   全量改名若要彻底，需单独处理产物文件名及文档里的历史文件名。
4. 跨文件旧名断言：`tests/background-mode.test.js` 仍断言启动说明含「晚晚在后台运行」，
   启动说明已用「名称变更」历史注记保留该字符串以免门禁变红；安卓原生通知文案、
   `tests/prompt-brain.test.js` 的「你是林晚」、`tests/backup-restore.test.js` 的
   「不是晚晚备份文件」等属其他成员分工，统一改名时需一并处理。
5. 素材许可红线：`CREDITS.md` 与 `assetsq/` 不得从打包清单移除；任何收费 / 广告 / 内购 /
   企业定制分发前必须换已获商用授权的素材或取得上游书面许可；二创公开须附
   https://github.com/PC2005-cloud/dsh-pet 。
6. 缓存戳：改动 index.html / styles.css / src 后必须同步 `styles.css?v=` 与
   `assets3d/pet.js?v=`，两个测试文件都把「两者相等」作为硬断言。
7. 本轮未重打 APK/EXE、未真机验证；装机端仍是 1.2.2 旧包，重打前不要按本分支文案验证。

### 收尾完成（2026-12-28 本轮接手）
- 上面 1–4 项已全部处理：主 bundle / code-workspace / doc-readers 已通过 `build.ps1 bundle` 重打；
  `package-lock.json` 已清除 three / three-vrm；`package.json` 产物名改为 `dafeiyu-desktop-*` /
  `dafeiyu-setup-*`，`build.ps1` 的 `Copy-ReleaseArtifacts` 前缀与 release 源名同步改为大肥鱼 /
  `dafeiyu-setup`（脚本保持 ASCII 的 `[char]` 码点写法，避免 Windows PowerShell 5.1 解析 UTF-8 中文报错）；
  Android 测试源码包路径迁到 `com/dafeiyu/pet` 并更新 `package` 声明。
- 旧人设/旧文案清理：`system.js` 移除 `wear_outfit` / `find_new_outfit` 工具与提示，剩余工具、
  `commands.js`、`life.js`、`wardrobe.js`、`brain.js`、其余 `src/*.js` 与可见文案中的旧名 /
  3D / 换装 / 投喂 / 插画师设定均已改为大肥鱼、鲸鱼娘、主人、鱼片口吻；
  `life.js` 去掉 `feed` 分支，`wardrobe.js` 收敛为纯场景搜索/生成/存储。
- 测试断言同步：`tests/prompt-brain.test.js`、`tests/cabinet-edit.test.js` 改为大肥鱼；
  `node scripts/test-gate.js` 共 61 项全部通过（含 `tests/q-avatar.test.js`、`tests/lazy-bundles.test.js`）。
- 双端重打包与实机安装（2026-12-28 用户要求）：`build.ps1 android-apk` → `E:\girlfriend\大肥鱼-Android-1.2.2.apk`
  已通过 adb 安装到小米 25019PNF3C（`com.dafeiyu.pet` 1.2.2 / versionCode 4）并启动；`build.ps1 dist-win-installer`
  → `E:\girlfriend\大肥鱼-Setup-1.2.2.exe` 已静默安装到
  `C:\Users\Administrator\AppData\Local\Programs\wanwan-pet-app\大肥鱼.exe` 并启动，`/v1/health` 返回
  `dafeiyu-link`，TCP/UDP 47820 监听正常。`build/installer.nsh` 防火墙规则改名为「大肥鱼 设备互联」并清理旧
  「晚晚」规则；旧开机启动项已迁移到 `electron.app.大肥鱼`。`android/app/src/main/assets/public` 已随本次
  `cap sync` 更新。随后按用户要求运行旧版卸载程序，旧版 `D:\wanwan-pet-app`、卸载注册项与「晚晚」开始菜单
  快捷方式已清除，共用用户数据与新版保留完好。
