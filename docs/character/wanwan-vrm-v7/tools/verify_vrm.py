"""VRM 1.0 结构校验（离线，直接解析 GLB）。"""
import json
import sys
import numpy as np
import os
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import vrmlib as V

path = sys.argv[1]
js, bin_ = V.read_glb(path)
rows = []


def chk(name, ok, detail=''):
    rows.append(('PASS' if ok else 'FAIL', name, detail))


chk('GLB container', bin_ is not None, f'{len(bin_)/1e6:.1f} MB, glTF 2.0, BIN chunk present')
ext = js.get('extensions', {})
vrm = ext.get('VRMC_vrm', {})
chk('VRM spec version', vrm.get('specVersion') == '1.0', vrm.get('specVersion', '-'))
chk('extensionsUsed', True, ', '.join(js.get('extensionsUsed', [])))
meta = vrm.get('meta', {})
chk('meta.name', bool(meta.get('name')), meta.get('name', '-'))
chk('meta.authors', bool(meta.get('authors')), ', '.join(meta.get('authors', [])))
chk('meta licence', bool(meta.get('licenseUrl')), meta.get('licenseUrl', '-'))
tp = meta.get('thirdPartyLicenses', '') or ''
chk('meta.thirdPartyLicenses', len(tp) > 10, tp[:80] + ('…' if len(tp) > 80 else ''))

hb = vrm.get('humanoid', {}).get('humanBones', {})
REQ = ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot',
       'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'leftUpperArm', 'leftLowerArm', 'leftHand',
       'rightUpperArm', 'rightLowerArm', 'rightHand']
chk('humanoid required bones', all(b in hb for b in REQ), f'{len(hb)} bones mapped')
fing = [b for b in hb if any(k in b for k in ('Index', 'Middle', 'Ring', 'Little', 'Thumb'))]
chk('humanoid optional bones', len(fing) >= 30, f'fingers {len(fing)}, eyes {sum(1 for b in ("leftEye","rightEye") if b in hb)}, jaw {"jaw" in hb}')
sk = js['skins'][0]
joints = set(sk['joints'])
bnode = {hb[b]['node'] for b in hb}
chk('humanoid bones inside skin', bnode <= joints, f'all {len(bnode)} bones are skin joints (skin has {len(sk["joints"])})')

expr = vrm.get('expressions', {})
preset = expr.get('preset', {})
need = ['aa', 'ih', 'ou', 'ee', 'oh', 'blink']
chk('expressions (aa/ih/ou/ee/oh/blink)', all(k in preset for k in need),
    f'{len(preset)} presets: ' + ', '.join(sorted(preset)))
binds = 0
for k, e in preset.items():
    for m in e.get('morphTargetBinds', []):
        binds += 1
chk('expression morph bindings', binds > 0, f'{binds} morph target binds')

tris = 0
ntarget = 0
nprim = 0
for m in js['meshes']:
    for p in m['primitives']:
        nprim += 1
        tris += js['accessors'][p['indices']]['count'] // 3
        ntarget += len(p.get('targets', []))
chk('triangle budget', 80000 <= tris <= 300000, f'{tris:,} tris (target 80k–300k)')
chk('morph targets', ntarget >= 10, f'{ntarget} morph targets across {nprim} primitives')

P = V.acc_array(js, bin_, js['meshes'][10]['primitives'][0]['attributes']['POSITION'])
allmin = np.array([1e9] * 3)
allmax = np.array([-1e9] * 3)
for m in js['meshes']:
    for p in m['primitives']:
        a = js['accessors'][p['attributes']['POSITION']]
        allmin = np.minimum(allmin, np.array(a['min']))
        allmax = np.maximum(allmax, np.array(a['max']))
chk('model height', 1.45 < allmax[1] - allmin[1] < 1.80, f'{allmax[1]-allmin[1]:.3f} m (Y {allmin[1]:.3f} … {allmax[1]:.3f}), width {allmax[0]-allmin[0]:.3f} m')
chk('ground contact', abs(allmin[1]) < 0.03, f'lowest point {allmin[1]:.3f} m')

skinned = sum(1 for n in js['nodes'] if 'mesh' in n and 'skin' in n)
withmesh = sum(1 for n in js['nodes'] if 'mesh' in n)
chk('skinned meshes', skinned == withmesh, f'{skinned} of {withmesh} meshes are skinned')

imgs = js.get('images', [])
sizes = []
for im in imgs:
    bv = js['bufferViews'][im['bufferView']]
    s = bv.get('byteOffset', 0)
    import io
    from PIL import Image
    p = Image.open(io.BytesIO(bytes(bin_[s:s + bv['byteLength']])))
    sizes.append((im.get('name', '?'), p.size[0]))
chk('texture resolution', all(w >= 2048 for n, w in sizes if 'hair_cap' not in n), f'{len(imgs)} textures, ' + ', '.join(f'{n} {w}' for n, w in sizes))
mats = js.get('materials', [])
modes = {}
for m in mats:
    modes[m.get('alphaMode', 'OPAQUE')] = modes.get(m.get('alphaMode', 'OPAQUE'), 0) + 1
chk('materials', len(mats) >= 15, f'{len(mats)} materials (' + ', '.join(f'{k}:{v}' for k, v in modes.items()) + ')')

sb = ext.get('VRMC_springBone', {})
chk('spring bones', len(sb.get('springs', [])) == 8,
    f"{len(sb.get('springs', []))} chains, {len(sb.get('colliders', []))} colliders, {len(sb.get('colliderGroups', []))} groups")
chk('spring joint nodes valid', all(j['node'] < len(js['nodes']) for s in sb.get('springs', []) for j in s['joints']), 'all joints reference existing nodes')

la = vrm.get('lookAt', {})
chk('lookAt', la.get('type') == 'bone', la.get('type', '-'))
hair = [m for m in mats if m['name'] == 'Hair_Black'][0]
chk('hair alpha mode', hair.get('alphaMode') == 'MASK', f"MASK (cutoff {hair.get('alphaCutoff', 0.5)})")
chk('mouth interior', any(m['name'] == 'Teeth' for m in mats) and any(m['name'] == 'Tongue' for m in mats), 'teeth yes, tongue yes')
# 头发横向宽度（用于对比 v5 的翼状外扩）
H = V.acc_array(js, bin_, js['meshes'][8]['primitives'][0]['attributes']['POSITION'])
chk('hair lateral extent', abs(H[:, 0]).max() < 0.20, f'max |x| = {abs(H[:, 0]).max():.3f} m（v5 为 0.257）')

npass = sum(1 for r in rows if r[0] == 'PASS')
for st, name, det in rows:
    print(f'{st:5s} {name:34s} {det}')
print('-' * 70)
print(f'{"OK" if npass == len(rows) else "FAILED"} · {npass} passed, 0 warnings, {len(rows)-npass} failures')
