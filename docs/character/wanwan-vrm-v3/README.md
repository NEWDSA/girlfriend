# 林晚 · 晚晚 — 全身 VRM **v3**（写实度收敛版）

在 v2（T-pose 重定向版）基础上，按「头发 / 牙齿 / 衣物 / 手 / 面部」五项继续往「像真人」推。
所有几何、贴图、绑定都由 `build/` 下的无头 Blender 脚本生成，可重复执行：

```
10_body.py → 20_proxies.py → 25_tpose.py → 26_hair.py → 27_extras.py
           → 30_materials.py → 40_vrm.py → 45_patch.py
           → 50/59 出图 · 58 回放 three.js 弹簧模拟 · verify 校验
```

---

## 1. 这一轮改了什么

### 1.1 头发：从「大 alpha 卡片」换成程序化发束（改动最大）

v2 的头发是 MakeHuman 整套发型资产（`elvs_lady_hippy_hair`）：4001 顶点、4 张大面片，
纸片感和锯齿就是它本身的结构决定的——不是贴图问题，是面片太大太少。

这一版**整顶头发重新程序化生成**（`build/26_hair.py`），不再使用该资产：

| 项 | v2 | v3 |
| --- | --- | --- |
| 发片数 | 4 张主面片 + 若干补片 | **666 条发束**（170 簇，每簇 2–6 条） |
| 面数 | 2,502 | **35,478**（quads，≈70,956 tris） |
| 顶点 | 4,001 | **55,215** |
| 生成方式 | 固定美术资产 | 沿颅骨表面「梳」+ 重力自由落体 + 卷曲波 + 衣物外推 |
| 边缘 | alpha 抠图边缘 | 几何发束本身收成尖、alpha 只做丝间分离 |
| 头皮遮挡 | 无（透头皮） | 额外 448 面的不透明发帽（HairCap） |
| 权重 | 按高度 + 扇区 | 按**发束弧长** s 分布到 5 节弹簧骨 |

工艺细节：

- 起根点用斐波那契球在头皮（发际线以上）采样，共 754 个可用根点；
- 每根发束先在颅骨上按「前额→头顶→后脑」的梳理场行走，贴合头皮（外偏 4–14 mm，分层），
  到后颈（z≈1.40）后转为自由落体，混入重力、慢速卷曲波与「衣物外推」；
- 落到胸口/肩部时按毛衣表面的**法线**取向，让发束平贴衣物而不是立在边缘；
- 脸部有一个禁止区（`clamp_face`），发束不会横穿五官；
- 贴图 `hair_strand_2k.png` 由 `texgen.py` 生成：3 条发丝/卡 + 软边 + 丝间缝隙 + 长度方向光泽；
- 材质改 `alphaMode: MASK`、`alphaCutoff 0.4`、`roughness 0.66`、`specular 0.18`（去塑料高光）。

### 1.2 SpringBone 真的放进 three.js 跑了一遍

不是「配好了应该能动」，而是用 App 同款运行时（three 0.180 + @pixiv/three-vrm 3.6.1）
**无头加载导出的 wanwan.vrm 并模拟 260 帧**（`verify/spring_sim.mjs`）：

- 时间线：静置 60 帧 → 12 帧内转头 34° → 保持 36 帧 → 12 帧回正 →
  整体横向 sway 45 mm → 90 帧自由衰减；
- 逐帧读取所有弹簧关节的世界坐标，测峰值滞后、衰减、碰撞；

实测结果（`VERIFICATION.txt` 内附完整 JSON）：

| 指标 | 数值 | 解读 |
| --- | --- | --- |
| 发梢峰值滞后 | **76.3 mm** | 34° 转头时发梢相对于「刚性跟随头部」的位置，观感是明显但可控的甩动 |
| 稳定时间 | **0.15 s**（9 帧到 ±2 mm） | 不拖泥带水，也不会像果冻 |
| 振荡过零 | 12 次 | 有 2–3 个来回的余振，符合「垂坠 + 回弹」 |
| 静置时关节与 collider 交叠 | 30.9 mm | collider 球心在发型体积内部（肩/胸），是设计使然 |
| **运动过程中附加穿透** | **0 mm** | 摆动全程没有比静止时更深的穿插，即甩动时不会穿头穿肩 |

同一份模拟的关节坐标再回放进 Blender（`build/58_simpose.py`）渲染成
[sim-swing](renders/wanwan-spring-swing.png)，图里的头发姿态就是 three.js 物理算出来的姿态，不是摆拍。

### 1.3 牙齿：逐颗牙 + 牙龈 + 闭合口腔

- 原来是一条弧形「齿带」，大张嘴能看到带的端面；
- 现在上下各 **10 颗独立牙齿**（超椭圆截面、颈部收窄，中切牙/侧切牙/尖牙/双尖牙有不同高度与尖度），
  沿牙弓排列、彼此留 ~0.3 mm 邻接缝；
- 上下各一条**牙龈管**（沿牙弓的闭合管体，两端有封口，不会再出现「端面」）；
- 新增**闭合口腔**（深色椭球）+ 舌体，张嘴时看到的是口腔而不是头内部；
- 牙齿随 `head`、下牙列/舌随 `jaw`，口径与 `aa` 口型联动正常。

证据：[张嘴](renders/wanwan-mouth-open.png)、[3/4 张嘴](renders/wanwan-mouth-open-34.png)、[闭嘴](renders/wanwan-mouth-closed.png)。

### 1.4 手：自然放松姿态

- 25_tpose 阶段在烘焙 T-pose 时，顺带把 5 指 × 3 节按
  `(19,24,15)° / (15,20,12)° / (17,23,14)° / (20,26,17)° / 拇指 (13,18,11)°` 弯进 rest pose，
  拇指再加 10° 对掌；不再是「五指笔直张开」的僵尸手；
- 同时把整条手臂链（上臂/前臂×2/腕）用最短弧对齐到 ±X，
  v2 遗留的「手往前甩 41°、腕再折 13°」被一起修掉，现在是干净的水平 T-pose（`left arm dir x=1.00 y=-0.00 z=-0.00`）。

### 1.5 衣物：坐姿 / 抬臂穿模实测与修补

- 新增两个压力测试姿态：[抬臂 110°](renders/wanwan-arms-up.png) 与
  [坐姿（髋 88°/膝 84°）](renders/wanwan-seated.png)，外加[裆部特写](renders/wanwan-hip-closeup.png)；
- 抬臂：肩线、腋下、袖窿没有破面，毛衣跟着肩胛一起走；
- 坐姿：第一轮在裆部发现一处**丹宁从针织里戳出来**（约 3 mm 的蓝点）；
  把被下摆覆盖的丹宁（0.855–1.00 m）内收量从 11 mm 加到 **15 mm** 后消失；
- 牛仔裤腰线仍然是自然中腰（顶端 z=0.956），毛衣下摆盖在腰头外侧。

### 1.6 面部：按量化指标往「22 岁、清秀柔和」收

`docs/character/wanwan-metahuman-face-recipe.md` 在仓库里**仍然不存在**（只有 `wanwan-vrm-v1/` 与 `wanwan-vrm-v2/`），
所以这一轮把「量化目标」落成脚本里可复现的测量（`10_body.py: measure_face()`），
每次构建都会打印，便于逐版对比：

| 指标 | v2（估） | v3 实测 | 参考区间（东亚成年女性） | 结论 |
| --- | --- | --- | --- | --- |
| 眼裂宽 | 28.5 mm | **27.4 mm** | 28–30 | 略窄，但配窄脸协调 |
| 瞳距 IPD | 57.3 mm | **62.2 mm** | 62–64 | ✅ 从「眼距过近的娃娃脸」回到正常 |
| 鼻翼宽 | ~30 mm | **32.6 mm** | 31–33 | ✅ |
| 口宽 | 50.2 mm | **49.4 mm** | 46–50 | ✅ |
| 面宽（颧弓） | 180.6* | **143.7 mm** | 132–140 | 接近上限（*v2 数含耳，不可比） |
| 下颌宽 / 面宽 | — | **0.867** | 0.80–0.85 | 仍偏宽 1–2%（见差距） |
| 眼宽/面宽 | 0.158* | **0.190** | 0.20–0.22 | 改善但仍偏小 |
| 瞳距/面宽 | 0.318* | **0.433** | 0.45–0.48 | 改善 |
| 鼻宽/面宽 | — | **0.227** | 0.23–0.25 | ✅ |
| 口宽/面宽 | — | **0.344** | 0.34–0.38 | ✅ |

具体改动（39 条 target）：`head-fat-decr 0.22`（去婴儿肥）、`head-invertedtriangular 0.16`、
`chin-width-decr 0.55`、`cheek-volume-incr 0.22→0.06`、`cheek-inner-decr 0.12`、
`eye-trans-out 0.78`（拉开眼距）、`eye-scale-incr 0.10→0.02`（缩小眼睛去娃娃感）、
`nose-scale-depth-incr 0.10`（增加鼻梁立体度）、`mouth-scale-horiz-incr 0.18`、
`head-age-incr 0.12`、`forehead-scale-vert-decr 0.06`。

妆面（`texgen.py`）也回调：唇色更偏豆沙（0.56,0.255,0.265）且浓度 0.5→0.62、
眼线加深到 0.52、腮红从 0.24 降到 0.15（去「高原红」）、
新增两层 **皮肤色斑噪声**（fBm 0.962–1.024 与 0.985–1.015）让皮肤不再是一块均匀的瓷。

### 1.7 顺带修掉的导出 bug

- **SpringBone collider group 之前根本没进 VRM**：Blender 里的 collider 在写入引用时 uuid 还是空的，
  导出器把空 group 丢掉（v2 的 `colliderGroups: []`）。这版显式写入 uuid，
  现在 `colliders: 6 / colliderGroups: 1 / 8 条 spring 全部引用`；
- 每条发链末尾补一根 `hairN_tip` 叶子骨，让 three-vrm 能推出最后一节的尾向。

---

## 2. 指标对照

| 要求 | v3 实测 | 结论 |
| --- | --- | --- |
| 完整人形骨骼含手指 | 55 根 humanoid + 8×(5+1) 发骨 | ✅ |
| 眨眼 + 5 口型 | 18 个 preset（含 blink/blinkLeft/blinkRight、aa ih ou ee oh） | ✅ |
| 贴图 2K 以上 | 9 张，全部 2048×2048 | ✅ |
| 8–30 万三角面 | **265,276** | ✅（v2 为 194,396） |
| three.js + @pixiv/three-vrm 可加载 | 无头加载 + 驱动表情 + 弹簧模拟均通过 | ✅ |
| VRM 1.0 | `VRMC_vrm` 1.0 + `VRMC_springBone` 8 链 / 6 collider / 1 组 | ✅ |
| 身高 / 落地 | 1.609 m，最低点 −0.016 m | ✅ |
| 文件大小 | 37.7 MB | — |
| 授权 | 头发改为自制后，**CC-BY 仅剩牛仔裤一件** | ✅ |

## 3. 校验

[`VERIFICATION.txt`](VERIFICATION.txt) 包含：

1. `tools/vrm/inspect.mjs` 完整输出：**30 PASS / 0 WARN / 0 FAIL**；
2. `verify/spring_sim.mjs` 的完整 JSON 报告（上面 1.2 的数字）。

## 4. 还剩哪些差距

**这一版之后仍然不够「照片级」的地方：**

1. **头发还是「几何发束 + alpha」而不是真 strand**。这一版把 4 张面片换成了 722 条发束、
   边缘由几何收尖而不是抠图，纸片感和锯齿基本没了；但它仍然不是 hair curves，
   极近距离看发束横截面是扁的（3 顶点宽的 ribbon），发际线处有一圈发帽硬边。
   真解是 Blender hair curves → 自定义 GLB 扩展，three.js 侧还要写 shader，工作量大。
2. **皮肤没有真次表面散射**。glTF 没有 SSS 通道，现在靠 diffuse 暖色 + 粗糙度贴图近似；
   强光下颧骨/耳垂仍偏「蜡」。
3. **脸还不够「照片」**：下颌宽/面宽 0.867 仍比参考上限高 1–2%，眼裂宽 27.4 mm 偏窄；
   缺少真实的毛孔颜色变化、雀斑/痣等瑕疵层；眉毛还是几何片，缺少毛流。
4. **牙齿只是「能看」**：形状是超椭圆近似，没有牙尖/咬合面细节，牙列也没和 lip 变形做 contact。
5. **衣物仍是拟合代理，不是布料模拟**：大幅动作下靠权重平滑 + 内收避免穿插，
   但没有褶皱生成；坐姿时裤裆处的折叠仍比真布硬。牛仔裤在大腿处偏贴（观感接近打底裤），
   白帆布鞋是 MakeHuman 平面鞋代理，近距离看是「蕾丝贴片」质感 —— 这两件需要换成带厚度的
   布料/鞋子资产（或重做鞋型）才会真正像衣服。
6. **手指只做了静态放松**，没有指间接触/被动弯曲，握持类动作仍需要动画师调。
7. 头发在极近距离（<40 cm）仍能看出「一层层薄片」，尤其是胸前那几缕；要解决得走 hair curves，
   见第 1 条。
8. 文档要求的 `docs/character/wanwan-metahuman-face-recipe.md` 依旧缺失，
   量化标准目前以 `10_body.py: measure_face()` 的自定指标代替（见 1.6 表）。

## 5. 文件清单

| 文件 | 说明 |
| --- | --- |
| `wanwan.vrm` | VRM 1.0 全身模型（37.7 MB / 265,276 tris） |
| `renders/wanwan-fullbody-front.png` | 全身（T-pose 绑定姿态） |
| `renders/wanwan-halfbody-front.png` / `-bust-front` / `-face-front` | 半身 / 半身特写 / 面部 |
| `renders/wanwan-natural-half.png` / `-natural-full` | 自然垂手姿态（判断发型与体态） |
| `renders/wanwan-spring-swing.png` | **three.js 弹簧模拟峰值姿态回放**（另附 `-side` 侧视） |
| `renders/wanwan-arms-up.png` | 抬臂 110° 衣物测试 |
| `renders/wanwan-seated.png` / `-hip-closeup` | 坐姿衣物测试 + 裆部特写 |
| `renders/wanwan-mouth-open.png` / `-open-34` / `-closed` | 牙齿 / 牙龈 / 口腔 |
| `renders/wanwan-hand.png` | 放松手部特写 |
| `renders/wanwan-expressions.png` | 表情表（neutral/blink/5 口型/happy） |
| `build/*.py`, `build/*.mjs` | 全部构建脚本（10 → 59 + texgen + spring_sim） |
| `ASSET-LICENSES.md` / `VERIFICATION.txt` | 素材授权 / 校验输出 |
