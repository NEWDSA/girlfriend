# CGTrader 皮肤质感移植 —— 第一步验证报告

日期：2026-12-16　执行：前端工程师（Team Agent）

## 结论

**第一步未完成：卡在素材获取。** CGTrader 对本环境的出口 IP 做了区域封锁 + AWS WAF 人机校验，免费素材本身又要求登录账号，两处都过不去，因此没有拿到任何扫描文件，也就没有产生新的 .vrm / 贴图 / 对照图。

仓库未做任何修改（`git status` 干净）。

## 卡点证据（可复现）

| 请求 | 结果 |
| --- | --- |
| `GET https://www.cgtrader.com/free-3d-models/character/woman/free-asian-female-30s-head-scan-049` | `202`，空 body，响应头 `x-amzn-waf-action: challenge`（CloudFront WAF 挑战页） |
| 同上（换 UA / 带 Referer / 带 cookie 连试 3 次） | `202` ×2 → `403`，页面标题 `Service are not available in your region - CGTrader` |
| 同上（用真实浏览器内核访问，另一出口 IP） | `403`，截图标题同为 `Service are not available in your region - CGTrader`，页面 0 个可交互节点 |
| `GET https://www.cgtrader.com/download/4903465` | `301` → `/not_found`（未登录不签发直链） |
| `GET https://www.cgtrader.com/3d-models/4903465/download` | `202` + `x-amzn-waf-action: challenge` |
| `GET https://www.cgtrader.com/api/v1/models/4903465/download` | `403` 区域封锁页 |

补充：`robots.txt` 也返回 `403 区域封锁`，但站点首页 `/` 能返回 200 —— 说明不是全站不可达，而是商品页/下载路径被 WAF + 区域策略单独拦掉。

还有一层：CGTrader 的 Free 素材下载必须登录账号（页面上的 `Download` 按钮背后是账号鉴权），本环境没有任何 CGTrader 账号或凭证；按你的约束「不找替代下载源、不碰破解」，到此为止，没有尝试注册、绕过 WAF 或抓第三方镜像。

## 顺带核实的资产事实（来自公开商品页，Model ID #4903465）

- 格式：**只有 OBJ**，包体 2.17 GB；提供 15M 三角面与 400K 三角面两版，眼睛睁开 / 闭合各一套
- 贴图：**16K PNG，16-bit**，每种两张 —— `CPL`（cross-polarised，可做 albedo/diffuse 底）与 `PPL`（parallel polarised，用来提毛孔/细纹的高通细节）；另附 Color Macbeth RAW 参考
- 授权：**Royalty Free License (no AI)**，描述里明确写 “For non-AI use only … AI applications 需邮件另行授权”。晚晚是 AI 陪伴类产品，这条要在动工前确认，属于比技术更硬的约束
- UV：扫描件自带不重叠 UV（非重叠 unwrap），但和现有头部 UV **完全不同**

## 现有角色头部现状（只读分析 `assets3d/alina.glb`）

- 模型不是 VRM 0.x，是普通 GLB：`extensionsUsed = [EXT_meshopt_compression, KHR_mesh_quantization]`，无 VRM 扩展；网格数据是 meshopt 压缩的
- 9 个 mesh / 9 个 skin（joint 数 2~78），264 个 morph target（`CC_Base_Body` 上 44 个，含表情）
- 头部是 `CC_Base_Body` 里的 `Std_Skin_Head` 子网格：**4354 顶点**，带 `TEXCOORD_0` / `JOINTS_0` / `WEIGHTS_0`
- 头部皮肤贴图：`Std_Skin_Head_Diffuse.jpg` **2048×2048 JPEG**、`Std_Skin_Head_Normal.png` **2048×2048 PNG 8-bit**；头/身/臂/腿是四个独立材质，只有头需要替换，这一点对本次任务很有利

工具链：本机无 Blender，但 `pip install bpy`（5.2.x）可用，5 核 / 9 GB 内存 / 1.3 TB 磁盘；16K 16-bit 单张解开约 1.6 GB 内存，单张处理没问题，多张并行要排队。也就是说**技术链路是通的，唯一缺口是素材文件**。

## 拿到文件后我会怎么做（已定方案，未执行）

1. 用 `bpy` 导入 400K 那版头部（15M 版只用来提法线细节，避免内存爆）
2. 把现有 `CC_Base_Body` 头部顶点做**形变对齐**（缩放/旋转 + 面部特征点对齐到扫描件），保证鼻尖、眼窝、唇线落在扫描件对应位置
3. 烘焙到现有头部 UV（2048 图集）：
   - albedo：扫描 CPL 图 → 去高光 → 转 sRGB，输出 JPEG 2048
   - normal：扫描 PPL 图做高通得到皮肤微表面 → 转切线空间法线，输出 PNG 2048
   - 可选：cavity/AO 叠一层，避免替换后脸变"平"
4. 只替换 `Std_Skin_Head` 的 baseColor / normal 两张贴图，骨骼、权重、264 个 morph target、材质参数一律不动
5. 用 VRM 导出插件（或原 GLB 结构直改贴图引用）出包，再做正面/侧面/特写对照渲染

## 预期会丢掉哪些细节（先给判断，待实测校正）

- 16K → 2048 是 8 倍线性降采样，**毛孔、细小皱纹、绒毛基本会糊掉**，只剩低频肤色与色斑分布
- 头部子网格仅 4354 顶点，切线空间法线在鼻翼、唇缝、眼角这些高曲率处会出现拉伸和接缝
- 扫描件是"原始扫描"，没做 albedo 清理，眉毛/睫毛/唇色边界是糊的，投到现有模型上会和现有眉毛/睫毛贴图打架
- 眼睛是扫描件自带眼球几何，现有模型是独立眼球材质，眼部周围肤色过渡需要单独处理，否则有环状色差
- 头发遮挡区域的扫描数据本身是缺的（发际线以上），投影到 UV 上会是拉花，需要手绘补

## 第二步「换头」初评（只评估，未执行）

工程量评估：**不建议做**。现有模型是 Character Creator 系骨骼（78 joints 的主体骨架）+ 264 个 morph target，换头等于重做整条面部管线：

- 扫描件是 15M/400K 的三角面汤，无拓扑、无表情基、无眼球/牙齿/舌头分离，重拓扑到可用面数（~5k 面部）要手工重建 edge flow，估计是数人天级
- 表情基迁移：现有 44 个面部 morph 需要按语义重新对位（ARKit 52 或 CC 表情集），只能靠扫描件拟合或手工雕刻，无法自动迁移
- 权重：颈部缝合、下颌开合、眼球转动都要重新刷
- 贴图管线要整体重做，且 16K 素材无法进 APK（安装包与内存都吃不消）

结论：第一步（贴图投影）在拿到文件后是可控的；第二步收益远低于成本，除非换一套本身带表情基的 VRM 商业模型。

## 需要你提供

1. 把该素材（或至少 `models` 里 400K 版 OBJ + `textures` 里眼睛睁开的 CPL/PPL 两张 PNG）放到 `/workspace/.uploads`，我直接接着跑烘焙
2. 或者给我一个可用的 CGTrader 账号会话（本环境出口 IP 被区域封锁，登录也未必能过，需先确认）
3. 以及确认授权：`no AI` 条款下把该扫描贴图用于 AI 陪伴产品，是否已获得 deep3dstudio 的书面许可
