// Covers the mesh with the photos themselves. Every triangle picks the photo
// that shows it best; connected triangles with the same photo form a patch, and
// all patches are packed into one picture (the "atlas").
import { project } from './geometry.js';

const ATLAS_WIDTH = 2048;
const ATLAS_MAX_HEIGHT = 4096;
const GAP = 3;

function readPhoto(tex, u, v, out) {
  // u, v in outline-photo pixels
  const x = Math.min(tex.width - 1.001, Math.max(0, (u - tex.x) * tex.scale - 0.5));
  const y = Math.min(tex.height - 1.001, Math.max(0, (v - tex.y) * tex.scale - 0.5));
  const xi = x | 0;
  const yi = y | 0;
  const fx = x - xi;
  const fy = y - yi;
  const i = (yi * tex.width + xi) * 4;
  const down = tex.width * 4;
  const d = tex.rgba;
  for (let k = 0; k < 3; k++) {
    out[k] = (d[i + k] * (1 - fx) + d[i + 4 + k] * fx) * (1 - fy) + (d[i + down + k] * (1 - fx) + d[i + down + 4 + k] * fx) * fy;
  }
  return out;
}

export function paint({ positions, normals, indices }, views, { cam, trig }, grid) {
  const { field, size, origin, step } = grid;
  const [nx, ny, nz] = size;
  const V = views.length;
  const T = indices.length / 3;
  const N = positions.length / 3;
  // Camera position in object coordinates, per photo.
  const eyes = trig.map(([s, c]) => [-c * cam.axisX - s, -cam.originY, -s * cam.axisX + c]);

  const blocked = (p, d) => {
    for (let k = 2.5; ; k++) {
      const x = Math.round((p[0] + d[0] * k * step - origin[0]) / step);
      const y = Math.round((p[1] + d[1] * k * step - origin[1]) / step);
      const z = Math.round((p[2] + d[2] * k * step - origin[2]) / step);
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return false;
      if (field[x + nx * (y + ny * z)] > 0.5) return true;
    }
  };

  // How well each photo shows each triangle (0 = not at all).
  const score = new Float32Array(T * V);
  const p = [0, 0, 0];
  const n = [0, 0, 0];
  const dir = [0, 0, 0];
  const label = new Int16Array(T).fill(-1);
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      p[k] = 0;
      n[k] = 0;
      for (let c = 0; c < 3; c++) {
        p[k] += positions[indices[t * 3 + c] * 3 + k] / 3;
        n[k] += normals[indices[t * 3 + c] * 3 + k] / 3;
      }
    }
    let best = 0;
    for (let i = 0; i < V; i++) {
      for (let k = 0; k < 3; k++) dir[k] = eyes[i][k] - p[k];
      const length = Math.hypot(dir[0], dir[1], dir[2]);
      for (let k = 0; k < 3; k++) dir[k] /= length;
      const dot = dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2];
      if (dot < 0.08 || blocked(p, dir)) continue;
      score[t * V + i] = dot;
      if (dot > best) {
        best = dot;
        label[t] = i;
      }
    }
  }

  // Neighbours across edges.
  const neighbour = new Int32Array(T * 3).fill(-1);
  const edges = new Map();
  for (let t = 0; t < T; t++) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t * 3 + k];
      const b = indices[t * 3 + ((k + 1) % 3)];
      const key = Math.min(a, b) * N + Math.max(a, b);
      const other = edges.get(key);
      if (other === undefined) edges.set(key, t * 3 + k);
      else {
        neighbour[t * 3 + k] = (other / 3) | 0;
        neighbour[other] = t;
        edges.delete(key);
      }
    }
  }
  // Prefer the photo the neighbours use: fewer, larger patches and seams.
  for (let round = 0; round < 25; round++) {
    let changed = 0;
    for (let t = 0; t < T; t++) {
      if (label[t] < 0) continue;
      const value = (l) => {
        let v = score[t * V + l];
        for (let k = 0; k < 3; k++) if (neighbour[t * 3 + k] >= 0 && label[neighbour[t * 3 + k]] === l) v += 0.14;
        return v;
      };
      let best = label[t];
      let most = value(best);
      for (let k = 0; k < 3; k++) {
        const l = neighbour[t * 3 + k] >= 0 ? label[neighbour[t * 3 + k]] : -1;
        if (l < 0 || l === best || !score[t * V + l]) continue;
        const v = value(l);
        if (v > most) {
          most = v;
          best = l;
        }
      }
      if (best !== label[t]) {
        label[t] = best;
        changed++;
      }
    }
    if (!changed) break;
  }

  // Average colour of each vertex over all photos that see it: the common
  // brightness to which the patches are matched, so that seams disappear.
  const sums = new Float32Array(N * 4);
  const rgb = [0, 0, 0];
  const q = [0, 0, 0];
  const at = (vertex, view) => {
    project(cam, trig[view][0], trig[view][1], positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2], q);
    return q;
  };
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < V; i++) {
      const w = score[t * V + i] ** 4;
      if (w < 0.03) continue;
      for (let c = 0; c < 3; c++) {
        const v = indices[t * 3 + c];
        at(v, i);
        readPhoto(views[i].tex, q[0], q[1], rgb);
        for (let k = 0; k < 3; k++) sums[v * 4 + k] += w * rgb[k];
        sums[v * 4 + 3] += w;
      }
    }
  }

  // Patches.
  const chartOf = new Int32Array(T).fill(-1);
  const charts = [];
  for (let first = 0; first < T; first++) {
    if (chartOf[first] >= 0) continue;
    const id = charts.length;
    const triangles = [first];
    chartOf[first] = id;
    for (let k = 0; k < triangles.length; k++) {
      for (let c = 0; c < 3; c++) {
        const o = neighbour[triangles[k] * 3 + c];
        if (o >= 0 && chartOf[o] < 0 && label[o] === label[first]) {
          chartOf[o] = id;
          triangles.push(o);
        }
      }
    }
    charts.push({ view: label[first], triangles });
  }

  // Each patch gets its own copy of its vertices.
  const outPositions = [];
  const outNormals = [];
  const outIndices = new Uint32Array(T * 3);
  let written = 0;
  for (const chart of charts) {
    const local = new Map();
    chart.vertices = [];
    chart.first = outPositions.length / 3;
    chart.index = [];
    for (const t of chart.triangles) {
      for (let c = 0; c < 3; c++) {
        const v = indices[t * 3 + c];
        let l = local.get(v);
        if (l === undefined) {
          l = chart.vertices.length;
          local.set(v, l);
          chart.vertices.push(v);
          for (let k = 0; k < 3; k++) {
            outPositions.push(positions[v * 3 + k]);
            outNormals.push(normals[v * 3 + k]);
          }
        }
        chart.index.push(l);
        outIndices[written++] = chart.first + l;
      }
    }
    const count = chart.vertices.length;
    chart.uv = new Float32Array(count * 2);
    chart.delta = new Float32Array(count * 3);
    if (chart.view < 0) continue;
    const { tex } = views[chart.view];
    chart.u0 = Infinity;
    chart.v0 = Infinity;
    let u1 = -Infinity;
    let v1 = -Infinity;
    chart.vertices.forEach((v, l) => {
      at(v, chart.view);
      chart.uv[l * 2] = q[0];
      chart.uv[l * 2 + 1] = q[1];
      chart.u0 = Math.min(chart.u0, q[0]);
      chart.v0 = Math.min(chart.v0, q[1]);
      u1 = Math.max(u1, q[0]);
      v1 = Math.max(v1, q[1]);
      const w = sums[v * 4 + 3];
      if (!w) return;
      readPhoto(tex, q[0], q[1], rgb);
      for (let k = 0; k < 3; k++) chart.delta[l * 3 + k] = Math.max(-50, Math.min(50, sums[v * 4 + k] / w - rgb[k]));
    });
    chart.w = (u1 - chart.u0) * tex.scale;
    chart.h = (v1 - chart.v0) * tex.scale;
    // Keep only the slow brightness changes, not the picture detail.
    for (let round = 0; round < 12; round++) {
      const sum = new Float32Array(count * 4);
      for (let i = 0; i < chart.index.length; i += 3) {
        for (let c = 0; c < 3; c++) {
          const a = chart.index[i + c];
          const b = chart.index[i + ((c + 1) % 3)];
          for (const [x, y] of [[a, b], [b, a]]) {
            for (let k = 0; k < 3; k++) sum[x * 4 + k] += chart.delta[y * 3 + k];
            sum[x * 4 + 3]++;
          }
        }
      }
      for (let l = 0; l < count; l++) {
        for (let k = 0; k < 3; k++) chart.delta[l * 3 + k] = 0.4 * chart.delta[l * 3 + k] + (0.6 * sum[l * 4 + k]) / sum[l * 4 + 3];
      }
    }
  }

  // Shelf packing, tallest first; shrink everything until it fits.
  const order = [...charts].sort((a, b) => (b.h ?? 0) - (a.h ?? 0));
  let shrink = 1;
  let height;
  for (;;) {
    let x = 0;
    let y = 0;
    let shelf = 0;
    let fits = true;
    for (const chart of order) {
      const w = Math.ceil((chart.w ?? 1) * shrink) + 2 * GAP + 1;
      const h = Math.ceil((chart.h ?? 1) * shrink) + 2 * GAP + 1;
      if (w > ATLAS_WIDTH) fits = false;
      if (x + w > ATLAS_WIDTH) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      chart.x = x + GAP;
      chart.y = y + GAP;
      x += w;
      shelf = Math.max(shelf, h);
    }
    height = y + shelf;
    if (fits && height <= ATLAS_MAX_HEIGHT) break;
    shrink *= 0.88;
  }

  const atlas = new Uint8ClampedArray(ATLAS_WIDTH * height * 4);
  const outUv = new Float32Array((outPositions.length / 3) * 2);
  // Colour for places no photo shows (the underside): that of the seen vertices
  // nearest in height, taken as one plain tone per patch.
  const plain = (chart) => {
    const total = [0, 0, 0, 0];
    for (const v of chart.vertices) for (let k = 0; k < 4; k++) total[k] += sums[v * 4 + k];
    if (total[3]) return total.slice(0, 3).map((c) => c / total[3]);
    return [128, 128, 128];
  };
  for (const chart of charts) {
    const xy = new Float32Array(chart.uv.length);
    if (chart.view < 0) {
      const tone = plain(chart);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          atlas.set([...tone, 255], ((chart.y + dy) * ATLAS_WIDTH + chart.x + dx) * 4);
        }
      }
      for (let l = 0; l < chart.vertices.length; l++) {
        xy[l * 2] = chart.x + 0.5;
        xy[l * 2 + 1] = chart.y + 0.5;
      }
    } else {
      const { tex } = views[chart.view];
      const scale = tex.scale * shrink;
      for (let l = 0; l < chart.vertices.length; l++) {
        xy[l * 2] = chart.x + (chart.uv[l * 2] - chart.u0) * scale;
        xy[l * 2 + 1] = chart.y + (chart.uv[l * 2 + 1] - chart.v0) * scale;
      }
      for (let i = 0; i < chart.index.length; i += 3) {
        const [a, b, c] = [chart.index[i], chart.index[i + 1], chart.index[i + 2]];
        const [ax, ay, bx, by, cx, cy] = [xy[a * 2], xy[a * 2 + 1], xy[b * 2], xy[b * 2 + 1], xy[c * 2], xy[c * 2 + 1]];
        const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
        if (Math.abs(area) < 1e-6) continue;
        for (let y = Math.floor(Math.min(ay, by, cy) - 0.5); y <= Math.max(ay, by, cy); y++) {
          for (let x = Math.floor(Math.min(ax, bx, cx) - 0.5); x <= Math.max(ax, bx, cx); x++) {
            const px = x + 0.5;
            const py = y + 0.5;
            const wb = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area;
            const wc = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
            const wa = 1 - wb - wc;
            if (wa < -1e-3 || wb < -1e-3 || wc < -1e-3) continue;
            readPhoto(tex, (px - chart.x) / scale + chart.u0, (py - chart.y) / scale + chart.v0, rgb);
            const o = (y * ATLAS_WIDTH + x) * 4;
            for (let k = 0; k < 3; k++) {
              atlas[o + k] = rgb[k] + wa * chart.delta[a * 3 + k] + wb * chart.delta[b * 3 + k] + wc * chart.delta[c * 3 + k];
            }
            atlas[o + 3] = 255;
          }
        }
      }
    }
    for (let l = 0; l < chart.vertices.length; l++) {
      outUv[(chart.first + l) * 2] = xy[l * 2] / ATLAS_WIDTH;
      outUv[(chart.first + l) * 2 + 1] = xy[l * 2 + 1] / height;
    }
  }

  // Let the patches bleed over their edges, so no gaps show between them.
  for (let round = 0; round < GAP; round++) {
    const add = [];
    for (let i = 0; i < ATLAS_WIDTH * height; i++) {
      if (atlas[i * 4 + 3]) continue;
      for (const j of [i - 1, i + 1, i - ATLAS_WIDTH, i + ATLAS_WIDTH]) {
        if (j >= 0 && j < ATLAS_WIDTH * height && atlas[j * 4 + 3]) {
          add.push(i, j);
          break;
        }
      }
    }
    for (let k = 0; k < add.length; k += 2) atlas.copyWithin(add[k] * 4, add[k + 1] * 4, add[k + 1] * 4 + 4);
  }
  for (let i = 3; i < atlas.length; i += 4) atlas[i] = 255;

  return {
    positions: new Float32Array(outPositions),
    normals: new Float32Array(outNormals),
    uvs: outUv,
    indices: outIndices,
    atlas: { width: ATLAS_WIDTH, height, rgba: atlas },
  };
}
