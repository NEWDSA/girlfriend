# 林晚 · 晚晚 — 全身 VRM **v5（成品版）**

写实成年东亚女性 / 22 岁 / 黑色长卷发 / 棕色眼睛 / 淡妆清秀；默认服装：奶白针织毛衣 + 浅蓝直筒牛仔裤 + 白帆布鞋。
VRM 1.0，可在 three.js + `@pixiv/three-vrm` 直接加载，含完整人形骨骼（含手指）、眨眼与 5 个口型、SpringBone 头发。

本目录是第四轮（收尾轮）的产物，**下面所有数字均为 v5 实测**。

---

## 1. 本轮（v5）改了什么

| # | 用户要求 | 做法 | 结果 |
| --- | --- | --- | --- |
| 1 | 修 `58_simpose.py` 坐标空间 bug，回放误差回到 25 mm 以内 | 原来靠 `data["frames"]` 里找 yaw，但 peak 帧不在采样列表里 → yaw 取到 0，头部没转，整条发链偏 113 mm。改为**从发链根点反解 yaw**（根点刚性父级在 head 上，rest 根 vs 模拟根在 XY 平面上的夹角就是头部 yaw，不依赖轴向约定）；顺带补上最后一节骨骼的朝向 | **回放误差 0.0 mm**（34.00° yaw 自动反解），摆动图恢复 |
| 2 | 牛仔裤褶皱加深，膝后/髋前全身可见，膝部加横向褶 | 褶皱幅度 3.4/3.0 mm → **6.2/5.5 mm**，脚踝堆褶 6.8 mm；新增膝前**横向褶**（`sin(z·300)`，在 y<0 前侧、z 0.40–0.56 生效，5.0 mm） | 全身图能看出膝后与髋前的明暗折线 |
| 3 | 鞋子补鞋带、鞋眼、鞋头包边 | 新增 `Lace.L/R`（4 排交叉鞋带，36 面/只）、`Eyelet.L/R`（8 个环形鞋眼，64 三角/只）、`ToeCap.L/R`（鞋头包边，从鞋壳偏移 2.2 mm 的补片）；鞋面贴图从 `toigo_flats` 的蕾丝花纹改为**程序化平纹帆布**（2048²，含织纹、灰尘、划痕） | 近景可辨鞋带/鞋眼/包边 |
| 4 | 发冠与刘海加密、发束压薄、发梢做细 | 发束 1,264 → **1,772 条**（6 层：78×8 / 96×5 / 64×3 / 58×3 / 24×2 / 60×3 + 44 根胎毛），单束宽度按 0.023→0.014 分档压薄；发梢锥度起点 0.70→0.62、指数 0.8→1.25；发卡贴图的束间缝隙宽度减半（0.008→0.0035）、边缘羽化 0.030→0.016 | 发冠/刘海发束更密，扁片感明显削弱，发梢更细 |
| 5 | 皮肤近景补毛孔级法线、瑕疵更随机 | 毛孔两级（46,000 细孔 + 9,000 粗孔）+ **520 条显微皮沟**，法线强度 2.6→3.1；痣的位置改为**按面部曲面随机取点**（9 颗，半径 0.9–1.8 mm 随机），雀斑保留噪点场 | 15 cm 内可见毛孔与皮沟，痣分布不再是固定 6 点 |

---

## 2. 指标对照

| 要求 | v5 实测 | 结论 |
| --- | --- | --- |
| 完整人形骨骼含手指 | 55 根 humanoid + 8×(5+1) 发骨 | ✅ |
| 眨眼 + 5 口型 | 18 个 preset（blink/blinkLeft/blinkRight + aa ih ou ee oh） | ✅ |
| 贴图 2K 以上 | 10 张，全部 2048×2048 | ✅ |
| 8–30 万三角面 | **294,796** | ✅（接近上限） |
| three.js + three-vrm 可加载 | 无头加载 + 表情驱动 + 弹簧模拟 + **姿态回放** 全通过 | ✅ |
| VRM 1.0 | `VRMC_vrm` 1.0 + `VRMC_springBone` 8 链 / 6 collider / 1 组 | ✅ |
| 身高 / 落地 | 1.609 m，最低点 −0.016 m | ✅ |
| 文件大小 | 39.3 MB | — |
| 授权 | 全部 CC0 / 自制（牛仔裤贴图 CC-BY 一件，已标） | ✅ |

面部量化（`10_body.py: measure_face()` 每次构建打印）：

| 指标 | 值 | 目标 |
| --- | --- | --- |
| 眼裂宽 | **29.3 mm** | 29–30 ✅ |
| 下颌宽 / 面宽 | **0.814** | 0.80–0.85 ✅ |
| 面宽 | 143.7 mm | — |
| 瞳距 | 62.2 mm | — |
| 嘴宽 | 49.4 mm | — |
| 鼻宽 | 32.6 mm | — |

SpringBone（`verify/spring_sim.mjs`，three.js 运行时 260 帧）：发梢峰值滞后 **62.1 mm**、**0.17 s** 收敛、附加穿透 **0 mm**；
姿态回放（`build/58_simpose.py`）最大关节误差 **0.0 mm**。

---

## 3. 校验

`VERIFICATION.txt` 内含：`tools/vrm/inspect.mjs` 完整输出（**30 PASS / 0 WARN / 0 FAIL**）、
`spring_sim.mjs` 的完整 JSON、面部量化与可复现命令。

---

## 4. 制作管线（全部脚本在 `build/`）

```
texgen.py      皮肤/头发/布料/鞋面贴图（系统 python + PIL/numpy）
10_body.py     MPFB 基础人体 + 宏参数 + 面部 target + sculpt_face（下颌锥化/眼裂放宽）
               + 表情 shape key（viseme/blink/happy/sad）
20_proxies.py  服装拟合 + 牛仔裤造型（宽松量/静态褶）+ 程序化鞋（鞋壳/大底/包边/鞋带/鞋眼）
25_tpose.py    A-pose → T-pose：LBS 烘焙 + armature_apply + 肩/腋/胯权重平滑
26_hair.py     程序化头发：发束沿颅骨梳理 → 自由落体 → 衣物外推；发帽 + alpha 渐隐
27_extras.py   牙齿（逐颗+牙龈+咬合面）/ 舌 / 口腔 / 发骨链 + 弹簧
30_materials.py  材质：皮肤 SSS、眼、发、毛线、丹宁、帆布、橡胶、鞋带、金属鞋眼
40_vrm.py      VRM 1.0 导出（humanoid 映射、表情 preset、spring、mtoon 参数）
45_patch.py    导出后修补（贴图打包、弹簧参数、meta）
50/55/57/58/59  渲染：三视图、表情表、自然姿态、弹簧回放、近景与压力测试
verify/spring_sim.mjs   three.js 无头弹簧模拟
tools/vrm/inspect.mjs   结构校验（仓库内）
```

复现：

```bash
python3 build/texgen.py
blender -b --factory-startup --python build/10_body.py    # → 20 → 25 → 26 → 27 → 30 → 40 → 45
node verify/spring_sim.mjs out/wanwan.vrm out/spring_sim.json
node tools/vrm/inspect.mjs wanwan.vrm
```

---

## 5. 文件清单

| 文件 | 说明 |
| --- | --- |
| `wanwan.vrm` | VRM 1.0 全身模型（39.3 MB / 294,796 tris） |
| `renders/wanwan-fullbody-front.png` | 全身（T-pose 绑定姿态） |
| `renders/wanwan-halfbody-front.png` / `-bust-front` / `-face-front` | 半身 / 半身特写 / 面部 |
| `renders/wanwan-natural-half.png` / `-natural-full` | 自然垂手姿态 |
| `renders/wanwan-spring-swing.png` / `-side` | **three.js 弹簧模拟峰值姿态回放**（误差 0.0 mm） |
| `renders/wanwan-arms-up.png` | 抬臂 110° 衣物压力测试 |
| `renders/wanwan-seated.png` / `-hip-closeup` | 坐姿衣物测试 + 裆部特写 |
| `renders/wanwan-mouth-open.png` / `-open-34` / `-closed` | 牙齿 / 牙龈 / 咬合面 |
| `renders/wanwan-hand.png` | 放松手部特写 |
| `renders/wanwan-expressions.png` | 表情表 |
| `build/*` | 全部构建脚本 |
| `ASSET-LICENSES.md` / `VERIFICATION.txt` | 素材授权 / 校验输出 |

---

## 6. 仍然存在的差距（诚实清单）

1. **头发本质仍是 ribbon**：近景（<40 cm）能看到发束是扁片，肩部有外扩"翼状"轮廓（`push_out` 把发束压在毛衣表面导致的扇形）。真解是 hair curves → 自定义 GLB 扩展 + three.js shader。
2. **皮肤没有真 SSS**：glTF 无次表面通道，Blender 渲染里用 Principled SSS 近似（0.145），导出后在 three.js 里只剩漫反射。
3. **脸仍是"偏美型"**：下颌/面宽 0.814、眼裂 29.3 mm 已进区间，但颧骨到下颌的过渡还偏平滑，缺少真实的皮下脂肪与肌肉起伏。
4. **鞋是"能看级别"**：鞋楦 + 大底 + 包边 + 鞋带/鞋眼的结构齐了，但没有鞋带穿孔的拓扑、没有缝合线，近景仍偏简。
5. **牛仔裤是拟合代理 + 静态位移**：褶皱靠顶点位移而非布料解算，幅度加大后边缘会略硬；坐姿大幅动作仍靠权重平滑兜底。
6. **牙齿**：逐颗 + 牙龈 + 咬合面脊/窝，但无真实牙尖斜面与咬合接触，也还没和 lip 变形做碰撞。
7. **手指只有静态放松**，握持类动作仍需动画师调。
8. 文档要求的 `docs/character/wanwan-metahuman-face-recipe.md` 依旧不在仓库里，量化标准以 `10_body.py: measure_face()` 的自定指标代替。
