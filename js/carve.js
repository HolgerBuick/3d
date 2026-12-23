// Visual hull: keeps every point of space that falls inside the object's outline
// in all photos. Plus what outlines cannot show: flat ends and hollow vessels.
import { sample, signedDistance } from './calibrate.js';

// views: [{ P, zoom, sdf, width, height, tolerance, open }]. Returns the voxel grid
// { field, size, origin, step }: 0 = outside, 1 = inside, 0.5 = on the surface.
// `open`: the object may reach beyond the edge of the picture.
export function carve(views, { min, max }, resolution, progress) {
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  const step = Math.max(...extent) / resolution;
  // Extra layers all round stay empty, which closes the surface.
  const size = extent.map((e) => Math.ceil(e / step) + 5);
  const origin = min.map((m) => m - 2 * step);
  const [nx, ny, nz] = size;
  const field = new Float32Array(nx * ny * nz);
  const blur = views.map((v) => 2 * Math.max(1, 2 * step * v.zoom)); // pixels
  let last = 0; // the photo that rejected the previous point often rejects this one
  for (let z = 2; z < nz - 2; z++) {
    const Z = origin[2] + z * step;
    for (let y = 2; y < ny - 2; y++) {
      const Y = origin[1] + y * step;
      for (let x = 2; x < nx - 2; x++) {
        const X = origin[0] + x * step;
        let low = 1;
        for (let k = 0; k < views.length; k++) {
          const i = (last + k) % views.length;
          const { P, sdf, width, height, tolerance, open } = views[i];
          const w = P[8] * X + P[9] * Y + P[10] * Z + P[11];
          let value = 0;
          if (w > 0) {
            const u = (P[0] * X + P[1] * Y + P[2] * Z + P[3]) / w;
            const v = (P[4] * X + P[5] * Y + P[6] * Z + P[7]) / w;
            const beyond = u < 0 || v < 0 || u > width || v > height;
            if (beyond && open) continue;
            value = beyond ? 0 : 0.5 + (sample(sdf, width, height, u, v) + tolerance) / blur[i];
          }
          if (value < low) low = value;
          if (low <= 0) {
            low = 0;
            last = i;
            break;
          }
        }
        field[x + nx * (y + ny * z)] = low;
      }
    }
    progress(z / nz);
  }
  return { field, size, origin, step };
}

// Photos from one height cannot tell a flat top or bottom from a cone: the hull
// keeps a tip there whose slope equals the viewing angle. Walk in from the end
// and cut where the outline stops widening that fast, i.e. at the real rim.
// cameras: [{ height, distance }]
export function flatten({ field, size, origin, step }, cameras, fromTop) {
  const [nx, ny, nz] = size;
  const radius = new Float64Array(ny);
  for (let y = 0; y < ny; y++) {
    let area = 0;
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) if (field[x + nx * (y + ny * z)] > 0.5) area++;
    radius[y] = Math.sqrt(area / Math.PI);
  }
  const at = (k) => (fromTop ? ny - 1 - k : k); // k-th layer from the end
  let first = 0;
  while (first < ny && !radius[at(first)]) first++;
  const widest = Math.max(...radius);
  let cut = -1;
  for (let k = first + 1; k < ny - 3; k++) {
    const y = origin[1] + at(k) * step;
    const tan = Math.min(...cameras.map((c) => Math.abs(c.height - y) / c.distance));
    if (k - first > 1.4 * widest * tan + 3) return; // longer than any such tip: a real shape
    if (radius[at(k + 2)] - radius[at(k)] < (0.5 * 2) / Math.max(tan, 0.01)) {
      cut = k;
      break;
    }
  }
  for (let k = first; k < cut; k++) {
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) field[x + nx * (at(k) + ny * z)] = 0;
  }
}

// Cups, bowls, vases: takes out the inside, open at the top, leaving a wall.
// Outlines cannot show how thick the wall is or how deep it goes, so `wall`
// (share of the opening's width) is an assumption.
export function hollow({ field, size }, wall) {
  const [nx, ny, nz] = size;
  const slice = (y) => {
    const mask = new Uint8Array(nx * nz);
    for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) mask[z * nx + x] = field[x + nx * (y + ny * z)] > 0.5 ? 1 : 0;
    return mask;
  };
  const filled = [];
  for (let y = 0; y < ny; y++) if (slice(y).some(Boolean)) filled.push(y);
  if (filled.length < 8) return;
  const bottom = filled[0];
  const top = filled[filled.length - 1];
  // Two layers below the rim, where the slice is complete.
  const opening = slice(top - 2).reduce((s, v) => s + v, 0);
  const thick = Math.max(2.5, wall * 2 * Math.sqrt(opening / Math.PI));
  // Distance to the wall within each layer, for the body without its handle:
  // only what a disc of a good third of the body's width can reach.
  const layers = [];
  for (let y = bottom; y <= top; y++) {
    const whole = signedDistance(slice(y), nx, nz);
    const core = 0.35 * whole.reduce((m, v) => Math.max(m, v), 0);
    const nearCore = signedDistance(whole.map((v) => (v > core ? 1 : 0)), nx, nz);
    layers[y] = signedDistance(whole.map((v, i) => (v > 0 && nearCore[i] > -core ? 1 : 0)), nx, nz);
  }
  let above = null;
  for (let y = top; y > bottom + thick - 2; y--) {
    // The wall has to be thick enough upwards and downwards as well.
    const inside = Float32Array.from(layers[y]);
    for (let k = -Math.floor(thick); k <= thick; k++) {
      const other = layers[y + k];
      if (!k || !other) continue;
      const gain = thick - Math.sqrt(thick * thick - k * k);
      for (let i = 0; i < inside.length; i++) if (other[i] + gain < inside[i]) inside[i] = other[i] + gain;
    }
    const part = inside.map((v) => (v > thick - 3 ? 1 : 0));
    // Go down from the opening only.
    const reached = new Uint8Array(part.length);
    const queue = [];
    part.forEach((v, i) => {
      if (v && (!above || above[i])) {
        reached[i] = 1;
        queue.push(i);
      }
    });
    if (!queue.length) break;
    for (let k = 0; k < queue.length; k++) {
      for (const o of [queue[k] - 1, queue[k] + 1, queue[k] - nx, queue[k] + nx]) {
        if (part[o] && !reached[o]) {
          reached[o] = 1;
          queue.push(o);
        }
      }
    }
    const floor = 0.5 + (bottom + thick - y) / 4;
    for (const i of queue) {
      const at = (i % nx) + nx * (y + ny * ((i / nx) | 0));
      field[at] = Math.min(field[at], Math.max(0, floor, 0.5 + (thick - inside[i]) / 4));
    }
    above = reached;
  }
}
