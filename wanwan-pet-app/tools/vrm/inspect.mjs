#!/usr/bin/env node
/**
 * VRM / GLB 静态校验器（零依赖，不需要 npm i，也不需要浏览器 / WebGL）
 *
 *   node tools/vrm/inspect.mjs <模型.vrm|.glb|.gltf> [--json] [--strict]
 *
 * 为什么不用 test-vrm.html：
 *   浏览器方案依赖 WebGL 和 CDN，在无显卡的远程桌面里开不起来；而“模型为什么不行”
 *   这件事本质是文件结构问题，直接读 glTF 的 JSON 块最快也最准。
 *
 * 检查内容：
 *   · 容器与版本：GLB/glTF、VRM 1.0(VRMC_vrm) / VRM 0.x(VRM) / 普通 GLB
 *   · 压缩扩展：EXT_meshopt_compression、KHR_draco_mesh_compression、KHR_texture_basisu
 *   · Humanoid：55 项逐条（含 30 根手指），必需 15 根缺失即失败
 *   · 表情：每个预设实际绑定的形态键（VRM0 的 A/I/U/E/O 会折算成 aa/ih/ou/ee/oh）
 *   · 规模：三角面、顶点、材质、贴图张数与尺寸（PNG/JPEG/KTX2/WebP 头部解析）
 *   · 其它：skin、lookAt、springBone 组数与关节数、meta
 *   · 结论：一行 PASS / WARN / FAIL，问题逐条给修复指引
 *
 * 退出码：0 通过（含仅有 warn），1 有 fail（--strict 下 warn 也算失败），2 参数/读取错误。
 */

import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------- 常量 ----

const VRM1_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'leftEye', 'rightEye', 'jaw',
  'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes',
  'leftThumbMetacarpal', 'leftThumbProximal', 'leftThumbDistal',
  'leftIndexProximal', 'leftIndexIntermediate', 'leftIndexDistal',
  'leftMiddleProximal', 'leftMiddleIntermediate', 'leftMiddleDistal',
  'leftRingProximal', 'leftRingIntermediate', 'leftRingDistal',
  'leftLittleProximal', 'leftLittleIntermediate', 'leftLittleDistal',
  'rightThumbMetacarpal', 'rightThumbProximal', 'rightThumbDistal',
  'rightIndexProximal', 'rightIndexIntermediate', 'rightIndexDistal',
  'rightMiddleProximal', 'rightMiddleIntermediate', 'rightMiddleDistal',
  'rightRingProximal', 'rightRingIntermediate', 'rightRingDistal',
  'rightLittleProximal', 'rightLittleIntermediate', 'rightLittleDistal',
];

// VRM 0.x 的手指没有掌骨（ThumbProximal 直接接腕），其余同名
const VRM0_BONES = VRM1_BONES.filter((b) => !/ThumbMetacarpal$/.test(b));

// VRM 1.0 / 0.x 都要求的 15 根
const REQUIRED_BONES = [
  'hips', 'spine', 'head',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
];

// 掌骨在 VRM 1.0 里是可选的，缺了不算错
const OPTIONAL_FINGER_BONES = new Set(['leftThumbMetacarpal', 'rightThumbMetacarpal']);

const FINGER_BONES = VRM1_BONES.filter((b) => /Thumb|Index|Middle|Ring|Little/.test(b));

const VISEMES = ['aa', 'ih', 'ou', 'ee', 'oh'];
const EMOTIONS = ['happy', 'angry', 'sad', 'relaxed'];

// VRM0 预设名 → VRM1 预设名
const VRM0_PRESET_MAP = {
  Neutral: 'neutral',
  A: 'aa', I: 'ih', U: 'ou', E: 'ee', O: 'oh',
  Blink: 'blink', Blink_L: 'blinkLeft', Blink_R: 'blinkRight',
  Joy: 'happy', Angry: 'angry', Sorrow: 'sad', Fun: 'relaxed',
  Surprised: 'surprised',
  LookUp: 'lookUp', LookDown: 'lookDown', LookLeft: 'lookLeft', LookRight: 'lookRight',
};

const THRESHOLD = { triangles: 200000, materials: 20, texture: 2048 };

// 普通 GLB（还没转 VRM）时，按骨名猜它是哪套骨架、离 VRM 有多远。
// 候选名与 test-vrm.html 里的 BODY_CANDIDATES 保持一致。
const BODY_CANDIDATES = {
  hips: ['hips', 'J_Bip_C_Hips', 'CC_Base_Hip', 'CC_Base_Hips', 'pelvis'],
  spine: ['spine', 'J_Bip_C_Spine', 'CC_Base_Spine01', 'spine_01'],
  chest: ['chest', 'J_Bip_C_Chest', 'CC_Base_Spine02', 'spine_03'],
  upperChest: ['upperChest', 'J_Bip_C_UpperChest', 'spine_05'],
  neck: ['neck', 'J_Bip_C_Neck', 'CC_Base_NeckTwist01', 'neck_01'],
  head: ['head', 'J_Bip_C_Head', 'CC_Base_Head'],
  jaw: ['jaw', 'J_Bip_C_Jaw', 'CC_Base_JawRoot'],
  leftEye: ['leftEye', 'J_Adj_L_FaceEye', 'CC_Base_L_Eye', 'eye_l'],
  rightEye: ['rightEye', 'J_Adj_R_FaceEye', 'CC_Base_R_Eye', 'eye_r'],
  leftShoulder: ['leftShoulder', 'J_Bip_L_Shoulder', 'CC_Base_L_Clavicle', 'clavicle_l'],
  leftUpperArm: ['leftUpperArm', 'J_Bip_L_UpperArm', 'CC_Base_L_Upperarm', 'upperarm_l'],
  leftLowerArm: ['leftLowerArm', 'J_Bip_L_LowerArm', 'CC_Base_L_Forearm', 'lowerarm_l'],
  leftHand: ['leftHand', 'J_Bip_L_Hand', 'CC_Base_L_Hand', 'hand_l'],
  rightShoulder: ['rightShoulder', 'J_Bip_R_Shoulder', 'CC_Base_R_Clavicle', 'clavicle_r'],
  rightUpperArm: ['rightUpperArm', 'J_Bip_R_UpperArm', 'CC_Base_R_Upperarm', 'upperarm_r'],
  rightLowerArm: ['rightLowerArm', 'J_Bip_R_LowerArm', 'CC_Base_R_Forearm', 'lowerarm_r'],
  rightHand: ['rightHand', 'J_Bip_R_Hand', 'CC_Base_R_Hand', 'hand_r'],
  leftUpperLeg: ['leftUpperLeg', 'J_Bip_L_UpperLeg', 'CC_Base_L_Thigh', 'thigh_l'],
  leftLowerLeg: ['leftLowerLeg', 'J_Bip_L_LowerLeg', 'CC_Base_L_Calf', 'calf_l'],
  leftFoot: ['leftFoot', 'J_Bip_L_Foot', 'CC_Base_L_Foot', 'foot_l'],
  leftToes: ['leftToes', 'J_Bip_L_ToeBase', 'CC_Base_L_ToeBase', 'ball_l'],
  rightUpperLeg: ['rightUpperLeg', 'J_Bip_R_UpperLeg', 'CC_Base_R_Thigh', 'thigh_r'],
  rightLowerLeg: ['rightLowerLeg', 'J_Bip_R_LowerLeg', 'CC_Base_R_Calf', 'calf_r'],
  rightFoot: ['rightFoot', 'J_Bip_R_Foot', 'CC_Base_R_Foot', 'foot_r'],
  rightToes: ['rightToes', 'J_Bip_R_ToeBase', 'CC_Base_R_ToeBase', 'ball_r'],
};

const FINGER_SEGMENTS = {
  Thumb: ['Metacarpal', 'Proximal', 'Distal'],
  Index: ['Proximal', 'Intermediate', 'Distal'],
  Middle: ['Proximal', 'Intermediate', 'Distal'],
  Ring: ['Proximal', 'Intermediate', 'Distal'],
  Little: ['Proximal', 'Intermediate', 'Distal'],
};

const MH_FINGER = { Thumb: 'thumb', Index: 'index', Middle: 'middle', Ring: 'ring', Little: 'pinky' };
const CC_FINGER = { Thumb: 'Thumb', Index: 'Index', Middle: 'Mid', Ring: 'Ring', Little: 'Pinky' };

function fingerCandidates() {
  const out = [];
  for (const side of ['Left', 'Right']) {
    const L = side === 'Left' ? 'L' : 'R';
    const l = side === 'Left' ? 'l' : 'r';
    for (const [finger, segs] of Object.entries(FINGER_SEGMENTS)) {
      segs.forEach((seg, i) => {
        out.push({
          spec: side.toLowerCase() + finger + seg,
          candidates: [
            side.toLowerCase() + finger + seg,
            `J_Bip_${L}_${finger}${i + 1}`,
            `CC_Base_${L}_${CC_FINGER[finger]}${i + 1}`,
            `${MH_FINGER[finger]}_0${i + 1}_${l}`,
          ],
        });
      });
    }
  }
  return out;
}

const FINGER_CANDIDATES = fingerCandidates();

// ---------------------------------------------------------------- 工具 ----

const C = process.stdout.isTTY
  ? { dim: '\x1b[2m', red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m',
      cyan: '\x1b[36m', bold: '\x1b[1m', reset: '\x1b[0m' }
  : { dim: '', red: '', green: '', yellow: '', cyan: '', bold: '', reset: '' };

const num = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : String(n));
const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';

function readModel(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('utf8', 0, 4) === 'glTF') {
    let offset = 12;
    let json = null;
    let bin = null;
    while (offset + 8 <= buf.length) {
      const length = buf.readUInt32LE(offset);
      const type = buf.readUInt32LE(offset + 4);
      const chunk = buf.subarray(offset + 8, offset + 8 + length);
      if (type === 0x4e4f534a) json = JSON.parse(chunk.toString('utf8'));
      else if (type === 0x004e4942) bin = chunk;
      offset += 8 + length;
    }
    if (!json) throw new Error('GLB 里没有 JSON 块，文件可能损坏');
    return { json, bin, container: 'GLB', bytes: buf.length };
  }
  return {
    json: JSON.parse(buf.toString('utf8')),
    bin: null,
    container: 'glTF (JSON)',
    bytes: buf.length,
  };
}

/* PNG / JPEG / KTX2 / WebP 头部取尺寸 */
function imageSize(bytes) {
  if (!bytes || bytes.length < 24) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e) {
    return { type: 'PNG', w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20), bytes: bytes.length };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'JPEG', h: bytes.readUInt16BE(i + 5), w: bytes.readUInt16BE(i + 7), bytes: bytes.length };
      }
      i += 2 + bytes.readUInt16BE(i + 2);
    }
    return { type: 'JPEG', w: 0, h: 0, bytes: bytes.length };
  }
  if (bytes.toString('ascii', 0, 4) === 'KTX ') {
    return { type: 'KTX2（GPU 压缩）', w: 0, h: 0, bytes: bytes.length };
  }
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') {
    return { type: 'WebP', w: 0, h: 0, bytes: bytes.length };
  }
  return { type: '未知格式', w: 0, h: 0, bytes: bytes.length };
}

function resolveImage(json, bin, image, baseDir) {
  if (image.bufferView != null) {
    const view = json.bufferViews?.[image.bufferView];
    if (!view) return null;
    if (bin && view.buffer === 0) return bin.subarray(view.byteOffset || 0, (view.byteOffset || 0) + view.byteLength);
    return null;
  }
  if (image.uri) {
    if (image.uri.startsWith('data:')) {
      const comma = image.uri.indexOf(',');
      return Buffer.from(image.uri.slice(comma + 1), 'base64');
    }
    const file = path.resolve(baseDir, decodeURIComponent(image.uri));
    return fs.existsSync(file) ? fs.readFileSync(file) : null;
  }
  return null;
}

// ---------------------------------------------------------------- 解析 ----

function analyze(file) {
  const { json, bin, container, bytes } = readModel(file);
  const baseDir = path.dirname(file);
  const used = new Set(json.extensionsUsed || []);
  const required = new Set(json.extensionsRequired || []);

  // ---- 版本 ----
  let kind = 'plain-glb';
  let specVersion = '';
  let vrm = null;
  if (json.extensions?.VRMC_vrm) {
    kind = 'vrm1';
    vrm = json.extensions.VRMC_vrm;
    specVersion = vrm.specVersion || '1.0';
  } else if (json.extensions?.VRM) {
    kind = 'vrm0';
    vrm = json.extensions.VRM;
    specVersion = vrm.exporterVersion || '0.x';
  } else if (used.has('VRMC_vrm')) {
    kind = 'vrm1';
    specVersion = '（扩展声明了但对象缺失）';
  }

  // ---- 压缩 ----
  const compression = [];
  if (used.has('EXT_meshopt_compression')) compression.push({ name: 'EXT_meshopt_compression', required: required.has('EXT_meshopt_compression') });
  if (used.has('KHR_draco_mesh_compression')) compression.push({ name: 'KHR_draco_mesh_compression', required: required.has('KHR_draco_mesh_compression') });
  if (used.has('KHR_mesh_quantization')) compression.push({ name: 'KHR_mesh_quantization', required: required.has('KHR_mesh_quantization') });
  if (used.has('KHR_texture_basisu')) compression.push({ name: 'KHR_texture_basisu', required: required.has('KHR_texture_basisu') });

  // ---- Humanoid ----
  const bones = new Set();
  let humanoidModel = 'none';
  if (kind === 'vrm1') {
    humanoidModel = 'VRM 1.0';
    for (const name of Object.keys(vrm.humanoid?.humanBones || {})) bones.add(name);
  } else if (kind === 'vrm0') {
    humanoidModel = 'VRM 0.x';
    for (const entry of vrm.humanoid?.humanBones || []) {
      const spec = entry.bone || entry.name;
      if (spec) bones.add(spec);
    }
  }
  const boneTable = (kind === 'vrm0' ? VRM0_BONES : VRM1_BONES).map((name) => ({
    name,
    present: bones.has(name),
    required: REQUIRED_BONES.includes(name),
    optionalFinger: OPTIONAL_FINGER_BONES.has(name),
  }));
  const missingRequired = boneTable.filter((b) => b.required && !b.present).map((b) => b.name);
  const missingFingers = boneTable.filter((b) => FINGER_BONES.includes(b.name) && !b.present && !b.optionalFinger);
  const missingOptional = boneTable.filter((b) => !b.required && !b.present && !FINGER_BONES.includes(b.name)).map((b) => b.name);
  const presentFingers = FINGER_BONES.filter((f) => bones.has(f)).length;
  const fingerExpect = kind === 'vrm0' ? FINGER_BONES.length - 2 : FINGER_BONES.length;

  // ---- 表情 ----
  const nodeMesh = (nodeIndex) => json.nodes?.[nodeIndex]?.mesh;
  const morphName = (meshIndex, index) => {
    const names = json.meshes?.[meshIndex]?.extras?.targetNames;
    return names?.[index] || `morph#${index}`;
  };
  const expressions = [];
  if (kind === 'vrm1') {
    const preset = vrm.expressions?.preset || {};
    for (const [name, conf] of Object.entries(preset)) {
      const binds = (conf.morphTargetBinds || []).map((b) => {
        const mesh = nodeMesh(b.node);
        return { target: mesh != null ? morphName(mesh, b.index) : `node${b.node}#${b.index}`, weight: b.weight ?? 1 };
      });
      expressions.push({
        name,
        binds,
        material: (conf.materialColorBinds || []).length + (conf.materialUVBinds || []).length,
        texture: (conf.textureTransformBinds || []).length,
      });
    }
  } else if (kind === 'vrm0') {
    for (const group of vrm.blendShapeMaster?.blendShapeGroups || []) {
      const raw = group.presetName && group.presetName !== 'Unknown' ? group.presetName : group.name;
      const name = VRM0_PRESET_MAP[raw] || raw;
      const binds = (group.binds || []).map((b) => ({
        target: morphName(b.mesh, b.index),
        weight: (b.weight ?? 100) / 100,
      }));
      expressions.push({ name, binds, material: 0, texture: 0 });
    }
  }
  const exprByName = new Map(expressions.map((e) => [e.name, e]));
  const hasExpression = (name) => {
    const e = exprByName.get(name);
    return !!e && (e.binds.length > 0 || e.material > 0 || e.texture > 0);
  };

  // ---- 普通 GLB：按骨名猜是哪套骨架、离 VRM 还差什么 ----
  let guess = null;
  if (kind === 'plain-glb') {
    const names = new Set((json.nodes || []).map((n) => (n.name || '').toLowerCase()));
    const hit = (cands) => cands.some((c) => names.has(String(c).toLowerCase()));
    const requiredMiss = REQUIRED_BONES.filter((b) => !hit(BODY_CANDIDATES[b]));
    const fingerHit = FINGER_CANDIDATES.filter((f) => hit(f.candidates)).length;
    let convention = '未知命名';
    if ([...names].some((n) => n.startsWith('cc_base_'))) convention = 'Character Creator（CC_Base_*）';
    else if ([...names].some((n) => /^(pelvis|spine_0[1-5]|upperarm_[lr]|thigh_[lr])$/.test(n))) convention = 'MetaHuman / UE（*_l / *_r）';
    else if ([...names].some((n) => n.startsWith('j_bip_'))) convention = 'VRM0 J_Bip_*';
    else if ([...names].some((n) => /^(hips|spine|leftupperarm|leftupperleg)$/.test(n))) convention = 'VRM 规范名';
    else if ([...names].some((n) => n.startsWith('mixamorig'))) convention = 'Mixamo';
    guess = {
      convention,
      requiredHit: REQUIRED_BONES.length - requiredMiss.length,
      requiredMiss,
      fingerHit,
      fingerTotal: FINGER_CANDIDATES.length,
    };
  }

  // ---- 规模 ----
  let triangles = 0;
  let vertices = 0;
  let primitives = 0;
  let morphCount = 0;
  for (const mesh of json.meshes || []) {
    for (const prim of mesh.primitives || []) {
      primitives += 1;
      const mode = prim.mode ?? 4;
      const indexCount = prim.indices != null ? json.accessors?.[prim.indices]?.count : null;
      const posCount = prim.attributes?.POSITION != null ? json.accessors?.[prim.attributes.POSITION]?.count : 0;
      vertices += posCount || 0;
      if (mode === 4) {
        triangles += indexCount != null ? indexCount / 3 : (posCount || 0) / 3;
        morphCount += (prim.targets || []).length;
      }
    }
  }

  // ---- 贴图 ----
  const images = (json.images || []).map((image, i) => {
    const data = resolveImage(json, bin, image, baseDir);
    const size = imageSize(data);
    return {
      index: i,
      name: image.name || `image_${i}`,
      mime: image.mimeType || (size?.type ?? '未知'),
      w: size?.w ?? 0,
      h: size?.h ?? 0,
      type: size?.type ?? '外链缺失',
      missing: !data,
    };
  });

  // ---- 其它 ----
  const skins = (json.skins || []).map((s) => (s.joints || []).length);
  let lookAt = '无';
  if (kind === 'vrm1') lookAt = vrm.lookAt?.type ? `VRM lookAt（${vrm.lookAt.type}）` : '无';
  else if (kind === 'vrm0') lookAt = '无（0.x 没有 lookAt 扩展）';
  let spring = { groups: 0, joints: 0 };
  if (kind === 'vrm1' && json.extensions?.VRMC_springBone) {
    const springs = json.extensions.VRMC_springBone.springs || [];
    spring = { groups: springs.length, joints: springs.reduce((a, s) => a + (s.joints || []).length, 0) };
  } else if (kind === 'vrm0' && vrm.secondaryAnimation) {
    const groups = vrm.secondaryAnimation.boneGroups || [];
    spring = { groups: groups.length, joints: groups.reduce((a, g) => a + (g.bones || []).length, 0) };
  }
  const meta = kind === 'vrm1' ? vrm.meta : kind === 'vrm0' ? vrm.meta : null;

  return {
    file, container, bytes, kind, specVersion, humanoidModel, compression, guess,
    bones: boneTable, boneCount: bones.size,
    missingRequired, missingFingers: missingFingers.map((b) => b.name), missingOptional,
    presentFingers, fingerExpect,
    expressions, exprByName, hasExpression,
    triangles: Math.round(triangles), vertices, primitives, morphCount,
    materials: (json.materials || []).length,
    textures: (json.textures || []).length,
    images, skins, lookAt, spring, meta,
  };
}

// ---------------------------------------------------------------- 结论 ----

function judge(r) {
  const fails = [];
  const warns = [];
  const infos = [];

  if (r.kind === 'plain-glb') {
    fails.push({
      msg: '不是 VRM：文件里没有 VRMC_vrm / VRM 扩展',
      hint: '用 Blender 的 VRM 插件重新导出；改名用 tools/blender/metahuman_to_vrm.py。本仓库 test-vrm.html 对普通 GLB 只能做几何与骨架的降级校验。',
    });
  }
  if (r.kind === 'vrm0') {
    warns.push({
      msg: '这是 VRM 0.x',
      hint: 'three-vrm 加载后必须调 VRMUtils.rotateVRM0(vrm)（见 src/scene.js），表情预设名是 A/I/U/E/O 那一套，已自动折算显示。',
    });
  }
  if (r.kind === 'plain-glb') {
    if (r.guess) {
      infos.push({
        msg: `按骨名识别：${r.guess.convention} · 必需骨 ${r.guess.requiredHit}/15 · 手指 ${r.guess.fingerHit}/${r.guess.fingerTotal}`,
        hint: r.guess.requiredHit === 15
          ? '骨架够用：用 tools/blender/metahuman_to_vrm.py 改名后，在 VRM 插件里导出即可。'
          : `先补齐骨名/骨骼（缺 ${r.guess.requiredMiss.slice(0, 5).join('、')}${r.guess.requiredMiss.length > 5 ? '…' : ''}），再走 VRM 导出。`,
      });
    }
  } else {
    if (r.missingRequired.length) {
      fails.push({
        msg: `缺 ${r.missingRequired.length} 根必需骨：${r.missingRequired.join('、')}`,
        hint: '在 Blender 里跑 tools/blender/metahuman_to_vrm.py 的 rename_bones_to_vrm()（mode="vrm0" 可直接被插件识别），或在插件 Humanoid 面板手动指定。这根不补齐，播放器会判为非法 VRM。',
      });
    }
    if (r.presentFingers < r.fingerExpect) {
      const miss = r.missingFingers;
      const level = r.presentFingers === 0 ? fails : warns;
      level.push({
        msg: `手指骨 ${r.presentFingers}/${r.fingerExpect}${miss.length ? '，缺：' + miss.slice(0, 6).join('、') + (miss.length > 6 ? '…' : '') : ''}`,
        hint: 'MetaHuman 的 pinky_01..03 要映射到 VRM 的 Little；映射表见脚本里的 METAHUMAN_TO_VRM。',
      });
    }
    if (r.morphCount === 0 && r.kind !== 'plain-glb') {
      fails.push({
        msg: '模型没有任何形态键（morph target）',
        hint: 'MetaHuman 的 ARKit 52 需先在 UE 里烘成同名 morph 再导出 glTF，然后用脚本的 build_expression_shape_keys() 合成预设。',
      });
    }
    for (const name of VISEMES) {
      if (!r.hasExpression(name)) {
        fails.push({
          msg: `口型预设 ${name} 缺失或没有绑定任何形态键`,
          hint: 'TTS 嘴型会没反应。跑 build_expression_shape_keys() 生成 13 个同名形态键，再在插件 Expression 面板绑定。',
        });
      }
    }
    if (!r.hasExpression('blink') && !(r.hasExpression('blinkLeft') && r.hasExpression('blinkRight'))) {
      fails.push({
        msg: '眨眼预设缺失（blink 或 blinkLeft+blinkRight）',
        hint: '同上；blink 至少要有 eyeBlink 的双侧形态键驱动。',
      });
    }
    for (const name of EMOTIONS) {
      if (!r.hasExpression(name)) {
        warns.push({
          msg: `表情预设 ${name} 缺失或未绑定`,
          hint: '情绪机会退化：src/scene.js 的 VRM_FACE_TARGETS 里 happy/angry/sad/relaxed 会静默失效。',
        });
      }
    }
    // lookAt 由骨骼驱动时，lookUp/Down/Left/Right 本来就是空预设，不算问题
    const lookPresets = new Set(['lookUp', 'lookDown', 'lookLeft', 'lookRight']);
    const boneLook = r.lookAt.includes('bone');
    const emptyPreset = r.expressions.filter((e) =>
      !e.binds.length && !e.material && !e.texture && !(boneLook && lookPresets.has(e.name)));
    if (emptyPreset.length) {
      warns.push({
        msg: `${emptyPreset.length} 个预设存在但没有绑定：${emptyPreset.slice(0, 6).map((e) => e.name).join('、')}${emptyPreset.length > 6 ? '…' : ''}`,
        hint: 'VRM 插件里预设是空壳，播放器读取后仍是 0 权重，等于没有表情。',
      });
    }
  }

  for (const ext of r.compression) {
    if (ext.name === 'EXT_meshopt_compression' || ext.name === 'KHR_draco_mesh_compression') {
      warns.push({
        msg: `使用了 ${ext.name}${ext.required ? '（required）' : ''}`,
        hint: ext.name.includes('meshopt')
          ? '加载侧必须注册 MeshoptDecoder（见 src/scene.js），否则 GLTFLoader 直接报错；或者导出时关掉压缩。'
          : '加载侧必须注册 DRACOLoader，否则同样会解析失败；或者导出时关掉压缩。',
      });
    }
    if (ext.name === 'KHR_texture_basisu') {
      infos.push({ msg: '贴图用了 KTX2/BasisU', hint: '需要 KTXRenderer 支持，老设备可能显示黑图。' });
    }
  }
  const bigTextures = r.images.filter((i) => Math.max(i.w, i.h) > THRESHOLD.texture);
  if (bigTextures.length) {
    warns.push({
      msg: `${bigTextures.length} 张贴图超过 ${THRESHOLD.texture}：` +
        bigTextures.slice(0, 4).map((i) => `${i.name}(${i.w}×${i.h})`).join('、'),
      hint: '手机端显存吃紧，导出前压到 2048 以内，或做成贴图图集。',
    });
  }
  const brokenImages = r.images.filter((i) => i.missing);
  if (brokenImages.length) {
    fails.push({
      msg: `${brokenImages.length} 张贴图取不到数据（外链文件缺失）`,
      hint: '用 .glb 单文件导出，或把 .gltf 的贴图一起拷过去。',
    });
  }
  if (r.triangles > THRESHOLD.triangles) {
    warns.push({
      msg: `三角面 ${num(r.triangles)} 超过预算 ${num(THRESHOLD.triangles)}`,
      hint: '手机端会掉帧；减面或做 LOD。',
    });
  }
  if (r.materials > THRESHOLD.materials) {
    warns.push({
      msg: `材质 ${r.materials} 个，超过建议值 ${THRESHOLD.materials}`,
      hint: '合并材质能减少 draw call。',
    });
  }
  if (!r.skins.length) {
    fails.push({ msg: '没有 skin（蒙皮）', hint: '骨架没绑定到网格，VRM 无法驱动。' });
  }
  if (r.lookAt === '无' && r.kind === 'vrm1') {
    warns.push({
      msg: '没有 lookAt 配置',
      hint: '视线只能自己驱动眼球骨；src/scene.js 的 vrm.lookAt 分支不会生效。',
    });
  }
  if (!r.spring.groups) {
    infos.push({ msg: '没有 springBone', hint: '头发/裙摆不会物理摆动（不影响表情与口型）。' });
  }
  if (!r.meta && r.kind !== 'plain-glb') {
    warns.push({ msg: '缺少 meta 信息', hint: 'VRM 插件导出时会写；缺失说明是手改过的文件。' });
  }

  const level = fails.length ? 'FAIL' : warns.length ? 'WARN' : 'PASS';
  return { level, fails, warns, infos };
}

// ---------------------------------------------------------------- 输出 ----

function printReport(r, verdict) {
  const line = (k, v) => console.log(`${C.dim}${k.padEnd(10)}${C.reset}${v}`);
  const ok = `${C.green}✓${C.reset}`;
  const no = `${C.red}✗${C.reset}`;

  console.log('');
  console.log(`${C.bold}${path.basename(r.file)}${C.reset}  ${C.dim}${mb(r.bytes)}${C.reset}`);
  line('容器', `${r.container} · glTF 2.0`);
  const version = r.kind === 'vrm1' ? `VRM 1.0（specVersion ${r.specVersion}）`
    : r.kind === 'vrm0' ? `VRM 0.x（${r.specVersion}）`
      : '普通 GLB（无 VRM 扩展）';
  line('版本', version);
  line('压缩', r.compression.length
    ? r.compression.map((e) => e.name + (e.required ? '(required)' : '')).join('、')
    : '无');
  line('Humanoid', r.kind === 'plain-glb'
    ? `${C.dim}${r.guess ? `按骨名：${r.guess.convention} · 必需 ${r.guess.requiredHit}/15 · 手指 ${r.guess.fingerHit}/${r.guess.fingerTotal}` : '无'}${C.reset}`
    : `${r.bones.filter((b) => b.present).length}/${r.bones.length} 项 · 手指 ${r.presentFingers}/${r.fingerExpect}` +
      (r.missingRequired.length ? `  ${C.red}缺必需 ${r.missingRequired.length} 根${C.reset}` : `  ${ok}`));
  if (r.missingOptional.length && r.kind !== 'plain-glb') {
    line('可选缺项', `${C.yellow}${r.missingOptional.join('、')}${C.reset}`);
  }

  if (r.expressions.length) {
    const exprText = r.expressions
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => (e.binds.length || e.material || e.texture ? `${ok}${e.name}` : `${no}${e.name}`))
      .join(' ');
    line('表情', `${r.expressions.length} 个预设：${exprText}`);
    const detail = r.expressions.find((e) => e.binds.length);
    if (detail) {
      line('', `${C.dim}例：${detail.name} ← ${detail.binds.slice(0, 3).map((b) => `${b.target}×${b.weight}`).join('、')}${detail.binds.length > 3 ? '…' : ''}${C.reset}`);
    }
  } else if (r.kind !== 'plain-glb') {
    line('表情', `${C.red}0 个预设${C.reset}`);
  } else if (r.morphCount) {
    line('表情', `${C.dim}无 VRM 预设 · ${r.morphCount} 个形态键可作降级表情源${C.reset}`);
  }

  line('规模', `三角面 ${num(r.triangles)} · 顶点 ${num(r.vertices)} · 图元 ${r.primitives} · 形态键 ${r.morphCount}`);
  const tex = r.images.length
    ? `${r.images.length} 张` +
      (r.images.some((i) => i.w) ? `（最大 ${Math.max(...r.images.map((i) => Math.max(i.w, i.h)))}px）` : '')
    : '0 张';
  line('材质/贴图', `材质 ${r.materials} · 贴图 ${r.textures} · 图片 ${tex}`);
  if (r.images.length) {
    const uniform = [...new Set(r.images.map((i) => `${i.type}${i.w ? ` ${i.w}×${i.h}` : ''}`))];
    line('', `${C.dim}${uniform.slice(0, 4).join('、')}${uniform.length > 4 ? ` 等 ${uniform.length} 种` : ''}${C.reset}`);
  }
  line('其它', `skin ${r.skins.length}（关节 ${r.skins.reduce((a, b) => a + b, 0)}）· lookAt ${r.lookAt} · springBone ${r.spring.groups} 组/${r.spring.joints} 关节`);
  if (r.meta) {
    const title = r.meta.name || r.meta.title || '（未命名）';
    const authors = (r.meta.authors || [r.meta.author]).filter(Boolean).join('、');
    line('meta', `${title} ${r.meta.version || ''} ${authors ? '· ' + authors : ''}`);
  }

  const tag = verdict.level === 'PASS' ? `${C.green}${C.bold}PASS${C.reset}`
    : verdict.level === 'WARN' ? `${C.yellow}${C.bold}WARN${C.reset}`
      : `${C.red}${C.bold}FAIL${C.reset}`;
  console.log('');
  console.log(`结论: ${tag}  ` + (verdict.fails.length || verdict.warns.length
    ? `${verdict.fails.length} 项阻塞 · ${verdict.warns.length} 项风险 · ${verdict.infos.length} 项提示`
    : '全部检查通过'));

  const show = (list, label, color) => {
    if (!list.length) return;
    console.log('');
    console.log(`${color}${label}${C.reset}`);
    for (const item of list) {
      console.log(`  · ${item.msg}`);
      if (item.hint) console.log(`    ${C.dim}→ ${item.hint}${C.reset}`);
    }
  };
  show(verdict.fails, '阻塞（必须修）', C.red);
  show(verdict.warns, '风险（建议修）', C.yellow);
  show(verdict.infos, '提示', C.cyan);
  console.log('');
}

function main(argv) {
  const args = argv.slice(2);
  const json = args.includes('--json');
  const strict = args.includes('--strict');
  const file = args.find((a) => !a.startsWith('--'));

  if (!file || args.includes('--help') || args.includes('-h')) {
    console.log(`
用法: node tools/vrm/inspect.mjs <模型.vrm|.glb|.gltf> [--json] [--strict]

  --json    输出机器可读结果（CI 用）
  --strict  把 warn 也当失败（退出码 1）

退出码: 0 通过 · 1 有阻塞问题 · 2 参数或读取错误
`);
    return file ? 0 : 2;
  }
  if (!fs.existsSync(file)) {
    console.error(`${C.red}找不到文件: ${file}${C.reset}`);
    return 2;
  }

  let r;
  try {
    r = analyze(file);
  } catch (err) {
    console.error(`${C.red}解析失败: ${err.message}${C.reset}`);
    console.error(`${C.dim}→ 确认是 .glb/.gltf；.vrm 本质就是 glTF，若报 JSON 错误多半是文件不完整。${C.reset}`);
    return 2;
  }
  const verdict = judge(r);

  if (json) {
    const out = {
      file: r.file,
      container: r.container,
      bytes: r.bytes,
      kind: r.kind,
      specVersion: r.specVersion,
      compression: r.compression,
      humanoid: {
        model: r.humanoidModel,
        total: r.bones.length,
        present: r.bones.filter((b) => b.present).length,
        missingRequired: r.missingRequired,
        missingOptional: r.missingOptional,
        fingersPresent: r.presentFingers,
        fingersExpected: r.fingerExpect,
        missingFingers: r.missingFingers,
      },
      expressions: r.expressions.map((e) => ({ name: e.name, binds: e.binds, materialBinds: e.material, textureBinds: e.texture })),
      stats: {
        triangles: r.triangles, vertices: r.vertices, primitives: r.primitives,
        morphTargets: r.morphCount, materials: r.materials, textures: r.textures,
        images: r.images, skins: r.skins, lookAt: r.lookAt, springBone: r.spring,
      },
      meta: r.meta ? { name: r.meta.name || r.meta.title, version: r.meta.version } : null,
      verdict: {
        level: verdict.level,
        fails: verdict.fails.map((f) => f.msg),
        warns: verdict.warns.map((w) => w.msg),
        infos: verdict.infos.map((i) => i.msg),
      },
    };
    console.log(JSON.stringify(out, null, 2));
  } else {
    printReport(r, verdict);
  }

  if (verdict.level === 'FAIL') return 1;
  if (strict && verdict.level === 'WARN') return 1;
  return 0;
}

process.exitCode = main(process.argv);
