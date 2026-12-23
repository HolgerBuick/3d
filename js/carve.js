// Visual hull: keep every point of space that falls inside the object's outline
// in all photos, turn its boundary into a triangle mesh and cover it with the photos.
import { axisHeightAtRow, eyePosition, photoMatrix, toFirst } from './geometry.js';
import { boundingBox } from './segment.js';
import { calibrate, sample, signedDistance } from './calibrate.js';
import { align } from './align.js';
import { deepen } from './depth.js';
import { measureTurns } from './pattern.js';
import { paint } from './texture.js';

// The rectangle that contains the outlines of all photos.
function unionBox(views) {
  const box = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  for (const { x0, x1, y0, y1 } of views.map((v) => v.box)) {
    box.u0 = Math.min(box.u0, x0);
    box.u1 = Math.max(box.u1, x1 + 1);
    box.v0 = Math.min(box.v0, y0);
    box.v1 = Math.max(box.v1, y1 + 1);
  }
  return box;
}

const MISMATCH =
  'Die Fotos passen nicht zusammen. Bitte prüfe die Umrisse. Wichtig: Das Handy muss fest stehen und nur der Gegenstand wird gedreht, einmal ganz herum.';

// The part of space that can contain the object.
function bounds(cam, box, axisU) {
  const wide = Math.max(axisU - box.u0, box.u1 - axisU);
  const radius = Math.min(0.9, (wide / cam.focal / cam.cos) * 1.15);
  const slack = radius * Math.abs(cam.sin / cam.cos) + radius * 0.15 + 0.02;
  const min = [-radius, axisHeightAtRow(cam, box.v1) - slack, -radius];
  const max = [radius, axisHeightAtRow(cam, box.v0) + slack, radius];
  const height = max[1] - min[1];
  if (!(radius > 0 && height > 0 && height < 6)) throw new Error(MISMATCH);
  return { min, max };
}

// field: 0 = outside, 1 = inside, 0.5 = on the surface.
function carve(views, { min, max }, resolution, progress) {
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
          const { P, sdf, width, height, tolerance } = views[i];
          const w = P[8] * X + P[9] * Y + P[10] * Z + P[11];
          const value =
            w > 0
              ? 0.5 +
                (sample(sdf, width, height, (P[0] * X + P[1] * Y + P[2] * Z + P[3]) / w, (P[4] * X + P[5] * Y + P[6] * Z + P[7]) / w) + tolerance) /
                  blur[i]
              : 0;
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
function flatten({ field, size, origin, step }, cameras, fromTop) {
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
function hollow({ field, size }, wall) {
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

// "Surface nets": one vertex per cell the surface crosses, one quad per grid
// edge that goes from inside to outside.
function mesh({ field, size, origin, step }) {
  const [nx, ny, nz] = size;
  const stride = [1, nx, nx * ny];
  const cellVertex = new Int32Array(field.length).fill(-1);
  const positions = [];
  const indices = [];
  const corners = [];
  for (let c = 0; c < 8; c++) corners.push([c & 1, (c >> 1) & 1, (c >> 2) & 1]);
  const value = new Float64Array(8);

  for (let z = 0; z < nz - 1; z++) {
    for (let y = 0; y < ny - 1; y++) {
      for (let x = 0; x < nx - 1; x++) {
        const base = x + nx * (y + ny * z);
        let inside = 0;
        for (let c = 0; c < 8; c++) {
          value[c] = field[base + (c & 1) + ((c >> 1) & 1) * nx + ((c >> 2) & 1) * nx * ny] - 0.5;
          if (value[c] > 0) inside++;
        }
        if (inside === 0 || inside === 8) continue;
        const sum = [0, 0, 0];
        let count = 0;
        for (let c = 0; c < 8; c++) {
          for (let axis = 0; axis < 3; axis++) {
            const d = c | (1 << axis);
            if (d === c || value[c] > 0 === value[d] > 0) continue;
            const t = value[c] / (value[c] - value[d]);
            for (let a = 0; a < 3; a++) sum[a] += corners[c][a] + t * (corners[d][a] - corners[c][a]);
            count++;
          }
        }
        cellVertex[base] = positions.length / 3;
        positions.push(
          origin[0] + (x + sum[0] / count) * step,
          origin[1] + (y + sum[1] / count) * step,
          origin[2] + (z + sum[2] / count) * step,
        );
      }
    }
  }

  for (let z = 1; z < nz - 1; z++) {
    for (let y = 1; y < ny - 1; y++) {
      for (let x = 1; x < nx - 1; x++) {
        const base = x + nx * (y + ny * z);
        const here = field[base] > 0.5;
        for (let axis = 0; axis < 3; axis++) {
          if (field[base + stride[axis]] > 0.5 === here) continue;
          const du = stride[(axis + 1) % 3];
          const dv = stride[(axis + 2) % 3];
          const a = cellVertex[base - du - dv];
          const b = cellVertex[base - dv];
          const c = cellVertex[base];
          const d = cellVertex[base - du];
          if (here) indices.push(a, b, c, a, c, d);
          else indices.push(a, c, b, a, d, c);
        }
      }
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) };
}

// Taubin smoothing: evens out the grid pattern without shrinking the model.
function smooth({ positions, indices }, rounds = 10) {
  const count = positions.length / 3;
  const sum = new Float32Array(positions.length);
  const n = new Uint32Array(count);
  for (let round = 0; round < rounds * 2; round++) {
    const amount = round % 2 ? -0.53 : 0.5;
    sum.fill(0);
    n.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      for (let k = 0; k < 3; k++) {
        const a = indices[t + k];
        const b = indices[t + ((k + 1) % 3)];
        for (let axis = 0; axis < 3; axis++) {
          sum[a * 3 + axis] += positions[b * 3 + axis];
          sum[b * 3 + axis] += positions[a * 3 + axis];
        }
        n[a]++;
        n[b]++;
      }
    }
    for (let v = 0; v < count; v++) {
      if (!n[v]) continue;
      for (let axis = 0; axis < 3; axis++) {
        const i = v * 3 + axis;
        positions[i] += amount * (sum[i] / n[v] - positions[i]);
      }
    }
  }
}

function normals({ positions, indices }) {
  const out = new Float32Array(positions.length);
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    const e1 = [0, 1, 2].map((k) => positions[b + k] - positions[a + k]);
    const e2 = [0, 1, 2].map((k) => positions[c + k] - positions[a + k]);
    const n = [
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0],
    ];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) out[v + k] += n[k];
  }
  for (let v = 0; v < out.length; v += 3) {
    const length = Math.hypot(out[v], out[v + 1], out[v + 2]) || 1;
    for (let k = 0; k < 3; k++) out[v + k] /= length;
  }
  return out;
}

// Everything one full turn of photos tells by itself.
export function readRound({ photos: input, first, ...hint }, common, progress = () => {}) {
  const options = { ...common, ...hint };
  let views = input.map((v, i) => ({ ...v, number: first + i, box: boundingBox(v.mask, v.width, v.height) }));
  if (views.some((v) => !v.box)) {
    throw new Error(`Auf Foto ${views.find((v) => !v.box).number} wurde kein Gegenstand gefunden.`);
  }
  for (const v of views) v.sdf = signedDistance(v.mask, v.width, v.height);
  const box = unionBox(views);
  let setup = calibrate(views, box, options, (f) => progress(f * 0.7));
  const prepare = () => {
    const { cam, trig, parameters } = setup;
    views.forEach((v, i) => {
      v.P = photoMatrix(cam, trig[i]);
      v.eye = eyePosition(cam, trig[i]);
      v.zoom = cam.focal * cam.cos;
      v.tolerance = Math.min(1.5, setup.errors.reduce((a, b) => a + b, 0) / views.length);
    });
    return bounds(cam, box, parameters.axisU);
  };
  // A rough model is enough to follow the pattern on the surface.
  const sketch = () => {
    const space = prepare();
    const grid = carve(views, space, 72, () => {});
    const shape = mesh(grid);
    if (shape.indices.length) smooth(shape);
    shape.normals = normals(shape);
    return { space, grid, shape };
  };
  let rough = sketch();
  if (rough.shape.indices.length) {
    const turns = measureTurns(views, setup, rough.shape, rough.grid);
    if (turns.some((t) => t.weight > 0)) {
      setup = calibrate(views, box, options, (f) => progress(0.75 + f * 0.25), { parameters: setup.parameters, turns });
      rough = sketch();
    }
  }

  // Leave out single photos that clearly contradict the others.
  const sorted = [...setup.errors].sort((a, b) => a - b);
  const limit = Math.max(2.5, 3 * sorted[sorted.length >> 1]);
  let keep = views.map((_, i) => setup.errors[i] <= limit);
  if (keep.filter(Boolean).length < views.length * 0.8) keep = keep.map(() => true);
  const dropped = views.filter((_, i) => !keep[i]).map((v) => v.number);
  const only = (list) => list.filter((_, i) => keep[i]);
  views = only(views);
  setup = { ...setup, trig: only(setup.trig), errors: only(setup.errors) };
  const error = setup.errors.reduce((a, b) => a + b, 0) / views.length;
  for (const v of views) v.tolerance = Math.min(1.5, error);
  return {
    views, setup, dropped, error, ...rough,
    half: (rough.space.max[0] - rough.space.min[0]) / 2,
    camera: { height: -setup.cam.originY, distance: 1 },
  };
}

// rounds: one or two full turns, the second from another height. Each is
//   { photos, first, elevation, elevationSure, fovLong }; `first` is the number of
//   its first photo for messages; photos in order, each with
//   width, height, mask  outline (1 = object)
//   tex: { x, y, scale, width, height, rgba }  sharper cut-out for the surface;
//        x, y is its corner in mask pixels, scale its pixels per mask pixel
// Returns the textured mesh plus a report about the photos.
export async function reconstruct(rounds, options, progress = () => {}) {
  return combine(
    rounds.map((round, r) => readRound(round, options, (f) => progress('Kamera und Drehung werden bestimmt', (0.5 * (r + f)) / rounds.length))),
    options,
    progress,
  );
}

// read: results of readRound, one per round.
// helpers: see deepen() in depth.js.
export async function combine(read, options, progress = () => {}, helpers = []) {
  const [main, extra] = read;
  let { views } = main;
  const cameras = [main.camera];
  let second = null;
  if (extra) {
    for (const round of read) if (options.flatBottom) flatten(round.grid, [round.camera], false);
    second = align(main, extra, (f) => progress('Die zweite Runde wird eingepasst', 0.5 + 0.12 * f));
    // Slips give so much freedom that outlines alone can be made to fit anything.
    const slipping = read.some((r) => r.setup.parameters.slips);
    second.used = second.error < 4 && !(slipping && second.likeness < 0.5);
    if (second.used) {
      const { pose, error, cam, trig } = second;
      extra.views.forEach((v, i) => {
        v.P = photoMatrix(cam, trig[i], pose);
        v.eye = toFirst(pose, eyePosition(cam, trig[i]));
        v.zoom = (cam.focal * cam.cos) / pose.scale;
        v.tolerance = Math.min(2, v.tolerance + error / 2);
      });
      for (const v of main.views) v.tolerance = Math.min(2, v.tolerance + error / 4);
      // Single photos that do not match the first round would only smear.
      const sorted = [...second.misfit].sort((a, b) => a - b);
      const limit = Math.max(0.6, 1.8 * sorted[sorted.length >> 1]);
      const poor = extra.views.filter((_, i) => second.misfit[i] > limit);
      if (poor.length <= extra.views.length * 0.3) {
        extra.dropped.push(...poor.map((v) => v.number));
        extra.views = extra.views.filter((v) => !poor.includes(v));
      }
      views = [...main.views, ...extra.views];
      cameras.push({ height: -cam.originY * pose.scale + pose.shift[1], distance: pose.scale });
    }
  }

  const grid = carve(views, main.space, options.resolution, (f) => progress('Die Form wird geschnitzt', 0.62 + f * 0.08));
  if (options.flatBottom) flatten(grid, cameras, false);
  if (options.flatTop || options.hollow) flatten(grid, cameras, true);
  const whole = options.hollow ? { ...grid, field: Float32Array.from(grid.field) } : null;
  if (options.deepen) {
    progress('Vertiefungen werden gemessen', 0.7);
    await deepen(second?.used ? [main.views, extra.views] : [main.views], grid, helpers);
  }
  if (whole) {
    hollow(whole, options.hollow);
    whole.field.forEach((v, i) => (grid.field[i] = Math.min(grid.field[i], v)));
  }
  progress('Die Oberfläche entsteht', 0.78);
  const shape = mesh(grid);
  if (!shape.indices.length) {
    throw new Error(MISMATCH);
  }
  smooth(shape);
  shape.normals = normals(shape);
  progress('Die Fotos werden aufgetragen', 0.82);
  const model = paint(shape, views, grid);

  // Centre the model and give it a handy size (longest side = 1).
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  model.positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  const scale = 1 / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  model.positions.forEach((v, i) => {
    model.positions[i] = (v - (lo[i % 3] + hi[i % 3]) / 2) * scale;
  });
  model.report = {
    error: Math.max(...read.map((r) => r.error)),
    dropped: read.flatMap((r) => r.dropped),
    rounds: read.map((r) => r.setup.parameters),
    second: second && { used: second.used, error: second.error, likeness: second.likeness, misfit: second.misfit, angles: second.angles, pose: second.pose, ...second.parameters },
  };
  return model;
}
