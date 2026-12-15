# 林晚 · 晚晚 — 全身 VRM **v2**（T-pose 重定向版）

在第一版（`docs/character/wanwan-vrm-v1/`）基础上按三项优先级做的迭代：**骨骼姿态 / 观感 / 服装腰线**。
所有改动都由 `build/` 下的无头 Blender 脚本完成，可重复执行：

```
10_body.py → 20_proxies.py → 25_tpose.py → 27_extras.py → 30_materials.py → 40_vrm.py → 45_patch.py → 50_render.py
```

## 1. 本版改了什么

### 1.1 A-pose → T-pose（对外部动作库友好）

- 手臂在绑定空间里绕 Y 轴抬起 45.3°，使 `upperarm01` 指向 ±X 水平方向；
  用自写的线性混合蒙皮把姿态**烘焙进网格数据**（含全部 11 个 shape key，共 86,164 顶点），
  再用 `pose.armature_apply` 把姿态固化为新的 rest——而不是简单地「改骨骼位置」导致网格错位。
- 校验脚本实测 rest 姿态：`left arm dir x=1.00 y=0.00 z=-0.00`（T-pose）。
- 重新刷了肩、腋、胯的权重：对 `Human`（587 顶点）、毛衣（673）、牛仔裤（1111）在关节球范围内做
  2 轮拉普拉斯权重平滑并重新归一化，消除抬手/落臂时的塌陷与糖果纸效应。
- 证据：[T-pose vs 落臂 72°](renders/wanwan-tpose-vs-pose.png) 同一模型同一光照，落臂后肩线没有塌陷、
  腋下没有夹穿，毛衣袖窿跟着动。

> 注：手掌朝向沿用 MakeHuman 绑定的「掌心向下、拇指朝前」，重定向 Mixamo 时建议先核对一次拇指侧，
> 若朝向相反需要在重定向器里加 180° 手腕翻转。

### 1.2 观感

| 项 | 做法 | 是否进入 VRM |
| --- | --- | --- |
| 皮肤次表面近似 | Principled `Subsurface Weight 0.14 / Radius (1.0,0.36,0.26) / Scale 0.012` | **否**（glTF 无 SSS 通道，见差距） |
| 毛孔级微法线 | 程序化 2K normal：4 层 fBm + 26,000 个随机毛孔，`Normal Map strength 0.35` | 是（`skin_normal_2k`） |
| 虹膜细节 | 2K 放射纤维 + 瞳孔 + 深色角膜环（limbal ring）贴图，贴到**贴合眼球的球冠**上，避免 UV 极点拉伸 | 是（`eye_iris_2k`） |
| 角膜高光 | 独立透明角膜壳（IOR 1.376 / Roughness 0.02 / Coat 1.0），六个眼部网格全部蒙到 `eye.L/R` 骨骼 | 是（BLEND 材质 + clearcoat） |
| 牙齿 / 舌头 | 上下两排弧形齿列（上排随 `head`、下排随 `jaw`）+ 压扁的舌体（随 `jaw`） | 是（新增 3 个 mesh） |
| 头发 SpringBone | 4 条链 × 4 节共 16 根 `hairX_Y` 骨骼，重新按高度/扇区刷权重；4 组 spring、5 个球形 collider（头 ×2、胸、双肩） | 是（`VRMC_springBone`） |
| 透明排序 | 头发材质从 `BLEND` 改为 `alphaMode: MASK`, `alphaCutoff: 0.4` | 是（导出后改写 GLB JSON） |

### 1.3 牛仔裤腰线回到自然位置

- 删掉了上一版「腰头整体上提 34 mm」的补丁，牛仔裤恢复原始中腰版型（顶端 z=0.956）。
- 改成让**毛衣下摆盖在腰头外侧**：按高度带取丹宁最大半径的 92 分位 + 15 mm 作为包覆距离，
  把下摆顶点沿径向推出；同时把被遮住的丹宁（0.855–1.00 m）整体内收 11 mm，保证不会从针织里戳出来。
- 结果：[半身图](renders/wanwan-halfbody-front.png) 里已经没有上一版的「宽腰封」，也没有蓝色丹宁透出来。

## 2. 指标对照

| 要求 | v2 实测 | 结论 |
| --- | --- | --- |
| 完整人形骨骼含手指 | 55 根 humanoid 骨骼，5 指 × 3 节 + 脚趾 + 双眼 + 下颌 | ✅ |
| 眨眼 + 5 口型 | `blink/blinkLeft/blinkRight` + `aa ih ou ee oh`（共 18 个 preset） | ✅ 运行时可驱动 |
| 贴图 2K 以上 | 9 张贴图全部 2048×2048 | ✅ |
| 8–30 万三角面 | 194,396 | ✅ |
| three.js + @pixiv/three-vrm 可加载 | `GLTFLoader.parse()` + `VRMLoaderPlugin` 实测加载成功 | ✅ |
| VRM 1.0 | `VRMC_vrm` 1.0，`VRMC_springBone` 4 链 / 5 collider | ✅ |
| 身高 / 落地 | 1.607 m，最低点 −0.006 m | ✅ |
| 文件大小 | 31.5 MB | — |

## 3. 校验

[`VERIFICATION.txt`](VERIFICATION.txt) 是 `tools/vrm/inspect.mjs` 的完整输出：**30 PASS / 0 WARN / 0 FAIL**。
本版给校验脚本新增了 4 项检查（这也是本版的能力边界声明）：

- `rest pose (T-pose)`：解析节点层级算世界矩阵，验证左上臂方向是水平的。
- `mouth interior`：确认 VRM 里确实有 teeth / tongue 网格。
- `hair alpha mode`：头发材质必须是 `MASK`，`BLEND` 会报 warn。
- `spring bones`：从 v1 的 warn 变为 pass（4 条链）。

## 4. 还剩哪些差距

**仍然做不到的**

1. **真次表面散射进不了 VRM**。glTF 2.0 没有 SSS 通道，three.js 的 `MeshStandardMaterial` 也没有
   translucency；现在的 0.14 次表面只作用于 Blender/Cycles 出图。要在 App 里看到，只有两条路：
   换成 `MToon`（风格化，写实向会掉）或自己写 shader（需要 fork three-vrm 的材质分配）。
   贴图侧已经用暖色 diffuse 做了近似补偿。
2. **头发仍是 alpha 卡片**。`MASK` 解决了排序与透视穿透，但边缘在未开 TAA 的画布上会有锯齿；
   真正的解是 strand hair（hair curves → GLB 导出为 hair 扩展），工作量大。
3. **皮肤还不够「照片」**。缺少毛孔颜色变化、雀斑/瑕疵层、耳鼻透光，diffuse 在影棚光下偏蜡。
4. **牙齿是弧形齿带**，不是逐颗建模，也没有牙龈；张嘴幅度大时能看到齿带端面。
5. **衣物不是模拟的**。毛衣/牛仔是 MakeHuman 的拟合代理，贴身但不会起褶皱；坐下/大幅动作仍可能穿模。
6. **SpringBone 只调了静态参数**（stiffness 1.2 / drag 0.5 / gravity 0.03），没有在 three.js 里跑过
   动态验收；头发链只有 4 条，长发侧披那一束的摆动会偏「整块」。
7. **手指没有姿态**。只有骨骼，没有手指弯曲的 shape 或约束，Mixamo 手势会直接透传。

**下一步优先级**

1. 在 App 的 three-vrm 场景里实测 VRMA/Mixamo 动作（T-pose 已就位，这是本版最大的解锁点），
   重点看肩、肘、胯在 90° 以上旋转时的体积保持，再决定要不要补 corrective shape keys。
2. 把头发从 4 链扩到 8–10 链并按发束分组权重，同时加 head 球体碰撞的半径微调。
3. 皮肤换 4K diffuse + 16-bit 粗糙度，并把 SSS 用「预烘焙的透光贴图」近似进 diffuse。
4. 牙齿改成逐颗 + 牙龈，舌头加两侧轮廓。
5. 若最终要上桌面端高画质，再考虑 Blender 里用 Geometry Nodes 做真发束并导出 hair 扩展。

## 5. 文件

| 文件 | 说明 |
| --- | --- |
| [`wanwan.vrm`](wanwan.vrm) | VRM 1.0，T-pose 绑定，31.5 MB；已同步到 `wanwan-pet-app/wanwan-pet/assets3d/wanwan.vrm` |
| [`renders/`](renders) | 全身 / 半身 / 胸像 / 面部特写 / 张嘴 / T-pose 对比 / 表情表 |
| [`VERIFICATION.txt`](VERIFICATION.txt) | 校验输出（30 PASS） |
| [`ASSET-LICENSES.md`](ASSET-LICENSES.md) | 素材授权清单（v2 未引入任何新的第三方素材） |
| [`build/`](build) | 全部构建脚本（10→20→25→27→30→40→45→50） |

## 6. 复现

```bash
# 需要 Blender 4.2.x + VRM Add-on 4.x + MPFB2 + 已下载的 CC0/CC-BY 素材包
blender -b --factory-startup --python build/10_body.py
blender -b --factory-startup --python build/20_proxies.py
blender -b --factory-startup --python build/25_tpose.py
blender -b --factory-startup --python build/27_extras.py
blender -b --factory-startup --python build/30_materials.py
blender -b --factory-startup --python build/40_vrm.py
python3 build/45_patch.py
node tools/vrm/inspect.mjs out/wanwan.vrm
```
