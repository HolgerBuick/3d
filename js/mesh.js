// Turns a voxel field into a smooth triangle mesh.

// "Surface nets": one vertex per cell the surface crosses, one quad per grid
// edge that goes from inside to outside.
function net({ field, size, origin, step }) {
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

// Direction the surface faces at every vertex.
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

// field: 0.5 = on the surface. Returns { positions, indices, normals }; without
// triangles if the field is empty.
export function toMesh(grid) {
  const shape = net(grid);
  if (shape.indices.length) smooth(shape);
  shape.normals = normals(shape);
  return shape;
}
