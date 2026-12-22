// Measures how far away the surface is, the way two eyes do: a spot is compared
// with the photos taken just before and after, and the distance at which they
// agree is the right one. Finds hollows that no outline can show.

const AREA = 22000; // pixels of the largest picture compared
const PLANES = 64; // distances tried
const R = 3; // pixels around a spot that are compared with it

// Sums over (2R+1)² pixels around each pixel.
function box(src, w, h, tmp, out) {
  for (let y = 0; y < h; y++) {
    let sum = 0;
    const row = y * w;
    for (let x = 0; x < R; x++) sum += src[row + x];
    for (let x = 0; x < w; x++) {
      if (x + R < w) sum += src[row + x + R];
      tmp[row + x] = sum;
      if (x >= R) sum -= src[row + x - R];
    }
  }
  const column = new Float32Array(w);
  for (let y = 0; y < R; y++) for (let x = 0; x < w; x++) column[x] += tmp[y * w + x];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (y + R < h) column[x] += tmp[row + R * w + x];
      out[row + x] = column[x];
      if (y >= R) column[x] -= tmp[row - R * w + x];
    }
  }
}

function invert3(m) {
  const [a, b, c, , d, e, f, , g, h, i] = m;
  const A = e * i - f * h;
  const B = f * g - d * i;
  const C = d * h - e * g;
  const det = a * A + b * B + c * C;
  return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / det);
}

// Small brightness picture of the object, with its own projection matrix.
function shrink(view, factor) {
  const { tex } = view;
  const w = Math.max(8, Math.round((tex.width / tex.scale) * factor));
  const h = Math.max(8, Math.round((tex.height / tex.scale) * factor));
  const grey = new Float32Array(w * h);
  const inside = new Uint8Array(w * h);
  const cell = tex.scale / factor; // photo pixels per small pixel
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(tex.height - 1, Math.floor(y * cell));
    const y1 = Math.max(y0 + 1, Math.min(tex.height, Math.floor((y + 1) * cell)));
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(tex.width - 1, Math.floor(x * cell));
      const x1 = Math.max(x0 + 1, Math.min(tex.width, Math.floor((x + 1) * cell)));
      let sum = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const i = (yy * tex.width + xx) * 4;
          sum += 0.4 * tex.rgba[i] + 0.4 * tex.rgba[i + 1] + 0.2 * tex.rgba[i + 2];
        }
      }
      grey[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
      const u = Math.min(view.width - 1, Math.floor(tex.x + (x + 0.5) / factor));
      const v = Math.min(view.height - 1, Math.floor(tex.y + (y + 0.5) / factor));
      inside[y * w + x] = view.sdf[v * view.width + u] > 0 ? 1 : 0;
    }
  }
  const P = Float64Array.from(view.P);
  for (let k = 0; k < 4; k++) {
    P[k] = (view.P[k] - tex.x * view.P[8 + k]) * factor;
    P[4 + k] = (view.P[4 + k] - tex.y * view.P[8 + k]) * factor;
  }
  return { w, h, grey, inside, P, M: invert3(P), eye: view.eye };
}

// Distances (w of the projection) at which each pixel's ray is inside the hull.
function range({ w, h, inside, M, eye }, { field, size, origin, step }) {
  const [nx, ny, nz] = size;
  const first = new Float32Array(w * h);
  const last = new Float32Array(w * h);
  const centre = [0, 1, 2].map((k) => origin[k] + (size[k] * step) / 2);
  const reach = (Math.hypot(...size) * step) / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (!inside[p]) continue;
      const u = x + 0.5;
      const v = y + 0.5;
      const d = [M[0] * u + M[1] * v + M[2], M[3] * u + M[4] * v + M[5], M[6] * u + M[7] * v + M[8]];
      const length = Math.hypot(...d);
      const middle = ((centre[0] - eye[0]) * d[0] + (centre[1] - eye[1]) * d[1] + (centre[2] - eye[2]) * d[2]) / length;
      for (let s = middle - reach; s < middle + reach; s += step) {
        const t = s / length;
        const gx = Math.round((eye[0] + d[0] * t - origin[0]) / step);
        const gy = Math.round((eye[1] + d[1] * t - origin[1]) / step);
        const gz = Math.round((eye[2] + d[2] * t - origin[2]) / step);
        if (gx < 0 || gy < 0 || gz < 0 || gx >= nx || gy >= ny || gz >= nz) continue;
        if (field[gx + nx * (gy + ny * gz)] <= 0.5) continue;
        if (!first[p]) first[p] = t;
        last[p] = t;
      }
    }
  }
  return { first, last };
}

// How well picture `a` fits its neighbours at every distance: cost 0 (perfectly)
// to 1 (not at all), 2 = outside the hull.
function compare(a, pairs, near, far) {
  const { w, h, grey, inside, M, eye } = a;
  const n = w * h;
  const cost = new Float32Array(n * PLANES).fill(2);
  const make = () => new Float32Array(n);
  const [tmp, count, sa, saa, b, sb, sbb, sab, work] = Array.from({ length: 9 }, make);
  const own = Float32Array.from(grey, (g, i) => (inside[i] ? g - 128 : 0));
  box(Float32Array.from(inside), w, h, tmp, count);
  box(own, w, h, tmp, sa);
  box(own.map((g) => g * g), w, h, tmp, saa);
  const plane = (k) => near.low + ((far - near.low) * k) / (PLANES - 1);
  const sides = pairs.map(make);
  const used = pairs.map(make);
  const all = [];
  for (let p = 0; p < n; p++) if (inside[p]) all.push(p);
  const pixels = Int32Array.from(all);
  for (let k = 0; k < PLANES; k++) {
    const t = plane(k);
    const list = pixels.filter((p) => near.first[p] && t >= near.first[p] - near.margin && t <= near.last[p]);
    if (!list.length) continue;
    pairs.forEach((side, s) => {
      sides[s].fill(0);
      used[s].fill(0);
      for (const o of side) {
        const P = o.P;
        // Moving along a row moves linearly in the other picture as well.
        const c = [0, 1, 2].map((r) => P[r * 4] * eye[0] + P[r * 4 + 1] * eye[1] + P[r * 4 + 2] * eye[2] + P[r * 4 + 3]);
        const col = (j) => [0, 1, 2].map((r) => t * (P[r * 4] * M[j] + P[r * 4 + 1] * M[3 + j] + P[r * 4 + 2] * M[6 + j]));
        const [du, dv, d1] = [col(0), col(1), col(2)];
        const [ux, uy, uq] = du;
        const [vx, vy, vq] = dv;
        const [ox, oy, oq] = [0, 1, 2].map((r) => c[r] + d1[r]);
        const { grey: g, w: ow, h: oh } = o;
        for (let j = 0; j < pixels.length; j++) {
          const p = pixels[j];
          const y = (p / w) | 0;
          const u = p - y * w + 0.5;
          const v = y + 0.5;
          const q = oq + uq * u + vq * v;
          const X = (ox + ux * u + vx * v) / q - 0.5;
          const Y = (oy + uy * u + vy * v) / q - 0.5;
          b[p] = 0;
          if (!(X >= 0 && Y >= 0 && X < ow - 1 && Y < oh - 1)) continue;
          const xi = X | 0;
          const yi = Y | 0;
          const fx = X - xi;
          const fy = Y - yi;
          const i = yi * ow + xi;
          b[p] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + ow] * (1 - fx) + g[i + ow + 1] * fx) * fy - 128;
        }
        box(b, w, h, tmp, sb);
        for (let p = 0; p < n; p++) work[p] = b[p] * b[p];
        box(work, w, h, tmp, sbb);
        for (let p = 0; p < n; p++) work[p] = b[p] * own[p];
        box(work, w, h, tmp, sab);
        for (const p of list) {
          const m = count[p];
          const va = saa[p] - (sa[p] * sa[p]) / m + 12 * m; // flat areas prove nothing
          const vb = sbb[p] - (sb[p] * sb[p]) / m + 12 * m;
          sides[s][p] += (sab[p] - (sa[p] * sb[p]) / m) / Math.sqrt(va * vb);
          used[s][p]++;
        }
      }
    });
    for (const p of list) {
      // One side may be hidden by something in front.
      let best = -1;
      for (let s = 0; s < pairs.length; s++) if (used[s][p]) best = Math.max(best, sides[s][p] / used[s][p]);
      cost[p * PLANES + k] = Math.min(1, 1 - best);
    }
  }
  return { cost, plane };
}

// Neighbouring pixels should have similar distances, unless there is good reason
// ("semi-global matching" along four directions).
function settle({ w, h, inside }, cost) {
  const total = new Float32Array(cost.length);
  const small = 0.06;
  const large = 0.5;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const path = new Float32Array(cost.length);
    const lowest = new Float32Array(w * h);
    for (let yy = 0; yy < h; yy++) {
      const y = dy < 0 ? h - 1 - yy : yy;
      for (let xx = 0; xx < w; xx++) {
        const x = dx < 0 ? w - 1 - xx : xx;
        const p = y * w + x;
        if (!inside[p]) continue;
        const at = p * PLANES;
        const px = x - dx;
        const py = y - dy;
        const o = py * w + px;
        const has = px >= 0 && py >= 0 && px < w && py < h && inside[o];
        const from = o * PLANES;
        const low = has ? lowest[o] : 0;
        let min = Infinity;
        for (let k = 0; k < PLANES; k++) {
          let v = cost[at + k];
          if (has) {
            let best = Math.min(path[from + k], low + large);
            if (k > 0 && path[from + k - 1] + small < best) best = path[from + k - 1] + small;
            if (k < PLANES - 1 && path[from + k + 1] + small < best) best = path[from + k + 1] + small;
            v += best - low;
          }
          path[at + k] = v;
          total[at + k] += v;
          if (v < min) min = v;
        }
        lowest[p] = min;
      }
    }
  }
  return total;
}

// Neighbours up to about 30° away on either side.
const reachOf = (n) => Math.max(1, Math.min(2, Math.floor(n / 12)));

// Distances for some of the photos. pictures: [[picture]] by round;
// chosen: [[round, photo]]. Can run in another worker.
export function measure({ pictures, grid, chosen }) {
  return chosen.map(([r, i]) => {
    const small = pictures[r];
    const n = small.length;
    const a = small[i];
    const { first, last } = range(a, grid);
    let low = Infinity;
    let high = 0;
    for (let p = 0; p < first.length; p++) {
      if (!first[p]) continue;
      low = Math.min(low, first[p]);
      high = Math.max(high, last[p]);
    }
    if (!(high > low)) return null;
    const side = (sign) => Array.from({ length: reachOf(n) }, (_, k) => small[(i + sign * (k + 1) + n) % n]);
    const { cost, plane } = compare(a, [side(1), side(-1)], { first, last, low, margin: 1.5 * grid.step }, high);
    const total = settle(a, cost);
    const depth = new Float32Array(a.w * a.h);
    const sure = new Float32Array(a.w * a.h);
    for (let p = 0; p < depth.length; p++) {
      if (!first[p]) continue;
      let k = 0;
      for (let j = 1; j < PLANES; j++) if (total[p * PLANES + j] < total[p * PLANES + k]) k = j;
      const c = cost[p * PLANES + k];
      if (c > 0.45) continue;
      let shift = 0;
      if (k > 0 && k < PLANES - 1) {
        const [l, m, h] = [total[p * PLANES + k - 1], total[p * PLANES + k], total[p * PLANES + k + 1]];
        if (l < 8 && h < 8) shift = Math.max(-0.5, Math.min(0.5, (l - h) / (2 * (l - 2 * m + h) || 1)));
      }
      depth[p] = plane(k + shift);
      sure[p] = 1 - c;
    }
    return { r, i, depth, sure, spacing: plane(1) - plane(0) };
  });
}

// rounds: [[view]], each a full turn in order; views have P, eye, sdf, tex.
// Takes out of the grid what the photos show to be empty. `helpers`: functions
// that do the work of measure() elsewhere and return a promise.
export async function deepen(rounds, grid, helpers = []) {
  const { field, size, origin, step } = grid;
  const [nx, ny, nz] = size;
  const pictures = rounds.map((views) => {
    const largest = Math.max(...views.map((v) => (v.tex.width * v.tex.height) / v.tex.scale ** 2));
    return views.map((v) => shrink(v, Math.min(1, Math.sqrt(AREA / largest))));
  });
  // Of many photos, every other one is enough.
  const every = pictures.map((p) => (p.length >= 24 ? 2 : 1));
  const all = pictures.flatMap((list, r) => list.map((_, i) => [r, i]).filter(([, i]) => i % every[r] === 0));
  const shares = Array.from({ length: helpers.length + 1 }, (_, k) => all.filter((_, i) => i % (helpers.length + 1) === k));
  const jobs = shares.map((chosen) => ({ pictures, grid, chosen }));
  const away = helpers.map((help, k) => help(jobs[k + 1]).catch(() => null));
  const found = measure(jobs[0]);
  for (const [k, promise] of away.entries()) found.push(...((await promise) ?? measure(jobs[k + 1])));

  const maps = [];
  for (const [r, small] of pictures.entries()) {
    const n = small.length;
    const own = small.map((a, i) => {
      const m = found.find((f) => f && f.r === r && f.i === i);
      return m ? { ...a, ...m } : null;
    });
    // Only believe what a neighbouring photo measures as well.
    const checked = own.map((a, i) => {
      if (!a) return null;
      const good = new Float32Array(a.depth.length);
      for (let y = 0; y < a.h; y++) {
        for (let x = 0; x < a.w; x++) {
          const p = y * a.w + x;
          const t = a.depth[p];
          if (!t) continue;
          const X = [0, 1, 2].map((k) => a.eye[k] + t * (a.M[k * 3] * (x + 0.5) + a.M[k * 3 + 1] * (y + 0.5) + a.M[k * 3 + 2]));
          for (const s of [-2, -1, 1, 2].map((k) => k * every[r])) {
            const o = own[(i + s + 2 * n) % n];
            if (!o) continue;
            const { P } = o;
            const w = P[8] * X[0] + P[9] * X[1] + P[10] * X[2] + P[11];
            const u = Math.floor((P[0] * X[0] + P[1] * X[1] + P[2] * X[2] + P[3]) / w);
            const v = Math.floor((P[4] * X[0] + P[5] * X[1] + P[6] * X[2] + P[7]) / w);
            if (u < 0 || v < 0 || u >= o.w || v >= o.h) continue;
            const other = o.depth[v * o.w + u];
            if (other && Math.abs(other - w) < 2 * a.spacing) good[p]++;
          }
        }
      }
      return { ...a, good };
    });
    maps.push(...checked.filter(Boolean));
  }

  // Every photo votes on every point: in front of what it sees there is nothing.
  const thick = 3 * step;
  const value = new Float32Array(field.length).fill(1);
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const at = x + nx * (y + ny * z);
        if (!field[at]) continue;
        const X = origin[0] + x * step;
        const Y = origin[1] + y * step;
        const Z = origin[2] + z * step;
        let sum = 0;
        let weight = 0;
        let voters = 0;
        for (const { P, w, h, depth, sure, good } of maps) {
          const t = P[8] * X + P[9] * Y + P[10] * Z + P[11];
          const u = Math.floor((P[0] * X + P[1] * Y + P[2] * Z + P[3]) / t);
          const v = Math.floor((P[4] * X + P[5] * Y + P[6] * Z + P[7]) / t);
          if (u < 0 || v < 0 || u >= w || v >= h) continue;
          const p = v * w + u;
          if (good[p] < 2) continue;
          const behind = (t - depth[p]) / thick;
          if (behind > 1) continue; // hidden: this photo cannot tell
          sum += sure[p] * Math.max(-1, behind);
          weight += sure[p];
          voters++;
        }
        if (voters >= 2) value[at] = 0.5 + (0.5 * sum) / weight + 0.1;
      }
    }
  }
  const stride = [1, nx, nx * ny];
  for (const d of stride) {
    const before = Float32Array.from(value);
    for (let i = d; i < value.length - d; i++) if (field[i]) value[i] = (before[i - d] + 2 * before[i] + before[i + d]) / 4;
  }

  // Shallow dents are errors of measurement, the outline knows better there. Only
  // hollows that reach some layers deep count, with their surroundings.
  const spread = (set, count, grow) => {
    let now = set;
    for (let k = 0; k < count; k++) {
      const next = Uint8Array.from(now);
      for (let i = stride[2]; i < now.length - stride[2]; i++) {
        if (now[i] === (grow ? 1 : 0)) continue;
        for (const d of stride) if (now[i - d] === (grow ? 1 : 0) || now[i + d] === (grow ? 1 : 0)) next[i] = grow ? 1 : 0;
      }
      now = next;
    }
    return now;
  };
  const solid = Uint8Array.from(field, (v) => (v > 0.5 ? 1 : 0));
  const deep = spread(solid, 4, false);
  const empty = value.map((v) => (v <= 0.5 ? 1 : 0));
  const core = spread(Uint8Array.from(empty), 1, false); // no hair-thin cracks
  // Scraps, as in the plain inside of a cup, are no hollows either.
  const enough = solid.reduce((a, v) => a + v, 0) * 0.012;
  const hollow = new Uint8Array(core.length);
  const visited = new Uint8Array(core.length);
  for (let start = 0; start < core.length; start++) {
    if (!core[start] || visited[start]) continue;
    const part = [start];
    let reaches = false;
    visited[start] = 1;
    for (let k = 0; k < part.length; k++) {
      if (deep[part[k]]) reaches = true;
      for (const d of stride) {
        for (const o of [part[k] - d, part[k] + d]) {
          if (!core[o] || visited[o]) continue;
          visited[o] = 1;
          part.push(o);
        }
      }
    }
    if (reaches && part.length >= enough) for (const i of part) hollow[i] = 1;
  }
  const wanted = spread(hollow, 2, true);
  let removed = 0;
  for (let i = 0; i < field.length; i++) {
    if (!wanted[i] || value[i] >= field[i]) continue;
    if (value[i] <= 0.5 && field[i] > 0.5) removed++;
    field[i] = Math.max(0, value[i]);
  }
  return { removed };
}
