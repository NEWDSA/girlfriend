'use strict';
// VRM 校验器回归：node tests/vrm-inspect.test.js
// 现场合成两个最小 glTF 二进制样本，验证 tools/vrm/inspect.mjs 的判定与退出码。
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const INSPECT = path.join(__dirname, '../tools/vrm/inspect.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ww-vrm-'));

const VRM1_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftEye', 'rightEye', 'jaw',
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

const PRESETS = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink', 'blinkLeft', 'blinkRight',
  'happy', 'angry', 'sad', 'relaxed', 'surprised'];

/** 合成一个最小 GLB：骨骼齐全、带 13 个表情绑定、12 面 */
function buildGLB({ dropBones = [], dropPresets = [], meshopt = false, triangleCount = 12 } = {}) {
  const bones = VRM1_BONES.filter((b) => !dropBones.includes(b));
  const nodes = bones.map((name) => ({ name }));
  const meshNode = nodes.length;
  nodes.push({ name: 'Body', mesh: 0, skin: 0 });

  const presets = {};
  PRESETS.filter((p) => !dropPresets.includes(p)).forEach((name) => {
    presets[name] = { morphTargetBinds: [{ node: meshNode, index: PRESETS.indexOf(name), weight: 1 }] };
  });

  const humanBones = {};
  bones.forEach((name, i) => { humanBones[name] = { node: i }; });

  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0, meshNode] }],
    nodes,
    meshes: [{
      name: 'Body',
      primitives: [{
        attributes: { POSITION: 0 },
        indices: 1,
        targets: PRESETS.map((_, i) => ({ POSITION: 2 + i })),
        material: 0,
      }],
      extras: { targetNames: PRESETS },
    }],
    materials: [{ name: 'BodyMat' }],
    skins: [{ joints: nodes.map((_, i) => i) }],
    accessors: [
      { type: 'VEC3', componentType: 5126, count: 8 },
      { type: 'SCALAR', componentType: 5123, count: triangleCount * 3 },
      ...PRESETS.map(() => ({ type: 'VEC3', componentType: 5126, count: 8 })),
    ],
    extensionsUsed: ['VRMC_vrm'],
    extensions: {
      VRMC_vrm: {
        specVersion: '1.0',
        meta: { name: 'fixture', version: '0', authors: ['test'], licenseUrl: 'https://vrm.dev/licenses/1.0/' },
        humanoid: { humanBones },
        expressions: { preset: presets },
        lookAt: { type: 'bone' },
      },
    },
  };
  if (meshopt) json.extensionsUsed.push('EXT_meshopt_compression');

  const jsonChunk = Buffer.from(JSON.stringify(json), 'utf8');
  const padded = Buffer.concat([jsonChunk, Buffer.alloc((4 - (jsonChunk.length % 4)) % 4, 0x20)]);
  const bin = Buffer.alloc(4);
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + padded.length + 8 + bin.length, 8);
  const jsonHead = Buffer.alloc(8);
  jsonHead.writeUInt32LE(padded.length, 0);
  jsonHead.writeUInt32LE(0x4e4f534a, 4);
  const binHead = Buffer.alloc(8);
  binHead.writeUInt32LE(bin.length, 0);
  binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHead, padded, binHead, bin]);
}

function writeFixture(name, opts) {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, buildGLB(opts));
  return file;
}

function inspect(file, extraArgs = []) {
  const r = spawnSync(process.execPath, [INSPECT, file, '--json', ...extraArgs], { encoding: 'utf8' });
  let parsed = null;
  try { parsed = JSON.parse(r.stdout); } catch { /* 保持 null，交给断言暴露 */ }
  return { code: r.status, json: parsed, stderr: r.stderr, stdout: r.stdout };
}

// ---- 1. 合规 VRM：应当通过，且各项数字正确 ----
const good = writeFixture('good.vrm');
const rGood = inspect(good);
assert.strictEqual(rGood.code, 0, '合规样本退出码应为 0');
assert.ok(rGood.json, 'JSON 模式应能解析输出');
assert.strictEqual(rGood.json.kind, 'vrm1');
assert.strictEqual(rGood.json.humanoid.present, 55, '55 项骨骼应全中');
assert.strictEqual(rGood.json.humanoid.fingersPresent, 30, '30 根手指应全中');
assert.deepStrictEqual(rGood.json.humanoid.missingRequired, []);
assert.strictEqual(rGood.json.expressions.length, 13, '13 个预设');
assert.ok(rGood.json.expressions.every((e) => e.binds.length === 1), '每个预设都要有形态键绑定');
assert.strictEqual(rGood.json.stats.triangles, 12);
assert.strictEqual(rGood.json.verdict.level, 'PASS', '干净样本应为 PASS');

// ---- 2. 缺骨 + 缺口型 + 缺眨眼 + meshopt：应当失败并指出问题 ----
const bad = writeFixture('bad.vrm', {
  dropBones: ['head', 'leftHand', 'rightLittleDistal'],
  dropPresets: ['aa', 'ih', 'blink', 'blinkLeft', 'blinkRight'],
  meshopt: true,
});
const rBad = inspect(bad);
assert.strictEqual(rBad.code, 1, '有问题时退出码应为 1');
assert.strictEqual(rBad.json.verdict.level, 'FAIL');
assert.deepStrictEqual(rBad.json.humanoid.missingRequired, ['head', 'leftHand'], '必需骨缺失要精确列出');
assert.ok(rBad.json.humanoid.missingFingers.includes('rightLittleDistal'), '手指缺失要列出');
const failText = rBad.json.verdict.fails.join(' | ');
assert.ok(/口型预设 aa/.test(failText), '要指出缺 aa');
assert.ok(/口型预设 ih/.test(failText), '要指出缺 ih');
assert.ok(/眨眼/.test(failText), '要指出缺眨眼');
assert.ok(rBad.json.verdict.warns.join(' | ').includes('meshopt'), '要提示 meshopt 需要解码器');

// ---- 3. 面数超预算：默认只 warn（退出 0），--strict 下退出 1 ----
const heavy = writeFixture('heavy.vrm', { triangleCount: 250000 });
const rHeavy = inspect(heavy);
assert.strictEqual(rHeavy.code, 0, 'warn 不应影响默认退出码');
assert.strictEqual(rHeavy.json.verdict.level, 'WARN');
assert.ok(rHeavy.json.verdict.warns.some((w) => /三角面/.test(w)), '要报三角面超预算');
const rStrict = inspect(heavy, ['--strict']);
assert.strictEqual(rStrict.code, 1, '--strict 下 warn 应算失败');

// ---- 4. 参数与坏文件 ----
assert.strictEqual(spawnSync(process.execPath, [INSPECT], { encoding: 'utf8' }).status, 2, '缺参数应退出 2');
const broken = path.join(TMP, 'broken.glb');
fs.writeFileSync(broken, Buffer.from('not a glb'));
assert.strictEqual(inspect(broken).code, 2, '坏文件应退出 2');

fs.rmSync(TMP, { recursive: true, force: true });
console.log('PASS vrm inspector: 55 骨/30 手指/13 表情识别、缺骨与缺口型报错、meshopt 提示、阈值与退出码');
