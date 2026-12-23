// Incremental structure from motion after "Structure-from-Motion Revisited"
// (Schönberger & Frahm 2016, the method behind COLMAP): start with two photos
// that fit well, then add one photo after the other, and keep correcting
// everything and throwing out what does not fit. Order, direction and distance
// of the photos do not matter, and photos of something else are left over.
import { adjust } from './adjust.js';
import { absolutePose, between, dice, triangulate } from './pose.js';
import { cross, flip, invertSymmetric, minus, product, rotation, times, unit } from './linear.js';

const ONE = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const LEAST_ANGLE = 1.5 * (Math.PI / 180); // below this, distances are guesswork

// Spots connected by matches, over all photos: [[photo, spot]].
function tracks(photos, matches) {
  const first = [];
  let count = 0;
  for (const p of photos) {
    first.push(count);
    count += p.x.length;
  }
  const parent = Int32Array.from({ length: count }, (_, i) => i);
  const root = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  for (const { a, b, pairs } of matches) for (const [i, j] of pairs) parent[root(first[a] + i)] = root(first[b] + j);
  const groups = new Map();
  photos.forEach((p, k) => {
    for (let i = 0; i < p.x.length; i++) {
      const r = root(first[k] + i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push([k, i]);
    }
  });
  // The same track twice in one photo: something was mixed up there.
  return [...groups.values()]
    .map((g) => g.filter(([k]) => g.filter(([o]) => o === k).length === 1))
    .filter((g) => g.length >= 2);
}

// Direction in which a symmetric 3x3 matrix is smallest (inverse iteration).
function weakest([a, b, c, d, e, f]) {
  const small = 1e-9 * (a + d + f) + 1e-30;
  const I = invertSymmetric([a + small, b, c, d + small, e, f + small]);
  let v = unit([0.5, 0.6, 0.7]);
  if (I) for (let k = 0; k < 30; k++) v = unit([I[0] * v[0] + I[1] * v[1] + I[2] * v[2], I[1] * v[0] + I[3] * v[1] + I[4] * v[2], I[2] * v[0] + I[4] * v[1] + I[5] * v[2]]);
  return v;
}

// Seen from afar, two photos leave open how far the object was turned between them
// (Koenderink & van Doorn 1991): a small turn of a deep object looks like a large
// turn of a shallow one. Only a third photo tells. So: the found turn, and others
// about the same line in the picture.
function turns(R) {
  // R = roll(p) * tip(angle) * roll(q)
  const angle = Math.acos(Math.max(-1, Math.min(1, R[8])));
  if (angle < 1e-4) return [R];
  const p = Math.atan2(R[5], R[2]);
  const q = Math.atan2(R[7], -R[6]);
  return [R, ...[8, 14, 22, 33, 48, 65].flatMap((deg) => [deg, -deg]).map((deg) => {
    const tip = rotation([0, (deg * Math.PI) / 180, 0]);
    return product(product(rotation([0, 0, p]), tip), rotation([0, 0, q]));
  })];
}

class Mapper {
  constructor(photos, all, limit) {
    this.photos = photos;
    this.tracks = all; // [[photo, spot]]
    this.limit = limit; // pixels
    this.lenses = [];
    this.random = dice(11);
    this.poses = photos.map(() => null);
    this.points = all.map(() => null);
    this.used = all.map(() => []); // photos that agree with the point
    this.byPhoto = photos.map(() => []); // [track, spot]
    all.forEach((g, t) => g.forEach(([k, i]) => this.byPhoto[k].push([t, i])));
    const groups = new Map();
    this.lensOf = photos.map(({ focal, group, loose }) => {
      if (!groups.has(group)) {
        groups.set(group, this.lenses.length);
        this.lenses.push({ focal, prior: focal, loose });
      }
      return groups.get(group);
    });
  }

  ray(k, i) {
    const { x, y, cx, cy } = this.photos[k];
    const { focal } = this.lenses[this.lensOf[k]];
    return [(x[i] - cx) / focal, (y[i] - cy) / focal];
  }

  // Pixels between where a photo shows a spot and where the point should be.
  miss(k, i, X) {
    const { R, t } = this.poses[k];
    const z = R[6] * X[0] + R[7] * X[1] + R[8] * X[2] + t[2];
    if (z <= 0) return Infinity;
    const [u, v] = this.ray(k, i);
    const { focal } = this.lenses[this.lensOf[k]];
    return focal * Math.hypot((R[0] * X[0] + R[1] * X[1] + R[2] * X[2] + t[0]) / z - u, (R[3] * X[0] + R[4] * X[1] + R[5] * X[2] + t[1]) / z - v);
  }

  eye(k) {
    const { R, t } = this.poses[k];
    return times(flip(R), t).map((v) => -v);
  }

  get placed() {
    return this.poses.flatMap((p, k) => (p ? [k] : []));
  }

  // New points, and photos for known points, wherever that is possible by now.
  extend() {
    const eyes = this.poses.map((p, k) => p && this.eye(k));
    this.tracks.forEach((group, t) => {
      const seen = group.filter(([k]) => this.poses[k]);
      if (seen.length < 2 || (this.points[t] && this.used[t].length === seen.length)) return;
      let X = this.points[t];
      let agree = X ? seen.filter(([k, i]) => this.miss(k, i, X) < this.limit) : [];
      if (!X) {
        // The pair most photos agree with; try those furthest apart.
        const pairs = [];
        const dirs = seen.map(([k, i]) => times(flip(this.poses[k].R), [...this.ray(k, i), 1]));
        for (let a = 0; a < seen.length; a++) for (let b = a + 1; b < seen.length; b++) pairs.push([between(dirs[a], dirs[b]), a, b]);
        pairs.sort((p, q) => q[0] - p[0]);
        for (const [angle, a, b] of pairs.slice(0, 6)) {
          if (angle < LEAST_ANGLE) break;
          const Y = this.locate([seen[a], seen[b]]);
          const list = Y ? seen.filter(([k, i]) => this.miss(k, i, Y) < this.limit) : [];
          if (list.length > agree.length) {
            agree = list;
            X = Y;
          }
        }
      }
      if (agree.length < 2) return;
      const Z = agree.length > 2 ? this.locate(agree) : X;
      if (!Z || agree.some(([k, i]) => this.miss(k, i, Z) > this.limit * 1.5)) return;
      let widest = 0;
      for (const [a] of agree) for (const [b] of agree) if (a < b) widest = Math.max(widest, between(minus(Z, eyes[a]), minus(Z, eyes[b])));
      if (widest < LEAST_ANGLE) return;
      this.points[t] = Z;
      this.used[t] = agree;
    });
  }

  locate(list) {
    return triangulate(list.map(([k, i]) => ({ ...this.poses[k], ray: this.ray(k, i) })));
  }

  // Corrects everything placed so far, then drops what does not fit.
  settle(rounds) {
    const placed = this.placed;
    const number = new Map(placed.map((k, c) => [k, c]));
    const known = this.points.flatMap((X, t) => (X ? [t] : []));
    const cameras = placed.map((k) => ({ ...this.poses[k], lens: this.lensOf[k] }));
    const points = known.map((t) => this.points[t]);
    const seen = known.flatMap((t, point) =>
      this.used[t].map(([k, i]) => {
        const { x, y, cx, cy } = this.photos[k];
        return { camera: number.get(k), point, x: x[i] - cx, y: y[i] - cy };
      }),
    );
    // The more photos, the better they tell the focal length themselves.
    const free = placed.length < 6 ? 1 : placed.length < 12 ? 3 : 8;
    const lenses = this.lenses.map((l) => ({ ...l, loose: l.loose * free }));
    adjust({ cameras, lenses, points, seen }, { rounds, soft: this.limit / 2, enough: rounds > 20 ? 1e-5 : 5e-4 });
    this.lenses.forEach((l, i) => (l.focal = lenses[i].focal));
    placed.forEach((k, c) => (this.poses[k] = { R: cameras[c].R, t: cameras[c].t }));
    known.forEach((t, p) => {
      this.points[t] = points[p];
      this.used[t] = this.used[t].filter(([k, i]) => this.miss(k, i, points[p]) < this.limit);
      if (this.used[t].length < 2) this.points[t] = null;
    });
    // A photo hardly any point agrees with was placed wrongly.
    const support = this.photos.map(() => 0);
    this.points.forEach((X, t) => X && this.used[t].forEach(([k]) => support[k]++));
    let lost = false;
    for (const k of placed) {
      if (support[k] >= 8 || this.placed.length <= 2) continue;
      this.poses[k] = null;
      lost = true;
    }
    if (lost) {
      this.points.forEach((X, t) => {
        if (!X) return;
        this.used[t] = this.used[t].filter(([k]) => this.poses[k]);
        if (this.used[t].length < 2) this.points[t] = null;
      });
    }
  }

  // Begins with two photos, b turned by R relative to a, and adds up to three more.
  // Returns how well that works out.
  start({ a, b, pairs }, R) {
    // The direction from one to the other that fits this turn best.
    const M = [0, 0, 0, 0, 0, 0];
    const rays = pairs.map(([i, j]) => [[...this.ray(a, i), 1], [...this.ray(b, j), 1]]);
    for (const [u, v] of rays) {
      const n = unit(cross(times(R, u), v));
      [n[0] * n[0], n[0] * n[1], n[0] * n[2], n[1] * n[1], n[1] * n[2], n[2] * n[2]].forEach((x, k) => (M[k] += x));
    }
    let t = weakest(M);
    // Points in front of both cameras decide its sign.
    let front = 0;
    for (const [u, v] of rays) {
      const X = triangulate([{ R: ONE, t: [0, 0, 0], ray: u }, { R, t, ray: v }]);
      const Y = X ?? triangulate([{ R: ONE, t: [0, 0, 0], ray: u }, { R, t: t.map((x) => -x), ray: v }]);
      if (Y) front += X ? 1 : -1;
    }
    if (front < 0) t = t.map((x) => -x);
    this.poses[a] = { R: ONE, t: [0, 0, 0] };
    this.poses[b] = { R, t };
    this.extend();
    this.settle(10);
    for (let k = 0; k < 3; k++) {
      const next = this.next(new Map()).slice(0, 4).find((o) => this.place(o));
      if (!next) break;
      this.extend();
      this.settle(10);
      this.extend();
    }
    return this.agreement();
  }

  // Number of agreeing observations, exact ones counting more.
  agreement() {
    let sum = 0;
    this.points.forEach((X, t) => {
      if (X && this.used[t].length > 2) for (const [k, i] of this.used[t]) sum += 1 - (this.miss(k, i, X) / this.limit) ** 2;
    });
    return sum;
  }

  // The unplaced photos with the most, and most evenly spread, known points first.
  next(tried) {
    const list = [];
    this.photos.forEach((p, k) => {
      if (this.poses[k]) return;
      const known = this.byPhoto[k].filter(([t]) => this.points[t]);
      if (known.length < 8 || known.length <= (tried.get(k) ?? 0) * 1.15) return;
      const cells = new Set(known.map(([, i]) => Math.floor((p.x[i] / p.cx) * 6) * 100 + Math.floor((p.y[i] / p.cy) * 6)));
      list.push({ k, known, score: known.length + 8 * cells.size });
    });
    return list.sort((p, q) => q.score - p.score);
  }

  place({ k, known }) {
    const { focal } = this.lenses[this.lensOf[k]];
    const pose = absolutePose(known.map(([t]) => this.points[t]), known.map(([, i]) => this.ray(k, i)), (1.5 * this.limit) / focal, this.random);
    if (!pose || pose.inliers.length < 8 || pose.inliers.length < known.length * 0.3) return false;
    this.poses[k] = { R: pose.R, t: pose.t };
    return true;
  }

  // Takes out photos that disagree with much of what they should show.
  review() {
    const support = this.photos.map(() => 0);
    this.points.forEach((X, t) => X && this.used[t].forEach(([k]) => support[k]++));
    const share = this.photos.map((_, k) => support[k] / Math.max(1, this.byPhoto[k].filter(([t]) => this.points[t] && this.tracks[t].length > 2).length));
    const list = this.placed;
    const usual = list.map((k) => share[k]).sort((a, b) => a - b)[list.length >> 1];
    const poor = list.filter((k) => support[k] < 12 || share[k] < 0.55 * usual);
    if (!poor.length || poor.length > list.length * 0.4) return false;
    for (const k of poor) this.poses[k] = null;
    this.points.forEach((X, t) => {
      if (!X) return;
      this.used[t] = this.used[t].filter(([k]) => this.poses[k]);
      if (this.used[t].length < 2) this.points[t] = null;
    });
    return true;
  }

  // quick: stop after some photos, enough to compare different assumptions.
  grow(tell, quick, again = true) {
    const tried = new Map();
    let settledAt = 2;
    for (;;) {
      const options = this.next(tried);
      const added = options.find((o) => {
        if (this.place(o)) return true;
        tried.set(o.k, o.known.length);
        return false;
      });
      if (!added) {
        const before = this.placed.length;
        if (settledAt === before) break;
        this.settle(8);
        this.extend();
        settledAt = this.placed.length;
        continue;
      }
      this.extend();
      const count = this.placed.length;
      if (count < 6 || count >= settledAt * 1.2) {
        this.settle(count < 6 ? 12 : 6);
        this.extend();
        settledAt = this.placed.length;
      }
      tell(count / this.photos.length);
      if (quick && this.placed.length >= 12) {
        this.settle(25);
        return;
      }
      if (tried.size > 4 * this.photos.length) break;
    }
    for (let k = 0; k < 3; k++) {
      this.settle(25);
      this.extend();
    }
    this.settle(30);
    if (this.review() && again) this.grow(tell, false, false);
  }

  result() {
    const known = this.points.flatMap((X, t) => (X ? [t] : []));
    let sum = 0;
    let count = 0;
    for (const t of known) {
      for (const [k, i] of this.used[t]) {
        sum += this.miss(k, i, this.points[t]);
        count++;
      }
    }
    return {
      poses: this.poses.map((p, k) => p && { ...p, focal: this.lenses[this.lensOf[k]].focal }),
      points: known.map((t) => ({ X: this.points[t], seen: this.used[t].map(([k]) => k) })),
      placed: this.placed.length,
      agreement: this.agreement(),
      error: count ? sum / count : Infinity,
    };
  }
}

function attempt(photos, matches, limit, quick, tell) {
  const all = tracks(photos, matches);
  const starts = matches
    .filter((m) => m.pairs.length >= 16 && m.parallax > 3)
    .map((m) => ({ ...m, score: m.pairs.length * Math.min(m.parallax, 12) }))
    .sort((p, q) => q.score - p.score);
  // Different places to start from, in case one is misleading.
  const seeds = [];
  for (const s of starts) {
    if (seeds.length >= 5) break;
    if (!seeds.some((o) => o.a === s.a || o.b === s.b || o.a === s.b || o.b === s.a)) seeds.push(s);
  }
  const begun = seeds
    .map((seed) => {
      let first = null;
      for (const R of turns(seed.R)) {
        const mapper = new Mapper(photos, all, limit);
        const value = mapper.start(seed, R);
        if (!first || value > first.value) first = { mapper, value };
      }
      return first;
    })
    .sort((p, q) => q.value - p.value);
  let best = null;
  for (const { mapper, value } of begun) {
    if (value < 20) continue;
    mapper.grow(tell, quick);
    if (quick) return mapper.result();
    const result = mapper.result();
    if (!best || result.placed > best.placed || (result.placed === best.placed && result.error < best.error)) best = result;
    if (best.placed >= photos.length * 0.85) break;
  }
  return best;
}

// photos: [{ x, y, cx, cy, focal, group, loose }] (pixels); matches from match.js.
// zoom: factor for the assumed focal lengths; quick: only a first impression. Returns { poses: [{ R, t, focal } or null], points: [{ X, seen }], placed, error,
// agreement } or null.
export function map({ photos, matches, limit, zoom = 1, quick = false }, tell = () => {}) {
  let best = null;
  let assumed = photos.map((p) => ({ ...p, focal: p.focal * zoom }));
  for (let round = 0; round < 2; round++) {
    const found = attempt(assumed, matches, limit, quick, tell);
    if (quick) return found && { ...found, zoom };
    if (found && (!best || found.agreement > best.agreement)) best = found;
    // If the focal length turned out quite different, the start was shaky.
    const k = found?.poses.findIndex(Boolean) ?? -1;
    if (k < 0 || Math.abs(Math.log(found.poses[k].focal / assumed[k].focal)) < 0.12) break;
    assumed = assumed.map((p, i) => ({ ...p, focal: found.poses[i]?.focal ?? (p.focal * found.poses[k].focal) / assumed[k].focal }));
  }
  return best;
}
