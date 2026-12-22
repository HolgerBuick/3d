// Writes a model as a binary glTF (.glb) file, which most 3D viewers can open.

// glTF stores vertex colours in linear light, photos are sRGB.
export function toLinear(colors) {
  const table = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = i / 255;
    table[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }
  return Float32Array.from(colors, (c) => table[c]);
}

export function toGlb({ positions, normals, colors, indices }) {
  const arrays = [positions, normals, toLinear(colors), indices];
  const count = positions.length / 3;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    min[i % 3] = Math.min(min[i % 3], v);
    max[i % 3] = Math.max(max[i % 3], v);
  });
  let offset = 0;
  const bufferViews = arrays.map((a, i) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: a.byteLength, target: i === 3 ? 34963 : 34962 };
    offset += a.byteLength;
    return view;
  });
  const json = {
    asset: { version: '2.0', generator: 'photo-to-3d' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { metallicFactor: 0, roughnessFactor: 0.9 } }],
    buffers: [{ byteLength: offset }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 3, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  };
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const total = 12 + 8 + text.length + 8 + offset;
  const out = new Uint8Array(total);
  const head = new DataView(out.buffer);
  [0x46546c67, 2, total, text.length, 0x4e4f534a].forEach((v, i) => head.setUint32(i * 4, v, true));
  out.set(new TextEncoder().encode(text), 20);
  let at = 20 + text.length;
  head.setUint32(at, offset, true);
  head.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const a of arrays) {
    out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), at);
    at += a.byteLength;
  }
  return out;
}

// Reads a file written by toGlb (not glTF files from other programs).
export function fromGlb(buffer) {
  const other = new Error('This is not a 3D file made with this app.');
  let json;
  let start;
  try {
    const head = new DataView(buffer);
    if (head.getUint32(0, true) !== 0x46546c67) throw other;
    const length = head.getUint32(12, true);
    json = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, length)));
    start = 28 + length;
  } catch {
    throw other;
  }
  if (json.asset?.generator !== 'photo-to-3d') throw other;
  try {
    const [positions, normals, linear, indices] = json.bufferViews.map(({ byteOffset, byteLength }, i) =>
      new (i === 3 ? Uint32Array : Float32Array)(buffer.slice(start + byteOffset, start + byteOffset + byteLength)),
    );
    if (!indices.length || indices.some((i) => i >= positions.length / 3)) throw other;
    const colors = Uint8Array.from(linear, (c) =>
      Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055)),
    );
    return { positions, normals, colors, indices };
  } catch {
    throw new Error('This 3D file is damaged.');
  }
}
