// Covers the mesh with the photos themselves. Every triangle picks the photo
// that shows it best; connected triangles with the same photo form a patch, and
// all patches are packed into one picture (the "atlas").
import { apply } from './geometry.js';
import { sample } from './calibrate.js';
import { placeOn } from './round.js';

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

// body: a round body, see round.js, or null.
export function paint({ positions, normals, indices }, views, grid, tell = () => {}, body = null) {
  const loyal = body ? 0.35 : 0.14; // how much a photo is preferred that a neighbour uses
  const limit = body ? 110 : 50; // how far brightness may be matched
  const { field, size, origin, step } = grid;
  const [nx, ny, nz] = size;
  const V = views.length;
  const T = indices.length / 3;
  const N = positions.length / 3;
  const eyes = views.map((v) => v.eye);

  // 1 = solid, 2 = right next to it. Values just below solid do not count by
  // themselves: that is also what is left where depth.js took something away.
  const solid = new Uint8Array(field.length);
  for (let i = 0; i < field.length; i++) if (field[i] > 0.5) solid[i] = 1;
  for (const d of [1, nx, nx * ny]) {
    const before = Uint8Array.from(solid);
    for (let i = d; i < field.length - d; i++) if (!before[i] && (before[i - d] || before[i + d])) solid[i] = 2;
  }

  const blocked = (p, d) => {
    for (let k = 2.5; ; k++) {
      const x = Math.round((p[0] + d[0] * k * step - origin[0]) / step);
      const y = Math.round((p[1] + d[1] * k * step - origin[1]) / step);
      const z = Math.round((p[2] + d[2] * k * step - origin[2]) / step);
      if (x < 0 || y < 0 || z < 0 || x >= nx || y >= ny || z >= nz) return false;
      // Further away a near miss counts too: the shape is not exact to the hair.
      const there = solid[x + nx * (y + ny * z)];
      if (there === 1 || (there && k > 8)) return true;
    }
  };

  // How well each photo shows each triangle (0 = not at all).
  const score = new Float32Array(T * V);
  const p = [0, 0, 0];
  const n = [0, 0, 0];
  const dir = [0, 0, 0];
  const q = [0, 0, 0];
  const label = new Int16Array(T).fill(-1);
  for (let t = 0; t < T; t++) {
    if (t % 5000 === 0) tell((0.5 * t) / T);
    for (let k = 0; k < 3; k++) {
      p[k] = 0;
      n[k] = 0;
      for (let c = 0; c < 3; c++) {
        p[k] += positions[indices[t * 3 + c] * 3 + k] / 3;
        n[k] += normals[indices[t * 3 + c] * 3 + k] / 3;
      }
    }
    for (let i = 0; i < V; i++) {
      for (let k = 0; k < 3; k++) dir[k] = eyes[i][k] - p[k];
      const length = Math.hypot(dir[0], dir[1], dir[2]);
      for (let k = 0; k < 3; k++) dir[k] /= length;
      const dot = dir[0] * n[0] + dir[1] * n[1] + dir[2] * n[2];
      if (dot < 0.08 || blocked(p, dir)) continue;
      // Close to the outline the photo mixes object and background.
      const view = views[i];
      apply(view.P, p[0], p[1], p[2], q);
      const edge = sample(view.clear ?? view.sdf, view.width, view.height, q[0], q[1]);
      if (edge > 1.2) score[t * V + i] = dot * Math.min(1, edge / 4);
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
  // Next to a spot that something hides in a photo (a handle in front, say), a
  // small error in shape already picks up the wrong colour: avoid that photo there.
  let clear = score;
  for (let round = 0; round < 3; round++) {
    const next = Float32Array.from(clear);
    for (let t = 0; t < T; t++) {
      for (let k = 0; k < 3; k++) {
        const o = neighbour[t * 3 + k];
        if (o < 0) continue;
        for (let i = 0; i < V; i++) if (clear[t * V + i] && clear[o * V + i] < 0.02) next[t * V + i] = Math.min(next[t * V + i], 0.015);
      }
    }
    clear = next;
  }
  score.set(clear);
  for (let t = 0; t < T; t++) {
    let best = body ? 0.28 : 0.03; // anything below shows it too poorly
    for (let i = 0; i < V; i++) {
      if (score[t * V + i] > best) {
        best = score[t * V + i];
        label[t] = i;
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
        for (let k = 0; k < 3; k++) if (neighbour[t * 3 + k] >= 0 && label[neighbour[t * 3 + k]] === l) v += loyal;
        return v;
      };
      let best = label[t];
      let most = value(best);
      for (let k = 0; k < 3; k++) {
        const l = neighbour[t * 3 + k] >= 0 ? label[neighbour[t * 3 + k]] : -1;
        if (l < 0 || l === best || !(score[t * V + l] > (body ? 0.2 : 0))) continue;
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

  // Specks amid unseen surface are chance hits.
  const seen = new Uint8Array(T);
  for (let first = 0; first < T; first++) {
    if (seen[first] || label[first] < 0) continue;
    const part = [first];
    let lonely = false;
    seen[first] = 1;
    for (let k = 0; k < part.length; k++) {
      for (let c = 0; c < 3; c++) {
        const o = neighbour[part[k] * 3 + c];
        if (o < 0) continue;
        if (label[o] < 0) lonely = true;
        else if (!seen[o]) {
          seen[o] = 1;
          part.push(o);
        }
      }
    }
    if (lonely && part.length < Math.max(60, T / 1000)) for (const t of part) label[t] = -1;
  }

  // Average colour of each vertex over all photos that see it: the common
  // brightness to which the patches are matched, so that seams disappear.
  const sums = new Float32Array(N * 4);
  const squares = new Float32Array(N);
  const rgb = [0, 0, 0];
  const at = (vertex, view) => {
    apply(views[view].P, positions[vertex * 3], positions[vertex * 3 + 1], positions[vertex * 3 + 2], q);
    return q;
  };
  for (let t = 0; t < T; t++) {
    if (t % 5000 === 0) tell(0.55 + (0.25 * t) / T);
    if (label[t] < 0) continue;
    for (let i = 0; i < V; i++) {
      const w = score[t * V + i] ** 4;
      if (w < (body ? 0.0015 : 0.03)) continue;
      for (let c = 0; c < 3; c++) {
        const v = indices[t * 3 + c];
        at(v, i);
        readPhoto(views[i].tex, q[0], q[1], rgb);
        for (let k = 0; k < 3; k++) {
          sums[v * 4 + k] += w * rgb[k];
          squares[v] += (w * rgb[k] * rgb[k]) / 3;
        }
        sums[v * 4 + 3] += w;
      }
    }
  }

  // What a photo shows on a print is there in all photos; what shines or is seen through
  // clear glass changes. 1 = always the same.
  const steady = new Float32Array(N).fill(-1);
  for (let v = 0; v < N; v++) {
    const w = sums[v * 4 + 3];
    if (!w) continue;
    const mean = [0, 1, 2].reduce((s, k) => s + (sums[v * 4 + k] / w) ** 2, 0) / 3;
    steady[v] = Math.max(0, Math.min(1, 1.5 - Math.sqrt(Math.max(0, squares[v] / w - mean)) / 22));
  }

  // Something round looks about the same all round: where no photo shows it, the
  // colours go over from what is seen on one side to what is seen on the other, at the
  // same height.
  function rings() {
    const [RINGS, TURNS] = [80, 90];
    const sum = new Float64Array(2 * RINGS * TURNS * 4);
    const places = Array.from({ length: N }, (_, v) => placeOn(body, positions.subarray(v * 3, v * 3 + 3), normals.subarray(v * 3, v * 3 + 3)));
    const cell = (p) => ((p.inner ? RINGS : 0) + Math.min(RINGS - 1, Math.floor(p.ring * RINGS))) * TURNS + (Math.floor(p.turn * TURNS) % TURNS);
    places.forEach((p, v) => {
      if (!known[v] || !p) return;
      const at = cell(p) * 4;
      for (let k = 0; k < 3; k++) sum[at + k] += tone[v * 3 + k];
      sum[at + 3]++;
    });
    const colour = new Float32Array(2 * RINGS * TURNS * 3).fill(-1);
    for (let ring = 0; ring < 2 * RINGS; ring++) {
      const seen = [];
      for (let u = 0; u < TURNS; u++) if (sum[(ring * TURNS + u) * 4 + 3] > 0) seen.push(u);
      if (seen.length < 4) continue;
      for (let u = 0; u < TURNS; u++) {
        const mix = [0, 0, 0, 0];
        for (const o of seen) {
          const at = (ring * TURNS + o) * 4;
          const d = Math.min(Math.abs(o - u), TURNS - Math.abs(o - u));
          const w = 1 / (0.3 + d * d);
          for (let k = 0; k < 3; k++) mix[k] += (w * sum[at + k]) / sum[at + 3];
          mix[3] += w;
        }
        for (let k = 0; k < 3; k++) colour[(ring * TURNS + u) * 3 + k] = mix[k] / mix[3];
      }
    }
    // Rings nobody saw at all look like the next one.
    for (const half of [0, RINGS]) {
      for (let ring = half; ring < half + RINGS; ring++) {
        if (colour[ring * TURNS * 3] >= 0) continue;
        for (let d = 1; d < RINGS; d++) {
          const o = [ring - d, ring + d].find((r) => r >= half && r < half + RINGS && colour[r * TURNS * 3] >= 0 && sum.subarray(r * TURNS * 4, (r + 1) * TURNS * 4).some((x) => x));
          if (o === undefined) continue;
          colour.copyWithin(ring * TURNS * 3, o * TURNS * 3, (o + 1) * TURNS * 3);
          break;
        }
      }
    }
    places.forEach((p, v) => {
      if (known[v] || !p) return;
      const half = p.inner ? RINGS : 0;
      const [x, y] = [p.turn * TURNS - 0.5 + TURNS, Math.max(0, Math.min(RINGS - 1.001, p.ring * RINGS - 0.5))];
      const [u, r] = [Math.floor(x), Math.floor(y)];
      const [fu, fr] = [x - u, y - r];
      const at = (ring, turn, k) => colour[((half + ring) * TURNS + (turn % TURNS)) * 3 + k];
      if (at(r, u, 0) < 0 || at(r + 1, u, 0) < 0) return;
      for (let k = 0; k < 3; k++) tone[v * 3 + k] = (at(r, u, k) * (1 - fu) + at(r, u + 1, k) * fu) * (1 - fr) + (at(r + 1, u, k) * (1 - fu) + at(r + 1, u + 1, k) * fu) * fr;
      known[v] = 2;
    });
  }

  // Places no photo shows (the underside, say) take over the colours around them.
  const tone = new Float32Array(N * 3);
  const known = new Uint8Array(N);
  for (let v = 0; v < N; v++) {
    if (!sums[v * 4 + 3]) continue;
    known[v] = 1;
    for (let k = 0; k < 3; k++) tone[v * 3 + k] = sums[v * 4 + k] / sums[v * 4 + 3];
  }
  if (body) rings();
  for (;;) {
    const add = new Map();
    for (let e = 0; e < T * 3; e++) {
      const a = indices[e];
      const b = indices[e % 3 === 2 ? e - 2 : e + 1];
      for (const [x, y] of [[a, b], [b, a]]) {
        if (known[x] || !known[y]) continue;
        const sum = add.get(x) ?? [0, 0, 0, 0];
        for (let k = 0; k < 3; k++) sum[k] += tone[y * 3 + k];
        sum[3]++;
        add.set(x, sum);
      }
    }
    if (!add.size) break;
    for (const [v, sum] of add) {
      known[v] = 1;
      for (let k = 0; k < 3; k++) tone[v * 3 + k] = sum[k] / sum[3];
    }
  }

  // A loose piece of which no photo shows anything took no colour from anywhere. It is
  // none of the thing: outlines leave room for such phantoms behind what was seen.
  const some = known.some(Boolean);
  const real = (t) => !some || known[indices[t * 3]];

  // Patches.
  // Unseen surface has no photo to lie flat in: split it by direction, so that
  // floor and wall, for instance, do not end up on top of each other.
  const kind = Int16Array.from(label);
  for (let t = 0; t < T; t++) {
    if (label[t] >= 0) continue;
    const m = [0, 1, 2].map((k) => normals[indices[t * 3] * 3 + k] + normals[indices[t * 3 + 1] * 3 + k] + normals[indices[t * 3 + 2] * 3 + k]);
    const size = m.map(Math.abs);
    const axis = size.indexOf(Math.max(...size));
    kind[t] = -1 - axis * 2 - (m[axis] > 0 ? 1 : 0);
  }
  tell(0.85);
  const chartOf = new Int32Array(T).fill(-1);
  const charts = [];
  for (let first = 0; first < T; first++) {
    if (chartOf[first] >= 0 || !real(first)) continue;
    const id = charts.length;
    const triangles = [first];
    chartOf[first] = id;
    for (let k = 0; k < triangles.length; k++) {
      for (let c = 0; c < 3; c++) {
        const o = neighbour[triangles[k] * 3 + c];
        if (o >= 0 && chartOf[o] < 0 && kind[o] === kind[first]) {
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
  const outSteady = [];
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
          outSteady.push(steady[v] < 0 ? 0 : 255 * steady[v]);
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
    if (chart.view < 0) {
      // No photo: lay it out flat, small, and colour it by its corners alone.
      const facing = [0, 1, 2].map((k) => chart.vertices.reduce((sum, v) => sum + Math.abs(normals[v * 3 + k]), 0));
      const flat = [0, 1, 2].filter((k) => k !== facing.indexOf(Math.max(...facing)));
      const values = flat.map((k) => chart.vertices.map((v) => positions[v * 3 + k]));
      const low = values.map((list) => list.reduce((m, v) => Math.min(m, v), Infinity));
      const wide = values.map((list, d) => list.reduce((m, v) => Math.max(m, v), -Infinity) - low[d]);
      const density = Math.min(1 / step, 96 / Math.max(...wide, 1e-9));
      chart.vertices.forEach((v, l) => {
        for (let d = 0; d < 2; d++) chart.uv[l * 2 + d] = (values[d][l] - low[d]) * density;
        for (let k = 0; k < 3; k++) chart.delta[l * 3 + k] = tone[v * 3 + k];
      });
      chart.u0 = 0;
      chart.v0 = 0;
      chart.w = wide[0] * density;
      chart.h = wide[1] * density;
      continue;
    }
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
      for (let k = 0; k < 3; k++) chart.delta[l * 3 + k] = Math.max(-limit, Math.min(limit, sums[v * 4 + k] / w - rgb[k]));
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
  for (const chart of charts) {
    const xy = new Float32Array(chart.uv.length);
    const tex = views[chart.view]?.tex;
    const scale = (tex?.scale ?? 1) * shrink;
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
          if (!tex) rgb.fill(0);
          else readPhoto(tex, (px - chart.x) / scale + chart.u0, (py - chart.y) / scale + chart.v0, rgb);
          const o = (y * ATLAS_WIDTH + x) * 4;
          for (let k = 0; k < 3; k++) {
            atlas[o + k] = rgb[k] + wa * chart.delta[a * 3 + k] + wb * chart.delta[b * 3 + k] + wc * chart.delta[c * 3 + k];
          }
          atlas[o + 3] = 255;
        }
      }
    }
    // Triangles thinner than a pixel leave gaps: make sure every corner has colour.
    for (let l = 0; l < chart.vertices.length; l++) {
      const o = ((xy[l * 2 + 1] | 0) * ATLAS_WIDTH + (xy[l * 2] | 0)) * 4;
      if (atlas[o + 3]) continue;
      if (tex) readPhoto(tex, chart.uv[l * 2], chart.uv[l * 2 + 1], rgb);
      else rgb.fill(0);
      for (let k = 0; k < 3; k++) atlas[o + k] = rgb[k] + chart.delta[l * 3 + k];
      atlas[o + 3] = 255;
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
    indices: outIndices.slice(0, written),
    steady: Uint8Array.from(outSteady),
    atlas: { width: ATLAS_WIDTH, height, rgba: atlas },
  };
}
