# 素材来源与授权清单 · v2

本文件记录 `docs/character/wanwan-vrm-v2/wanwan.vrm` 用到的**全部**外部素材。
原则：只使用可免费下载、且明确允许个人使用与修改的素材，CC0 优先；未购买任何素材。

## 0. 版本差异说明

**v2 没有引入任何新的第三方素材。** 这一版新增的东西都是在本机程序化生成的：

| 新增内容 | 生成方式 | 授权 |
| --- | --- | --- |
| `skin_normal_2k.png` 毛孔微法线 | `build/texgen.py` 里 4 层 fBm + 26,000 个随机毛孔点，numpy 生成 | 自制，随项目 |
| `eye_iris_2k.png` 虹膜贴图 | `build/texgen.py` 极坐标放射纤维 + 瞳孔 + limbal ring | 自制，随项目 |
| 牙齿 / 舌头几何 | `build/27_extras.py` 脚本生成弧形齿列与压扁椭球舌体 | 自制，随项目 |
| 头发 SpringBone（16 根骨骼 + 4 链 + 5 collider） | `build/27_extras.py` 脚本生成 | 自制，随项目 |
| T-pose 绑定与权重平滑 | `build/25_tpose.py` 脚本烘焙 | 自制，随项目 |

## 1. 直接进入模型的第三方素材

| 素材 | 具体文件 / 来源 | 作者 | 授权 | 用途 | 是否改动 |
| --- | --- | --- | --- | --- | --- |
| MakeHuman 基础人体网格 | MakeHuman Community 1.2 / MPFB2 2.0.18 `data/3dobjs/base.obj` | MakeHuman Community | **CC0 1.0** | 身体与头部基础拓扑 | 是（形态 target 塑形、T-pose 重定向、权重平滑） |
| MakeHuman 骨骼（含手指） | MPFB2 `data/rigs/default.mhskel` | MakeHuman Community | **CC0 1.0** | 55 根 humanoid 骨骼 | 是（A-pose→T-pose） |
| 面部 / 身体形态 target | MPFB2 `data/targets/*` | MakeHuman Community | **CC0 1.0** | 东亚女性、22 岁、清秀柔和 | 是 |
| 口型 target | MPFB2 visemes（`visemes01` 包） | Mika Suominen | **CC0 1.0** | aa / ih / ou / ee / oh | 是（烘焙为 shape key） |
| ARKit 表情单元 | `faceunits01`（eyeBlink / browInnerUp / mouthFrown / cheekSquint / eyeSquint） | Mika Suominen | **CC0 1.0** | blink / happy / sad | 是（blink 改为程序化，见 README） |
| 皮肤贴图 | `onlytheghosts_young_eurasian_female` | OnlyTheGhosts | **CC0 1.0** | 2K 漫反射 / 粗糙度基底 | 是（唇色、眼线、腮红、头皮改色、毛孔法线） |
| 奶白针织毛衣 | `toigo_fisherman_sweater` | MargaretToigo | **CC0 1.0** | 默认服装 | 是（改奶白色、下摆包覆腰头、袖窿权重） |
| 白帆布鞋 | `toigo_flats` | MargaretToigo | **CC0 1.0** | 默认鞋 | 是（提亮） |
| 眉毛 | `mindfront_eyebrows_08` | Mindfront | **CC0 1.0** | 眉毛 | 是（统一深色材质） |
| 睫毛 | `mindfront_eyelashes_02` | Mindfront | **CC0 1.0** | 睫毛 | 是（统一深色材质） |
| **黑色长卷发** | `elvs_lady_hippy_hair`（MakeHuman Community 发型区） | **Elvaerwyn** | **CC-BY 3.0 / 4.0**（MakeHuman 资产区默认 CC-BY） | 黑色长卷发 | 是（改黑色、后移、重新刷 SpringBone 权重） |
| **浅蓝牛仔裤** | `elvs_jeans_straight_leg` | **Elvaerwyn** | **CC-BY 3.0 / 4.0** | 默认牛仔裤 | 是（改浅蓝洗水、腰头内收、裤型未改） |

## 2. 工具链

| 工具 | 版本 | 授权 | 用途 |
| --- | --- | --- | --- |
| Blender | 4.2.9 LTS | GPL-2.0-or-later | 无头建模 / 绑定 / 渲染 / 导出 |
| MPFB2 | 2.0.18 | CC0 1.0 | MakeHuman 人体生成与资产装配 |
| VRM Add-on for Blender | 4.x | MIT | VRM 1.0 humanoid / 表情 / SpringBone / meta 导出 |
| three.js | 0.180 | MIT | 校验脚本运行时加载 |
| @pixiv/three-vrm | 3.6 | MIT | 校验脚本运行时加载（与 App 版本区间一致） |

## 3. 署名要求（CC-BY 部分，必须保留）

对外分发本模型时请保留以下署名（已同时写入 VRM `meta.thirdPartyLicenses` 与 `meta.copyrightInformation`）：

- Hair: “elvs_lady_hippy_hair” by **Elvaerwyn** — MakeHuman Community, CC-BY.
- Jeans: “elvs_jeans_straight_leg” by **Elvaerwyn** — MakeHuman Community, CC-BY.
- 其余 CC0 部分建议（非强制）注明 MakeHuman Community / OnlyTheGhosts / MargaretToigo / Mindfront / Mika Suominen。

## 4. 没有使用的东西

- 未使用 VRoid / VRM 官方样例模型（授权条款更严格）。
- 未使用 SMPL / Mixamo 骨骼与动作（需账号或仅限非商用）。
- 未使用仓库内的 `alina.glb` 与 `legacy-assets/`（授权未在仓库中记录，按团队边界不处理）。
- 未购买任何素材。
