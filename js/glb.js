// Writes a textured model as a binary glTF (.glb) file, which most 3D programs open.
// picture: the texture as encoded JPEG bytes.
export function toGlb({ positions, normals, uvs, indices }, picture) {
  const parts = [positions, normals, uvs, indices, picture];
  const count = positions.length / 3;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    min[i % 3] = Math.min(min[i % 3], v);
    max[i % 3] = Math.max(max[i % 3], v);
  });
  const pad = (n) => (n + 3) & ~3;
  let offset = 0;
  const bufferViews = parts.map((a, i) => {
    const view = { buffer: 0, byteOffset: offset, byteLength: a.byteLength };
    if (i < 4) view.target = i === 3 ? 34963 : 34962;
    offset += pad(a.byteLength);
    return view;
  });
  let text = JSON.stringify({
    asset: { version: '2.0', generator: 'photo-to-3d' },
    // The photos already contain light and shadow, so viewers should add none.
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 }, indices: 3, material: 0 }] }],
    materials: [
      {
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0, roughnessFactor: 0.9 },
        extensions: { KHR_materials_unlit: {} },
      },
    ],
    textures: [{ source: 0, sampler: 0 }],
    samplers: [{ magFilter: 9729, minFilter: 9729, wrapS: 33071, wrapT: 33071 }],
    images: [{ bufferView: 4, mimeType: 'image/jpeg' }],
    buffers: [{ byteLength: offset }],
    bufferViews,
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min, max },
      { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count, type: 'VEC2' },
      { bufferView: 3, componentType: 5125, count: indices.length, type: 'SCALAR' },
    ],
  });
  while (text.length % 4) text += ' ';
  const total = 12 + 8 + text.length + 8 + offset;
  const out = new Uint8Array(total);
  const head = new DataView(out.buffer);
  [0x46546c67, 2, total, text.length, 0x4e4f534a].forEach((v, i) => head.setUint32(i * 4, v, true));
  out.set(new TextEncoder().encode(text), 20);
  const start = 28 + text.length;
  head.setUint32(start - 8, offset, true);
  head.setUint32(start - 4, 0x004e4942, true);
  parts.forEach((a, i) => out.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), start + bufferViews[i].byteOffset));
  return out;
}
