// Visual hull: keeps every point of space that falls inside the object's outline
// in all photos. Plus what outlines cannot show: flat ends and hollow vessels.
import { sample, signedDistance } from './calibrate.js';

// views: [{ P, zoom, sdf, width, height, tolerance, open }]. Returns the voxel grid
// { field, size, origin, step }: 0 = outside, 1 = inside, 0.5 = on the surface.
// `open`: the object may reach beyond the edge of the picture.
// forgive: so many photos may be of another opinion. Thin things would vanish altogether
// if a single one could take away what all others show.
export function carve(views, { min, max }, resolution, progress, forgive = 0) {
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  const step = Math.max(...extent) / resolution;
  // Extra layers all round stay empty, which closes the surface.
  const size = extent.map((e) => Math.ceil(e / step) + 5);
  const origin = min.map((m) => m - 2 * step);
  const [nx, ny, nz] = size;
  const field = new Float32Array(nx * ny * nz);
  const blur = views.map((v) => 2 * Math.max(1, 2 * step * v.zoom)); // pixels
  const lows = new Float32Array(forgive + 1); // the lowest values, the largest of them first
  let last = 0; // the photo that rejected the previous point often rejects this one
  for (let z = 2; z < nz - 2; z++) {
    const Z = origin[2] + z * step;
    for (let y = 2; y < ny - 2; y++) {
      const Y = origin[1] + y * step;
      for (let x = 2; x < nx - 2; x++) {
        const X = origin[0] + x * step;
        lows.fill(1);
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
          if (value < lows[0]) {
            let at = 0;
            for (; at < forgive && value < lows[at + 1]; at++) lows[at] = lows[at + 1];
            lows[at] = value;
          }
          if (lows[0] <= 0) {
            lows[0] = 0;
            last = i;
            break;
          }
        }
        field[x + nx * (y + ny * z)] = lows[0];
      }
    }
    progress(z / nz);
  }
  return { field, size, origin, step };
}

// Takes away crumbs that float beside the thing: parts much smaller than the largest one.
export function sweep({ field, size: [nx, ny] }) {
  const part = new Int32Array(field.length);
  const sizes = [0];
  const queue = new Int32Array(field.length);
  const steps = [1, -1, nx, -nx, nx * ny, -nx * ny];
  for (let start = 0; start < field.length; start++) {
    if (field[start] <= 0.5 || part[start]) continue;
    const mine = sizes.length;
    let end = 0;
    queue[end++] = start;
    part[start] = mine;
    for (let k = 0; k < end; k++) {
      for (const by of steps) {
        const i = queue[k] + by; // the outer layers are empty: never over the edge
        if (field[i] > 0.5 && !part[i]) {
          part[i] = mine;
          queue[end++] = i;
        }
      }
    }
    sizes.push(end);
  }
  const least = 0.03 * sizes.reduce((a, b) => Math.max(a, b), 0);
  for (let i = 0; i < field.length; i++) if (part[i] && sizes[part[i]] < least) field[i] = 0;
}

// Takes away whatever is below the table. floor: its height, or undefined.
export function cut({ field, size: [nx, ny], origin, step }, floor) {
  if (floor === undefined) return;
  for (let i = 0; i < field.length; i++) {
    const above = origin[1] + (((i / nx) | 0) % ny) * step - floor;
    field[i] = Math.min(field[i], Math.max(0, Math.min(1, 0.5 + above / (2 * step))));
  }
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

// Behind an object nobody walked round, the hull runs on to a long wedge: every
// outline fits it. Nothing is known there but that the thing hardly reaches far beyond
// what was seen of it. So close it straight behind the seen surface.
export function closeBehind({ field, size, origin, step }, views) {
  const [nx, ny, nz] = size;
  const layer = nx * ny;
  const inside = (x, y, z) => x >= 0 && y >= 0 && z >= 0 && x < nx && y < ny && z < nz && field[x + nx * y + layer * z] > 0.5;
  // Which way a spot faces, from the solid cells around it.
  const facing = (x, y, z) => {
    const n = [0, 0, 0];
    for (let c = -2; c <= 2; c++) for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) {
      if (!inside(x + a, y + b, z + c)) continue;
      n[0] -= a;
      n[1] -= b;
      n[2] -= c;
    }
    const length = Math.hypot(...n) || 1;
    return n.map((v) => v / length);
  };
  const free = (x, y, z, d) => {
    for (let k = 3; ; k++) {
      const [a, b, c] = [Math.round(x + k * d[0]), Math.round(y + k * d[1]), Math.round(z + k * d[2])];
      if (a < 0 || b < 0 || c < 0 || a >= nx || b >= ny || c >= nz) return true;
      if (inside(a, b, c)) return false;
    }
  };
  const seen = [];
  let all = 0;
  for (let z = 1; z < nz - 1; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1 + ((y + z) % 3); x < nx - 1; x += 3) {
        if (!inside(x, y, z)) continue;
        if (inside(x - 1, y, z) && inside(x + 1, y, z) && inside(x, y - 1, z) && inside(x, y + 1, z) && inside(x, y, z - 1) && inside(x, y, z + 1)) continue;
        all++;
        const n = facing(x, y, z);
        let count = 0;
        for (const { eye } of views) {
          const d = [eye[0] - origin[0] - x * step, eye[1] - origin[1] - y * step, eye[2] - origin[2] - z * step];
          const length = Math.hypot(...d);
          for (let k = 0; k < 3; k++) d[k] /= length;
          if (d[0] * n[0] + d[1] * n[1] + d[2] * n[2] > 0.3 && free(x, y, z, d) && ++count === 2) break;
        }
        if (count === 2) seen.push(x, y, z);
      }
    }
  }
  const points = seen.length / 3;
  if (points < 200 || points > 0.8 * all) return;
  // Only from directions nobody looked from: elsewhere the outlines know better.
  const eyes = views.map(({ eye }) => eye.map((v) => v / Math.hypot(...eye)));
  const limits = [];
  const DIRECTIONS = 300;
  for (let i = 0; i < DIRECTIONS; i++) {
    const y = 1 - (2 * i + 1) / DIRECTIONS;
    const r = Math.sqrt(1 - y * y);
    const d = [r * Math.cos(i * 2.39996), y, r * Math.sin(i * 2.39996)];
    if (eyes.some((e) => e[0] * d[0] + e[1] * d[1] + e[2] * d[2] > 0.2)) continue;
    const reach = new Float32Array(points);
    for (let k = 0; k < points; k++) reach[k] = seen[3 * k] * d[0] + seen[3 * k + 1] * d[1] + seen[3 * k + 2] * d[2];
    reach.sort();
    limits.push([...d, reach[Math.floor(0.995 * points)] + 1]);
  }
  for (let z = 0, i = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++, i++) {
        if (!field[i]) continue;
        let left = 1;
        for (const [a, b, c, most] of limits) left = Math.min(left, 0.5 + (most - a * x - b * y - c * z) / 2);
        if (left < field[i]) field[i] = Math.max(0, left);
      }
    }
  }
}
