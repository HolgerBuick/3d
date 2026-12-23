// Glasses, bottles, tins, bowls: things turned around an axis. Their surface often
// shines or lets the light through, so that comparing photos measures nonsense (a
// reflection looks like a spot far behind the surface). But their outlines are
// reliable, and an axis with one radius per height explains them all.
import { apply } from './geometry.js';
import { sample, signedDistance } from './calibrate.js';

const LAYERS = 160;
const AROUND = 24; // points per ring
const LENIENT = 0.35; // share of outlines that may be wrong at a height
const turn = Array.from({ length: AROUND }, (_, k) => [Math.cos((2 * Math.PI * k) / AROUND), Math.sin((2 * Math.PI * k) / AROUND)]);

// Axis: { x, z, a, b } = the point (x + a * y, y, z + b * y) at every height y.
// How far the object reaches to both sides of the axis, for every photo and height;
// 0 where the photo shows nothing on the axis. That it is seen from close by is
// allowed for. Returns [{ dx, dz, left, right }], (dx, dz) pointing to the right.
function edges(views, { x, z, a, b }, heights, reach) {
  const q = [0, 0, 0];
  const pace = reach / 40;
  return views.map((v) => {
    const [ex, ez] = [v.eye[0] - x, v.eye[2] - z];
    const far = Math.hypot(ex, ez) || 1;
    const [dx, dz] = [ez / far, -ex / far];
    const left = new Float32Array(heights.length);
    const right = new Float32Array(heights.length);
    heights.forEach((y, k) => {
      const [cx, cz] = [x + a * y, z + b * y];
      const value = (e) => {
        apply(v.P, cx + e * dx, y - e * (a * dx + b * dz), cz + e * dz, q);
        if (!(q[2] > 0 && q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height)) return NaN;
        return sample(v.sdf, v.width, v.height, q[0], q[1]);
      };
      const first = value(0);
      if (!(first > 0)) return;
      for (const [side, list] of [[-1, left], [1, right]]) {
        let last = first;
        let e = 0;
        for (;;) {
          e += pace;
          const now = value(side * e);
          if (Number.isNaN(now) || e > 0.8 * reach) {
            e = NaN; // reaches out of the picture, or is no object at all
            break;
          }
          if (now <= 0) {
            e -= (pace * now) / (now - last);
            break;
          }
          last = now;
        }
        list[k] = e / Math.sqrt(1 + (e / far) ** 2);
      }
      if (Number.isNaN(left[k] + right[k])) left[k] = right[k] = 0;
    });
    return { dx, dz, left, right };
  });
}

// One radius per height from the edges of all photos.
function profile(sides) {
  return Array.from(sides[0].left, (_, k) => {
    const seen = sides.flatMap(({ left, right }) => (left[k] ? [left[k], right[k]] : [])).sort((p, q) => p - q);
    const at = (share) => seen[Math.floor(share * (seen.length - 1))];
    const share = seen.length / 2 / sides.length;
    // The clear neck of a bottle is often taken for background. A few photos that do
    // show something here are right if they agree about it.
    if (share < 0.5 && (seen.length < 6 || share < 0.1 || at(0.8) - at(0.2) > 0.25 * at(0.5))) return 0;
    return at(LENIENT);
  });
}

// Moves the axis to where left and right agree best; whatever stands out (a handle,
// background) is left out. Returns the better axis.
function straighten(axis, sides, heights, radii) {
  const A = new Float64Array(16);
  const g = new Float64Array(4);
  sides.forEach(({ dx, dz, left, right }) => {
    heights.forEach((y, k) => {
      const r = radii[k];
      if (!r || !left[k]) return;
      const [l, m] = [left[k] - r, right[k] - r];
      const ok = 0.2 * r;
      // Both sides good: halfway. One only: that one alone.
      const good = [Math.abs(l) < ok, Math.abs(m) < ok];
      if (!good[0] && !good[1]) return;
      const off = good[0] && good[1] ? (m - l) / 2 : good[1] ? m : -l;
      const w = good[0] && good[1] ? 1 : 0.2;
      const row = [dx, dz, dx * y, dz * y];
      for (let i = 0; i < 4; i++) {
        g[i] += w * row[i] * off;
        for (let j = 0; j < 4; j++) A[i * 4 + j] += w * row[i] * row[j];
      }
    });
  });
  // Things stand upright, unless the photos say otherwise.
  const size = heights.at(-1) - heights[0];
  const total = A[0] + A[5];
  for (const [i, stiff] of [[0, 1e-4], [1, 1e-4], [2, 0.003 * size * size], [3, 0.003 * size * size]]) A[i * 5] += stiff * total + 1e-12;
  g[2] -= 0.003 * size * size * total * axis.a;
  g[3] -= 0.003 * size * size * total * axis.b;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const f = A[j * 4 + i] / A[i * 5];
      for (let k = i; k < 4; k++) A[j * 4 + k] -= f * A[i * 4 + k];
      g[j] -= f * g[i];
    }
  }
  const d = [0, 0, 0, 0];
  for (let i = 3; i >= 0; i--) d[i] = (g[i] - [0, 1, 2, 3].slice(i + 1).reduce((s, k) => s + A[i * 4 + k] * d[k], 0)) / A[i * 5];
  return { x: axis.x + d[0], z: axis.z + d[1], a: axis.a + d[2], b: axis.b + d[3] };
}

// Which pixels of a photo the turned body covers, at 1/S of its size.
function shadow(v, { x, z, a, b }, heights, radii, S) {
  const w = Math.floor(v.width / S);
  const h = Math.floor(v.height / S);
  const on = new Uint8Array(w * h);
  const q = [0, 0, 0];
  const ring = (k) => turn.map(([c, s]) => {
    const [y, r] = [heights[k], radii[k]];
    apply(v.P, x + a * y + r * c, y - a * r * c - b * r * s, z + b * y + r * s, q);
    return [q[0] / S, q[1] / S];
  });
  // Each ring and the bands to the next one are filled as polygons.
  const fill = (points) => {
    let top = Infinity;
    let bottom = -Infinity;
    for (const p of points) {
      top = Math.min(top, p[1]);
      bottom = Math.max(bottom, p[1]);
    }
    for (let row = Math.max(0, Math.ceil(top - 0.5)); row <= Math.min(h - 1, bottom - 0.5); row++) {
      let left = Infinity;
      let right = -Infinity;
      for (let i = 0; i < points.length; i++) {
        const [p, o] = [points[i], points[(i + 1) % points.length]];
        if (p[1] > row + 0.5 === o[1] > row + 0.5) continue;
        const X = p[0] + ((row + 0.5 - p[1]) * (o[0] - p[0])) / (o[1] - p[1]);
        left = Math.min(left, X);
        right = Math.max(right, X);
      }
      for (let X = Math.max(0, Math.ceil(left - 0.5)); X <= Math.min(w - 1, right - 0.5); X++) on[row * w + X] = 1;
    }
  };
  let last = null;
  for (let k = 0; k < heights.length; k++) {
    if (!(radii[k] > 0)) {
      last = null;
      continue;
    }
    const now = ring(k);
    fill(now);
    if (last) for (let i = 0; i < AROUND; i++) fill([last[i], last[(i + 1) % AROUND], now[(i + 1) % AROUND], now[i]]);
    last = now;
  }
  return { on, w, h };
}

// How far the body fails to explain an outline: share covered, and what stands out on
// both sides of the axis at once (a handle stands out on one side only).
function judge(v, axis, heights, radii, S = 2) {
  const { on, w, h } = shadow(v, axis, heights, radii, S);
  const outline = v.clear ?? v.sdf;
  const at = (y) => apply(v.P, axis.x + axis.a * y, y, axis.z + axis.b * y, []);
  const [p, o] = [at(heights[0]), at(heights.at(-1))];
  const along = [o[0] - p[0], o[1] - p[1]];
  const length = Math.hypot(...along) || 1;
  const BINS = 48;
  const sides = [new Float32Array(BINS), new Float32Array(BINS)];
  let covered = 0;
  let all = 0;
  let beyond = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = outline[(S * y + (S >> 1)) * v.width + S * x + (S >> 1)] > 0;
      const here = on[y * w + x];
      if (here && !inside) beyond++;
      if (!inside) continue;
      all++;
      if (here) {
        covered++;
        continue;
      }
      const [dx, dy] = [S * (x + 0.5) - p[0], S * (y + 0.5) - p[1]];
      const t = (dx * along[0] + dy * along[1]) / length / length;
      sides[dx * along[1] - dy * along[0] > 0 ? 1 : 0][Math.max(0, Math.min(BINS - 1, Math.floor(t * BINS)))]++;
    }
  }
  let both = 0;
  for (let k = 0; k < BINS; k++) both += Math.min(sides[0][k], sides[1][k]);
  return { on, w, h, share: covered / Math.max(1, all), both: (2 * both) / Math.max(1, all), beyond: beyond / Math.max(1, all) };
}

const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
const selection = (list, count) => (list.length <= count ? list : Array.from({ length: count }, (_, k) => list[Math.floor((k * list.length) / count)]));

// The longest run of heights where there is something.
function longest(radii) {
  let best = [0, 0];
  for (let from = 0; from < radii.length; from++) {
    if (!(radii[from] > 0)) continue;
    let to = from;
    while (to < radii.length && radii[to] > 0) to++;
    if (to - from > best[1] - best[0]) best = [from, to];
    from = to;
  }
  return best;
}

// Outlines without holes; a label left out by mistake would mislead the search.
function filled(v) {
  const { width: w, height: h } = v;
  const outside = new Uint8Array(w * h);
  const list = [];
  const visit = (p) => {
    if (outside[p] || v.sdf[p] > 0) return;
    outside[p] = 1;
    list.push(p);
  };
  for (let x = 0; x < w; x++) for (const y of [0, h - 1]) visit(y * w + x);
  for (let y = 0; y < h; y++) for (const x of [0, w - 1]) visit(y * w + x);
  for (let k = 0; k < list.length; k++) {
    const p = list[k];
    if (p % w) visit(p - 1);
    if ((p + 1) % w) visit(p + 1);
    if (p >= w) visit(p - w);
    if (p < w * (h - 1)) visit(p + w);
  }
  let holes = 0;
  const mask = outside.map((o, p) => {
    if (!o && v.sdf[p] <= 0) holes++;
    return o ? 0 : 1;
  });
  return holes ? { ...v, sdf: signedDistance(mask, w, h), clear: undefined } : v;
}

// Is the object such a body? views: as for carve(), at the origin; reach: nothing is
// further away from it. Returns { axis, heights, radii, shadows, share, both, beyond }
// or null.
export function turnedBody(all, reach) {
  const views = all.map(filled);
  const levels = (from, to, count) => Array.from({ length: count }, (_, k) => from + ((k + 0.5) / count) * (to - from));
  const some = selection(views, 14);
  // The better part of the photos counts: some outlines are always wrong.
  const match = (axis, heights) => {
    const radii = profile(edges(some, axis, heights, reach));
    if (radii.filter((r) => r > 0).length < 3) return 0;
    const fits = some.map((v) => judge(v, axis, heights, radii, 6)).map((j) => (j.share - j.both) / (1 + j.beyond)).sort((p, q) => q - p);
    const good = fits.slice(0, Math.ceil(0.7 * fits.length));
    return good.reduce((s, x) => s + x, 0) / good.length;
  };
  const settle = (axis, heights) => {
    let best = { axis, value: match(axis, heights) };
    for (let k = 0, now = axis; k < 8; k++) {
      const sides = edges(views, now, heights, reach);
      now = straighten(now, sides, heights, profile(sides));
      if (!Object.values(now).every(Number.isFinite) || Math.hypot(now.a, now.b) > 0.5 || Math.hypot(now.x, now.z) > reach) break;
      const value = match(now, heights);
      if (value > best.value) best = { axis: now, value };
    }
    return best;
  };
  const coarse = levels(-reach, reach, 30);
  const starts = [];
  for (let i = -3; i <= 3; i++) {
    for (let k = -3; k <= 3; k++) {
      const axis = { x: (i * reach) / 6, z: (k * reach) / 6, a: 0, b: 0 };
      starts.push({ axis, value: match(axis, coarse) });
    }
  }
  starts.sort((p, q) => q.value - p.value);
  let best = starts.slice(0, 5).map((o) => settle(o.axis, coarse)).sort((p, q) => q.value - p.value)[0];
  if (!best.value) return null;
  // Now only as high as the object is.
  const radiiAt = (heights) => profile(edges(views, best.axis, heights, reach));
  const range = (heights) => {
    const filled = radiiAt(heights).flatMap((r, k) => (r > 0 ? [heights[k]] : []));
    const step = heights[1] - heights[0];
    return filled.length ? [filled[0] - step, filled.at(-1) + step] : null;
  };
  let ends = range(coarse);
  if (!ends) return null;
  best = settle(best.axis, levels(...ends, 40));
  ends = range(levels(...ends, 40));
  if (!ends) return null;
  const { axis } = best;
  let heights = levels(...ends, LAYERS);
  let radii = radiiAt(heights);

  // Seen from above, a flat end looks the same with a cone on it. Whatever can go
  // without the outlines missing it was never there.
  // The same goes for background above it that few photos have in their outlines.
  let [from, to] = longest(radii);
  if (to - from < 8) return null;
  const worth = (from, to) => views.reduce((sum, v) => {
    const { share, beyond } = judge(v, axis, heights.slice(from, to), radii.slice(from, to), 4);
    return sum + share - 0.08 * Math.min(1, beyond);
  }, 0) / views.length;
  const shorten = (test) => {
    let best = { k: 0, value: test(0) };
    const pace = Math.max(1, Math.round((to - from) / 40));
    for (let k = pace; k < 0.6 * (to - from); k += pace) {
      const value = test(k);
      if (value > best.value - 0.003) best = { k, value: Math.max(value, best.value) };
      else if (value < best.value - 0.15) break;
    }
    return best.k;
  };
  to -= shorten((k) => worth(from, to - k));
  from += shorten((k) => worth(from + k, to));
  heights = heights.slice(from, to);
  radii = radii.slice(from, to);
  const shadows = views.map((v) => judge(v, axis, heights, radii));
  // How exactly the edges agree with one radius per height, on the better side.
  const off = median(edges(views, axis, heights, reach).map(({ left, right }) => {
    const list = radii.flatMap((r, k) => (left[k] ? [Math.min(Math.abs(left[k] - r), Math.abs(right[k] - r)) / r] : []));
    return list.length ? median(list) : 1;
  }));
  const witnesses = shadows.filter((s) => s.share > 0.88 && s.beyond < 0.12 && s.both < 0.06).length;
  return { axis, heights, radii, shadows, witnesses, off, share: median(shadows.map((s) => s.share)), both: median(shadows.map((s) => s.both)), beyond: median(shadows.map((s) => s.beyond)) };
}

// Round enough to build on? views: number of photos; spread: degrees they cover.
export const isRound = (body, views, spread) => !!body && spread > 25 && body.off < 0.03 && body.both < 0.04 && body.witnesses >= Math.max(4, 0.3 * views);

// Distance to the body's surface, positive inside: how far a point is from the axis
// and between which heights decides.
function distance({ axis, heights, radii }, X, Y, Z) {
  const pace = heights[1] - heights[0];
  // Heights are counted along the axis.
  const y = Y + axis.a * (X - axis.x - axis.a * Y) + axis.b * (Z - axis.z - axis.b * Y);
  const r = Math.hypot(X - axis.x - axis.a * y, Z - axis.z - axis.b * y);
  const k = (y - heights[0]) / pace;
  const i = Math.max(0, Math.min(heights.length - 2, Math.floor(k)));
  const f = Math.max(0, Math.min(1, k - i));
  const wall = radii[i] * (1 - f) + radii[i + 1] * f;
  const slope = (radii[i + 1] - radii[i]) / pace;
  const side = (wall - r) / Math.sqrt(1 + Math.min(9, slope * slope));
  return { y, r, wall, inside: Math.min(side, (k + 0.5) * pace, (heights.length - 0.5 - k) * pace) };
}

// A handle: something flat that stands out to one side, square to the surface. Looks
// for the direction in which most photos show something next to the body. Returns
// { c, s, field, wide, high, low, pace } (field: distance to its edge in cells), or null.
function handle(body, views) {
  const { axis, heights, radii, shadows } = body;
  const most = Math.max(...radii);
  const pace = most / 40;
  const wide = 72; // cells outwards from the axis
  const low = heights[0];
  const high = Math.ceil((heights.at(-1) - low) / pace);
  const wall = (y) => radii[Math.max(0, Math.min(radii.length - 1, Math.round((y - low) / (heights[1] - heights[0]))))];
  const q = [0, 0, 0];
  const look = (angle, every) => {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const share = new Float32Array(wide * high);
    let sum = 0;
    for (let j = 0; j < high; j += every) {
      const y = low + (j + 0.5) * pace;
      const from = wall(y);
      for (let i = 0; i < wide; i += every) {
        const r = (i + 0.5) * pace;
        if (r < from + 0.03 * most) continue;
        let yes = 0;
        let no = 0;
        views.forEach((v, k) => {
          apply(v.P, axis.x + axis.a * y + r * c, y - r * (axis.a * c + axis.b * s), axis.z + axis.b * y + r * s, q);
          const [u, w] = [q[0] | 0, q[1] | 0];
          if (!(q[2] > 0 && q[0] >= 0 && q[1] >= 0 && u < v.width && w < v.height)) return;
          const { on, w: sw, h: sh } = shadows[k];
          if (on[Math.min(sh - 1, w >> 1) * sw + Math.min(sw - 1, u >> 1)]) return;
          if ((v.clear ?? v.sdf)[w * v.width + u] > 0) yes++;
          else no++;
        });
        if (yes < Math.max(3, 0.12 * views.length) || yes < 0.38 * (yes + no)) continue;
        share[j * wide + i] = yes / (yes + no);
        sum += share[j * wide + i];
      }
    }
    return { angle, c, s, share, sum };
  };
  let best = null;
  for (let k = 0; k < 48; k++) {
    const now = look((k * Math.PI) / 24, 4);
    if (!best || now.sum > best.sum) best = now;
  }
  if (!best.sum) return null;
  const about = best.angle;
  best = null;
  for (let k = -3; k <= 3; k++) {
    const now = look(about + (k * Math.PI) / 72, 2);
    if (!best || now.sum > best.sum) best = now;
  }
  best = look(best.angle, 1);
  // The largest piece; it has to stand out properly, or it is only inexact outlines.
  const on = best.share.map((v) => (v > 0 ? 1 : 0));
  const seen = new Uint8Array(on.length);
  let piece = [];
  for (let start = 0; start < on.length; start++) {
    if (!on[start] || seen[start]) continue;
    const part = [start];
    seen[start] = 1;
    for (let k = 0; k < part.length; k++) {
      const p = part[k];
      for (const o of [p - wide, p + wide, p % wide ? p - 1 : -1, (p + 1) % wide ? p + 1 : -1]) {
        if (!on[o] || seen[o]) continue;
        seen[o] = 1;
        part.push(o);
      }
    }
    if (part.length > piece.length) piece = part;
  }
  let [out, bottom, top] = [0, high, 0];
  let touches = 0;
  const mask = new Uint8Array(on.length);
  for (const p of piece) {
    const [i, j] = [p % wide, (p / wide) | 0];
    const gap = (i + 0.5) * pace - wall(low + (j + 0.5) * pace);
    out = Math.max(out, gap);
    if (gap < 0.12 * most) touches++;
    bottom = Math.min(bottom, j);
    top = Math.max(top, j);
    mask[p] = 1;
  }
  if (out < 0.22 * most || touches < 2 || top - bottom < 0.35 * high || out > 1.1 * most) return null;
  // Close the gap to the body.
  for (let j = 0; j < high; j++) {
    const edge = wall(low + (j + 0.5) * pace) / pace;
    const near = mask.subarray(j * wide, (j + 1) * wide).findIndex((v) => v);
    if (near >= 0 && near - edge < 0.12 * 40) for (let i = Math.max(0, Math.floor(edge) - 3); i < near; i++) mask[j * wide + i] = 1;
  }
  return { ...best, field: signedDistance(mask, wide, high), wide, high, low, pace };
}

// Fills a grid with the body and its handle, if it has one.
export function shape(body, { field, size, origin, step }, views) {
  const [nx, ny, nz] = size;
  const grip = handle(body, views);
  const thick = 0.085 * Math.max(...body.radii);
  const { axis } = body;
  for (let z = 0, i = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++, i++) {
        if (x < 2 || y < 2 || z < 2 || x > nx - 3 || y > ny - 3 || z > nz - 3) continue;
        const X = origin[0] + x * step;
        const Y = origin[1] + y * step;
        const Z = origin[2] + z * step;
        const at = distance(body, X, Y, Z);
        let { inside } = at;
        if (grip) {
          const [dx, dz] = [X - axis.x - axis.a * at.y, Z - axis.z - axis.b * at.y];
          const u = (dx * grip.c + dz * grip.s) / grip.pace;
          const v = (at.y - grip.low) / grip.pace;
          if (u > 0 && u < grip.wide - 1 && v > 0 && v < grip.high - 1) {
            const flat = sample(grip.field, grip.wide, grip.high, u, v) * grip.pace;
            inside = Math.max(inside, Math.min(flat, thick - Math.abs(dx * grip.s - dz * grip.c)));
          }
        }
        field[i] = Math.max(0, Math.min(1, 0.5 + inside / (2 * step)));
      }
    }
  }
  return { handle: !!grip };
}

// Does light pass through it? Then the colour just inside its edge follows the colour
// just outside, whatever stands behind. Returns how closely, -1 to 1.
export function clearness({ axis, heights, radii }, views) {
  const q = [0, 0, 0];
  const pick = (v, X, Y, Z) => {
    apply(v.P, X, Y, Z, q);
    const [u, w] = [q[0] | 0, q[1] | 0];
    if (!(q[2] > 0 && u >= 3 && w >= 3 && u < v.width - 3 && w < v.height - 3)) return null;
    const c = [0, 0, 0];
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) for (let k = 0; k < 3; k++) c[k] += v.rgba[((w + y) * v.width + u + x) * 4 + k] / 25;
    return c;
  };
  let [ab, aa, bb] = [0, 0, 0];
  for (let k = 4; k < heights.length - 4; k += 4) {
    const [y, r] = [heights[k], radii[k]];
    const [cx, cz] = [axis.x + axis.a * y, axis.z + axis.b * y];
    const pairs = views.flatMap((v) => {
      if (!v.rgba) return [];
      const [ex, ez] = [v.eye[0] - cx, v.eye[2] - cz];
      const far = Math.hypot(ex, ez);
      const at = (e) => pick(v, cx + (e * ez) / far, y, cz - (e * ex) / far);
      return [-r, r].map((e) => [at(0.7 * e), at(1.2 * e)]).filter(([a, b]) => a && b);
    });
    if (pairs.length < 8) continue;
    for (let c = 0; c < 3; c++) {
      const [ma, mb] = [0, 1].map((i) => pairs.reduce((s, p) => s + p[i][c], 0) / pairs.length);
      for (const [a, b] of pairs) {
        ab += (a[c] - ma) * (b[c] - mb);
        aa += (a[c] - ma) ** 2;
        bb += (b[c] - mb) ** 2;
      }
    }
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

// For texture.js: where on the body a spot is: { ring (0 to 1 from bottom to top), turn
// (0 to 1 around), inner }, or null for a handle.
export function placeOn(body, [X, Y, Z], [a, b, c]) {
  const { y, r, wall } = distance(body, X, Y, Z);
  const most = Math.max(...body.radii);
  if (r > wall + 0.06 * most) return null;
  const [dx, dz] = [X - body.axis.x - body.axis.a * y, Z - body.axis.z - body.axis.b * y];
  const outwards = a * dx + c * dz;
  return {
    ring: Math.max(0, Math.min(1, (y - body.heights[0]) / (body.heights.at(-1) - body.heights[0]))),
    turn: Math.atan2(dz, dx) / (2 * Math.PI) + 0.5,
    inner: r < wall - 0.02 * most && (outwards < 0 || (b > 0.7 && r < 0.9 * wall)),
  };
}

// How much of the upper inside a second grid has as empty: 0 = solid, 1 = open.
export function openness(body, { field, size, origin, step }) {
  const [nx, ny] = size;
  let empty = 0;
  let all = 0;
  const { heights } = body;
  const top = heights.at(-1);
  const tall = top - heights[0];
  for (let i = 0; i < field.length; i++) {
    const { y, r, wall } = distance(body, origin[0] + (i % nx) * step, origin[1] + (((i / nx) | 0) % ny) * step, origin[2] + ((i / nx / ny) | 0) * step);
    if (y > top - 2 * step || y < top - 0.3 * tall || r > 0.7 * wall) continue;
    all++;
    if (field[i] <= 0.5) empty++;
  }
  return all ? empty / all : 0;
}

// The rim of a vessel: what narrows quickly at the very top is only the cone that photos
// from above cannot tell from an opening. Returns the body without it.
export function rimmed(body) {
  const { heights, radii } = body;
  const pace = heights[1] - heights[0];
  const last = radii.length - 1;
  let end = last;
  for (let k = last; k > 0.82 * last; k--) {
    const from = Math.max(0, k - 5);
    if ((radii[k] - radii[from]) / ((k - from) * pace) < -0.25) end = from;
  }
  // And straight on up to there.
  const cut = { ...body, heights: heights.slice(0, end + 1), radii: radii.slice(0, end + 1) };
  return cut;
}

// Makes a vessel of it: a wall, a bottom, open at the top.
export function empty(body, { field, size, origin, step }) {
  const [nx, ny] = size;
  const most = Math.max(...body.radii);
  const wall = Math.max(2.2 * step, 0.05 * most);
  const floor = body.heights[0] + Math.max(3 * step, 0.07 * (body.heights.at(-1) - body.heights[0]));
  for (let i = 0; i < field.length; i++) {
    if (!field[i]) continue;
    const at = distance(body, origin[0] + (i % nx) * step, origin[1] + (((i / nx) | 0) % ny) * step, origin[2] + ((i / nx / ny) | 0) * step);
    const hole = Math.min(at.wall - wall - at.r, at.y - floor);
    if (hole > -step) field[i] = Math.min(field[i], Math.max(0, Math.min(1, 0.5 - hole / (2 * step))));
  }
}
