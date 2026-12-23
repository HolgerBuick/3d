// Finds the same spots in two photos and checks that they fit one rigid thing.
import { relativePose, dice } from './pose.js';

function ones(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

// a, b: { bits, codes }. Pairs [i, j] that clearly belong together, looking only at
// the first `most` spots of each.
export function match(a, b, most = Infinity) {
  const n = Math.min(most, a.bits.length / 4);
  const m = Math.min(most, b.bits.length / 4);
  const back = new Int32Array(m).fill(999); // closest partner of each b
  const top = new Int32Array(3);
  const near = new Int32Array(3);
  const found = [];
  for (let i = 0; i < n; i++) {
    const [p, q, r, s] = [a.bits[i * 4], a.bits[i * 4 + 1], a.bits[i * 4 + 2], a.bits[i * 4 + 3]];
    top.fill(-1);
    near.fill(999);
    for (let j = 0, k = 0; j < m; j++, k += 4) {
      const d = ones(p ^ b.bits[k]) + ones(q ^ b.bits[k + 1]) + ones(r ^ b.bits[k + 2]) + ones(s ^ b.bits[k + 3]);
      if (d < back[j]) back[j] = d;
      if (d >= near[2]) continue;
      let at = 2;
      while (at > 0 && near[at - 1] > d) {
        near[at] = near[at - 1];
        top[at] = top[at - 1];
        at--;
      }
      near[at] = d;
      top[at] = j;
    }
    if (near[0] > 48) continue;
    let [best, first, second] = [-1, Infinity, Infinity];
    let bestNear = 0;
    for (let c = 0; c < 3; c++) {
      if (top[c] < 0) continue;
      let d = 0;
      for (let k = 0; k < 128; k++) d += (a.codes[i * 128 + k] - b.codes[top[c] * 128 + k]) ** 2;
      if (d < first) {
        second = first;
        first = d;
        best = top[c];
        bestNear = near[c];
      } else if (d < second && Math.hypot(b.x[top[c]] - b.x[best], b.y[top[c]] - b.y[best]) > 2) second = d;
    }
    // Clearly better than the runner-up (Lowe's ratio test).
    if (first < 0.68 * second && first < 110000) found.push([i, best, first, bestNear]);
  }
  // Each spot belongs to one partner only.
  const taken = new Map();
  for (const f of found) {
    if (f[3] > back[f[1]] + 4) continue;
    const other = taken.get(f[1]);
    if (!other || other[2] > f[2]) taken.set(f[1], f);
  }
  return [...taken.values()].map(([i, j]) => [i, j]);
}

// With the geometry known, the partner of a spot must lie on a line in the other
// photo. Among so few, less distinctive spots can be told apart as well ("guided
// matching"). E: essential matrix, x_b' E x_a = 0; off: allowed distance as rays.
function guided(p, q, rayP, rayQ, E, off, found) {
  const partner = new Map();
  const takenP = new Set(found.map(([i]) => i));
  const takenQ = new Set(found.map(([, j]) => j));
  for (let i = 0; i < rayP.length; i++) {
    if (takenP.has(i)) continue;
    const [x, y] = rayP[i];
    const [a, b, c] = [E[0] * x + E[1] * y + E[2], E[3] * x + E[4] * y + E[5], E[6] * x + E[7] * y + E[8]];
    const width = off * Math.hypot(a, b);
    let [best, first, second] = [-1, Infinity, Infinity];
    for (let j = 0; j < rayQ.length; j++) {
      if (Math.abs(a * rayQ[j][0] + b * rayQ[j][1] + c) > width || takenQ.has(j)) continue;
      const at = i * 4;
      const to = j * 4;
      if (ones(p.bits[at] ^ q.bits[to]) + ones(p.bits[at + 1] ^ q.bits[to + 1]) + ones(p.bits[at + 2] ^ q.bits[to + 2]) + ones(p.bits[at + 3] ^ q.bits[to + 3]) > 52) continue;
      let d = 0;
      for (let k = 0; k < 128; k++) d += (p.codes[i * 128 + k] - q.codes[j * 128 + k]) ** 2;
      if (d < first) {
        if (best < 0 || Math.hypot(q.x[j] - q.x[best], q.y[j] - q.y[best]) > 2) second = first;
        first = d;
        best = j;
      } else if (d < second && Math.hypot(q.x[j] - q.x[best], q.y[j] - q.y[best]) > 2) second = d;
    }
    if (best < 0 || first > 0.72 * second || first > 100000) continue;
    const other = partner.get(best);
    if (!other || other[1] > first) partner.set(best, [i, first]);
  }
  return [...partner].map(([j, [i]]) => [i, j]);
}

// How much the spots moved against each other (median, in pixels): the change that
// shifting, turning and enlarging the picture cannot explain.
function parallax(pairs, p, q) {
  const n = pairs.length;
  const sum = [0, 0, 0, 0];
  for (const [i, j] of pairs) [p.x[i], p.y[i], q.x[j], q.y[j]].forEach((v, k) => (sum[k] += v / n));
  let [a, b, l] = [0, 0, 0];
  const moved = pairs.map(([i, j]) => [p.x[i] - sum[0], p.y[i] - sum[1], q.x[j] - sum[2], q.y[j] - sum[3]]);
  for (const [x, y, u, v] of moved) {
    a += x * u + y * v;
    b += x * v - y * u;
    l += x * x + y * y;
  }
  const rest = moved.map(([x, y, u, v]) => Math.hypot(u - (a * x - b * y) / l, v - (b * x + a * y) / l));
  return rest.sort((s, t) => s - t)[n >> 1];
}

// photos: [{ x, y, codes, bits, focal, cx, cy }]; pairs: [[a, b]]. Can run elsewhere.
// Returns [{ a, b, pairs: [[i, j]], R, parallax }] for the photos that fit together.
export function compare({ photos, pairs, limit, still }, tell = () => {}) {
  const results = [];
  for (const [k, [a, b]] of pairs.entries()) {
    tell(k / pairs.length);
    const [p, q] = [photos[a], photos[b]];
    let found = match(p, q);
    // What stays in place while other things move belongs to the background (or is
    // dirt on the lens).
    const moving = found.filter(([i, j]) => Math.hypot(p.x[i] - q.x[j], p.y[i] - q.y[j]) > 1.5);
    if (still || moving.length > found.length * 0.3) found = moving;
    if (found.length < 12) continue;
    const ray = (o, i) => [(o.x[i] - o.cx) / o.focal, (o.y[i] - o.cy) / o.focal];
    const off = (2 * limit) / (p.focal + q.focal);
    const pose = relativePose(found.map(([i]) => ray(p, i)), found.map(([, j]) => ray(q, j)), off, dice(1 + a * 1000 + b));
    if (!pose || pose.inliers.length < 12 || pose.inliers.length < found.length * 0.25) continue;
    const sure = pose.inliers.map((k) => found[k]);
    const rays = (o) => Array.from(o.x, (_, i) => ray(o, i));
    const more = guided(p, q, rays(p), rays(q), pose.E, off, sure).filter(([i, j]) => still || moving.length === 0 || Math.hypot(p.x[i] - q.x[j], p.y[i] - q.y[j]) > 1.5);
    results.push({ a, b, pairs: [...sure, ...more], R: pose.R, parallax: parallax(sure, p, q) });
  }
  return results;
}

// Only the largest spots of a photo, for a quick look.
export function largest({ x, y, size, codes, bits }) {
  const order = Array.from(size.keys()).sort((a, b) => size[b] - size[a]).slice(0, 200);
  const part = { x: order.map((i) => x[i]), y: order.map((i) => y[i]), bits: new Int32Array(order.length * 4), codes: new Uint8Array(order.length * 128) };
  order.forEach((i, k) => {
    part.bits.set(bits.subarray(i * 4, i * 4 + 4), k * 4);
    part.codes.set(codes.subarray(i * 128, i * 128 + 128), k * 128);
  });
  return part;
}

// Which photos are worth comparing closely: a quick look at the largest spots.
// The fewer spots there are, the less a comparison costs and the more every link counts.
// only: numbers of photos of which at least one must take part, or null.
export function candidates(photos, most = 10, only = null) {
  const EFFORT = 1.6e8; // spots times spots
  const n = photos.length;
  const wanted = new Set();
  const add = (a, b) => a !== b && (!only || only.includes(a) || only.includes(b)) && wanted.add(Math.min(a, b) * n + Math.max(a, b));
  const scores = photos.map(() => []);
  const coarse = photos.map(largest);
  for (let a = 0; a < n; a++) {
    for (let b = a + 1; b < n; b++) {
      if (only && !only.includes(a) && !only.includes(b)) continue;
      if (n <= 16 || b - a <= 3) add(a, b);
      const score = n <= 16 ? 0 : match(coarse[a], coarse[b]).length;
      scores[a].push([score, b]);
      scores[b].push([score, a]);
    }
  }
  scores.forEach((list, a) => {
    for (const [score, b] of list.sort((p, q) => q[0] - p[0]).slice(0, most)) if (score >= 3) add(a, b);
  });
  let effort = [...wanted].reduce((sum, k) => sum + photos[Math.floor(k / n)].x.length * photos[k % n].x.length, 0);
  const rest = scores.flatMap((list, a) => list.filter(([, b]) => b > a && !wanted.has(a * n + b)).map(([score, b]) => [score, a, b])).sort((p, q) => q[0] - p[0]);
  for (const [, a, b] of rest) {
    effort += photos[a].x.length * photos[b].x.length;
    if (effort > EFFORT) break;
    add(a, b);
  }
  return [...wanted].map((k) => [Math.floor(k / n), k % n]);
}
