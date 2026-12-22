// Visual hull: keep every point of space that falls inside the object's outline
// in all photos, turn its boundary into a triangle mesh and cover it with the photos.
import { project, axisHeightAtRow } from './geometry.js';
import { boundingBox } from './segment.js';
import { calibrate, sample, signedDistance } from './calibrate.js';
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

// The part of space that can contain the object.
function bounds(cam, box, axisU) {
  const wide = Math.max(axisU - box.u0, box.u1 - axisU);
  const radius = Math.min(0.9, (wide / cam.focal / cam.cos) * 1.15);
  const slack = radius * Math.abs(cam.sin / cam.cos) + radius * 0.15 + 0.02;
  return {
    min: [-radius, axisHeightAtRow(cam, box.v1) - slack, -radius],
    max: [radius, axisHeightAtRow(cam, box.v0) + slack, radius],
  };
}

// field: 0 = outside, 1 = inside, 0.5 = on the surface.
function carve(views, { cam, trig }, { min, max }, resolution, tolerance, progress) {
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  const step = Math.max(...extent) / resolution;
  // Extra layers all round stay empty, which closes the surface.
  const size = extent.map((e) => Math.ceil(e / step) + 5);
  const origin = min.map((m) => m - 2 * step);
  const [nx, ny, nz] = size;
  const field = new Float32Array(nx * ny * nz);
  const { width, height } = views[0];
  const blur = 2 * Math.max(1, 2 * step * cam.focal * cam.cos); // pixels
  const p = [0, 0, 0];
  let last = 0; // the photo that rejected the previous point often rejects this one
  for (let z = 2; z < nz - 2; z++) {
    for (let y = 2; y < ny - 2; y++) {
      for (let x = 2; x < nx - 2; x++) {
        let low = 1;
        for (let k = 0; k < views.length; k++) {
          const i = (last + k) % views.length;
          project(cam, trig[i][0], trig[i][1], origin[0] + x * step, origin[1] + y * step, origin[2] + z * step, p);
          const value = p[2] > 0 ? 0.5 + (sample(views[i].sdf, width, height, p[0], p[1]) + tolerance) / blur : 0;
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
function flatten({ field, size, origin, step }, cam, fromTop) {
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
    const tan = Math.abs(-cam.originY - (origin[1] + at(k) * step));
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
function smooth({ positions, indices }, rounds = 6) {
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

// views: photos of one full turn in order, each with
//   width, height, mask  outline (1 = object)
//   tex: { x, y, scale, width, height, rgba }  sharper cut-out for the surface;
//        x, y is its corner in mask pixels, scale its pixels per mask pixel
// Returns the textured mesh plus a report about the photos.
export function reconstruct(input, options, progress = () => {}) {
  let views = input.map((v, i) => ({ ...v, number: i + 1, box: boundingBox(v.mask, v.width, v.height) }));
  if (views.some((v) => !v.box)) {
    throw new Error(`Auf Foto ${views.find((v) => !v.box).number} wurde kein Gegenstand gefunden.`);
  }
  for (const v of views) v.sdf = signedDistance(v.mask, v.width, v.height);
  const box = unionBox(views);
  let setup = calibrate(views, box, options, (f) => progress('Kamera und Drehung werden bestimmt', f * 0.3));
  // A rough model is enough to follow the pattern on the surface.
  const roughGrid = carve(views, setup, bounds(setup.cam, box, setup.parameters.axisU), 72, 1, () => {});
  const rough = mesh(roughGrid);
  if (rough.indices.length) {
    smooth(rough);
    rough.normals = normals(rough);
    const turns = measureTurns(views, setup, rough, roughGrid);
    if (turns.some((t) => t.weight > 0)) {
      setup = calibrate(views, box, options, (f) => progress('Das Muster wird verglichen', 0.32 + f * 0.1), { parameters: setup.parameters, turns });
    }
  }

  // Leave out single photos that clearly contradict the others.
  const sorted = [...setup.errors].sort((a, b) => a - b);
  const typical = sorted[sorted.length >> 1];
  const limit = Math.max(2.5, 3 * typical);
  let keep = views.map((_, i) => setup.errors[i] <= limit);
  if (keep.filter(Boolean).length < views.length * 0.8) keep = keep.map(() => true);
  const dropped = views.filter((_, i) => !keep[i]).map((v) => v.number);
  views = views.filter((_, i) => keep[i]);
  setup.trig = setup.trig.filter((_, i) => keep[i]);
  setup.errors = setup.errors.filter((_, i) => keep[i]);
  const error = setup.errors.reduce((a, b) => a + b, 0) / views.length;

  const grid = carve(views, setup, bounds(setup.cam, box, setup.parameters.axisU), options.resolution, Math.min(1.5, error), (f) =>
    progress('Die Form wird geschnitzt', 0.42 + f * 0.33),
  );
  if (options.flatBottom) flatten(grid, setup.cam, false);
  if (options.flatTop) flatten(grid, setup.cam, true);
  progress('Die Oberfläche entsteht', 0.76);
  const shape = mesh(grid);
  if (!shape.indices.length) {
    throw new Error('Die Umrisse passen nicht zusammen. Bitte Umrisse prüfen und auf eine volle Drehung achten.');
  }
  smooth(shape);
  shape.normals = normals(shape);
  progress('Die Fotos werden aufgetragen', 0.82);
  const model = paint(shape, views, setup, grid);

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
  model.report = { error, dropped, ...setup.parameters };
  return model;
}
