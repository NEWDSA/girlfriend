# 大肥鱼更新记录

> 说明：1.2.2 及以前的条目是历史记录，保留当时的名称、安装包文件名与功能描述
> （如「3D/2D 形象」「冷启动减负」）以便追溯；当前状态以最上方的分支条目为准。

## feature/whale-q-version（Q 版大肥鱼分支，进行中）
- 去 3D：删除 `alina.glb`、`src/scene.js`、`src/scene3d.js`、`assets3d/scene3d.js`，
  移除 `three` / `@pixiv/three-vrm` 依赖与 3D 按需加载器；`build.ps1` 不再产出 3D 场景包。
  `assets3d/` 目录名保留，仍承载 pet.js、hls.min.js、code-workspace.js、doc-readers.js 等非 3D 打包产物。
- 去 2D 立绘 / 换装 / 投喂：删除 `assets2d/` 25 个文件、`packs/example.json`、
  `tests/outfit-click.test.js`；`avatar2d.js` 重建为 Q 版动画驱动，交互入口移除换装与投喂。
- 接入 dsh-pet 的 Q 版大肥鱼动画：新增 `wanwan-pet/assetsq/`（24 段 VP9-alpha WebM +
  `actions.json`），按状态切换 idle / happy / wave / shy / sleep / wake / angry 等动作。
- 全量改名「大肥鱼」：`productName`、`appId`（`com.dafeiyu.desktop` / `com.dafeiyu.pet`）、Android
  包目录与测试包名、NSIS 快捷方式、产物名（`dafeiyu-desktop` / `dafeiyu-setup`、发布目录
  `大肥鱼-Android/Setup-*`）、发现与互联协议（`DAFEIYU_DISCOVER_v1` / `dafeiyu-link-discovery` /
  `dafeiyu-link`）、Android 通知渠道 `dafeiyu_*`、包描述、启动说明与人设统一为主仆 / 宠物向，
  去掉电子女友与 3D 表述；内部 `wwp-*` / `wanwan-*` 键名与临时文件名保留兼容。
- 构建与测试基线同步：`build.files` 纳入 `wanwan-pet/assetsq/**/*` 与 `wanwan-pet/CREDITS.md`；
  `npm test` 移除 outfit-click、新增 `tests/q-avatar.test.js`；`tests/lazy-bundles.test.js`
  改为「不含 3D 痕迹 + 动作清单可解析 + 打包清单」的反向基线；`package-lock.json` 已
  `npm install --package-lock-only` 清除 three / three-vrm 残留。
- 素材许可与边界：新增 `wanwan-pet/CREDITS.md`，形象与动画按 **CC BY-NC-SA 4.0**
  （署名 · 非商业性使用 · 相同方式共享）使用，署名链为 @上善无形 → @ZipZipPipe →
  PC2005-cloud/dsh-pet；仅限个人自用 / **非商用**，不得收费分发、内购、广告或企业定制，
  衍生作品须同许可共享；商用须更换已授权素材或取得书面许可。该形象为社区共创，
  非 DeepSeek 官方形象，未获深度求索背书或授权。
- 主 bundle 与两个按需包已通过 `build.ps1 bundle` 重打（`assets3d/pet.js` 改为 Q 版驱动，
  无 3D/旧 2D 痕迹）；`node scripts/test-gate.js` 61 项全部通过。
- 双端打包并安装：`build.ps1 android-apk` 产出 `大肥鱼-Android-1.2.2.apk`（54.1 MB）并 adb
  安装到小米 `25019PNF3C`，`com.dafeiyu.pet` 启动正常；`build.ps1 dist-win-installer` 产出
  `大肥鱼-Setup-1.2.2.exe`（119.5 MB），静默安装到
  `C:\Users\Administrator\AppData\Local\Programs\wanwan-pet-app\大肥鱼.exe` 并启动，
  `/v1/health` 返回 `app: dafeiyu-link`，设备互联 TCP/UDP 正常监听 `47820`。
- `build/installer.nsh` 防火墙规则名由旧「晚晚」改为「大肥鱼 设备互联 TCP/UDP」并兼容清理旧规则；
  安装过程中旧版开机启动项已迁移为 `electron.app.大肥鱼`；随后运行旧版卸载程序，旧「晚晚」程序目录、
  卸载注册项与开始菜单快捷方式已移除，新版与共用用户数据不受影响。

## 1.2.2（已构建并安装）

### 解析桥地址自动获取
- 片源解析桥不再需要人工填 `http://电脑IP:8899`：电脑端设备互联的 announce / 发现回应报文中继当前桥地址，手机端发现结果透传该地址，片源管理面板自动带出并校验。
- 面板新增「自动获取」按钮；地址来源按可靠性排序：本机桥状态 → 上次成功地址（先验证）→ 发现报文中继的 bridgeUrl → 发现到的电脑 IP + 默认端口，任何候选都要过 `/v1/health` 才写入。
- 设备互联「查找同一网络的电脑」顺手把桥地址带给片源面板，热点 / 广播不通时也能用缓存 IP 与 `/24` 扫描结果。
- 新增 `tests/cms-bridge-auto.test.js`（含反向验证）；缓存戳升到 v=141，双端重打包并安装。

### 看片片源入口优化
- 看片发现页的「＋片源」从可滚动的片源 chips 末尾移到片源栏右侧固定按钮，源多时无需再滑到底部即可添加/管理片源。
- 片源管理页把「添加表单 + 我的片源列表」放到最前，批量导入与解析桥改为默认收起的折叠区；手机端展开即见片源，桌面端解析桥仍自动展开。
- 添加/改名/删除/重置等操作提示改为在重建面板后保留；提示条不在可视区时改用 toast，不再强行把页面滚回顶部。
- 新增 tests/video-source-ux.test.js 回归门禁，缓存戳升到 v=134，pet.js 已重打包。

### AI 可靠性与输出上限
- 新增「关闭思考模式」对 DeepSeek 的处理：请求体发送 `thinking:{type:'disabled'}`，不再与正文争抢 `max_tokens`；DeepSeek Flash 新建档案默认关闭思考，旧档案一次性迁移为关闭，仍可手动打开。
- 纯聊天不再附带 21 个工具定义，仅在明确工具意图（搜索、文件、表格、写游戏/网页/脚本、换场景等）时才发送 `tools`；推理模型的 `presence_penalty` / `frequency_penalty` 置 0。
- 输出上限改为「调大调小都直接生效」：普通回复 `maxTokens`（64–32000），`0` 跟随场景默认；工具调用最低保持 8000，调到 8000 以上时工具输出同步调大；模型设置新增 默认 / 512 / 2K / 4K / 8K / 16K 快捷值。
- 模型失败不再静默降级：`chat()` 返回带 `errorCode` / `errorLabel` / `errorDetail` 的错误对象，界面 toast 具体原因（HTTP 状态 / 超时 / 空响应等），本地兜底气泡带「本地兜底回复 · 原因」标记；工具循环 5 轮耗尽返回明确中文文案 `tool-loop-exhausted`。
- 安卓原生 `AiProfile.java` 同步 DeepSeek 关闭思考与输出上限逻辑。
- 新增 `tests/ai-failure.test.js` 并入 `npm test` / `npm run test:ci`，覆盖迁移、思考开关、工具意图、token 上限、错误透出与工具耗尽。

### 使用时长守护
- 前台服务每分钟采样一次屏幕使用状态：连续用机达到阈值（默认 60 分钟，可调）时提醒，夜间推送催睡提醒；息屏 / 锁屏超过 3 分钟重置连续计时；一轮最多提醒 3 次。
- 提醒同时发系统通知并让桌宠开口（浮窗气泡 + TTS）；修复 `FloatingPetService.fireReminder` 在 JavaBridge 线程直接操作 WebView 的崩溃隐患，改为切主线程，WebView 不可用时回退原生 TTS。
- 设置面板提供开关、阈值调整、使用情况权限入口与「试一条」；APK 以 `wanwan-v16-usage-guard.apk` 存档。

### 发布同步
- 版本号统一到 1.2.2，Android `versionCode` 升到 4；桌面端安装包与手机端 APK 已重新构建并安装验证。
- `build.ps1` 构建后自动把 APK / EXE 复制到工作区根目录中文名，不再手工复制；修复 `Get-AppVersion` 读取带 BOM 的 `package.json` 失败与 `DeviceLinkService.java` 的 `DhcpInfo` 导入错误。
- 新增 `npm run release:manifest`，按版本生成包含 SHA256 的发布清单：`release/manifest-1.2.2.json`。
- 缓存戳升至 v=128。

### 交付物（2026-12-20 03:30）
- 桌面端安装包：`E:\girlfriend\晚晚-Setup-1.2.2.exe`（SHA256 `310a70ef…61a`），安装位置 `D:\wanwan-pet-app`，桌面/开始菜单快捷方式与卸载注册表均指向新位置。
- 手机端安装包：`E:\girlfriend\wanwan-v16-usage-guard.apk`（与 `晚晚-Android-1.2.2.apk` 同文件，SHA256 `08358d75…931`），已 `adb install -r` 到小米 15 Ultra（936bf7a9）。
- 真机验证：使用时长累计 `usage_used_ms` 由 0 按 60 秒递增到 480024 ms；设置页输出上限快捷值可点（4K→4096）、选 DeepSeek 自动勾选关闭思考；聊天纯文本正常回复无兜底标记；桌面端旧 DeepSeek 档案已迁移为 `disableThinking:true` 并正常回复。

### 可信设备免配对码（一期）
- 首次配对时手机与电脑交换设备公钥（手机端用 AndroidKeyStore 生成不可导出的 EC P-256 密钥，私钥不出原生层），交换成功后该设备成为「可信设备」。
- 之后同网段连接不再需要 6 位配对码：客户端用私钥签一次性挑战，服务端验签通过后签发 24 小时短时 token，敏感接口仍走 `Authorization: Bearer`，P0 的收紧不放宽。
- 信任绑定设备密钥、不绑定 IP：换到新的局域网，只要两台设备仍能互通就能免码连接；IP 只负责找路。
- 三级找路：上次成功地址直连 → UDP 广播发现（回应只含设备名与公钥指纹，不含 token）→ 手动填 IP（仍免 6 位码）。
- 桌面端新增「可信设备与安全开关」：免码总开关（配对成功后默认开）、仅同网段、高风险二次确认，以及每台设备的任务 / MCP / 文件 / 投屏远控四项权限开关。
- 撤销设备时同时作废长期 token 与短时 token、清除未用挑战值，撤销后立即失效。
- 设备状态持久化补全新字段（公钥、指纹、权限、tokenVersion、安全开关），重启后不丢失；`pair()` 的 `platform` 不再写死为 android。
- 安卓端新增 `linkTrustChallenge()` / `linkTrustedConnect()` / `linkDiscover()` 原生桥；`stateJson` 增加 `trusted` / `sessionValid` / `lastPeerIp`。
- 备份模块排除信任密钥类字段（`trust-key` / `private-key` / `public-key` / `device-key` 等），避免复制备份等于复制身份。
- 新增 `tests/trusted-connect.test.js`（51 项断言，含真实 HTTP 链路与 UDP 发现），扩展 `tests/link-auth.test.js` 与 `tests/backup-restore.test.js`。

### 片源健康管理
- 片源导入与手动添加统一按稳定地址键去重，避免同一地址因末尾斜杠或格式推断差异被重复加入。
- 片源 id 改为「时间戳 + 去重后缀」，修掉同一毫秒内添加两个源会产生相同 id、导致健康状态互相覆盖的问题。
- 探测结果持久化增加健康分、连续失败次数与指数失败冷却；成功清零并恢复，失败按 2/4/8… 分钟冷却，封顶 30 分钟。
- 分类聚合与跨源搜索默认跳过冷却源并按健康分排序；全部冷却时自动回退，避免内容区空白。
- 详情获取在源冷却或失败时按健康分自动切到备用源；片源管理面板显示健康分/冷却时间，并提供「重置健康」。
- 真实使用结果（聚合/搜索/详情）也会写回健康状态，不再只依赖手动「测连通」。

### 冷启动减负
- PDF.js（含内联 worker）与 mammoth 拆到按需包 `assets3d/doc-readers.js`，仅在读取 PDF/DOCX 或打开 PDF 演示时加载。
- three.js / three-vrm / GLTFLoader 拆到按需包 `assets3d/scene3d.js`，默认 2D 形象不再加载 3D 引擎。
- 主 bundle 从约 3.6 MB 降到约 758 KB；`build.ps1` 与 Electron 打包配置同步纳入两个按需包。
- 新增 `tests/cms-source-health.test.js` 与 `tests/lazy-bundles.test.js`，`npm run test:ci` 保持全绿。

### 测试可信度
- 修复 `tests/pc-input.test.js` 假进程不回 `releaseAll`、以及生产端 `unref` 定时器导致事件循环提前耗尽的问题，19 项测试从 15 项 cancelled 变为全部真实通过。
- 新增 `npm run test:ci` 门禁：聚合 TAP 的 `fail` / `cancelled`，任一非零即退出码 1。
- 新增 `tests/link-auth.test.js`、`tests/backup-restore.test.js`，全套测试共 61 项通过。

### 设备互联安全
- `Authorization: Bearer <token>` 现在与 `?token=` 等价可用。
- `/v1/mcp/tools`、`/v1/mcp/call`、`/v1/mcp/upload` 改为必须提供有效设备 token，不再以“服务已开启”兜底放行。
- 安卓端新增 `linkAuthHeader()` 原生桥，只把鉴权头交给前端，token 仍留在原生存储。

### 数据备份
- 更多菜单新增「数据备份 · 导出 / 恢复」。
- 一键导出 localStorage 与知识库、素材、技能、立绘四类 IndexedDB 数据；API Key、Token 等字段脱敏，配对 token 不进备份。
- 支持合并 / 覆盖两种恢复模式，恢复前校验文件结构，不会删除备份里没有的现有数据。

## 1.2.1
- 3D/2D 形象、聊天与多模型、知识库、语音、提醒、桌面桌宠、设备互联、看片与片源管理、模拟电话、代码工作区等能力。
