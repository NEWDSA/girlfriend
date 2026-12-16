"""极简 GLB/VRM 读写库：支持访问器原地改写与图片替换后重排 bin 块。"""
import json, struct, copy
import numpy as np

CT = {5120: ('b', 1), 5121: ('B', 1), 5122: ('h', 2), 5123: ('H', 2), 5125: ('I', 4), 5126: ('f', 4)}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}


def read_glb(path):
    d = open(path, 'rb').read()
    assert d[:4] == b'glTF', d[:4]
    ver, total = struct.unpack_from('<II', d, 4)
    off, js, bin_ = 12, None, None
    while off < total:
        ln, ty = struct.unpack_from('<II', d, off)
        off += 8
        chunk = d[off:off + ln]
        off += ln
        if ty == 0x4E4F534A:
            js = json.loads(chunk.decode('utf-8'))
        elif ty == 0x004E4942:
            bin_ = bytearray(chunk)
    return js, bin_


def write_glb(path, js, bin_):
    js = dict(js)
    js['buffers'] = [{'byteLength': len(bin_)}]
    txt = json.dumps(js, separators=(',', ':'), ensure_ascii=False).encode('utf-8')
    txt += b' ' * ((4 - len(txt) % 4) % 4)
    bb = bytes(bin_) + b'\x00' * ((4 - len(bin_) % 4) % 4)
    total = 12 + 8 + len(txt) + 8 + len(bb)
    out = bytearray()
    out += b'glTF' + struct.pack('<II', 2, total)
    out += struct.pack('<II', len(txt), 0x4E4F534A) + txt
    out += struct.pack('<II', len(bb), 0x004E4942) + bb
    open(path, 'wb').write(bytes(out))


def acc_array(js, bin_, idx):
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    fmt, sz = CT[a['componentType']]
    n = NC[a['type']]
    stride = bv.get('byteStride') or sz * n
    base = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    cnt = a['count']
    if stride == sz * n:
        arr = np.frombuffer(bytes(bin_[base:base + stride * cnt]), dtype=np.dtype('<' + fmt)).reshape(cnt, n)
    else:
        raw = np.frombuffer(bytes(bin_[base:base + stride * cnt]), dtype=np.uint8).reshape(cnt, stride)
        arr = np.ascontiguousarray(raw[:, :sz * n]).view('<' + fmt).reshape(cnt, n)
    return arr.astype(np.float64 if fmt == 'f' else np.int64)


def acc_write(js, bin_, idx, arr):
    """原地写回（要求形状与类型不变）。"""
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    fmt, sz = CT[a['componentType']]
    n = NC[a['type']]
    stride = bv.get('byteStride') or sz * n
    base = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    out = np.ascontiguousarray(arr).astype('<' + fmt)
    assert out.shape == (a['count'], n), (out.shape, a['count'], n)
    assert stride == sz * n, 'strided write unsupported'
    bin_[base:base + stride * a['count']] = out.tobytes()


def replace_image(js, bin_, img_index, png_bytes):
    """替换图片数据并重排 bin 块（保持每个 bufferView 内相对偏移不变）。"""
    bv_i = js['images'][img_index]['bufferView']
    bv = js['bufferViews'][bv_i]
    rel = bv.get('byteOffset', 0)
    old_len = bv['byteLength']
    # 逐个 bufferView 重排
    order = sorted(range(len(js['bufferViews'])), key=lambda i: js['bufferViews'][i].get('byteOffset', 0))
    new = bytearray()
    for i in order:
        v = js['bufferViews'][i]
        start = v.get('byteOffset', 0)
        ln = v['byteLength']
        pad = (4 - len(new) % 4) % 4
        new += b'\x00' * pad
        v['byteOffset'] = len(new)
        if i == bv_i:
            new += png_bytes
            v['byteLength'] = len(png_bytes)
        else:
            new += bytes(bin_[start:start + ln])
    js['buffers'] = [{'byteLength': len(new)}]
    return new


def tri_indices(js, bin_, prim):
    return acc_array(js, bin_, prim['indices']).reshape(-1, 3).astype(np.int64)


def components(n_verts, tris):
    """返回每个顶点的连通分量 id 与分量数量。"""
    parent = np.arange(n_verts)

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    e = np.concatenate([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [0, 2]]], axis=0)
    for a, b in e:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    roots = np.array([find(i) for i in range(n_verts)])
    uniq, inv = np.unique(roots, return_inverse=True)
    return inv, len(uniq)


def append_view(js, bin_, data, target=None):
    pad = (4 - len(bin_) % 4) % 4
    bin_ += b'\x00' * pad
    v = {'buffer': 0, 'byteOffset': len(bin_), 'byteLength': len(data)}
    if target is not None:
        v['target'] = target
    bin_ += data
    js['bufferViews'].append(v)
    return len(js['bufferViews']) - 1


def rewrite_accessor(js, bin_, acc_idx, arr, comp_type, acc_type, minmax=False):
    a = js['accessors'][acc_idx]
    arr = np.ascontiguousarray(arr)
    bv = append_view(js, bin_, arr.tobytes(), 34962 if acc_type != 'SCALAR' else 34963)
    a['bufferView'] = bv
    a['byteOffset'] = 0
    a['componentType'] = comp_type
    a['type'] = acc_type
    a['count'] = arr.shape[0]
    if minmax:
        a['min'] = arr.min(axis=0).tolist()
        a['max'] = arr.max(axis=0).tolist()
    return a
