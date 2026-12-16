# 林晚 · 晚晚 — 全身 VRM **v7**

写实成年东亚女性 / 22 岁 / 黑色长直发（中分）/ 棕色眼睛 / 淡妆；默认服装：奶白针织毛衣 + 深蓝直筒牛仔裤 + 白帆布鞋。
VRM 1.0，three.js + `@pixiv/three-vrm` 直接可加载；55 根 humanoid 骨（含 30 根手指）、18 个表情 preset、8 条 SpringBone 发链。

v7 是**按缺陷清单重做几何**的一轮，同时把「可重新生成网格」的构建链路补回仓库。
所有数字为本轮实测，校验见 [VERIFICATION.txt](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/VERIFICATION.txt)，
渲染见 [renders/](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/renders)。

---

## 1. 本轮改了什么

| # | 清单项 | v6 的问题 | v7 做法 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | **头发** | 1698 片 16 mm 宽平面发卡贴头皮，侧面/背面呈「绳状分隔」，发梢稀疏，冠部叠瓦碎片 | **重写生成器**：① 由头部顶点拟合头皮径向场 `r(θ,φ)`，任意方向可采头皮点；② **曲面壳体**——冠部是 `(φ,v)` 规则网格（88×22，v 为距发际线相对极角，靠近发际线加密），左右两片**下坠发帘**（38×38）挂在发际线上；③ **密度场发卡**（820 冠部短线卡 + 1250 长发卡）叠在壳体上，宽度 4–21 mm、长度/偏移/走向全抖动，发根**贴头皮**（0.15–4.2 mm）；④ 发束按绝对长度截断 → 发梢自然错落，宽度按 `(1-s)^0.62` 收到点，贴图末端 14% alpha 淡出；⑤ 发卡法线 70–94% 贴向壳体径向，消掉「碎玻璃」面片感 | 绳状分隔与冠部碎片消失；发梢有层次；`max|x|` 0.168 m（护栏），发长到 y≈0.74；**保留原 8 条弹簧链 / 6 collider / 40 根发骨**，转头 34° 位移 135.1 mm、0.18 s 收敛（与 v6 同） |
| 2 | **手部** | 手指细长、指节轮廓硬 | 手部区域按到 30 根指骨线段距离选取（`d<50 mm`），做**自适应 1→4 细分**（只拆两端都在区域内的边，UV 跨界边不拆，保证无裂缝）+ **边界锁定的拉普拉斯平滑**（2 轮 λ=0.25）+ **沿法线羽化膨胀 2.6 mm**；法线重算为平滑法线；30 根指骨权重由细分 + 并集取前 4 继承 | 指根与指节过渡变圆、法线连续。**复核结论见下方「手部复核」**：源资产的手是完整手（拇指、指节褶皱、指甲都在），此前判为「扁平低模」是取景错误 |
| 3 | **头部** | 头部约 3.9 k 顶点，侧视鼻唇过渡「板块感」 | 头部区域（y>1.385）同步细分加密；叠加**面部位移场**：鼻翼收窄 20 %、鼻梁 +3.2 mm、鼻尖 +2.6 mm、颊侧过渡内收、下颌收窄 6 mm；**唇部用贴图红色遮罩**（811 顶点）把唇红高度压缩 30 % 并内收 3 mm；基网格与 **10 个 morph target 同步**（位移同时写入 delta、唇部 delta 的 y 同步压缩） | 侧面鼻—唇—颏过渡连续，唇明显变薄；Human 26,756 → **67,988 tris**；表情驱动无错位（见 `13-expr-aa`） |
| 4 | **眉毛** | 发卡拼出来的「笔触」，近景是斑点 | 换成**几何毛发**：每侧 1407 根、共 2814 根发丝，每根 4 段渐细扁带（宽 0.28–0.48 mm、长 4.8–7.8 mm），铺在眉区高度场上方 0.4 mm；走向由眉头上扬 40° 渐变到眉尾 −18°，密度场中间密两端疏；权重从头部最近顶点继承 | 28,716 → **16,884 tris**，近景可见单根毛发与眉流方向 |
| 5 | **牛仔裤** | 只有颜色贴图，没有法线，细褶是画上去的 | 程序化生成 **2048² 切线空间法线贴图**：6 组不同方向/尺度的各向异性褶（含竖向垂坠、斜向堆褶、横向压缩带）+ 190 周期斜纹，FFT 域滤波保证可平铺；作为 `normalTexture`（scale 0.70）挂到 `Denim_Jeans` | 大腿/膝后出现连续布料细褶，不再是「打底裤」质感 |

顺带修掉的（都属于清单外的观感硬伤）：
- **皮肤脏斑**：贴图低频色度拉回统一肤色 + 低饱和区修补（`tex_skin.py`），脸颊/嘴角的灰绿斑消失；
- **发帽穿出**：`HairCap` 整体缩进 4.8 %，完全藏在新壳体里；
- **头发穿透毛衣**：躯干径向外扩余量改为随高度变化（最高 34 mm），髋部不再出现「毛衣打洞」。

---

## 2. 指标对照

| 要求 | v7 实测 | 结论 |
| --- | --- | --- |
| 完整人形骨骼含手指 | 55 根 humanoid（手指 30）+ 8×(5+1) 发骨 | ✅ |
| 眨眼 + 5 口型 | 18 个 preset，10 个 morph bind | ✅ |
| 贴图 2K 以上 | 11 张，10 张 2048²（发帽 256² 为遮罩） | ✅ |
| 8–30 万三角面 | **278,024** | ✅ |
| three.js + three-vrm 可加载 | 无头 Chromium 加载 + 表情驱动 + 弹簧实跑 | ✅ |
| VRM 1.0 | `VRMC_vrm` 1.0 + `VRMC_springBone` 8 链 / 6 collider | ✅ |
| 身高 / 落地 | 1.591 m，最低点 −0.004 m | ✅ |
| 头发横向外扩 | max |x| 0.168 m（v5 为 0.257） | ✅ |
| 文件大小 | 44.96 MB（v6 36.3 MB，+2 张 2K 贴图 + 身体加密） | — |
| 授权 | 全部 CC0 / 自制，见 ASSET-LICENSES.md | ✅ |

结构校验 25/25 PASS；`tools/inspect.mjs` 26 PASS / 1 SKIP（该脚本需要仓库内 `node_modules`，本轮用同等的 puppeteer + three-vrm 运行时验证替代）。

---

## 2.5 手部复核（本轮追加）

上一轮把「手部扁平」写进了差距清单，本轮专门去重做，结论是**这个判断是错的**：

- **误判原因**：当时的手部取景相机放在手的「侧向」——T-pose 下掌心朝下，掌面在水平面内，
  从正前方（+Z）看过去正好看到手的**侧缘**，于是几只圆柱手指看起来像一片片扁带。
- **实际资产**：换到掌背（+Y）、掌心（−Y）、3/4 三个方向各拍一张 1:1 近景后可以看到
  完整的拇指（含大鱼际）、四指指节的隆起与褶皱、指尖的收细、以及**指甲片**都在，
  30 根指骨与权重也都对得上。见 [15-hand-back](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/renders/15-hand-back.png)、
  [16-hand-palm](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/renders/16-hand-palm.png)、
  [17-hand-34](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/renders/17-hand-34.png)、
  [18-hand-left](file:///workspace/girlfriend-4g0phjgk/docs/character/wanwan-vrm-v7/renders/18-hand-left.png)。
- **重建尝试与回退**：本轮确实按骨骼写了完整的重建器（腕口横切→掌放样→逐指 Catmull-Rom 圆管→
  末节背侧指甲片，见 `tools/build/04_hands.py`），但实测结果明显劣于原资产：
  腕口出现开槽、手指偏粗、拇指根部接不上。**因此没有采用，手部保留 v7 的细分/平滑版本**，
  重建器作为实验代码留在 `tools/build/` 供后续参考，不参与出包。
- **保留的一处小瑕疵**：腕部有一圈很细的「腕痕」环带，那是源资产手臂管口与手壳的接缝，
  远看像腕纹，未处理。

---

## 3. 仍存在的差距（v7 未解决，按严重度）

1. **手部无需重做**（见 §2.5），只保留一处腕部接缝细环。

2. **头发是「壳体 + 发卡」方案的上限**：绳状分隔和冠部碎片已解决，但极近景能看出壳体的面片边界；冠顶发旋处有轻微褶皱；发丝细节仍主要由贴图提供。
3. **鼻翼仍偏宽**：侧影已自然，正面鼻翼比参考略宽 1–2 mm。
4. **皮肤无真实次表面散射**：只有 `KHR_materials_specular` 近似，强光下仍偏「瓷」。
5. **文件 44.96 MB**：新加两张 2K 贴图占约 7 MB，若需要可降为 1K 或改 JPEG（法线贴图除外）。

---

## 4. 构建链路（可重新生成网格）

源资产 `src/wanwan.glb`（= v6 成品）与全部生成脚本已入库：`tools/build/`。
整条链路是**纯 numpy**（不依赖 Blender），只改数组、最后用 `splice.py` 把 accessor 缝回原 GLB，
因此 VRM 1.0 元数据、弹簧链、表情绑定、人形骨映射全部原样保留。

```bash
export VRMWORK=/path/to/vrmwork        # 需含 src/wanwan.glb，输出到 out/
cd tools/build

python tex_hair.py                     # 发丝贴图      -> out/hair_strand.png
python tex_skin.py                     # 皮肤去斑      -> out/skin_diffuse.png
python 02_hair.py                      # 头发（壳体+发卡）-> out/hair.npz, out/haircap.npz
python 03_body.py                      # 手/头细分 + 鼻唇 + 唇薄 + morph 同步 -> out/body.npz
python 05_brows.py                     # 几何眉毛      -> out/brows.npz
python 06_jeans.py                     # 牛仔裤法线    -> out/jeans_normal.png
python 09_build.py out/wanwan_v7.vrm hair body brows jeans
```

细分算法是**自适应 1→4**：只拆「两端都在区域内」的三角形边，单个三角形按被拆边数 1/2/3 分别切成 2/3/4 片，
UV 跨界边不拆，因此不会产生 T 型裂缝；新顶点的 POSITION / TEXCOORD / JOINTS / WEIGHTS / morph delta 全部线性插值，
权重按两张量并集取前 4 归一（保证 30 根指骨权重不丢）。

Blender 4.2.9 LTS 仍在 `$VRMWORK/blender-4.2.9-linux-x64/blender`，`01_import.py` 可导入 GLB 做人工检查
（`blender -b -noaudio --python 01_import.py`，勿加 `--factory-startup`）。

---

## 5. 自测方法

```bash
# 结构校验（离线解析 GLB，25 项；依赖 numpy + pillow）
cd tools && pip install -q numpy pillow && python3 verify_vrm.py ../wanwan.vrm

# 仓库自带运行时审计（需仓库内 npm i）
NODE_PATH=<node_modules> node tools/vrm/inspect.mjs ../wanwan.vrm
```

应用内自测：`cd wanwan-pet-app/wanwan-pet && python -m http.server 8080`。

模型已同步到 `wanwan-pet-app/wanwan-pet/assets3d/wanwan.vrm`（md5 `fd051aeb0cbe7641a36890f06a8639c8`，一致）。
