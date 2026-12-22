// Visual hull: keep every point of space that falls inside the object's outline
// in all photos, turn its boundary into a triangle mesh and colour it.
import { makeCamera, viewAngle, project, axisHeightAtRow } from './geometry.js';
import { boundingBox } from './segment.js';

// Softened copy of a 0/1 mask, so the surface is smooth instead of stair-stepped.
function soften(mask, width, height) {
  const tmp = new Float32Array(mask.length);
  const out = new Float32Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      tmp[i] = (mask[i - (x > 0 ? 1 : 0)] + 2 * mask[i] + mask[i + (x < width - 1 ? 1 : 0)]) / 4;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      out[i] = (tmp[i - (y > 0 ? width : 0)] + 2 * tmp[i] + tmp[i + (y < height - 1 ? width : 0)]) / 4;
    }
  }
  return out;
}

function sample(img, width, height, u, v) {
  const x = u - 0.5;
  const y = v - 0.5;
  if (!(x >= 0 && y >= 0 && x < width - 1 && y < height - 1)) return 0;
  const xi = x | 0;
  const yi = y | 0;
  const fx = x - xi;
  const fy = y - yi;
  const i = yi * width + xi;
  return (
    (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) +
    (img[i + width] * (1 - fx) + img[i + width + 1] * fx) * fy
  );
}

// The box of space that can contain the object, derived from all outlines.
function bounds(views, options) {
  const { width, height } = views[0];
  let u0 = width;
  let u1 = 0;
  let v0 = height;
  let v1 = 0;
  for (const view of views) {
    const box = boundingBox(view.mask, width, height);
    if (!box) continue;
    u0 = Math.min(u0, box.x0);
    u1 = Math.max(u1, box.x1 + 1);
    v0 = Math.min(v0, box.y0);
    v1 = Math.max(v1, box.y1 + 1);
  }
  if (u1 <= u0) throw new Error('No object was found in the photos.');
  // Over a full turn the outline sweeps equally far to both sides of the axis.
  const axisU = (u0 + u1) / 2;
  const cam = makeCamera({ width, height, fovLong: options.fovLong, elevation: options.elevation, axisU });
  const radius = Math.min(0.9, (((u1 - u0) / 2 / cam.focal) / cam.cos) * 1.1);
  const slack = radius * Math.abs(cam.sin / cam.cos) + 0.02;
  const yMin = axisHeightAtRow(cam, v1) - slack;
  const yMax = axisHeightAtRow(cam, v0) + slack;
  return { cam, min: [-radius, yMin, -radius], max: [radius, yMax, radius] };
}

function carve(views, cam, min, max, options, progress) {
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  const step = Math.max(...extent) / options.resolution;
  // Two extra layers all round stay empty, which closes the surface.
  const size = extent.map((e) => Math.ceil(e / step) + 5);
  const origin = min.map((m) => m - 2 * step);
  const [nx, ny, nz] = size;
  const field = new Float32Array(nx * ny * nz);
  const soft = views.map((v) => soften(v.mask, v.width, v.height));
  const angles = views.map((_, i) => viewAngle(i, views.length, options.direction));
  const trig = angles.map((a) => [Math.sin(a), Math.cos(a)]);
  const { width, height } = views[0];
  const forgive = options.forgive && views.length >= 8 ? 1 : 0;
  const p = [0, 0, 0];

  for (let z = 2; z < nz - 2; z++) {
    for (let y = 2; y < ny - 2; y++) {
      for (let x = 2; x < nx - 2; x++) {
        // Smallest and second smallest "insideness" over all photos.
        let low = 1;
        let second = 1;
        for (let i = 0; i < soft.length; i++) {
          project(cam, trig[i][0], trig[i][1], origin[0] + x * step, origin[1] + y * step, origin[2] + z * step, p);
          const value = p[2] > 0 ? sample(soft[i], width, height, p[0], p[1]) : 0;
          if (value < low) {
            second = low;
            low = value;
          } else if (value < second) second = value;
          if ((forgive ? second : low) === 0) break;
        }
        field[x + nx * (y + ny * z)] = forgive ? second : low;
      }
    }
    progress(z / nz);
  }
  return { field, size, origin, step, trig };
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

// Each vertex takes its colour from the photos that look at it most directly
// and are not blocked by another part of the object.
function colour(model, views, cam, grid) {
  const { positions, normals: nrm } = model;
  const { field, size, origin, step, trig } = grid;
  const [nx, ny, nz] = size;
  const colours = new Uint8Array(positions.length);
  const p = [0, 0, 0];
  // Camera position in object coordinates, per photo.
  const eyes = trig.map(([s, c]) => [-c * cam.axisX - s, -cam.originY, -s * cam.axisX + c]);

  const blocked = (start, dir) => {
    for (let k = 2; ; k++) {
      const x = Math.round((start[0] + dir[0] * k * step - origin[0]) / step);
      const y = Math.round((start[1] + dir[1] * k * step - origin[1]) / step);
      const z = Math.round((start[2] + dir[2] * k * step - origin[2]) / step);
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return false;
      if (field[x + nx * (y + ny * z)] > 0.5) return true;
    }
  };

  for (let v = 0; v < positions.length; v += 3) {
    const point = [positions[v], positions[v + 1], positions[v + 2]];
    const facing = eyes.map((eye, i) => {
      const dir = [0, 1, 2].map((k) => eye[k] - point[k]);
      const length = Math.hypot(...dir);
      for (let k = 0; k < 3; k++) dir[k] /= length;
      return { i, dir, dot: dir[0] * nrm[v] + dir[1] * nrm[v + 1] + dir[2] * nrm[v + 2] };
    });
    facing.sort((a, b) => b.dot - a.dot);

    const sum = [0, 0, 0];
    let total = 0;
    let used = 0;
    const add = ({ i, dot }) => {
      const view = views[i];
      project(cam, trig[i][0], trig[i][1], point[0], point[1], point[2], p);
      const x = Math.min(view.width - 1, Math.max(0, p[0] | 0));
      const y = Math.min(view.height - 1, Math.max(0, p[1] | 0));
      if (!view.mask[y * view.width + x]) return;
      const weight = Math.max(0.05, dot) ** 6;
      const at = (y * view.width + x) * 4;
      for (let k = 0; k < 3; k++) sum[k] += weight * view.rgba[at + k];
      total += weight;
      used++;
    };
    for (const f of facing) {
      if (used === 3 || f.dot <= 0.15) break;
      if (!blocked(point, f.dir)) add(f);
    }
    // Surfaces no photo sees (underside, say): borrow from the best candidates.
    for (let k = 0; !used && k < facing.length; k++) add(facing[k]);
    for (let k = 0; k < 3; k++) colours[v + k] = total ? sum[k] / total : 160;
  }
  return colours;
}

// views: [{ width, height, rgba, mask }] in turning order, one full turn.
export function reconstruct(views, options, progress = () => {}) {
  const { cam, min, max } = bounds(views, options);
  const grid = carve(views, cam, min, max, options, (f) => progress('Carving the shape', f * 0.85));
  if (options.flatBottom) flatten(grid, cam, false);
  if (options.flatTop) flatten(grid, cam, true);
  progress('Building the surface', 0.86);
  const model = mesh(grid);
  if (!model.indices.length) {
    throw new Error('The outlines do not fit together. Check the outlines, the turning direction and the number of photos.');
  }
  smooth(model);
  model.normals = normals(model);
  progress('Painting', 0.92);
  model.colors = colour(model, views, cam, grid);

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
  return model;
}
