# 素材来源与授权清单 · v3

本文件记录 `docs/character/wanwan-vrm-v3/wanwan.vrm` 用到的**全部**外部素材。
原则：只使用可免费下载、且明确允许个人使用与修改的素材，CC0 优先；未购买任何素材。

## 0. 版本差异说明

**v3 没有引入任何新的第三方素材，并且去掉了一件 CC-BY 素材**：

| 变化 | 说明 |
| --- | --- |
| 移除 | 发型资产 `elvs_lady_hippy_hair`（Elvaerwyn，CC-BY）**不再使用**。整顶头发由 `build/26_hair.py` 程序化生成（722 条发束），发丝贴图 `hair_strand_2k.png` 由 `build/texgen.py` 生成。 |
| 新增 | 逐颗牙齿 / 牙龈 / 闭合口腔 / 舌体几何（`build/27_extras.py` 程序化）、放松手指姿态（`25_tpose.py` 烘焙）、发帽 `HairCap`。均为本机生成，随项目授权。 |

因此**对外分发时只剩牛仔裤一件需要 CC-BY 署名**。

## 1. 直接进入模型的第三方素材

| 素材 | 具体文件 / 来源 | 作者 | 授权 | 用途 | 是否改动 |
| --- | --- | --- | --- | --- | --- |
| MakeHuman 基础人体网格 | MakeHuman Community 1.2 / MPFB2 2.0.18 `data/3dobjs/base.obj` | MakeHuman Community | **CC0 1.0** | 身体与头部基础拓扑 | 是（39 条形态 target 塑形、T-pose 重定向、权重平滑） |
| MakeHuman 骨骼（含手指） | MPFB2 `data/rigs/default.mhskel` | MakeHuman Community | **CC0 1.0** | 55 根 humanoid 骨骼 + 手骨 | 是（A-pose→T-pose、手指放松弯曲烘焙进 rest） |
| 面部 / 身体形态 target | MPFB2 `data/targets/*` | MakeHuman Community | **CC0 1.0** | 东亚女性、22 岁、清秀柔和 | 是 |
| 口型 target | MPFB2 visemes（`visemes01` 包） | Mika Suominen | **CC0 1.0** | aa / ih / ou / ee / oh | 是（烘焙为 shape key） |
| ARKit 表情单元 | `faceunits01`（eyeBlink / browInnerUp / mouthFrown / eyeSquint） | Mika Suominen | **CC0 1.0** | blink / happy / sad | 是（blink 程序化生成，见 README） |
| 皮肤贴图 | `onlytheghosts_young_eurasian_female` | OnlyTheGhosts | **CC0 1.0** | 2K 漫反射 / 粗糙度基底 | 是（唇色、眼线、腮红、肤色噪声、头皮改色、毛孔法线） |
| 奶白针织毛衣 | `toigo_fisherman_sweater` | MargaretToigo | **CC0 1.0** | 默认服装 | 是（改奶白色、下摆包覆腰头、袖窿/腋下权重） |
| 白帆布鞋贴图 | `toigo_flats`（仅 Shoe.png） | MargaretToigo | **CC0 1.0** | 帆布鞋布面贴图（鞋体已改为程序化生成，代理网格已删除） | 是（提亮） |
| 眉毛 | `mindfront_eyebrows_08` | Mindfront | **CC0 1.0** | 眉毛 | 是（统一深色材质） |
| 睫毛 | `mindfront_eyelashes_02` | Mindfront | **CC0 1.0** | 睫毛 | 是（统一深色材质） |
| **浅蓝牛仔裤** | `elvs_jeans_straight_leg` | **Elvaerwyn** | **CC-BY 3.0 / 4.0**（MakeHuman 资产区默认 CC-BY） | 默认牛仔裤 | 是（改浅蓝洗水、被下摆覆盖处内收 15 mm、腰线回中腰） |

## 2. 工具链

| 工具 | 版本 | 授权 | 用途 |
| --- | --- | --- | --- |
| Blender | 4.2.9 LTS | GPL-2.0-or-later | 无头建模 / 绑定 / 渲染 / 导出 |
| MPFB2 | 2.0.18 | CC0 1.0 | MakeHuman 人体生成与资产装配 |
| VRM Add-on for Blender | 4.x | MIT | VRM 1.0 humanoid / 表情 / SpringBone / meta 导出 |
| three.js | 0.180 | MIT | 校验 + 弹簧模拟运行时 |
| @pixiv/three-vrm | 3.6.1 | MIT | 校验 + 弹簧模拟运行时（与 App 版本区间一致） |

## 3. 署名要求（CC-BY 部分，必须保留）

对外分发本模型时请保留以下署名（已同时写入 VRM `meta.thirdPartyLicenses` 与 `meta.copyrightInformation`）：

- Jeans: “elvs_jeans_straight_leg” by **Elvaerwyn** — MakeHuman Community, CC-BY.

头发已改为程序化生成，**不再需要**对 `elvs_lady_hippy_hair` 的署名。

## 4. 自制资产（随项目发布，可用于商业场景）

`skin_normal_2k.png`（毛孔微法线）、`eye_iris_2k.png`（虹膜）、`hair_strand_2k.png`（发丝卡）、
`skin_diffuse_2k.png` 的妆面层、全部牙齿/牙龈/口腔/舌几何、发帽、722 条发束几何、
发骨与 SpringBone 参数、放松手部 rest pose、T-pose 绑定与权重平滑结果——
均由本仓库 `build/` 下脚本生成，无第三方权利负担。
