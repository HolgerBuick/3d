// What a surface can look like. The photos already contain light and shadow, so by
// default viewers should add none.
const LOOKS = {
  photo: { alphaMode: 'OPAQUE', doubleSided: false, metal: 0, rough: 0.9, unlit: true },
  glass: { alphaMode: 'BLEND', doubleSided: true, metal: 0, rough: 0.06 },
  shine: { alphaMode: 'OPAQUE', doubleSided: false, metal: 0.75, rough: 0.22 },
};

const material = (look) => {
  const { metal, rough, unlit, ...rest } = LOOKS[look];
  return { ...rest, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: metal, roughnessFactor: rough }, ...(unlit ? { extensions: { KHR_materials_unlit: {} } } : {}), extras: { look } };
};

const parse = (glb) => {
  const length = new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
  return { json: JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length))), rest: glb.subarray(20 + length) };
};

// Which look a file made here has; null for files from elsewhere.
export function lookOf(glb) {
  try {
    return parse(glb).json.materials[0].extras.look ?? null;
  } catch {
    return null;
  }
}

// The same model with another look.
export function withLook(glb, look) {
  const { json, rest } = parse(glb);
  json.materials = [material(look)];
  return assemble(json, rest);
}

function assemble(json, rest) {
  let text = JSON.stringify(json);
  while (text.length % 4) text += ' ';
  const out = new Uint8Array(20 + text.length + rest.length);
  const head = new DataView(out.buffer);
  [0x46546c67, 2, out.length, text.length, 0x4e4f534a].forEach((v, i) => head.setUint32(i * 4, v, true));
  out.set(new TextEncoder().encode(text), 20);
  out.set(rest, 20 + text.length);
  return out;
}

// Writes a textured model as a binary glTF (.glb) file, which most 3D programs open.
// picture: the texture as encoded JPEG bytes. look: see LOOKS.
export function toGlb({ positions, normals, uvs, indices, steady }, picture, look = 'photo') {
  // How opaque each corner would be if this were glass: a print stays visible.
  const colours = new Uint8Array((positions.length / 3) * 4).fill(255);
  if (steady) for (let i = 0; i < steady.length; i++) colours[i * 4 + 3] = 70 + (185 * steady[i]) / 255;
  const parts = [positions, normals, uvs, indices, picture, colours];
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
  const json = {
    asset: { version: '2.0', generator: 'photo-to-3d' },
    extensionsUsed: ['KHR_materials_unlit'],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 4 }, indices: 3, material: 0 }] }],
    materials: [material(look)],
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
      { bufferView: 5, componentType: 5121, normalized: true, count, type: 'VEC4' },
    ],
  };
  const rest = new Uint8Array(8 + offset);
  const head = new DataView(rest.buffer);
  head.setUint32(0, offset, true);
  head.setUint32(4, 0x004e4942, true);
  parts.forEach((a, i) => rest.set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength), 8 + bufferViews[i].byteOffset));
  return assemble(json, rest);
}
