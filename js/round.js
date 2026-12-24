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

// A handle that is known already: a ring through these points, so thick.
export function ring({ axis, heights, radii }, points, thick) {
  const fine = 48;
  const pace = Math.max(...radii) / fine;
  const low = heights[0];
  const wide = Math.round(2.4 * fine);
  const high = Math.ceil((heights.at(-1) - low) / pace);
  // Where they are, as seen from the axis.
  const from = points.map(([X, Y, Z]) => {
    const y = Y + axis.a * X + axis.b * Z; // its height along a slightly slanted axis
    return [X - axis.x - axis.a * y, y, Z - axis.z - axis.b * y];
  });
  const angle = Math.atan2(from.reduce((s, p) => s + p[2], 0), from.reduce((s, p) => s + p[0], 0));
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const flat = from.map(([x, y, z]) => [(x * c + z * s) / pace, (y - low) / pace]);
  const mask = new Uint8Array(wide * high);
  for (let j = 0; j < high; j++) for (let i = 0; i < wide; i++) if (flat.some(([u, v], k) => {
    // To the piece between this point and the next one.
    const [U, V] = flat[(k + 1) % flat.length];
    const along = Math.max(0, Math.min(1, ((i - u) * (U - u) + (j - v) * (V - v)) / Math.max(1e-9, (U - u) ** 2 + (V - v) ** 2)));
    return Math.hypot(i - u - along * (U - u), j - v - along * (V - v)) * pace < thick;
  })) mask[j * wide + i] = 1;
  const cells = [];
  mask.forEach((v, p) => v && cells.push(p));
  return { angle, c, s, pace, fine, wide, high, cells, low, thick, value: cells.length, field: signedDistance(mask, wide, high) };
}

// A handle: a flat bow with a hole, square to the surface, joined to the body above and
// below. Laid onto the plane it lies in, all photos agree about its colour, while behind
// it and through its hole every photo shows something else. So it is found even where
// the outlines miss it or have its hole filled. Where the colours do not tell (glass,
// white on white) the outlines may. Returns { c, s, field, wide, high, low, pace,
// thick } (field: distance to its edge in cells), or null.
export function handle(body, views) {
  if (body.ring) return ring(body, body.ring.points, body.ring.thick);
  const { axis, heights, radii, shadows } = body;
  const most = Math.max(...radii);
  const low = heights[0];
  const wall = (y) => radii[Math.max(0, Math.min(radii.length - 1, Math.round((y - low) / (heights[1] - heights[0]))))];
  const median = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  const q = [0, 0, 0];

  // What the photos show in the half plane at this angle.
  const plane = (angle, fine, every = 1) => {
    const pace = most / fine;
    const wide = Math.round(2.4 * fine); // cells outwards from the axis
    const high = Math.ceil((heights.at(-1) - low) / pace);
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const colour = new Float32Array(wide * high * 3);
    const spread = new Float32Array(wide * high).fill(99); // 99: too few photos see it
    const share = new Float32Array(wide * high);
    const edge = new Int16Array(high);
    for (let j = 0; j < high; j++) {
      const y = low + (j + 0.5) * pace;
      edge[j] = Math.ceil(wall(y) / pace + 0.02 * fine);
      for (let i = edge[j]; i < wide; i++) {
        const r = (i + 0.5) * pace;
        const seen = [[], [], []];
        let yes = 0;
        for (let k = 0; k < views.length; k += every) {
          const v = views[k];
          apply(v.P, axis.x + axis.a * y + r * c, y - r * (axis.a * c + axis.b * s), axis.z + axis.b * y + r * s, q);
          const [u, w] = [q[0] | 0, q[1] | 0];
          if (!(q[2] > 0 && q[0] >= 0 && q[1] >= 0 && u < v.width && w < v.height)) continue;
          const { on, w: sw, h: sh } = shadows[k];
          if (on[Math.min(sh - 1, w >> 1) * sw + Math.min(sw - 1, u >> 1)]) continue;
          const p = w * v.width + u;
          for (let m = 0; m < 3; m++) seen[m].push(v.rgba[p * 4 + m]);
          if ((v.clear ?? v.sdf)[p] > 0) yes++;
        }
        const count = seen[0].length;
        if (count < Math.max(4, (0.2 * views.length) / every)) continue;
        const o = j * wide + i;
        share[o] = yes / count;
        spread[o] = 0;
        for (let m = 0; m < 3; m++) {
          const middle = median(seen[m]);
          colour[o * 3 + m] = middle;
          spread[o] += median(seen[m].map((x) => Math.abs(x - middle))) / 3;
        }
      }
    }
    return { angle, c, s, pace, fine, wide, high, colour, spread, share, edge };
  };

  // The best bow among the pieces of cells for which fits(cell) holds: { cells, value }.
  const bow = ({ wide, high, edge, fine, spread }, fits, worth) => {
    const seen = new Uint8Array(wide * high);
    let best = null;
    const near = 0.16 * fine;
    for (let first = 0; first < seen.length; first++) {
      if (seen[first] || first % wide < edge[(first / wide) | 0] || !fits(first)) continue;
      const cells = [first];
      seen[first] = 1;
      let open = false; // goes on beyond what is looked at: background
      for (let k = 0; k < cells.length; k++) {
        const p = cells[k];
        const i = p % wide;
        const j = (p / wide) | 0;
        if (i > wide - 3 || j < 1 || j > high - 2) open = true;
        for (const o of [p - wide, p + wide, p - 1, p + 1]) {
          if (o < 0 || o >= seen.length || seen[o] || Math.abs((o % wide) - i) > 1 || o % wide < edge[(o / wide) | 0] || !fits(o)) continue;
          seen[o] = 1;
          cells.push(o);
        }
      }
      if (open || cells.length < 0.1 * fine * fine) continue;
      // Per height: from where to where. Joined at the top and at the bottom, with a
      // hole in between.
      const from = new Int16Array(high).fill(wide);
      const to = new Int16Array(high).fill(-1);
      const count = new Int16Array(high);
      for (const p of cells) {
        const j = (p / wide) | 0;
        from[j] = Math.min(from[j], p % wide);
        to[j] = Math.max(to[j], p % wide);
        count[j]++;
      }
      const rows = [...count.keys()].filter((j) => count[j]);
      const joined = rows.filter((j) => from[j] - edge[j] <= near);
      if (!joined.length) continue;
      const [bottom, top] = [joined[0], joined.at(-1)];
      let hole = 0;
      let gap = 0;
      let out = 0;
      for (const j of rows) {
        out = Math.max(out, to[j] - edge[j]);
        if (j <= bottom || j >= top) continue;
        // What no photo shows is not a hole.
        let free = 0;
        for (let i = edge[j]; i < from[j]; i++) if (spread[j * wide + i] < 99) free++;
        hole += free;
        if (free > near) gap++;
      }
      if (top - bottom < 0.7 * (rows.at(-1) - rows[0])) continue; // a scrap hanging down
      if (gap < 0.14 * high || top - bottom < 0.25 * high || hole < 0.25 * cells.length || out < 0.2 * fine || out > 1.2 * fine) continue;
      // A band, not a tangle of specks as patterned cloth gives.
      const among = new Set(cells);
      const inner = cells.filter((p) => [p - wide, p + wide, p - 1, p + 1].every((o) => among.has(o))).length;
      if (inner < 0.4 * cells.length) continue;
      // A bow is about equally thick all along, unlike what happens to stand behind.
      if (cells.length > 0.75 * (cells.length + hole)) continue;
      const value = cells.length * worth(cells);
      if (!best || value > best.value) best = { cells, value };
    }
    return best;
  };

  const search = (map) => {
    const { wide, high, colour, spread, share, edge } = map;
    let best = null;
    const take = (found) => found && (!best || found.value > best.value) && (best = found);
    // By colour: every colour that much of the plane agrees about.
    const kinds = new Map();
    for (let j = 0; j < high; j++) {
      for (let i = edge[j]; i < wide; i++) {
        const o = j * wide + i;
        if (spread[o] > 10) continue;
        const key = [0, 1, 2].reduce((sum, m) => sum * 8 + (colour[o * 3 + m] >> 5), 0);
        const kind = kinds.get(key) ?? [0, 0, 0, 0];
        for (let m = 0; m < 3; m++) kind[m] += colour[o * 3 + m];
        kind[3]++;
        kinds.set(key, kind);
      }
    }
    for (const kind of [...kinds.values()].sort((a, b) => b[3] - a[3]).slice(0, 10)) {
      const [r, g, b] = kind.map((x) => x / kind[3]);
      const off = (o) => Math.max(Math.abs(colour[o * 3] - r), Math.abs(colour[o * 3 + 1] - g), Math.abs(colour[o * 3 + 2] - b));
      take(bow(map, (o) => spread[o] < 24 && off(o) < 42, (cells) => cells.reduce((sum, o) => sum + Math.max(0, 1 - spread[o] / 20), 0) / cells.length));
    }
    // By outlines.
    for (const least of [0.4, 0.55, 0.7, 0.8, 0.9]) take(bow(map, (o) => share[o] >= least, (cells) => (0.6 * cells.reduce((sum, o) => sum + share[o], 0)) / cells.length));
    return best && { ...map, ...best };
  };

  let best = null;
  const better = (angle, fine, every) => {
    const now = search(plane(angle, fine, every));
    if (now && (!best || now.value > best.value)) best = now;
  };
  for (let k = 0; k < 60; k++) better((k * Math.PI) / 30, 24);
  // A thin one, as on cups, slips through so coarse a net.
  if (!best && heights.at(-1) - low < 3.2 * most) for (let k = 0; k < 90; k++) better((k * Math.PI) / 45, 36, Math.ceil(views.length / 20));
  if (!best) return null;
  const about = best.angle;
  const rough = best;
  best = null;
  for (let k = -3; k <= 3; k++) better(about + (k * Math.PI) / 90, 48);
  best ??= rough;
  const { wide, high, edge, pace, fine, cells } = best;
  const mask = new Uint8Array(wide * high);
  for (const p of cells) mask[p] = 1;
  // Close the gap to the body.
  for (let j = 0; j < high; j++) {
    const near = mask.subarray(j * wide, (j + 1) * wide).findIndex((v) => v);
    if (near >= 0 && near - edge[j] < 0.16 * fine) for (let i = Math.max(0, edge[j] - Math.round(0.08 * fine)); i < near; i++) mask[j * wide + i] = 1;
  }
  const field = signedDistance(mask, wide, high);
  // As deep as the bow is broad, within reason.
  const broad = Math.max(...field) * pace;
  return { ...best, field, low, thick: Math.max(0.045 * most, Math.min(0.09 * most, broad)) };
}

// Fills a grid with the body and its handle, if it has one.
export function shape(body, { field, size, origin, step }, views, grip = handle(body, views)) {
  const [nx, ny, nz] = size;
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
            inside = Math.max(inside, Math.min(flat, grip.thick - Math.abs(dx * grip.s - dz * grip.c)));
          }
        }
        field[i] = Math.max(0, Math.min(1, 0.5 + inside / (2 * step)));
      }
    }
  }
  return { handle: grip && { angle: grip.angle, value: grip.value } };
}

// The space made large enough for the handle.
export function roomFor({ cells, wide, pace, thick, c, s, low, high }, { axis }, { min, max }) {
  const far = (cells.reduce((most, p) => Math.max(most, p % wide), 0) + 2) * pace;
  const tips = [low, low + high * pace].map((y) => [axis.x + axis.a * y + far * c, axis.z + axis.b * y + far * s]);
  const [x, z] = [0, 1].map((k) => tips.map((tip) => tip[k]));
  return {
    min: [Math.min(min[0], ...x.map((v) => v - thick)), min[1], Math.min(min[2], ...z.map((v) => v - thick))],
    max: [Math.max(max[0], ...x.map((v) => v + thick)), max[1], Math.max(max[2], ...z.map((v) => v + thick))],
  };
}

// Does light pass through it? Then the colour just inside its edge follows the colour
// just outside, whatever stands behind. Returns how closely, -1 to 1.
export function clearness({ axis, heights, radii }, views, even = false) {
  const q = [0, 0, 0];
  // even: a brighter photo is brighter everywhere, which has nothing to do with looking
  // through. That matters for plain things lit by the phone.
  const light = new Map(views.map((v) => {
    if (!even) return [v, 1];
    let sum = 0;
    for (let i = 1; v.rgba && i < v.rgba.length; i += 64) sum += v.rgba[i];
    return [v, v.rgba ? sum / (v.rgba.length / 64) / 100 + 0.05 : 1];
  }));
  const pick = (v, X, Y, Z) => {
    apply(v.P, X, Y, Z, q);
    const [u, w] = [q[0] | 0, q[1] | 0];
    if (!(q[2] > 0 && u >= 3 && w >= 3 && u < v.width - 3 && w < v.height - 3)) return null;
    const c = [0, 0, 0];
    for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) for (let k = 0; k < 3; k++) c[k] += v.rgba[((w + y) * v.width + u + x) * 4 + k] / 25 / light.get(v);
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
