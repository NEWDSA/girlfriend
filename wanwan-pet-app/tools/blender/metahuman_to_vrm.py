# -*- coding: utf-8 -*-
"""MetaHuman → VRM 映射脚本（Blender 4.2+ 文本编辑器可直接运行）

做什么
  1. 把 UE5 MetaHuman 骨架的骨名改写成 VRM Humanoid 约定名（55 项，含 30 根手指骨）；
  2. 把 MetaHuman 的 ARKit 52 形态键合成为 VRM 1.0 的 14 个预设表情形态键；
  3. 打印覆盖报告：缺哪些骨、缺哪些 ARKit 形态键、每个表情由哪些键合成。

为什么需要
  VRM 导出插件（VRM_Addon_for_Blender）靠骨名自动识别 Humanoid，MetaHuman 的
  pelvis / spine_01 / upperarm_l / pinky_01_l 都不在它的识别表里，直接导出会得到
  一根都认不出的骨架；表情同理，MetaHuman 给的是 ARKit 52 原始曲线，VRM 只要
  有限个预设表情（aa/ih/ou/ee/oh、blink、happy…），必须先把 52 条合成为预设量。

用法（Blender 4.2+）
  1. 打开 Blender，右上角编辑器类型切到「文本编辑器」→ 打开本文件；
  2. 物体模式下选中骨架（MetaHuman 的 metahuman_base_skel / body 骨架），
     以及要生成表情的脸部网格（可多选，也可以只选骨架）；
  3. 先直接运行一次：默认 DRY_RUN = True，只在控制台打印将要执行的改名与合成方案；
  4. 确认无误后把下面 CONFIG 里的 DRY_RUN 改成 False，再运行一次真正执行。

  只要改名不要表情：CREATE_EXPRESSIONS = False。
  只要表情不要改名：RENAME_MODE = None。

边界
  - 只操作「选中的」对象，不动场景里其它东西；不做绑定、不做蒙皮、不导出 VRM。
  - 手指对应关系：MetaHuman 的 pinky_01..03 → VRM 的 Little（VRM 规范里没有 Pinky）。
  - MetaHuman 的 spine_02 / spine_04 / neck_02 / 各种 twist 骨不在映射表里，保持原名
    作为中间骨即可，VRM 允许 Humanoid 骨之间存在非 Humanoid 骨。
  - 表情形态键的合成是「基形 + Σ 权重·(ARKit 键 - 基形)」的线性叠加，不做归一化，
    与常见 DCC 的 additive 行为一致；权重都 ≤ 1，最大叠加和约 1.5，不会爆形。

执行完还要做的（脚本不代替人工）
  - VRM 插件里 Preferences → VRM → Humanoid 检查识别结果（本脚本按 VRM0 的
    J_Bip_* 命名，插件能自动认出）；
  - 插件里 Expression 面板把 13 个已生成的形态键按同名预设绑定（neutral 不需要绑）；
  - 用 wanwan-pet/test-vrm.html 打开导出的 VRM 复检骨骼/表情/性能。
"""

import bpy

# ---------------------------------------------------------------- CONFIG ----

DRY_RUN = True              # True = 只打印方案；False = 真正改名 / 建形态键
RENAME_MODE = "vrm0"        # "vrm0" → J_Bip_C_Hips 风格（VRM 插件自动识别）
                            # "spec" → hips / leftUpperArm 风格（VRM 1.0 规范原名）
                            # None   → 不改名，只出报告
CREATE_EXPRESSIONS = True   # 是否合成表情形态键
OVERWRITE_EXPRESSIONS = False  # 同名形态键已存在时：False 跳过，True 删掉重建

# ------------------------------------------------- VRM Humanoid 骨骼映射 ----

# VRM 1.0 必需的 15 根骨；缺任何一根导出的 VRM 都会被判定为不合法。
VRM_REQUIRED_BONES = (
    "hips", "spine", "head",
    "leftUpperArm", "leftLowerArm", "leftHand",
    "rightUpperArm", "rightLowerArm", "rightHand",
    "leftUpperLeg", "leftLowerLeg", "leftFoot",
    "rightUpperLeg", "rightLowerLeg", "rightFoot",
)

# 躯干/四肢：VRM 规范名 → MetaHuman 骨名。
# 脊柱链按 MetaHuman 的 5 段脊柱压缩到 VRM 的 spine / chest / upperChest。
_BODY_BONES = {
    "hips": "pelvis",
    "spine": "spine_01",
    "chest": "spine_03",
    "upperChest": "spine_05",
    "neck": "neck_01",
    "head": "head",
    "leftEye": "eye_l",
    "rightEye": "eye_r",
    "jaw": "jaw",
    "leftShoulder": "clavicle_l",
    "leftUpperArm": "upperarm_l",
    "leftLowerArm": "lowerarm_l",
    "leftHand": "hand_l",
    "rightShoulder": "clavicle_r",
    "rightUpperArm": "upperarm_r",
    "rightLowerArm": "lowerarm_r",
    "rightHand": "hand_r",
    "leftUpperLeg": "thigh_l",
    "leftLowerLeg": "calf_l",
    "leftFoot": "foot_l",
    "leftToes": "ball_l",
    "rightUpperLeg": "thigh_r",
    "rightLowerLeg": "calf_r",
    "rightFoot": "foot_r",
    "rightToes": "ball_r",
}

# 每个 VRM 手指骨的段名。拇指的三段在 VRM 里叫 Metacarpal/Proximal/Distal，
# 其余四指叫 Proximal/Intermediate/Distal。
_FINGER_SEGMENTS = {
    "Thumb": ("Metacarpal", "Proximal", "Distal"),
    "Index": ("Proximal", "Intermediate", "Distal"),
    "Middle": ("Proximal", "Intermediate", "Distal"),
    "Ring": ("Proximal", "Intermediate", "Distal"),
    "Little": ("Proximal", "Intermediate", "Distal"),
}

# MetaHuman 侧的手指前缀：注意小指在 UE 里叫 pinky，对应 VRM 的 Little。
_MH_FINGER_PREFIX = {
    "Thumb": "thumb",
    "Index": "index",
    "Middle": "middle",
    "Ring": "ring",
    "Little": "pinky",
}

_MH_SIDE = {"Left": "l", "Right": "r"}
_VRM0_SIDE = {"Left": "L", "Right": "R"}


def _build_finger_bones():
    """生成 30 根手指骨：VRM 规范名 → MetaHuman 骨名。"""
    out = {}
    for side in ("Left", "Right"):
        for finger, segs in _FINGER_SEGMENTS.items():
            for index, seg in enumerate(segs, start=1):
                spec = "{}{}{}".format(side.lower(), finger, seg)
                out[spec] = "{}_{:02d}_{}".format(
                    _MH_FINGER_PREFIX[finger], index, _MH_SIDE[side]
                )
    return out


# 完整映射字典：VRM Humanoid → MetaHuman（55 项 = 25 躯干四肢 + 30 手指）
METAHUMAN_TO_VRM = {}
METAHUMAN_TO_VRM.update(_BODY_BONES)
METAHUMAN_TO_VRM.update(_build_finger_bones())

# 反向表：MetaHuman 骨名 → VRM 规范名，改名时按原骨名反查。
VRM_TO_METAHUMAN = {v: k for k, v in METAHUMAN_TO_VRM.items()}

# 少数 MetaHuman 版本骨名不一致，按顺序兜底查找。
SOURCE_ALIASES = {
    "hips": ("pelvis", "hips", "root"),
    "chest": ("spine_03", "spine_02"),
    "upperChest": ("spine_05", "spine_04"),
    "neck": ("neck_01", "neck_02"),
    "leftToes": ("ball_l", "toe_l", "toes_l"),
    "rightToes": ("ball_r", "toe_r", "toes_r"),
}

# VRM0 命名（VRM 插件默认识别这一套）→ VRM 规范名。
_VRM0_BODY = {
    "hips": "J_Bip_C_Hips",
    "spine": "J_Bip_C_Spine",
    "chest": "J_Bip_C_Chest",
    "upperChest": "J_Bip_C_UpperChest",
    "neck": "J_Bip_C_Neck",
    "head": "J_Bip_C_Head",
    "jaw": "J_Bip_C_Jaw",
    "leftEye": "J_Adj_L_FaceEye",
    "rightEye": "J_Adj_R_FaceEye",
    "leftShoulder": "J_Bip_L_Shoulder",
    "leftUpperArm": "J_Bip_L_UpperArm",
    "leftLowerArm": "J_Bip_L_LowerArm",
    "leftHand": "J_Bip_L_Hand",
    "rightShoulder": "J_Bip_R_Shoulder",
    "rightUpperArm": "J_Bip_R_UpperArm",
    "rightLowerArm": "J_Bip_R_LowerArm",
    "rightHand": "J_Bip_R_Hand",
    "leftUpperLeg": "J_Bip_L_UpperLeg",
    "leftLowerLeg": "J_Bip_L_LowerLeg",
    "leftFoot": "J_Bip_L_Foot",
    "leftToes": "J_Bip_L_ToeBase",
    "rightUpperLeg": "J_Bip_R_UpperLeg",
    "rightLowerLeg": "J_Bip_R_LowerLeg",
    "rightFoot": "J_Bip_R_Foot",
    "rightToes": "J_Bip_R_ToeBase",
}


def _build_vrm0_names():
    out = dict(_VRM0_BODY)
    for side in ("Left", "Right"):
        for finger, segs in _FINGER_SEGMENTS.items():
            for index, seg in enumerate(segs, start=1):
                out["{}{}{}".format(side.lower(), finger, seg)] = \
                    "J_Bip_{}_{}{}".format(_VRM0_SIDE[side], finger, index)
    return out


# VRM 规范名 → 改写的目标骨名（vrm0 模式）。
VRM0_TARGET_NAMES = _build_vrm0_names()

assert len(METAHUMAN_TO_VRM) == 55, "MetaHuman 映射应为 55 根骨"
assert len(_build_finger_bones()) == 30, "手指骨应为 30 根"

# --------------------------------------------- ARKit 52 → VRM 1.0 表情 ----

# Apple ARKit 52 条 blendshape 的规范名，用于校验规则里的拼写与输出覆盖率。
ARKIT_52 = (
    "browDownLeft", "browDownRight", "browInnerUp", "browOuterUpLeft", "browOuterUpRight",
    "cheekPuff", "cheekSquintLeft", "cheekSquintRight",
    "eyeBlinkLeft", "eyeBlinkRight", "eyeLookDownLeft", "eyeLookDownRight",
    "eyeLookInLeft", "eyeLookInRight", "eyeLookOutLeft", "eyeLookOutRight",
    "eyeLookUpLeft", "eyeLookUpRight", "eyeSquintLeft", "eyeSquintRight",
    "eyeWideLeft", "eyeWideRight",
    "jawForward", "jawLeft", "jawOpen", "jawRight",
    "mouthClose", "mouthDimpleLeft", "mouthDimpleRight", "mouthFrownLeft", "mouthFrownRight",
    "mouthFunnel", "mouthLeft", "mouthLowerDownLeft", "mouthLowerDownRight",
    "mouthPressLeft", "mouthPressRight", "mouthPucker", "mouthRight",
    "mouthRollLower", "mouthRollUpper", "mouthShrugLower", "mouthShrugUpper",
    "mouthSmileLeft", "mouthSmileRight", "mouthStretchLeft", "mouthStretchRight",
    "mouthUpperUpLeft", "mouthUpperUpRight", "noseSneerLeft", "noseSneerRight",
    "tongueOut",
)

# 合成规则：VRM 预设表情 → { ARKit 键: 权重 }。权重线性叠加，取值 0..1。
# 一共 14 个（含 neutral），正好是 VRM 1.0 里需要由形态键驱动的那些预设；
# lookUp/Down/Left/Right 属于视线方向，交给 lookAt / 眼球骨，不占形态键。
VRM_EXPRESSIONS = {
    # ---- 口型 5 个（TTS 驱动，权重直接来自语音包络）----
    "aa": {"jawOpen": 0.90, "mouthLowerDownLeft": 0.18, "mouthLowerDownRight": 0.18},
    "ih": {
        "jawOpen": 0.22, "mouthSmileLeft": 0.35, "mouthSmileRight": 0.35,
        "mouthStretchLeft": 0.12, "mouthStretchRight": 0.12,
        "mouthUpperUpLeft": 0.18, "mouthUpperUpRight": 0.18,
    },
    "ou": {"mouthPucker": 0.80, "mouthFunnel": 0.45, "jawOpen": 0.10},
    "ee": {
        "jawOpen": 0.14, "mouthSmileLeft": 0.55, "mouthSmileRight": 0.55,
        "mouthStretchLeft": 0.18, "mouthStretchRight": 0.18,
        "mouthUpperUpLeft": 0.10, "mouthUpperUpRight": 0.10,
    },
    "oh": {"mouthFunnel": 0.80, "jawOpen": 0.55, "mouthPucker": 0.25},
    # ---- 眨眼 3 个（blink 供自动眨眼，左右单独给表情机用）----
    "blink": {"eyeBlinkLeft": 0.95, "eyeBlinkRight": 0.95},
    "blinkLeft": {"eyeBlinkLeft": 0.95},
    "blinkRight": {"eyeBlinkRight": 0.95},
    # ---- 情绪 5 个 ----
    "happy": {
        "mouthSmileLeft": 0.85, "mouthSmileRight": 0.85,
        "cheekSquintLeft": 0.45, "cheekSquintRight": 0.45,
        "eyeSquintLeft": 0.35, "eyeSquintRight": 0.35,
        "browInnerUp": 0.12,
    },
    "angry": {
        "browDownLeft": 0.85, "browDownRight": 0.85,
        "eyeSquintLeft": 0.28, "eyeSquintRight": 0.28,
        "noseSneerLeft": 0.22, "noseSneerRight": 0.22,
        "mouthFrownLeft": 0.35, "mouthFrownRight": 0.35,
        "mouthPressLeft": 0.20, "mouthPressRight": 0.20,
    },
    "sad": {
        "browInnerUp": 0.72, "browOuterUpLeft": 0.28, "browOuterUpRight": 0.28,
        "mouthFrownLeft": 0.60, "mouthFrownRight": 0.60,
        "mouthShrugUpper": 0.18,
        "eyeSquintLeft": 0.12, "eyeSquintRight": 0.12,
    },
    "relaxed": {
        "mouthSmileLeft": 0.18, "mouthSmileRight": 0.18,
        "browInnerUp": 0.08, "eyeSquintLeft": 0.10, "eyeSquintRight": 0.10,
    },
    "surprised": {
        "browInnerUp": 0.90, "browOuterUpLeft": 0.85, "browOuterUpRight": 0.85,
        "eyeWideLeft": 0.85, "eyeWideRight": 0.85,
        "jawOpen": 0.35, "mouthFunnel": 0.15,
    },
    # ---- 中性：静止脸，不生成形态键，插件里留空即可 ----
    "neutral": {},
}

assert len(VRM_EXPRESSIONS) <= 14, "预设表情总数需控制在 14 个以内"
_UNKNOWN_ARKIT = {
    name
    for rule in VRM_EXPRESSIONS.values()
    for name in rule
    if name not in ARKIT_52
}
assert not _UNKNOWN_ARKIT, "规则里出现非 ARKit 52 的键: {}".format(_UNKNOWN_ARKIT)

# 常见导出器给形态键加的前缀，查键时先原样找，再去前缀找。
_SHAPE_PREFIXES = ("arkit_", "arkit", "bs_", "mh_", "facial_", "shapes_")


# ------------------------------------------------------------------ 工具 ----


def _log(msg=""):
    print(msg)


def _norm(name):
    """键名归一化：只留小写字母数字，eyeBlinkLeft / eye_blink_left 视为同一个。"""
    return "".join(ch for ch in str(name).lower() if ch.isalnum())


def _norm_strip_prefix(name):
    key = _norm(name)
    changed = True
    while changed:
        changed = False
        for prefix in _SHAPE_PREFIXES:
            if key.startswith(prefix) and len(key) > len(prefix):
                key = key[len(prefix):]
                changed = True
    return key


def _active_object():
    return getattr(bpy.context, "view_layer", None) and bpy.context.view_layer.objects.active


def _selected_objects():
    return list(getattr(bpy.context, "selected_objects", []) or [])


def find_armature(obj=None):
    """取骨架：优先选中/激活的 Armature，其次从网格的 Armature 修改器反查。"""
    obj = obj or _active_object()
    if obj is not None and obj.type == "ARMATURE":
        return obj
    for candidate in _selected_objects():
        if candidate.type == "ARMATURE":
            return candidate
    if obj is not None:
        for mod in getattr(obj, "modifiers", []):
            if mod.type == "ARMATURE" and mod.object is not None:
                return mod.object
    return None


def selected_meshes():
    return [o for o in _selected_objects() if o.type == "MESH"]


def _ensure_object_mode(armature):
    if getattr(armature, "mode", "OBJECT") != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")


def _undo_push(message):
    try:
        bpy.ops.ed.undo_push(message=message)
    except Exception:  # 后台/无上下文时没有撤销栈，忽略即可
        pass


# ------------------------------------------------------------ 骨骼重命名 ----


def resolve_target_name(spec, mode):
    """VRM 规范名 → 目标骨名。"""
    if mode == "vrm0":
        return VRM0_TARGET_NAMES[spec]
    if mode == "spec":
        return spec
    raise ValueError("未知 RENAME_MODE: {}".format(mode))


def bone_coverage(armature):
    """VRM 规范名 → 实际骨对象（找不到给 None）。

    查找顺序：MetaHuman 原名 → 别名 → 已改好的 VRM0 名 / 规范名，
    这样脚本对同一骨架重复运行也能正确报「已就位」而不是「全缺」。
    """
    bones = {b.name: b for b in armature.data.bones}
    lower = {}
    for bone in armature.data.bones:
        lower.setdefault(bone.name.lower(), bone)
    found = {}
    for spec, mh_name in METAHUMAN_TO_VRM.items():
        candidates = tuple(SOURCE_ALIASES.get(spec, (mh_name,))) + (
            VRM0_TARGET_NAMES[spec], spec)
        source = None
        for name in candidates:
            source = bones.get(name) or lower.get(name.lower())
            if source is not None:
                break
        found[spec] = source
    return found


def plan_bone_rename(armature, mode="vrm0"):
    """只做匹配，不改动。返回 (改名计划, 缺失列表, 冲突列表)。"""
    taken = {b.name for b in armature.data.bones}
    plan, missing, conflicts = [], [], []

    for spec, source in bone_coverage(armature).items():
        if source is None:
            missing.append(spec)
            continue
        target = resolve_target_name(spec, mode)
        if source.name == target:
            continue
        # 目标名已被占用：可能是上次跑过一半，属于冲突，交给人工判断
        if target in taken:
            conflicts.append((source.name, target))
            continue
        plan.append((source.name, target, spec))
        taken.add(target)

    return plan, missing, conflicts


def rename_bones_to_vrm(armature=None, mode="vrm0", dry_run=False):
    """把选中骨架的 MetaHuman 骨名改成 VRM Humanoid 约定名。

    armature: 骨架对象；None 时自动从当前选择里找。
    mode:     "vrm0"（默认）| "spec" | None（只出覆盖报告，不改名）
    dry_run:  True 只打印，不改名。
    返回报告 dict：{"renamed": [...], "missing": [...], "conflicts": [...], "mode": mode}
    """
    armature = armature or find_armature()
    if armature is None or armature.type != "ARMATURE":
        raise RuntimeError("没找到骨架：请先在物体模式下选中一个 Armature。")

    _ensure_object_mode(armature)

    if mode is None:
        coverage = bone_coverage(armature)
        missing = [spec for spec, bone in coverage.items() if bone is None]
        _log("[骨骼] RENAME_MODE = None，只出报告：命中 {}/55，缺失 {} 根。".format(
            55 - len(missing), len(missing)))
        for spec in missing:
            _log("    [缺] {}".format(spec))
        return {"mode": None, "renamed": [], "plan": [], "missing": missing, "conflicts": []}

    plan, missing, conflicts = plan_bone_rename(armature, mode)

    _log("[骨骼] 骨架 {}：计划改名 {} 根，缺失 {} 根，冲突 {} 处".format(
        armature.name, len(plan), len(missing), len(conflicts)))
    for old, new, spec in plan:
        _log("    {:<22} → {:<24} ({})".format(old, new, spec))
    for spec in missing:
        flag = "必需" if spec in VRM_REQUIRED_BONES else "可选"
        _log("    [缺] {:<22} ({})".format(spec, flag))
    for old, new in conflicts:
        _log("    [冲突] {} 想改成 {}，但目标名已被占用".format(old, new))

    renamed = []
    if not dry_run:
        bone_map = {b.name: b for b in armature.data.bones}
        _undo_push("MetaHuman → VRM: rename bones")
        for old, new, spec in plan:
            bone = bone_map.get(old)
            if bone is None:
                continue
            bone.name = new
            renamed.append((old, new, spec))
        _log("[骨骼] 已改名 {} 根。".format(len(renamed)))
    else:
        _log("[骨骼] DRY_RUN，未改动。")

    return {"mode": mode, "renamed": renamed, "plan": plan,
            "missing": missing, "conflicts": conflicts}


# ------------------------------------------------------- 形态键 / 表情 ----


def _shape_keys(mesh_obj):
    data = mesh_obj.data
    return data.shape_keys.key_blocks if data.shape_keys else None


def map_arkit_keys(mesh_obj):
    """建立归一化 ARKit 名 → 形态键 的索引。"""
    keys = _shape_keys(mesh_obj)
    found = {}
    if not keys:
        return found
    for key in keys:
        found.setdefault(_norm(key.name), key)
        found.setdefault(_norm_strip_prefix(key.name), key)
    return found


def arkit_key(mesh_obj, arkit_name, index=None):
    if index is None:
        index = map_arkit_keys(mesh_obj)
    return index.get(_norm(arkit_name))


def build_expression_shape_keys(mesh_obj=None, expressions=None, overwrite=False,
                                dry_run=False, strength=1.0):
    """按 VRM_EXPRESSIONS 从 ARKit 52 形态键合成 VRM 预设表情形态键。

    mesh_obj:     目标网格（需已有 ARKit 形态键，且基形是静止脸）
    expressions:  只做其中几个预设（None = 全部，neutral 自动跳过）
    overwrite:    同名键已存在时是否删掉重建
    dry_run:      True 只报方案，不建键
    strength:     整体强度系数，用于试做时统一收一点幅度
    返回报告 dict：{"created": [...], "skipped": [...], "existing": [...], "missing": {...}}
    """
    mesh_obj = mesh_obj or _active_object()
    if mesh_obj is None or mesh_obj.type != "MESH":
        raise RuntimeError("没找到网格：请先选中带 ARKit 形态键的脸部网格。")

    keys = _shape_keys(mesh_obj)
    if not keys:
        raise RuntimeError("网格 {} 上没有形态键，先导入 MetaHuman 的 ARKit 表情。".format(mesh_obj.name))

    index = map_arkit_keys(mesh_obj)
    names = [n for n in (expressions or VRM_EXPRESSIONS.keys())
             if VRM_EXPRESSIONS.get(n)]
    report = {"created": [], "skipped": [], "existing": [], "missing": {}}

    for name in names:
        rule = VRM_EXPRESSIONS[name]
        available = {k: w for k, w in rule.items() if arkit_key(mesh_obj, k, index) is not None}
        absent = [k for k in rule if k not in available]
        if absent:
            report["missing"][name] = absent
        if not available:
            report["skipped"].append((name, "ARKit 键全缺"))
            continue
        if name in keys:
            if not overwrite:
                report["existing"].append(name)
                _log("[表情] {} 已存在，跳过（OVERWRITE_EXPRESSIONS=False）".format(name))
                continue
        report["created"].append(name)
        _log("[表情] {:<10} ← {}".format(
            name, ", ".join("{}×{:.2f}".format(k, v) for k, v in available.items())))
        if absent:
            _log("          缺键: {}".format(", ".join(absent)))

    if dry_run:
        _log("[表情] DRY_RUN，未创建。预计生成 {} 个。".format(len(report["created"])))
        return report

    # ---- 真正建键：数值部分放到最后，避免边算边改 ----
    if report["created"]:
        _undo_push("MetaHuman → VRM: build expressions")
        _add_expression_keys(mesh_obj, index,
                             [n for n in report["created"]], strength)
        _log("[表情] 已生成 {} 个形态键。".format(len(report["created"])))
    return report


def _add_expression_keys(mesh_obj, index, names, strength):
    keys = _shape_keys(mesh_obj)
    basis = keys[0] if keys else mesh_obj.shape_key_add(name="Basis", from_mix=False)

    try:
        import numpy as np
    except Exception:
        np = None

    vertex_count = len(basis.data)
    base = None
    if np is not None:
        base = np.empty(vertex_count * 3, dtype=np.float32)
        basis.data.foreach_get("co", base)
        base = base.reshape(vertex_count, 3)

    for name in names:
        keys = _shape_keys(mesh_obj)
        old_key = keys.get(name) if keys is not None else None
        if old_key is not None:
            mesh_obj.shape_key_remove(old_key)

        rule = {k: w for k, w in VRM_EXPRESSIONS[name].items()
                if arkit_key(mesh_obj, k, index) is not None}

        if np is not None:
            delta = np.zeros_like(base)
            for arkit_name, weight in rule.items():
                buf = np.empty(vertex_count * 3, dtype=np.float32)
                arkit_key(mesh_obj, arkit_name, index).data.foreach_get("co", buf)
                delta += (buf.reshape(vertex_count, 3) - base) * (weight * strength)
            coords = (base + delta).ravel()
        else:
            delta = [[0.0, 0.0, 0.0] for _ in range(vertex_count)]
            for arkit_name, weight in rule.items():
                key = arkit_key(mesh_obj, arkit_name, index)
                gain = weight * strength
                for i in range(vertex_count):
                    src, b, d = key.data[i].co, basis.data[i].co, delta[i]
                    d[0] += (src[0] - b[0]) * gain
                    d[1] += (src[1] - b[1]) * gain
                    d[2] += (src[2] - b[2]) * gain
            coords = []
            for i in range(vertex_count):
                b, d = basis.data[i].co, delta[i]
                coords.extend((b[0] + d[0], b[1] + d[1], b[2] + d[2]))

        new_key = mesh_obj.shape_key_add(name=name, from_mix=False)
        if np is not None:
            new_key.data.foreach_set("co", coords)
        else:
            for i in range(vertex_count):
                new_key.data[i].co = coords[i * 3:i * 3 + 3]
        new_key.value = 0.0
        new_key.slider_max = 1.0


def report_arkit_coverage(mesh_obj):
    """打印 ARKit 52 的覆盖情况：哪些键在网格上、哪些被表情规则用到。"""
    index = map_arkit_keys(mesh_obj)
    present = [n for n in ARKIT_52 if arkit_key(mesh_obj, n, index) is not None]
    used = {n for rule in VRM_EXPRESSIONS.values() for n in rule}
    absent = [n for n in ARKIT_52 if n not in present]
    _log("[形态键] {}：ARKit 52 命中 {}/52；规则用到 {} 条；未使用 {} 条".format(
        mesh_obj.name, len(present), len(used), len(ARKIT_52) - len(used)))
    if absent:
        _log("         缺失: {}".format(", ".join(absent)))
    return {"present": present, "absent": absent, "used": sorted(used)}


# ------------------------------------------------------------------ 入口 ----


def export_gate(armature=None):
    """导出前自检：必需 15 根是否齐全、手指是否 30 根。

    只打印结论，不改动任何东西；导出完再用 tools/vrm/inspect.mjs 复查产物。
    """
    armature = armature or find_armature()
    if armature is None:
        return None
    coverage = bone_coverage(armature)
    have = {spec for spec, bone in coverage.items() if bone is not None}
    missing_required = [b for b in VRM_REQUIRED_BONES if b not in have]
    fingers = [b for b in METAHUMAN_TO_VRM if any(
        f in b for f in ("Thumb", "Index", "Middle", "Ring", "Little"))]
    finger_hit = len([b for b in fingers if b in have])

    _log("-" * 66)
    _log("[导出前自检]")
    _log("  必需 15 根 : {}/15 {}".format(15 - len(missing_required),
                                       "✓" if not missing_required else "✗ 缺 " + "、".join(missing_required)))
    _log("  手指 30 根 : {}/30 {}".format(finger_hit, "✓" if finger_hit >= 28 else "✗"))
    if missing_required:
        _log("  ⛔ 先补齐必需骨再导出，否则播放器会判为非法 VRM。")
    _log("  下一步：VRM 插件里检查 Humanoid / Expression 绑定 → 导出 → 复查产物：")
    _log("    node tools/vrm/inspect.mjs <导出的.vrm>      # 在 wanwan-pet-app 目录下跑")
    _log("    或起 http://localhost:8080/test-vrm.html    # 看画面与实时帧率")
    return {"missingRequired": missing_required, "fingers": finger_hit}


def main():
    _log("=" * 66)
    _log("MetaHuman → VRM 映射：DRY_RUN={}  RENAME_MODE={}  EXPRESSIONS={}".format(
        DRY_RUN, RENAME_MODE, CREATE_EXPRESSIONS))
    _log("=" * 66)

    armature = find_armature()
    meshes = selected_meshes()

    if armature is None and not meshes:
        _log("没选中东西。请在物体模式下选中 MetaHuman 骨架（和带 ARKit 形态键的脸部网格）。")
        return

    if armature is not None:
        rename_bones_to_vrm(armature, mode=RENAME_MODE, dry_run=DRY_RUN)
        export_gate(armature)
    else:
        _log("[骨骼] 未选中骨架，跳过。")

    if CREATE_EXPRESSIONS:
        faces = [m for m in meshes if _shape_keys(m) is not None]
        if not faces:
            _log("[表情] 选中对象里没有带形态键的网格，跳过。")
        for mesh_obj in faces:
            report_arkit_coverage(mesh_obj)
            build_expression_shape_keys(mesh_obj, overwrite=OVERWRITE_EXPRESSIONS,
                                        dry_run=DRY_RUN)

    _log("-" * 66)
    if DRY_RUN:
        _log("以上为预演。确认无误后把文件顶部 DRY_RUN 改成 False 再运行一次。")
    else:
        _log("执行完毕。接着在 VRM 插件里检查 Humanoid 与 Expression 绑定。")


if __name__ == "__main__":
    main()
