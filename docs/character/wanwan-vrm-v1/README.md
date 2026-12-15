# 晚晚（林晚）· VRM v1 交付说明

> 目标：写实成年东亚女性，22 岁，黑色长卷发、棕色眼睛、淡妆、清秀柔和；默认服装奶白针织毛衣 + 浅蓝牛仔裤。
> 结果：已产出一版**可用的 VRM 1.0 全身模型**（含手指骨骼、眨眼、五个口型），并跑通 `tools/vrm/inspect.mjs` 校验（26 项通过 / 1 项警告 / 0 失败）。
> 这一版是「风格化写实」的游戏级角色，**还不是** Metahuman 级照片写实；差距见文末。

## 1. 交付物

| 文件 | 说明 |
| --- | --- |
| [`wanwan.vrm`](wanwan.vrm) | **VRM 1.0** 角色，30.0 MB；同时已放入 `wanwan-pet-app/wanwan-pet/assets3d/wanwan.vrm` 供 App 直接加载 |
| [`renders/wanwan-fullbody-front.png`](renders/wanwan-fullbody-front.png) | 正面全身 |
| [`renders/wanwan-halfbody-front.png`](renders/wanwan-halfbody-front.png) | 正面半身（腰以上） |
| [`renders/wanwan-bust-front.png`](renders/wanwan-bust-front.png) | 正面胸像 / 面部特写 |
| [`renders/wanwan-expressions.png`](renders/wanwan-expressions.png) | 表情表：中性 / aa / ih / ou / ee / oh / blink / happy |
| [`ASSET-LICENSES.md`](ASSET-LICENSES.md) | 素材来源、作者、授权逐条清单（CC0 为主，2 项 CC-BY 已署名） |
| [`VERIFICATION.txt`](VERIFICATION.txt) | `tools/vrm/inspect.mjs` 的完整校验输出（26 PASS / 1 WARN / 0 FAIL） |
| `build/` | 可复现的 Blender 无头构建脚本（拼装 / 表情 / 材质 / 导出 / 渲染） |

## 2. 技术指标对照

| 指标 | 要求 | 本版本 | 结论 |
| --- | --- | --- | --- |
| 格式 | VRM 1.0，能进 three.js + @pixiv/three-vrm | `extensions.VRMC_vrm`，specVersion 1.0；用 three@0.180 + three-vrm@3.6 实际 `GLTFLoader.parse()` 加载成功 | ✅ |
| 人形骨骼 | 完整人形 + 手指 | 55 根 VRM humanoid 骨骼：hips/spine/chest/upperChest/neck/head、双臂双腿、5 指 × 每指 3 节（双手共 30 根）、脚趾、双眼、下颌 | ✅ |
| 眨眼 | 支持 | `blink`（+ `blinkLeft` / `blinkRight`），由 ARKit `eyeBlinkLeft/Right` 合成 | ✅ |
| 五个口型 | aa / ih / ou / ee / oh | 5 个独立 morph target，绑定到 VRM `aa/ih/ou/ee/oh` 预设；另附 `happy`/`sad` | ✅ |
| 贴图 | 2K 以上 | 8 张贴图全部 2048×2048（皮肤漫反射 + 粗糙度、虹膜、毛衣漫反射 + 法线、牛仔、头发、鞋） | ✅ |
| 三角面 | 8–30 万 | 189,004 tris | ✅ |
| 身高 / 落地 | 合理 | 1.614 m，最低点 −0.012 m（鞋底），A-pose 站姿 | ✅ |
| 材质 | 可进 glTF PBR | 7 个材质（PBR，含 1 个 alpha blend 头发） | ✅ |

校验命令（在仓库根目录）：

```bash
npm i three @pixiv/three-vrm        # 首次需要
node tools/vrm/inspect.mjs wanwan-pet-app/wanwan-pet/assets3d/wanwan.vrm
```

## 3. 这一版是怎么做出来的

全流程在 Linux 沙箱内用 **Blender 4.2.9 无头模式** 完成，没有手工建模、没有购买素材：

1. **身体**：MakeHuman/MPFB 2.0.18 生成基础网格（19158 顶点），写入 macro 目标（女性 / 22 岁 / 身高 1.61 m / 偏瘦 / 东亚 86% + 高加索 14%）。
2. **脸型**：叠加 30 个 MPFB 面部 target（下颌收窄、下巴收短、颧脂垫增厚、鼻翼收窄、鼻梁降低、眼裂加宽、内眼角 + 外眼角上挑、唇峰柔化……）后烘焙进 Basis，得到「清秀柔和」的东亚脸。
3. **绑定**：MPFB 标准骨架（163 骨）+ 其自带权重，全部顶点有权重；删除 5778 个 helper 顶点。
4. **表情**：用 CC0 的 Microsoft 风格 viseme target 建 5 个口型 key；用 ARKit face unit 合成 blink / happy / sad。
5. **服装与头发**：`mhclo` 代理按基础网格拟合（含权重与细分），再按需改色。
6. **穿模处理**：被衣物覆盖的躯干/四肢皮肤沿骨骼轴内缩 4.5–22 mm；毛衣下摆塞进牛仔裤内；牛仔裤腰头上提 34 mm 覆盖腰部，消除裸露与穿模。
7. **材质与贴图**：用 Python(numpy/Pillow) 合成 2K 贴图 —— 皮肤在 CC0 欧亚女性皮肤上按 3D 坐标投影淡妆（唇色 / 眼线 / 眼影 / 腮红），毛衣重着色奶白并保留针织法线，牛仔程序化叠加斜纹与竹节，头发重着色为黑色并保留 alpha 发丝。
8. **导出**：VRM Add-on 4.10.5 设置 humanoid 骨骼映射、表情绑定、meta 与授权信息后导出 VRM 1.0。

## 4. 与目标的差距（诚实评估）

### 4.1 造型与写实度

| 项目 | 现状 | 差距 |
| --- | --- | --- |
| 整体写实度 | 风格化写实（接近「中高模游戏角色」） | 距照片级 / Metahuman 仍有明显距离：皮肤无次表面散射、无毛孔级细节，面部轮廓由 30 个宏观 target 拼出，缺乏解剖级雕塑 |
| 面部 | 脸型、鼻唇比例符合东亚年轻女性，正面观感柔和 | 眼睑只有低模褶皱、无法表现内眦赘皮细节；唇形偏钝；颧骨—下颌过渡偏软；缺少法令纹 / 卧蚕等微结构 |
| 眼睛 | 程序化 2K 虹膜（棕色、有放射状纤维与角膜缘环）+ 24 mm 眼球 | 无角膜折射与湿润高光、无泪阜与下眼睑遮挡，虹膜纹理由程序生成，近距离仍显「CG」 |
| 头发 | CC-BY 长卷发，alpha 卡，重着色黑色 | 卡面发丝在大特写下能看出层次；有一缕发丝掠过面颊；**无 SpringBone，不会随动作摆动**；无毛囊级 groom |
| 口腔 | 仅有带内口贴图的闭合口腔网格 | **没有牙齿与舌头**（MakeHuman 系统素材包 267 MB 在本沙箱下载过慢，未纳入）；张口口型时口腔内部偏平 |
| 服装 | 奶白针织毛衣 + 浅蓝直筒牛仔 + 米白平底鞋，拟合良好 | 无布料模拟与褶皱细节；极大幅度动作下仍可能轻微穿模；毛衣下摆、腰头做了几何修正，属于「为出图打的补丁」 |
| 体型 | 1.61 m、偏瘦、8 头身 | 肩宽与胯宽接近真实数据，但手臂在 A-pose 下略「柱状」，缺少肌肉起伏 |

### 4.2 技术项

| 项目 | 现状 | 差距 |
| --- | --- | --- |
| 姿态 | A-pose 静置 | VRM 1.0 规范以 T-pose 为参照，部分动作库（Mixamo/VRMA）套用时肩部会有偏移，建议后续做 T-pose 重定向 |
| 权重 | MPFB 自动权重（全部顶点有权重） | 肩、腋下、胯部在大幅旋转下有轻微糖纸效应；手指权重可用但未做精细分区 |
| SpringBone | 未配置（校验唯一 WARN） | 头发、毛衣下摆不会自然跟随 |
| 贴图来源 | 8 张 2K；其中牛仔、头发是把 1K 原图 Lanczos 放大并补程序化细节 | 属于「有效但非原生 2K」，远看无损、近看高频细节是合成的 |
| 性能 | 189k tris + 8×2K | 桌面端无压力；Android 中低端机建议 LOD（约 60k）与纹理降采样 |
| 面数分布 | 身体 26.8k / 眉毛 28.7k / 睫毛 25.5k / 鞋 57.6k（细分后） | 眉毛睫毛与鞋的面数偏高，属于可优化项 |

### 4.3 实现上的妥协（会被看出来的细节）

- **眨眼是程序化生成的**：CC0 的 ARKit `eyeBlinkLeft/Right` 目标在这套 MakeHuman 拓扑上会把眼周
  翻成尖角（正负方向都试过），所以 `blink / blinkLeft / blinkRight` 改成脚本生成：把上眼睑皮肤沿眼球球面下压
  贴合、下眼睑轻微上抬。闭眼干净，但内眼角在极限特写下仍有小褶皱——这是这套拓扑能做的上限。
- **happy / sad 是弱表情**：同一批 ARKit `mouthSmile` 会让嘴部撕裂，所以 happy 只用「挑眉」+ 极轻的嘴角
  上扬（反向用 `mouthFrown`），sad 用 `mouthFrown` + 挑眉。情绪表达偏克制，需要真正笑容时必须重做口角目标。
- **头发有一缕掠过面颊**（左侧），并会在大特写下出现卡片边缘；这是 CC-BY 发型的原始造型，未做逐束修形。
- **头顶发缝**：把头皮 UV 区域涂成发色后，发卡没覆盖到的位置看起来像「深色分缝」，近看能看出是补丁。
- **胸腔与毛衣的贴合**是靠几何内缩 + 毛衣前片外推 5 mm 得到的，不是布料模拟，极端手臂动作下仍可能穿模。
- **腰部**：牛仔裤腰头上提 34 mm 盖住毛衣下摆，视觉上腰线偏高、腰头偏宽（像宽腰封）。

### 4.4 关于参考文档

任务里提到的 `docs/character/wanwan-metahuman-face-recipe.md` 与 `tools/vrm/inspect.mjs` **在本仓库快照中都不存在**（`git ls-tree origin/master` 里也没有 docs/ 与 tools/）。因此：

- 面部量化目标无法逐条比对，本版改用 MPFB 的面部 target 做「清秀柔和」的定性逼近；
- 校验工具由我按 VRM 1.0 规范 + three-vrm 运行时实检新建（`tools/vrm/inspect.mjs`，纯 Node、无额外依赖即可跑结构校验，装了 three/three-vrm 后会追加运行时加载与表情驱动测试）。
- 如果那份 recipe 后续补进仓库，建议把第 3.2 步的 30 个 target 换成按 recipe 数值反解的参数，并重跑本目录下的 `build/` 脚本。

## 5. 下一步改进（按性价比排序）

1. **T-pose 重定向 + 权重修形**：把 A-pose 转 T-pose，重刷肩/腋/胯权重，消除套用外部动作时的偏移（1 天内可完成，收益最大）。
2. **SpringBone**：给头发（2–3 条链）与毛衣下摆加弹簧骨 + 碰撞体，让待机动画有呼吸感（半天）。
3. **口腔补全**：补牙齿与舌头（MakeHuman system assets，或自建上下齿弓 + 舌），并给 aa/oh 加大张口幅度，避免「黑腔」。
4. **皮肤升级到 4K + 法线/高光分层**：换 4K 皮肤，加毛孔法线、T 区高光与唇部光泽遮罩；淡妆做成独立贴图，便于运行时切换浓/淡妆。
5. **换真发**：用 groom 曲线做真发丝（或换更高质量的 CC0 长发），修掉掠过面颊的那一缕。
6. **服装细节**：给毛衣加法线强度变化与罗纹收口，牛仔加洗水渐变；必要时做布料模拟烘焙成 morph。
7. **LOD 与移动端**：`wanwan.vrm`(189k) 之外导出一份 ~60k 的 `wanwan-mobile.vrm`，纹理降到 1K，供 Android 中低端机使用。
8. **接入 App**：`src/scene.js` 已按 `blink / aa / ih / ou / ee / oh / happy` 取表情，本模型全部命中；建议在模型列表里加「晚晚（内置 v1）」条目并处理 31.9 MB 的首次加载提示。

## 6. 复现

```bash
# 依赖：Blender 4.2.x、MPFB 2.0.18（extension）、VRM Add-on for Blender 4.10.5、python3 + numpy + pillow
# 素材：见 ASSET-LICENSES.md 的下载地址，解包到 <assets>/ 下
blender -b --factory-startup --python build/10_body.py      # 身体 + 脸型 + 表情 key + 骨骼
blender -b --factory-startup --python build/20_proxies.py   # 服装/头发/眼球 + 穿模处理
blender -b --factory-startup --python build/25_dump_uv.py   # 导出头部 UV/3D 对应，供化妆贴图使用
python3 build/texgen.py                                    # 生成 2K 皮肤（含淡妆）与布料贴图
blender -b --factory-startup --python build/30_materials.py # PBR 材质
blender -b --factory-startup --python build/40_vrm.py       # VRM 1.0 骨骼/表情/meta + 导出
blender -b --factory-startup --python build/50_render.py    # 出图
node tools/vrm/inspect.mjs out/wanwan.vrm                  # 校验
```

脚本里的 `WORK` 常量指向本次构建的临时目录，复跑时改成自己的素材根目录即可。
