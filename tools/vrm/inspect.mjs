#!/usr/bin/env node
/**
 * VRM 1.0 inspector for the 晚晚 character.
 *
 * Two layers of verification:
 *   1. a dependency-free structural audit of the GLB container and the VRM extension
 *      (humanoid bones, expressions, skins, morph targets, texture sizes, triangle count);
 *   2. an actual load through three.js + @pixiv/three-vrm, so we know the runtime the app
 *      uses can consume the file.
 *
 * Usage: node tools/vrm/inspect.mjs <model.vrm> [--json]
 * Node: 22+ (ESM, no build step)
 */

import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';

const REQUIRED_BONES = [
  'hips', 'spine', 'head',
  'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
  'rightUpperLeg', 'rightLowerLeg', 'rightFoot',
  'leftUpperArm', 'leftLowerArm', 'leftHand',
  'rightUpperArm', 'rightLowerArm', 'rightHand',
];

const RECOMMENDED_BONES = [
  'chest', 'upperChest', 'neck', 'leftShoulder', 'rightShoulder',
  'leftToes', 'rightToes', 'leftEye', 'rightEye', 'jaw',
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

const EXPECTED_EXPRESSIONS = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink'];

const checks = [];
function check(level, label, detail) {
  checks.push({ level, label, detail });
}

function parseGlb(buf) {
  if (buf.length < 12) throw new Error('file too small to be a GLB');
  const magic = buf.readUInt32LE(0);
  const version = buf.readUInt32LE(4);
  const length = buf.readUInt32LE(8);
  if (magic !== 0x46546c67) throw new Error('bad GLB magic (expected "glTF")');
  if (version !== 2) throw new Error(`unsupported GLB version ${version}`);
  if (length !== buf.length) throw new Error(`declared length ${length} != file size ${buf.length}`);

  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < buf.length) {
    const chunkLength = buf.readUInt32LE(offset);
    const chunkType = buf.readUInt32LE(offset + 4);
    const start = offset + 8;
    const chunk = buf.subarray(start, start + chunkLength);
    if (chunkType === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (chunkType === 0x004e4942) bin = chunk;
    offset = start + chunkLength;
  }
  if (!json) throw new Error('missing JSON chunk');
  return { json, bin };
}

function pngSize(bytes) {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) {
    return {
      width: bytes.readUInt32BE(16),
      height: bytes.readUInt32BE(20),
      type: 'png',
    };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i < bytes.length - 9) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      const size = bytes.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: bytes.readUInt16BE(i + 7), height: bytes.readUInt16BE(i + 5), type: 'jpeg' };
      }
      i += 2 + size;
    }
  }
  return { width: 0, height: 0, type: 'unknown' };
}

function bufferViewBytes(json, bin, index) {
  const view = json.bufferViews?.[index];
  if (!view || !bin) return Buffer.alloc(0);
  const start = view.byteOffset ?? 0;
  return bin.subarray(start, start + view.byteLength);
}

function primitiveTriangles(json, prim) {
  const mode = prim.mode ?? 4;
  const count = prim.indices != null
    ? json.accessors[prim.indices].count
    : json.accessors[prim.attributes.POSITION].count;
  if (mode === 4) return Math.floor(count / 3);
  if (mode === 5) return Math.max(0, count - 2);
  return 0;
}

async function structuralAudit(buf) {
  const { json, bin } = parseGlb(buf);
  check('pass', 'GLB container', `${(buf.length / 1048576).toFixed(1)} MB, glTF 2.0, BIN chunk ${bin ? 'present' : 'missing'}`);

  const vrm = json.extensions?.VRMC_vrm ?? json.extensions?.VRM;
  const isVrm1 = Boolean(json.extensions?.VRMC_vrm);
  if (!vrm) {
    check('fail', 'VRM extension', 'neither extensions.VRMC_vrm (1.0) nor extensions.VRM (0.x) found');
    return { json };
  }
  const specVersion = vrm.specVersion ?? (isVrm1 ? '1.0' : '0');
  check(specVersion === '1.0' ? 'pass' : 'fail', 'VRM spec version', `${specVersion} (expected 1.0)`);
  const used = json.extensionsUsed ?? [];
  check(used.includes('VRMC_vrm') || used.includes('VRM') ? 'pass' : 'fail', 'extensionsUsed', used.join(', '));

  // ---- meta
  const meta = vrm.meta ?? {};
  check(meta.name ? 'pass' : 'fail', 'meta.name', meta.name ?? 'missing');
  check((meta.authors?.length ?? 0) > 0 ? 'pass' : 'fail', 'meta.authors', (meta.authors ?? []).join(' / ') || 'missing');
  check(meta.licenseUrl || meta.otherLicenseUrl ? 'pass' : 'warn', 'meta licence', meta.licenseUrl ?? meta.otherLicenseUrl ?? 'none');
  if (meta.thirdPartyLicenses) {
    check('pass', 'meta.thirdPartyLicenses', `${String(meta.thirdPartyLicenses).slice(0, 110)}…`);
  }

  // ---- humanoid
  const humanBones = vrm.humanoid?.humanBones ?? {};
  const boneNames = Object.keys(humanBones);
  const missingRequired = REQUIRED_BONES.filter((b) => !(b in humanBones));
  const missingRecommended = RECOMMENDED_BONES.filter((b) => !(b in humanBones));
  check(missingRequired.length === 0 ? 'pass' : 'fail', 'humanoid required bones',
    missingRequired.length ? `missing: ${missingRequired.join(', ')}` : `${boneNames.length} bones mapped incl. all required`);
  check(missingRecommended.length === 0 ? 'pass' : 'warn', 'humanoid optional bones',
    missingRecommended.length ? `missing: ${missingRecommended.join(', ')}` : 'chest/neck/fingers/eyes/jaw all mapped');

  const nodes = json.nodes ?? [];
  const nodeOf = (name) => humanBones[name]?.node;
  const hierarchyErrors = [];
  const parentOf = new Map();
  nodes.forEach((node, index) => (node.children ?? []).forEach((child) => parentOf.set(child, index)));
  const chain = (child, parent) => {
    const childNode = nodeOf(child);
    const parentNode = nodeOf(parent);
    if (childNode == null || parentNode == null) return;
    let cursor = parentOf.get(childNode);
    let depth = 0;
    while (cursor != null && depth < 12) {
      if (cursor === parentNode) return;
      cursor = parentOf.get(cursor);
      depth += 1;
    }
    hierarchyErrors.push(`${child} is not a descendant of ${parent}`);
  };
  chain('head', 'neck');
  chain('neck', 'spine');
  chain('leftUpperArm', 'leftShoulder');
  chain('leftLowerArm', 'leftUpperArm');
  chain('leftHand', 'leftLowerArm');
  chain('leftUpperLeg', 'hips');
  chain('leftLowerLeg', 'leftUpperLeg');
  chain('leftFoot', 'leftLowerLeg');
  check(hierarchyErrors.length === 0 ? 'pass' : 'fail', 'humanoid hierarchy',
    hierarchyErrors.length ? hierarchyErrors.join('; ') : 'bones assembled into a valid skeleton');

  const skinJoints = new Set();
  (json.skins ?? []).forEach((skin) => (skin.joints ?? []).forEach((j) => skinJoints.add(j)));
  const unskinned = boneNames.filter((b) => !skinJoints.has(humanBones[b].node));
  check(unskinned.length === 0 ? 'pass' : 'warn', 'humanoid bones inside skin',
    unskinned.length ? `not part of any skin: ${unskinned.join(', ')}` : `all ${boneNames.length} bones are skin joints`);

  // ---- expressions
  const preset = vrm.expressions?.preset ?? {};
  const exprNames = Object.keys(preset);
  const missingExpr = EXPECTED_EXPRESSIONS.filter((n) => !(n in preset));
  check(missingExpr.length === 0 ? 'pass' : 'fail', 'expressions (aa/ih/ou/ee/oh/blink)',
    missingExpr.length ? `missing: ${missingExpr.join(', ')}` : `${exprNames.length} presets: ${exprNames.join(', ')}`);

  const meshes = json.meshes ?? [];
  const morphTargetCount = (meshIndex, targetIndex) =>
    meshes[meshIndex]?.primitives?.[0]?.targets?.[targetIndex] ? 1 : 0;

  const badBinds = [];
  let bindCount = 0;
  for (const [name, expr] of Object.entries(preset)) {
    for (const bind of expr.morphTargetBinds ?? []) {
      bindCount += 1;
      const node = nodes[bind.node];
      if (!node || node.mesh == null) {
        badBinds.push(`${name}: node ${bind.node} has no mesh`);
        continue;
      }
      if (!morphTargetCount(node.mesh, bind.index)) {
        badBinds.push(`${name}: morph target ${bind.index} missing on ${node.name}`);
      }
    }
  }
  check(badBinds.length === 0 && bindCount > 0 ? 'pass' : 'fail', 'expression morph bindings',
    badBinds.length ? badBinds.slice(0, 6).join('; ') : `${bindCount} morph target binds resolved`);

  const bindWeights = [];
  for (const name of EXPECTED_EXPRESSIONS) {
    const binds = preset[name]?.morphTargetBinds;
    if (!binds || binds.length === 0) bindWeights.push(`${name}: no bind`);
  }
  check(bindWeights.length === 0 ? 'pass' : 'warn', 'viseme coverage', bindWeights.join('; ') || 'every vowel viseme is bound');

  // ---- geometry
  let triangles = 0;
  let primitives = 0;
  let morphTargetTotal = 0;
  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      triangles += primitiveTriangles(json, prim);
      primitives += 1;
      morphTargetTotal += (prim.targets ?? []).length;
    }
  }
  check(triangles >= 80000 && triangles <= 300000 ? 'pass' : 'warn', 'triangle budget',
    `${triangles.toLocaleString()} tris (target 80k–300k)`);
  check(morphTargetTotal > 0 ? 'pass' : 'fail', 'morph targets',
    `${morphTargetTotal} morph targets across ${primitives} primitives`);

  // overall bounds (glTF space, Y up, metres)
  let bbMin = [Infinity, Infinity, Infinity];
  let bbMax = [-Infinity, -Infinity, -Infinity];
  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      const acc = json.accessors?.[prim.attributes.POSITION];
      if (!acc?.min || !acc?.max) continue;
      bbMin = bbMin.map((v, i) => Math.min(v, acc.min[i]));
      bbMax = bbMax.map((v, i) => Math.max(v, acc.max[i]));
    }
  }
  const height = bbMax[1] - bbMin[1];
  check(height > 1.4 && height < 1.9 ? 'pass' : 'warn', 'model height',
    `${height.toFixed(3)} m (Y ${bbMin[1].toFixed(3)} … ${bbMax[1].toFixed(3)}), width ${(bbMax[0] - bbMin[0]).toFixed(2)} m`);
  check(Math.abs(bbMin[1]) < 0.03 ? 'pass' : 'warn', 'ground contact', `lowest point at ${bbMin[1].toFixed(3)} m`);

  const skinnedMeshes = meshes.filter((m) => (m.primitives ?? []).some((p) => p.attributes.JOINTS_0 != null));
  check(skinnedMeshes.length > 0 ? 'pass' : 'fail', 'skinned meshes', `${skinnedMeshes.length} of ${meshes.length} meshes are skinned`);

  // ---- textures
  const images = json.images ?? [];
  const sizes = images.map((img, i) => {
    if (img.bufferView != null) return { i, ...pngSize(bufferViewBytes(json, bin, img.bufferView)), name: img.name ?? `image${i}` };
    return { i, width: 0, height: 0, type: 'external', name: img.uri ?? `image${i}` };
  });
  const maxSize = sizes.reduce((m, s) => Math.max(m, s.width, s.height), 0);
  const over2k = sizes.filter((s) => s.width >= 2048 && s.height >= 2048).length;
  check(maxSize >= 2048 ? 'pass' : 'warn', 'texture resolution',
    `${sizes.length} textures, max ${maxSize}px, ${over2k} at 2K+`);
  const textureList = sizes.map((s) => `${s.name.split('/').pop()} ${s.width}x${s.height}`).join(', ');
  check('info', 'texture inventory', textureList);

  // ---- materials
  const materials = json.materials ?? [];
  const alphaModes = materials.reduce((acc, m) => {
    const mode = m.alphaMode ?? 'OPAQUE';
    acc[mode] = (acc[mode] ?? 0) + 1;
    return acc;
  }, {});
  check(materials.length > 0 ? 'pass' : 'fail', 'materials',
    `${materials.length} materials (${Object.entries(alphaModes).map(([k, v]) => `${k}:${v}`).join(', ')})`);

  // ---- spring bones
  const springs = json.extensions?.VRMC_springBone?.springs ?? vrm.springBone?.springs ?? [];
  check(springs.length > 0 ? 'pass' : 'warn', 'spring bones',
    springs.length ? `${springs.length} spring chains` : 'none (hair/cloth will not sway)');

  // ---- rest pose: T-pose bind (arms horizontal) --------------------------------
  function nodeWorld() {
    const nodes = json.nodes ?? [];
    const parent = new Array(nodes.length).fill(-1);
    nodes.forEach((n, i) => (n.children ?? []).forEach((c) => (parent[c] = i)));
    const cache = new Map();
    const local = (i) => {
      const n = nodes[i];
      const t = n.translation ?? [0, 0, 0];
      const r = n.rotation ?? [0, 0, 0, 1];
      const s = n.scale ?? [1, 1, 1];
      const [x, y, z, w] = r;
      const m = [
        (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
        2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
        2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
        t[0], t[1], t[2], 1,
      ];
      return m;
    };
    const mul = (a, b) => {
      const o = new Array(16).fill(0);
      for (let c = 0; c < 4; c++)
        for (let r2 = 0; r2 < 4; r2++)
          o[c * 4 + r2] = a[r2] * b[c * 4] + a[4 + r2] * b[c * 4 + 1] + a[8 + r2] * b[c * 4 + 2] + a[12 + r2] * b[c * 4 + 3];
      return o;
    };
    const world = (i) => {
      if (cache.has(i)) return cache.get(i);
      const m = parent[i] >= 0 ? mul(world(parent[i]), local(i)) : local(i);
      cache.set(i, m);
      return m;
    };
    return { world, nodes };
  }
  const hb2 = vrm.humanoid?.humanBones ?? {};
  const armKey = hb2.leftUpperArm?.node ?? hb2.leftUpperArm;
  const foreKey = hb2.leftLowerArm?.node ?? hb2.leftLowerArm;
  const handKey = hb2.leftHand?.node ?? hb2.leftHand;
  if (armKey != null && foreKey != null && handKey != null) {
    const { world } = nodeWorld();
    const pos = (i) => [world(i)[12], world(i)[13], world(i)[14]];
    const a = pos(armKey);
    const b = pos(handKey);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(...d) || 1;
    const dir = d.map((v) => v / len);
    const armOut = Math.abs(dir[0]);
    const armDrop = Math.abs(dir[1]);
    check(armOut > 0.9 && armDrop < 0.25 ? 'pass' : 'warn', 'rest pose (T-pose)',
      `left arm dir x=${dir[0].toFixed(2)} y=${dir[1].toFixed(2)} z=${dir[2].toFixed(2)}`);
  }

  // ---- mouth interior ---------------------------------------------------------
  const meshNames = (json.meshes ?? []).map((m) => m.name ?? '');
  const hasTeeth = meshNames.some((n) => /teeth/i.test(n));
  const hasTongue = meshNames.some((n) => /tongue/i.test(n));
  check(hasTeeth && hasTongue ? 'pass' : 'warn', 'mouth interior',
    `teeth ${hasTeeth ? 'yes' : 'no'}, tongue ${hasTongue ? 'yes' : 'no'}`);

  // ---- hair transparency handling ---------------------------------------------
  const hairMat = (json.materials ?? []).find((m) => /hair/i.test(m.name ?? ''));
  if (hairMat) {
    const mode = hairMat.alphaMode ?? 'OPAQUE';
    check(mode === 'MASK' ? 'pass' : 'warn', 'hair alpha mode',
      `${mode}${mode === 'MASK' ? ` (cutoff ${hairMat.alphaCutoff ?? 0.5})` : ' — BLEND causes sorting artefacts'}`);
  }

  // ---- look at
  check(vrm.lookAt ? 'pass' : 'warn', 'lookAt', vrm.lookAt ? `${vrm.lookAt.type}` : 'not configured');

  return { json, vrm, triangles, sizes };
}

async function runtimeAudit(buf) {
  if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;
  let THREE;
  let GLTFLoader;
  let VRMLoaderPlugin;
  try {
    THREE = await import('three');
    ({ GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js'));
    ({ VRMLoaderPlugin } = await import('@pixiv/three-vrm'));
  } catch (error) {
    check('warn', 'three-vrm runtime', `modules not installed: ${error.message}`);
    return null;
  }

  if (typeof globalThis.createImageBitmap !== 'function') {
    globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  }

  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const arrayBuffer = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);

  const gltf = await new Promise((resolve, reject) => {
    loader.parse(arrayBuffer, '', resolve, reject);
  });
  const vrm = gltf.userData?.vrm;
  if (!vrm) {
    check('fail', 'three-vrm runtime', 'VRMLoaderPlugin produced no VRM instance');
    return null;
  }
  const mapped = Object.entries(vrm.humanoid?.humanBones ?? {}).length
    || Object.keys(vrm.humanoid?._humanBones ?? {}).length;
  check('pass', 'three-vrm runtime load', `VRM ${vrm.meta?.metaVersion ?? '1.0'} "${vrm.meta?.name ?? ''}" loaded, ${mapped} humanoid bones`);
  const gotRaw = vrm.humanoid?.getRawBoneNode?.('hips');
  const gotNorm = vrm.humanoid?.getNormalizedBoneNode?.('head');
  check(gotRaw && gotNorm ? 'pass' : 'fail', 'three-vrm humanoid nodes', 'hips raw + head normalized node resolvable');

  const expr = vrm.expressionManager;
  const names = expr ? expr.expressions.map((e) => e.expressionName) : [];
  check(names.length >= 6 ? 'pass' : 'warn', 'three-vrm expressions', `${names.length} expressions: ${names.join(', ')}`);

  // exercise the visemes and blink the way the app does
  const applied = [];
  for (const name of EXPECTED_EXPRESSIONS) {
    if (!expr) break;
    expr.setValue(name, 1.0);
    vrm.update(0.016);
    applied.push(name);
  }
  check(applied.length === EXPECTED_EXPRESSIONS.length ? 'pass' : 'warn', 'expression drive test',
    `drove ${applied.join(', ')} without errors`);
  return vrm;
}

async function main() {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--'));
  const asJson = args.includes('--json');
  if (!file) {
    console.error('usage: node tools/vrm/inspect.mjs <model.vrm> [--json]');
    process.exit(2);
  }
  const buf = await readFile(file);
  let structural = null;
  try {
    structural = await structuralAudit(buf);
  } catch (error) {
    check('fail', 'GLB parse', error.message);
  }
  let vrm = null;
  try {
    vrm = await runtimeAudit(buf);
  } catch (error) {
    check('fail', 'three-vrm runtime', error.message);
  }

  const fails = checks.filter((c) => c.level === 'fail');
  const warns = checks.filter((c) => c.level === 'warn');

  if (asJson) {
    console.log(JSON.stringify({ file: basename(file), checks, ok: fails.length === 0 }, null, 2));
  } else {
    console.log(`\nVRM inspect · ${basename(file)}\n${'─'.repeat(64)}`);
    for (const c of checks) {
      const tag = { pass: 'PASS', warn: 'WARN', fail: 'FAIL', info: 'INFO' }[c.level];
      console.log(`${tag.padEnd(5)} ${c.label.padEnd(30)} ${c.detail ?? ''}`);
    }
    console.log('─'.repeat(64));
    console.log(`${fails.length === 0 ? 'OK' : 'FAILED'} · ${checks.filter((c) => c.level === 'pass').length} passed, `
      + `${warns.length} warnings, ${fails.length} failures`);
  }
  process.exit(fails.length === 0 ? 0 : 1);
}

main();
