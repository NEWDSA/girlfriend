import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

// 安卓悬浮窗模式（index.html?mode=pet）：待机走路片段默认冻结，没人点就不跳动
const PET_OVERLAY = new URLSearchParams(location.search).get('mode') === 'pet';

// 3D 模型库：内置模型随安装包发布；用户导入的 GLB 以二进制存 IndexedDB，可以存多个，
// 在设置里选一个作为默认模型，导入的模型可以删除。
const ASSET_DB = 'wwp-assets';
const MODEL_PREFIX = 'model3d-';          // 自定义模型记录的键前缀
const LEGACY_MODEL_KEY = 'model-glb';     // 旧版只有一个模型槽位
const DEFAULT_MODEL_KEY = 'model3dDefault';
export const BUILTIN_MODELS = [
  { id: 'alina', name: 'Alina', builtin: true, url: 'assets3d/alina.glb?v=hd-raw' },
];
function assetDb() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(ASSET_DB, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
function kvGet(key) {
  return assetDb().then(d => new Promise((res, rej) => {
    const rq = d.transaction('kv', 'readonly').objectStore('kv').get(key);
    rq.onsuccess = () => res(rq.result || null);
    rq.onerror = () => rej(rq.error);
  }));
}
function kvPut(key, val) {
  return assetDb().then(d => new Promise((res, rej) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(val, key);
    t.oncomplete = res; t.onerror = () => rej(t.error);
  }));
}
function kvDel(key) {
  return assetDb().then(d => new Promise((res, rej) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').delete(key);
    t.oncomplete = res; t.onerror = () => rej(t.error);
  }));
}
function kvKeys() {
  return assetDb().then(d => new Promise((res, rej) => {
    const rq = d.transaction('kv', 'readonly').objectStore('kv').getAllKeys();
    rq.onsuccess = () => res(rq.result || []);
    rq.onerror = () => rej(rq.error);
  }));
}

export function getModelDefault() {
  let id = null;
  try { id = localStorage.getItem(DEFAULT_MODEL_KEY); } catch { id = null; }
  if (id?.startsWith(MODEL_PREFIX)) return id;
  // 内置模型可能随版本精简；已不存在的旧内置 id 一律使用当前第一个模型。
  if (!BUILTIN_MODELS.some(m => m.id === id)) return BUILTIN_MODELS[0].id;
  return id;
}
export function setModelDefault(id) {
  try { localStorage.setItem(DEFAULT_MODEL_KEY, id); } catch { /* 隐私模式等存不进去，仅本次有效 */ }
}

async function readCustomModels() {
  try {
    // 旧版单槽位数据迁移成一条可管理的记录（留在列表里，默认模型仍是新内置的“晚晚”）
    const legacy = await kvGet(LEGACY_MODEL_KEY);
    if (legacy && !(await kvKeys()).some(k => String(k).startsWith(MODEL_PREFIX))) {
      const rec = { id: 'm-legacy', name: '导入的模型', size: legacy.byteLength, addedAt: Date.now(), data: legacy };
      await kvPut(MODEL_PREFIX + rec.id, rec);
      await kvDel(LEGACY_MODEL_KEY);
    }
    const keys = (await kvKeys()).filter(k => String(k).startsWith(MODEL_PREFIX));
    const recs = [];
    for (const k of keys) {
      const r = await kvGet(k);
      if (r && r.data) recs.push(r);
    }
    return recs.sort((a, b) => b.addedAt - a.addedAt);
  } catch { return []; }
}

/** 内置模型在前、导入的模型在后；不带 data，供界面列出。 */
export async function listModels() {
  const custom = await readCustomModels();
  return [...BUILTIN_MODELS, ...custom.map(({ data, ...meta }) => ({ ...meta, builtin: false }))];
}

/** 存入一个导入的模型并把它设为默认。 */
export async function saveCustomModel(buf, name) {
  const rec = { id: 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: String(name || '导入的模型').slice(0, 40), size: buf.byteLength, addedAt: Date.now(), data: buf };
  await kvPut(MODEL_PREFIX + rec.id, rec);
  setModelDefault(rec.id);
  return rec.id;
}

export async function deleteCustomModel(id) {
  await kvDel(MODEL_PREFIX + id);
  // 删掉的正是默认模型时退回第一个内置模型
  if (getModelDefault() === id) {
    setModelDefault(BUILTIN_MODELS[0].id);
    return true;
  }
  return false;
}

/** 当前默认模型的加载来源：内置模型给 url，导入的模型给二进制。 */
async function resolveModel() {
  const id = getModelDefault();
  const builtin = BUILTIN_MODELS.find(m => m.id === id);
  if (builtin) return builtin;
  const rec = (await readCustomModels()).find(m => m.id === id);
  if (rec) return { id: rec.id, url: null, buf: rec.data };
  setModelDefault(BUILTIN_MODELS[0].id);  // 默认指向的模型已被删除
  return BUILTIN_MODELS[0];
}

const EXPR = {
  neutral: { smile: 0.1, squint: 0.04 },
  happy: { smile: 0.32, squint: 0.12, cheek: 0.18, browUp: 0.06 },
  shy: { smile: 0.18, squint: 0.1, browUp: 0.1, cheek: 0.1, lookDown: 0.15 },
  sleepy: { blink: 0.5, jaw: 0.05, browUp: 0.05 },
  surprised: { smile: 0, wide: 0.55, browUp: 0.3, jaw: 0.16 },
  think: { pucker: 0.22, browDown: 0.12, lookUp: 0.2, smile: 0.04 },
  sad: { frown: 0.22, browUp: 0.16, lookDown: 0.12, smile: 0 },
  pout: { pucker: 0.32, browDown: 0.08, frown: 0.06, smile: 0.02 },
  angry: { smile: 0, browDown: 0.6, browCompress: 0.5, frown: 0.28, squint: 0.18, mouthDown: 0.2 },
  joy: { smile: 0.55, smileSharp: 0.25, squint: 0.28, cheek: 0.35, browUp: 0.12, jaw: 0.14 },
  laugh: { smile: 0.6, jaw: 0.32, squint: 0.4, cheek: 0.4, browUp: 0.1 },
  dejected: { smile: 0, frown: 0.3, browUp: 0.22, lookDown: 0.35, mouthDown: 0.3, blink: 0.25 },
  lost: { smile: 0, frown: 0.18, browUp: 0.12, lookDown: 0.2, mouthDown: 0.15, dropLower: 0.1 },
  sing: { smile: 0.25, browUp: 0.15, squint: 0.1, jaw: 0.2 },
};

const MORPH_MAP = {
  smile: ['Mouth_Smile_L', 'Mouth_Smile_R'],
  smileSharp: ['Mouth_Smile_Sharp_L', 'Mouth_Smile_Sharp_R'],
  squint: ['Eye_Squint_L', 'Eye_Squint_R'],
  cheek: ['Cheek_Raise_L', 'Cheek_Raise_R'],
  browUp: ['Brow_Raise_Inner_L', 'Brow_Raise_Inner_R'],
  browOuter: ['Brow_Raise_Outer_L', 'Brow_Raise_Outer_R'],
  browDown: ['Brow_Drop_L', 'Brow_Drop_R'],
  browCompress: ['Brow_Compress_L', 'Brow_Compress_R'],
  jaw: ['Jaw_Open'],
  pucker: ['Mouth_Pucker_Up_L', 'Mouth_Pucker_Up_R'],
  funnel: ['Mouth_Funnel_Up_L', 'Mouth_Funnel_Up_R'],
  frown: ['Mouth_Frown_L', 'Mouth_Frown_R'],
  frownL: ['Mouth_Frown_L'],
  frownR: ['Mouth_Frown_R'],
  mouthUp: ['Mouth_Up'],
  mouthDown: ['Mouth_Down'],
  shrugUpper: ['Mouth_Shrug_Upper'],
  dropLower: ['Mouth_Drop_Lower'],
  wide: ['Eye_Wide_L', 'Eye_Wide_R'],
  lookUp: ['Eye_L_Look_Up', 'Eye_R_Look_Up'],
  lookDown: ['Eye_L_Look_Down', 'Eye_R_Look_Down'],
  blink: ['Eye_Blink_L', 'Eye_Blink_R'],
  lashDown: ['Eyelash_Upper_Down_L', 'Eyelash_Upper_Down_R'],
  lashUp: ['Eyelash_Upper_Up_L', 'Eyelash_Upper_Up_R'],
};

const TOP_TINTS = {
  cream: '#f1dfcd',
  sakura: '#eec6c1',
  mist: '#b4c4d3',
  lavender: '#d5c8e2',
  suit: '#414653',
};

const CC_TO_VRM_BONE = {
  CC_Base_Hip: 'hips',
  CC_Base_Spine01: 'spine',
  CC_Base_Spine02: 'chest',
  CC_Base_NeckTwist01: 'neck',
  CC_Base_NeckTwist02: 'neck',
  CC_Base_Head: 'head',
  CC_Base_L_Eye: 'leftEye',
  CC_Base_R_Eye: 'rightEye',
  CC_Base_L_Clavicle: 'leftShoulder',
  CC_Base_R_Clavicle: 'rightShoulder',
  CC_Base_L_Upperarm: 'leftUpperArm',
  CC_Base_R_Upperarm: 'rightUpperArm',
  CC_Base_L_Forearm: 'leftLowerArm',
  CC_Base_R_Forearm: 'rightLowerArm',
  CC_Base_L_Hand: 'leftHand',
  CC_Base_R_Hand: 'rightHand',
};

function findBone(root, name) {
  const vrm = root?.userData?.vrm;
  const vrmName = CC_TO_VRM_BONE[name];
  if (vrm && vrmName) return vrm.humanoid.getNormalizedBoneNode(vrmName);
  let out = null;
  root.traverse(o => { if (!out && o.isBone && o.name === name) out = o; });
  return out;
}

// CC rigs keep Upperarm/Forearm as plain nodes; only Clavicle/Twist/Hand are skin
// joints, so arm posing has to look them up without the isBone filter.
function findNode(root, name) {
  const vrm = root?.userData?.vrm;
  const vrmName = CC_TO_VRM_BONE[name];
  if (vrm && vrmName) return vrm.humanoid.getNormalizedBoneNode(vrmName);
  let out = null;
  root.traverse(o => { if (!out && o.name === name) out = o; });
  return out;
}

export async function createPet(canvas, opts = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: true });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.5;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(26, 1, 0.01, 40);
  scene.add(new THREE.HemisphereLight(0xfff1e0, 0x2a1d18, 0.9));
  const key = new THREE.DirectionalLight(0xffe6cf, 2.4); key.position.set(1.6, 3.0, 2.6); scene.add(key);
  const rim = new THREE.DirectionalLight(0xff9d6e, 1.5); rim.position.set(-2.4, 2.2, -1.8); scene.add(rim);
  const fill = new THREE.DirectionalLight(0xbfd4ff, 0.55); fill.position.set(-1.9, 1.2, 2.3); scene.add(fill);
  const beauty = new THREE.DirectionalLight(0xfff0e6, 0.4); beauty.position.set(0.5, 1.9, 3.2); scene.add(beauty);

  await MeshoptDecoder.ready;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  // VRM 是带人形/表情扩展的 glTF；普通 GLB 仍走原加载流程。
  loader.register(parser => new VRMLoaderPlugin(parser));

  let gltf;
  const src = await resolveModel();
  try {
    gltf = src.buf
      ? await new Promise((res, rej) => loader.parse(src.buf, '', res, rej))
      : await loader.loadAsync(src.url);
  } catch (err) {
    console.error('[model] load failed', src.url || src.id, err);
    gltf = null;
  }
  // 选中的模型打不开时退回第一个内置模型，保证人物一定能出来
  if (!gltf && src.id !== BUILTIN_MODELS[0].id) gltf = await loader.loadAsync(BUILTIN_MODELS[0].url);
  const model = gltf.scene;
  const vrm = gltf.userData?.vrm || null;
  if (vrm) {
    // VRM 0.x 与 1.0 的正面约定相差 180°；VRMUtils 只处理 0.x。
    VRMUtils.rotateVRM0(vrm);
    model.userData.vrm = vrm;
    // 每帧在标准化骨架上重置并叠加动作，再由 humanoid 同步到真实骨骼。
    vrm.humanoid.autoUpdateHumanBones = true;
    if (vrm.lookAt) vrm.lookAt.autoUpdate = false; // 沿用本项目的鼠标/触摸视线
  }
  scene.add(model);
  model.updateMatrixWorld(true);
  let vrmSideSign = 1;
  if (vrm) {
    const lp = vrm.humanoid.getRawBoneNode('leftUpperArm')?.getWorldPosition(new THREE.Vector3());
    const rp = vrm.humanoid.getRawBoneNode('rightUpperArm')?.getWorldPosition(new THREE.Vector3());
    if (lp && rp) {
      model.worldToLocal(lp); model.worldToLocal(rp);
      vrmSideSign = lp.x >= rp.x ? 1 : -1;
    }
  }

  let topMat = null;
  model.traverse(o => {
    if (o.isSkinnedMesh) o.frustumCulled = false;
    if (!o.isMesh) return;
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      m.envMapIntensity = 0.5;
      if (m.map) m.map.anisotropy = Math.min(16, renderer.capabilities.getMaxAnisotropy());
      if (m.name === 'Camisole') topMat = m;
      if (m.name === 'Skullcap_MAT_Transparency') o.visible = false;
      if (/^Hair/.test(m.name)) { m.roughness = 0.85; m.envMapIntensity = 0.2; }
      // 头发/睫毛是透明贴图卡片。手机端 MSAA 的 alphaToCoverage 经常失效，
      // 导致发丝硬边和穿孔。改用 hashed alpha（屏幕空间抖动裁剪）：不依赖 MSAA，
      // 边缘柔和且跨设备一致。alphaTest 必须归零，否则与 alphaHash 叠加成双重硬裁剪。
      if (m.alphaTest > 0) {
        m.alphaTest = 0;
        m.alphaHash = true;
        m.alphaToCoverage = false;
        m.needsUpdate = true;
      }
    }
  });

  // ---- idle animation from the source clip ----
  let mixer = null;
  let idleWakeUntil = 0; // 浮窗模式：唤醒待机动画的截止秒数，到点重新冻结
  const animatedBones = new Set();
  if (gltf.animations && gltf.animations.length) {
    const clip = gltf.animations[0];
    for (const track of clip.tracks) {
      animatedBones.add(track.name.split('.')[0]);
      // the source clip carries root motion (BoneRoot walks sideways);
      // keep only a whisper of it so she sways in place instead of drifting away
      if (track.name.endsWith('.position') && track.name.indexOf('BoneRoot') >= 0) {
        const v = track.values;
        for (let i = 0; i < v.length; i += 3) {
          v[i] *= 0.12;
          v[i + 2] *= 0.12;
        }
      }
    }
    mixer = new THREE.AnimationMixer(model);
    mixer.clipAction(clip).play();
    if (PET_OVERLAY) {
      // 悬浮窗里默认停在片段第一帧（中性站姿），没人点击就不来回跳动
      mixer.setTime(0);
      mixer.timeScale = 0;
    } else {
      mixer.update(0);
    }
  }
  model.updateMatrixWorld(true);

  // ---- morph bookkeeping ----
  const morphMeshes = [];
  model.traverse(o => {
    if (!o.isMesh || !o.morphTargetDictionary) return;
    morphMeshes.push({ dict: o.morphTargetDictionary, inf: o.morphTargetInfluences });
  });
  const setMorph = (name, v) => {
    if (vrm) return; // VRM 的表情由 expressionManager 统一写入，避免双重叠加
    for (const { dict, inf } of morphMeshes) {
      const idx = dict[name];
      if (idx !== undefined) inf[idx] = v;
    }
  };
  const expressionManager = vrm?.expressionManager || null;
  const vrmFaceCur = {};
  const VRM_FACE_TARGETS = {
    neutral: {},
    happy: { happy: 0.72 },
    shy: { happy: 0.34, lookDown: 0.16 },
    sleepy: { relaxed: 0.22 },
    surprised: { surprised: 0.82 },
    think: { lookUp: 0.28 },
    sad: { sad: 0.68 },
    pout: { angry: 0.16, MouthPucker: 0.34 },
    angry: { angry: 0.82 },
    joy: { happy: 1 },
    laugh: { happy: 1 },
    dejected: { sad: 0.58, lookDown: 0.34 },
    lost: { sad: 0.28, lookDown: 0.24 },
    sing: { happy: 0.18 },
  };
  const vrmExpression = (...names) => {
    if (!expressionManager) return null;
    for (const name of names) {
      const exp = expressionManager.getExpression(name);
      if (exp) return exp.expressionName;
    }
    return null;
  };
  const vrmFaceAliases = new Map();
  for (const map of Object.values(VRM_FACE_TARGETS)) {
    for (const name of Object.keys(map)) {
      const resolved = vrmExpression(name, name === 'happy' ? 'Joy' : name);
      if (resolved) vrmFaceAliases.set(name, resolved);
    }
  }
  const vrmBlinkName = vrmExpression('blink', 'Blink', 'EyeBlinkLeft');
  const vrmJawName = vrmExpression('aa', 'JawOpen', 'A');
  const vrmLookNames = {
    up: vrmExpression('lookUp', 'LookUp', 'EyeLookUpLeft'),
    down: vrmExpression('lookDown', 'LookDown', 'EyeLookDownLeft'),
    left: vrmExpression('lookLeft', 'LookLeft', 'EyeLookOutLeft'),
    right: vrmExpression('lookRight', 'LookRight', 'EyeLookInLeft'),
  };

  // ---- expression state ----
  let exprName = 'neutral';
  let exprHoldUntil = 0;
  const cur = {};
  const exprTarget = () => EXPR[exprName] || EXPR.neutral;

  // ---- look rig: eyes + head offsets layered on top of the baked clip ----
  const eyeL = findBone(model, 'CC_Base_L_Eye');
  const eyeR = findBone(model, 'CC_Base_R_Eye');
  const head = findBone(model, 'CC_Base_Head');
  const neck = findBone(model, 'CC_Base_NeckTwist02') || findBone(model, 'CC_Base_NeckTwist01');
  const lookBones = [];
  for (const b of [eyeL, eyeR, head, neck]) {
    if (b) lookBones.push({ bone: b, base: b.quaternion.clone(), animated: animatedBones.has(b.name) });
  }
  let lookX = 0, lookY = 0, lookTX = 0, lookTY = 0;
  let nextBlink = 1.6 + Math.random() * 2;
  let blinkT = -1, blinkDouble = false;

  // ---- knock: she raps on the glass with her right hand ----
  const armR = {
    upper: findNode(model, 'CC_Base_R_Upperarm'),
    fore: findNode(model, 'CC_Base_R_Forearm'),
    hand: findBone(model, 'CC_Base_R_Hand'),
  };
  const spine = findBone(model, 'CC_Base_Spine02') || findBone(model, 'CC_Base_Spine01');
  const AX = new THREE.Vector3(1, 0, 0), AZ = new THREE.Vector3(0, 0, 1);
  const qTmp = new THREE.Quaternion(), qParent = new THREE.Quaternion();
  const rotateWorld = (bone, axis, angle) => {
    if (!bone || !angle) return;
    bone.parent.getWorldQuaternion(qParent);
    qTmp.setFromAxisAngle(axis, angle);
    bone.quaternion.premultiply(qParent.clone().invert().multiply(qTmp).multiply(qParent));
  };
  const KNOCK_HITS = [0.55, 0.82, 1.09];
  const KNOCK_END = 1.9;
  let knockT = -1;
  const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
  const pulse = (t, a, b) => smooth(a, a + 0.28, t) * (1 - smooth(b - 0.3, b, t));

  // ---- 肢体动作：提醒 / 气温驱动 ----
  const body = {
    hip: findBone(model, 'CC_Base_Hip'),
    spine: findBone(model, 'CC_Base_Spine01'),
    spine2: findBone(model, 'CC_Base_Spine02'),
    neck: findBone(model, 'CC_Base_NeckTwist02'),
    head: findBone(model, 'CC_Base_Head'),
    armR: {
      clav: findBone(model, 'CC_Base_R_Clavicle'),
      upper: findBone(model, 'CC_Base_R_Upperarm'),
      fore: findBone(model, 'CC_Base_R_Forearm'),
      hand: findBone(model, 'CC_Base_R_Hand'),
    },
    armL: {
      clav: findBone(model, 'CC_Base_L_Clavicle'),
      upper: findBone(model, 'CC_Base_L_Upperarm'),
      fore: findBone(model, 'CC_Base_L_Forearm'),
      hand: findBone(model, 'CC_Base_L_Hand'),
    },
  };
  const AY = new THREE.Vector3(0, 1, 0);
  const GESTURE_END = {
    wave: 2.4, stretch: 2.8, eat: 2.0, rub: 2.6, yawn: 2.8,
    hug: 3.0, shiver: 2.6, collar: 2.2, fan: 2.4, wipe: 2.0,
  };
  let gestureName = null, gestureT = 0;

  function applyGesture(t) {
    if (!gestureName) return;
    const end = GESTURE_END[gestureName] || 2.4;
    const a = smooth(0, 0.3, t) * (1 - smooth(end - 0.4, end, t));
    const R = body.armR, L = body.armL;
    switch (gestureName) {
      case 'wave': {
        rotateWorld(R.upper, AX, -1.5 * a);
        rotateWorld(R.upper, AZ, 0.3 * a);
        const w = Math.sin((t - 0.3) * 9) * 0.55 * a;
        rotateWorld(R.fore, AX, -0.5 * a + w);
        rotateWorld(body.head, AY, 0.12 * a);
        break;
      }
      case 'stretch': {
        rotateWorld(R.upper, AX, -2.5 * a);
        rotateWorld(L.upper, AX, -2.5 * a);
        rotateWorld(R.fore, AX, -0.3 * a);
        rotateWorld(L.fore, AX, -0.3 * a);
        rotateWorld(body.spine2, AX, -0.18 * a);
        rotateWorld(body.head, AX, -0.12 * a);
        break;
      }
      case 'eat': {
        rotateWorld(R.upper, AX, -1.0 * a);
        rotateWorld(R.fore, AX, -1.5 * a);
        rotateWorld(R.hand, AX, 0.4 * a);
        rotateWorld(body.head, AX, 0.08 * a);
        break;
      }
      case 'rub': {
        rotateWorld(R.upper, AX, -1.45 * a);
        rotateWorld(L.upper, AX, -1.45 * a);
        rotateWorld(R.fore, AX, -1.35 * a);
        rotateWorld(L.fore, AX, -1.35 * a);
        const r = t * 7;
        rotateWorld(R.hand, AY, Math.sin(r) * 0.22 * a);
        rotateWorld(L.hand, AY, Math.cos(r) * 0.22 * a);
        break;
      }
      case 'yawn': {
        rotateWorld(R.upper, AX, -1.9 * a);
        rotateWorld(L.upper, AX, -1.9 * a);
        rotateWorld(R.fore, AX, -0.9 * a);
        rotateWorld(L.fore, AX, -0.9 * a);
        rotateWorld(body.spine2, AX, -0.14 * a);
        rotateWorld(body.head, AX, -0.2 * a);
        break;
      }
      case 'hug': {
        rotateWorld(R.upper, AX, -0.9 * a);
        rotateWorld(L.upper, AX, -0.9 * a);
        rotateWorld(R.fore, AX, -1.5 * a);
        rotateWorld(L.fore, AX, -1.5 * a);
        rotateWorld(R.upper, AY, -0.5 * a);
        rotateWorld(L.upper, AY, 0.5 * a);
        rotateWorld(body.spine, AX, 0.1 * a);
        break;
      }
      case 'shiver': {
        const s = Math.sin(t * 22) * 0.07 * a;
        rotateWorld(body.spine, AZ, s);
        rotateWorld(body.spine2, AZ, -s);
        rotateWorld(R.upper, AX, -0.75 * a);
        rotateWorld(L.upper, AX, -0.75 * a);
        rotateWorld(R.fore, AX, -1.3 * a);
        rotateWorld(L.fore, AX, -1.3 * a);
        rotateWorld(body.head, AZ, s * 0.6);
        break;
      }
      case 'collar': {
        rotateWorld(R.upper, AX, -1.25 * a);
        rotateWorld(R.fore, AX, -1.6 * a);
        rotateWorld(R.hand, AX, 0.5 * a);
        rotateWorld(body.neck, AX, 0.1 * a);
        break;
      }
      case 'fan': {
        rotateWorld(R.upper, AX, -1.55 * a);
        rotateWorld(R.fore, AX, -1.2 * a);
        rotateWorld(R.hand, AZ, Math.sin(t * 8) * 0.6 * a);
        rotateWorld(body.head, AY, -0.1 * a);
        break;
      }
      case 'wipe': {
        rotateWorld(L.upper, AX, -1.2 * a);
        rotateWorld(L.fore, AX, -1.5 * a);
        rotateWorld(L.hand, AY, Math.sin(t * 9) * 0.2 * a);
        rotateWorld(body.head, AX, -0.06 * a);
        break;
      }
    }
  }

  // ---- framing ----
  const box = new THREE.Box3().setFromObject(model);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const initialHeadY = head ? head.getWorldPosition(new THREE.Vector3()).y : box.max.y;
  const headTopOffset = Math.max(size.y * 0.1, box.max.y - initialHeadY);
  // 主界面使用全身舞台构图；close/mini 仍是聊天 peek 与悬浮小窗的近景。
  const FRAMES = { normal: [0.515, 0.91, 1], close: [0.92, 0.32, 1], mini: [0.80, 0.74, 1.16], full: [0.5, 1, 1.08] };
  let frameTy = 0.515, frameVh = 0.91, framePad = 1;
  let frameTyT = 0.515, frameVhT = 0.91, framePadT = 1;
  let viewZoom = 1, viewZoomT = 1, viewYaw = 0, viewYawT = 0;
  // 主页不允许无限放大：双指/滚轮最多到 1.08 倍，避免头部直接冲出舞台。
  const MAX_VIEW_ZOOM = 1.08;
  const headAnchorWorld = new THREE.Vector3();
  const fov = camera.fov * Math.PI / 180;

  const resize = () => {
    const w = canvas.clientWidth || 1, h = canvas.clientHeight || 1;
    // supersample on 1x displays (a 1x render reads as blurry); keep a generous
    // backing-store budget so high-DPI phones aren't downscaled into softness
    const budget = 6.4e6;
    let pr = Math.max(window.devicePixelRatio || 1, 2);
    if (w * h * pr * pr > budget) pr = Math.max(1, Math.sqrt(budget / (w * h)));
    renderer.setPixelRatio(pr);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };
  resize();
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);

  const euler = new THREE.Euler();
  const qOff = new THREE.Quaternion();
  const clock = new THREE.Clock();
  let running = true;
  let disposed = false;

  const applyLook = (entry, pitch, yaw) => {
    euler.set(pitch, yaw, 0, 'YXZ');
    qOff.setFromEuler(euler);
    const { bone, base, animated } = entry;
    if (animated) base.copy(bone.quaternion);
    bone.quaternion.copy(base).premultiply(qOff);
  };

  function frame() {
    if (!running) return;
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.elapsedTime;

    if (mixer) {
      if (PET_OVERLAY && mixer.timeScale !== 0 && t > idleWakeUntil) mixer.timeScale = 0;
      mixer.update(dt);
    }
    if (vrm) {
      // 从 T-pose 的相对旋转重新叠加本帧动作，避免挥手/视线逐帧累积。
      vrm.humanoid.resetNormalizedPose();
      const upperL = vrm.humanoid.getNormalizedBoneNode('leftUpperArm');
      const upperR = vrm.humanoid.getNormalizedBoneNode('rightUpperArm');
      const lowerL = vrm.humanoid.getNormalizedBoneNode('leftLowerArm');
      const lowerR = vrm.humanoid.getNormalizedBoneNode('rightLowerArm');
      const breathe = PET_OVERLAY ? 0 : Math.sin(t * 1.7) * 0.018;
      if (upperL) { upperL.rotation.z -= (0.92 + breathe) * vrmSideSign; upperL.rotation.x -= 0.035; }
      if (upperR) { upperR.rotation.z += (0.92 + breathe) * vrmSideSign; upperR.rotation.x -= 0.035; }
      if (lowerL) lowerL.rotation.x -= 0.09;
      if (lowerR) lowerR.rotation.x -= 0.09;
    }

    // blink scheduler
    nextBlink -= dt;
    if (nextBlink <= 0 && blinkT < 0) {
      blinkT = 0;
      blinkDouble = Math.random() < 0.18;
      nextBlink = 2.2 + Math.random() * 2.8;
    }
    let blink = 0;
    if (blinkT >= 0) {
      blinkT += dt;
      const dur = blinkDouble ? 0.34 : 0.2;
      const p = blinkT / dur;
      if (p >= 1) {
        blinkT = -1;
      } else {
        blink = Math.sin(Math.min(1, p) * Math.PI);
      }
    }

    // expression targets with damping
    const tgt = exprTarget();
    if (performance.now() / 1000 > exprHoldUntil && exprName !== 'neutral') exprName = 'neutral';
    for (const key of Object.keys(MORPH_MAP)) {
      const target = (tgt[key] || 0);
      const c = cur[key] || 0;
      cur[key] = c + (target - c) * Math.min(1, dt * 7);
    }
    for (const key of Object.keys(MORPH_MAP)) {
      if (key === 'blink' || key === 'lashDown' || key === 'lashUp') continue;
      const val = cur[key] || 0;
      for (const n of MORPH_MAP[key]) setMorph(n, val);
    }
    const b = Math.max(blink, tgt.blink || 0);
    for (const n of MORPH_MAP.blink) setMorph(n, b);
    for (const n of MORPH_MAP.lashDown) setMorph(n, b * 0.55);
    if (vrm && expressionManager) {
      // 只清实际使用的表情，避免每帧触碰不存在的 ARKit 自定义项。
      for (const name of vrmFaceAliases.values()) expressionManager.setValue(name, 0);
      for (const [key, value] of Object.entries(VRM_FACE_TARGETS[exprName] || {})) {
        const name = vrmFaceAliases.get(key);
        if (!name) continue;
        vrmFaceCur[name] = (vrmFaceCur[name] || 0) + (value - (vrmFaceCur[name] || 0)) * Math.min(1, dt * 8);
        expressionManager.setValue(name, vrmFaceCur[name]);
      }
      if (vrmBlinkName) expressionManager.setValue(vrmBlinkName, b);
      if (vrmJawName && exprName === 'sing') {
        const open = 0.08 + 0.3 * Math.abs(Math.sin(t * 5.2));
        expressionManager.setValue(vrmJawName, open);
      }
      for (const [dir, name] of Object.entries(vrmLookNames)) {
        if (!name) continue;
        const value = dir === 'up' ? Math.max(0, lookY) : dir === 'down' ? Math.max(0, -lookY)
          : dir === 'left' ? Math.max(0, -lookX) : Math.max(0, lookX);
        expressionManager.setValue(name, value * 0.55);
      }
    }
    if (exprName === 'sing') {
      // singing keeps the mouth moving instead of holding one open shape
      const open = 0.08 + 0.34 * Math.abs(Math.sin(t * 5.2)) * (0.6 + 0.4 * Math.sin(t * 1.3));
      for (const n of MORPH_MAP.jaw) setMorph(n, open);
    }

    // look
    lookX += (lookTX - lookX) * Math.min(1, dt * 6);
    lookY += (lookTY - lookY) * Math.min(1, dt * 6);
    for (const entry of lookBones) {
      if (entry.bone === eyeL || entry.bone === eyeR) applyLook(entry, lookY * 0.3, lookX * 0.38);
      else if (entry.bone === head) applyLook(entry, lookY * 0.09, lookX * 0.16);
      else applyLook(entry, lookY * 0.04, lookX * 0.06);
    }

    // 肢体动作：提醒 / 气温驱动
    if (gestureName) {
      gestureT += dt;
      if (gestureT > (GESTURE_END[gestureName] || 2.4)) gestureName = null;
      else applyGesture(gestureT);
    }

    // knock on the glass
    if (knockT >= 0) {
      knockT += dt;
      if (knockT > KNOCK_END) knockT = -1;
      else {
        const up = smooth(0, 0.38, knockT) * (1 - smooth(1.45, 1.85, knockT));
        let jab = 0;
        for (const h of KNOCK_HITS) {
          const x = knockT - h;
          if (x < 0 || x > 0.26) continue;
          jab = Math.max(jab, x < 0.09 ? x / 0.09 : 1 - (x - 0.09) / 0.17);
        }
        rotateWorld(spine, AX, 0.1 * up);
        rotateWorld(armR.upper, AZ, 0.1 * up);
        rotateWorld(armR.upper, AX, -1.58 * up);
        rotateWorld(armR.fore, AX, (-0.55 + 0.55 * jab) * up);
        rotateWorld(armR.hand, AX, 0.3 * jab * up);
      }
    }

    // framing + camera breathing
    frameTy += (frameTyT - frameTy) * Math.min(1, dt * 4);
    frameVh += (frameVhT - frameVh) * Math.min(1, dt * 4);
    framePad += (framePadT - framePad) * Math.min(1, dt * 4);
    viewZoom += (viewZoomT - viewZoom) * Math.min(1, dt * 6);
    viewYaw += (viewYawT - viewYaw) * Math.min(1, dt * 6);
    const targetY = box.min.y + size.y * frameTy;
    const dist = (size.y * frameVh * framePad) / (2 * Math.tan(fov / 2)) / viewZoom;
    const yawCam = 0.06 + viewYaw + Math.sin(t * 0.13) * 0.012;
    camera.position.set(center.x + Math.sin(yawCam) * dist, targetY + 0.02 + Math.sin(t * 0.4) * 0.003, center.z + Math.cos(yawCam) * dist);
    camera.lookAt(center.x, targetY + 0.02, center.z);

    if (vrm) vrm.update(dt);

    // 头顶锚点：头骨世界坐标再向上约 11% 身高，交给前端定位对话气泡。
    if (opts.onHeadAnchor && head) {
      head.getWorldPosition(headAnchorWorld);
      headAnchorWorld.y += headTopOffset + size.y * 0.012;
      const projected = headAnchorWorld.clone().project(camera);
      opts.onHeadAnchor({
        x: (projected.x * 0.5 + 0.5) * canvas.clientWidth,
        y: (-projected.y * 0.5 + 0.5) * canvas.clientHeight,
        visible: projected.z > -1 && projected.z < 1,
      });
    }

    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { running = false; }
    else if (!disposed) { running = true; clock.getDelta(); requestAnimationFrame(frame); }
  });

  const api = {
    setExpression(name, holdMs = 2600) {
      exprName = EXPR[name] ? name : 'neutral';
      exprHoldUntil = performance.now() / 1000 + holdMs / 1000;
    },    setLook(nx, ny) {
      lookTX = Math.max(-1, Math.min(1, nx));
      lookTY = Math.max(-1, Math.min(1, ny));
    },
    resetLook() { lookTX = 0; lookTY = 0; },
    knock() { knockT = 0; return KNOCK_HITS.map(s => Math.round(s * 1000)); },
    // 浮窗模式：被点击时唤醒待机动画 sec 秒，到点自动冻结
    wakeIdle(sec = 4) {
      if (!mixer) return;
      idleWakeUntil = clock.elapsedTime + Math.max(1, sec);
      mixer.timeScale = 1;
    },
    playGesture(name) {
      if (!GESTURE_END[name]) return false;
      gestureName = name;
      gestureT = 0;
      return true;
    },
    knockPoint() {
      if (!armR.hand) return null;
      const v = armR.hand.getWorldPosition(new THREE.Vector3()).project(camera);
      return { x: (v.x * 0.5 + 0.5) * canvas.clientWidth, y: (-v.y * 0.5 + 0.5) * canvas.clientHeight };
    },
    setFraming(mode) {
      const f = FRAMES[mode] || FRAMES.normal;
      frameTyT = f[0]; frameVhT = f[1]; framePadT = f[2] || 1;
    },
    zoomBy(f, maxZoom = MAX_VIEW_ZOOM) { viewZoomT = Math.max(0.6, Math.min(maxZoom, viewZoomT * f)); },
    getZoom() { return viewZoomT; },
    yawBy(d) { viewYawT = Math.max(-0.9, Math.min(0.9, viewYawT + d)); },
    resetView() { viewZoomT = 1; viewYawT = 0; },
    supportsOutfitTint: !!topMat,
    setOutfit(id) {
      if (!topMat) return false;
      topMat.color = new THREE.Color(TOP_TINTS[id] || TOP_TINTS.cream);
      topMat.needsUpdate = true;
      return true;
    },
    start() { frame(); },
    // 3D 自拍：强制渲染一帧后导出 JPEG dataURL（renderer 开了 preserveDrawingBuffer）
    snapshot() {
      if (disposed) return null;
      try {
        renderer.render(scene, camera);
        return canvas.toDataURL('image/jpeg', 0.85);
      } catch { return null; }
    },
    setActive(on) {
      if (disposed) return;
      if (on && !running) { running = true; clock.getDelta(); requestAnimationFrame(frame); }
      else if (!on) running = false;
    },
    ready: true,
    bbox: { size: size.toArray(), center: center.toArray() },
    dispose() {
      disposed = true; running = false; ro.disconnect();
      renderer.dispose();
    },
  };
  return api;
}

