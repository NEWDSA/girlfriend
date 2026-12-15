# 晚晚（林晚）VRM v1 · 素材来源与授权清单

本清单记录拼装 `wanwan.vrm` 所用到的**全部**外部素材。所有素材均为免费下载、允许个人使用与修改，**没有购买任何商业素材**。
优先级：CC0（公有领域贡献）> CC-BY（署名即可）。CC-BY 素材已在模型 `meta.thirdPartyLicenses` 与本文件中署名。

## 1. 基础人体、骨骼与面部形变

| 用途 | 素材 | 作者 | 授权 | 来源 | 本项目的修改 |
| --- | --- | --- | --- | --- | --- |
| 基础人体网格 `base.obj`（19158 顶点） | MakeHuman 基础网格，随 MPFB 2.0.18 分发 | MakeHuman Community / Joel Palmius | **CC0 1.0** | https://github.com/makehumancommunity/mpfb2 （v2.0.18，`src/mpfb/data/3dobjs/base.obj`）；项目主页 http://www.makehumancommunity.org/ | 按「东亚女性 / 22 岁 / 163cm」写入 macro 目标后烘焙；删除 5778 个 helper 顶点 |
| 完整人形骨骼（163 骨，含 5 指 × 3 节 + 脚趾） | MPFB 内置 `rig.default.json` + `weights.default.json` | MakeHuman Community | **CC0 1.0** | 同上，`src/mpfb/data/rigs/standard/` | 直接使用；导出时映射到 VRM 1.0 humanoid 55 根骨骼 |
| 脸型 / 五官形变目标（30 个 target） | MPFB 内置 targets（head/chin/cheek/nose/eyes/mouth/eyebrows/forehead） | MakeHuman Community | **CC0 1.0** | 同上，`src/mpfb/data/targets/` | 组合 30 个 target 做「清秀柔和」东亚女性脸型，烘焙进 Basis |
| 口型 / 眨眼 / 表情形变 | MakeHuman "Visemes 01"（Microsoft 风格 22 个 viseme） | Mika Suominen | **CC0 1.0** | https://files.makehumancommunity.org/functional/visemes01.zip （页面 http://static.makehumancommunity.org/assets/assetpacks/visemes01.html） | 取 `aa_02`、`y_iy_ih_ix_06`、`w_uw_07`、`ey_eh_uh_04`、`ao_03` 作为 aa/ih/ou/ee/oh |
| 眨眼 / 口型辅助（ARKit 52 blendshape） | MakeHuman "Faceunits 01" | Mika Suominen | **CC0 1.0** | https://files.makehumancommunity.org/functional/faceunits01.zip | 取 `eyeBlinkLeft/Right` 合成 blink，取 mouthSmile / cheekSquint / eyeSquint / browInnerUp / mouthFrown 合成 happy、sad |

## 2. 皮肤与妆容

| 用途 | 素材 | 作者 | 授权 | 来源 | 本项目的修改 |
| --- | --- | --- | --- | --- | --- |
| 皮肤漫反射（2048×2048） | `onlytheghosts_young_eurasian_female`（skins01 包） | OnlyTheGhosts | **CC0 1.0** | https://files.makehumancommunity.org/asset_packs/skins01/skins01_cc0.zip （页面 http://static.makehumancommunity.org/assets/assetpacks/skins01.html） | 叠加淡妆层（唇色、眼线、眼影、腮红，按 3D 顶点位置投影到 UV）；另生成 2K 粗糙度贴图 |

## 3. 服装、头发与配件

| 用途 | 素材 | 作者 | 授权 | 来源 | 本项目的修改 |
| --- | --- | --- | --- | --- | --- |
| 奶白针织毛衣 | `toigo_fisherman_sweater`（shirts01 包） | MargaretToigo | **CC0 1.0** | https://files.makehumancommunity.org/asset_packs/shirts01/shirts01_cc0.zip | 重着色为奶白（保留原针织纹理与法线贴图，放大到 2K） |
| 浅蓝牛仔裤 | `elvs_jeans_straight_leg`（pants02 包） | **Elvaerwyn** | **CC-BY**（署名） | https://files.makehumancommunity.org/asset_packs/pants02/pants02_ccby.zip | 重着色为浅蓝牛仔布，叠加程序化斜纹与竹节纹理，重采样到 2K；腰头上提覆盖毛衣下摆 |
| 黑色长卷发 | `elvs_lady_hippy_hair`（hair02 包） | **Elvaerwyn** | **CC-BY**（署名） | https://files.makehumancommunity.org/asset_packs/hair02/hair02_ccby.zip | 重着色为黑色（保留 alpha 发丝），贴图放大到 2K |
| 眉毛 | `mindfront_eyebrows_08`（eyebrows01 包） | Mindfront | **CC0 1.0** | https://files.makehumancommunity.org/asset_packs/eyebrows01/eyebrows01_cc0.zip | 改为深棕色材质 |
| 睫毛 | `mindfront_eyelashes_02`（eyelashes01 包） | Mindfront | **CC0 1.0** | https://files.makehumancommunity.org/asset_packs/eyelashes01/eyelashes01_cc0.zip | 改为黑色材质 |
| 平底鞋 | `toigo_flats`（shoes01 包） | MargaretToigo | **CC0 1.0** | https://files.makehumancommunity.org/asset_packs/shoes01/shoes01_cc0.zip | 重着色为米白帆布 |

> 每个 `.mhclo` 文件头部自带作者与 license 字段（`# author …` / `# license CC0|CC_by`），可与上表逐条核对。

## 4. 工具链（非美术素材）

| 工具 | 版本 | 授权 | 用途 |
| --- | --- | --- | --- |
| Blender | 4.2.9 LTS | GPL-2.0-or-later | 无头（`blender -b`）拼装、绑定、表情、材质、渲染、导出 |
| MPFB (MakeHuman Plugin for Blender) | 2.0.18 | GPL-3.0-or-later（插件代码），生成资产 CC0 | 生成人体、应用 target、加标准骨骼与权重、拟合 mhclo 服装/头发 |
| VRM Add-on for Blender | 4.10.5 | MIT | VRM 1.0 humanoid / 表情 / meta 设置与导出 |
| three.js | 0.180 | MIT | 校验脚本运行时加载 |
| @pixiv/three-vrm | 3.6 | MIT | 校验脚本运行时加载（与 App 使用的版本区间一致） |

## 5. 署名要求（CC-BY 部分）

若对外分发本模型，请保留以下署名（已同时写入 VRM `meta.thirdPartyLicenses` 与 `meta.copyrightInformation`）：

- Hair: “elvs_lady_hippy_hair” by **Elvaerwyn** — MakeHuman Community, CC-BY.
- Jeans: “elvs_jeans_straight_leg” by **Elvaerwyn** — MakeHuman Community, CC-BY.
- Body base mesh, rig, shape targets: MakeHuman Community — CC0.
- Skin: “onlytheghosts_young_eurasian_female” by OnlyTheGhosts — CC0.
- Sweater / shoes: MargaretToigo — CC0. Eyebrows / eyelashes: Mindfront — CC0.
- Visemes / face units: Mika Suominen — CC0.

## 6. 没有使用的东西

- 未使用 VRoid / VRM 样品模型（授权条款更严格）。
- 未使用 SMPL / Mixamo 骨骼与动画（需账号或非商用限制）。
- 未购买任何素材，未使用仓库内 `alina.glb`（来源与授权未在仓库中记录）。
