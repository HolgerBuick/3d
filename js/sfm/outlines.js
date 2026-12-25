// Sorts out wrong outlines once the cameras are known. The recognition looks at one
// photo at a time and sometimes takes the table or the oven for the object. Several
// photos together know better: only the real object is at one place in space.
import { boundingBox } from '../segment.js';
import { sample, signedDistance } from '../calibrate.js';
import { apply } from '../geometry.js';
import { between } from './pose.js';
import { cross, dot, flip, invertSymmetric, minus, times, unit } from './linear.js';

const GOOD = 0.85; // outlines that overlap that much with the others are fine
const PATIENCE = 45000; // milliseconds for looking again
const FAIR = 0.6; // and less than this are of no use
const DOUBT = 0.2; // share of outlines that may be wrong, as a rule

// The line through the middle of an outline.
function rayOf({ R, t, box, focal, width, height, astray }) {
  const back = flip(R);
  const x = (box.x0 + box.x1 + 1) / 2 - width / 2;
  const y = (box.y0 + box.y1 + 1) / 2 - height / 2;
  return {
    astray,
    eye: times(back, t).map((v) => -v),
    to: unit(times(back, [x / focal, y / focal, 1])),
    wide: Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2 / focal, // half its size at distance 1
  };
}

// Where is the thing that most outlines show? views: [{ R, t, box, focal, width,
// height }]. Returns { middle, near }; near: whether each outline shows it, judged by
// its place and size only. Null if there is nothing of the kind.
export function focus(views) {
  const rays = views.map(rayOf);
  const judge = (X, radius) => rays.map(({ eye, to, wide, astray }) => {
    if (astray) return 0;
    const away = minus(X, eye);
    const far = Math.hypot(...away);
    const off = Math.hypot(...cross(to, away));
    const size = Math.abs(Math.log((wide * far) / radius));
    return dot(to, away) > 0 && off < 0.5 * radius && size < 0.6 ? 1 - off / radius - size / 2 : 0;
  });
  let best = null;
  let most = 0;
  for (let i = 0; i < rays.length; i++) {
    for (let j = i + 1; j < rays.length; j++) {
      const [p, q] = [rays[i], rays[j]];
      const c = dot(p.to, q.to);
      if (c > 0.9986) continue; // 3 degrees: too much alike to tell the distance
      const between = minus(q.eye, p.eye);
      const a = (dot(between, p.to) - c * dot(between, q.to)) / (1 - c * c);
      const b = (c * dot(between, p.to) - dot(between, q.to)) / (1 - c * c);
      if (a <= 0 || b <= 0) continue;
      const X = [0, 1, 2].map((k) => (p.eye[k] + a * p.to[k] + q.eye[k] + b * q.to[k]) / 2);
      const near = judge(X, (p.wide * a + q.wide * b) / 2);
      const sum = near.reduce((s, v) => s + v, 0);
      if (sum > most) [best, most] = [near, sum];
    }
  }
  if (!best || best.filter(Boolean).length < 3) return null;
  const middle = crossing(rays.filter((_, i) => best[i]));
  return middle && { middle, near: best.map(Boolean) };
}

// The point closest to all these lines.
function crossing(rays) {
  const A = [0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (const { eye: c, to: d } of rays) {
    const m = [1 - d[0] * d[0], -d[0] * d[1], -d[0] * d[2], 1 - d[1] * d[1], -d[1] * d[2], 1 - d[2] * d[2]];
    m.forEach((x, k) => (A[k] += x));
    b[0] += m[0] * c[0] + m[1] * c[1] + m[2] * c[2];
    b[1] += m[1] * c[0] + m[3] * c[1] + m[4] * c[2];
    b[2] += m[2] * c[0] + m[4] * c[1] + m[5] * c[2];
  }
  const I = invertSymmetric(A);
  return I && [I[0] * b[0] + I[1] * b[1] + I[2] * b[2], I[1] * b[0] + I[3] * b[1] + I[4] * b[2], I[2] * b[0] + I[4] * b[1] + I[5] * b[2]];
}

// The space that nearly all of these outlines agree on, as a grid like that of carve().
// share: how many of them may contradict.
export function vote(views, { min, max }, share = DOUBT) {
  const N = 60;
  const step = (max[0] - min[0]) / N;
  const field = new Float32Array(N ** 3);
  const q = [0, 0, 0];
  const allowed = share * views.length;
  for (let i = 0; i < field.length; i++) {
    const X = [i % N, ((i / N) | 0) % N, (i / N / N) | 0].map((c, k) => min[k] + c * step);
    let no = 0;
    let yes = 0;
    for (const v of views) {
      apply(v.P, X[0], X[1], X[2], q);
      if (q[0] < 0 || q[1] < 0 || q[0] >= v.width || q[1] >= v.height) {
        if (!v.open) no++;
      } else if (sample(v.sdf, v.width, v.height, q[0], q[1]) < -0.5) no++;
      else yes++;
      if (no > allowed) break;
    }
    if (no <= allowed && yes >= 3) field[i] = 1;
  }
  return { field, size: [N, N, N], origin: min, step };
}

export const solidOf = ({ field, size: [nx, ny], origin, step }) => {
  const solid = [];
  for (let i = 0; i < field.length; i++) if (field[i] > 0.4) solid.push([i % nx, ((i / nx) | 0) % ny, (i / nx / ny) | 0].map((v, k) => origin[k] + v * step));
  return solid;
};

// How well the outline v and the shape cover each other, seen from there (0..1).
function overlap(v, solid, step) {
  const q = [0, 0, 0];
  const cell = Math.max(2, 1.5 * step * v.zoom); // a little larger than a voxel appears
  const w = Math.ceil(v.width / cell) + 1;
  const filled = new Uint8Array(w * (Math.ceil(v.height / cell) + 1));
  for (const X of solid) {
    apply(v.P, X[0], X[1], X[2], q);
    if (q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height) filled[Math.floor(q[1] / cell) * w + Math.floor(q[0] / cell)] = 1;
  }
  let all = 0;
  let good = 0;
  for (let y = 1; y < v.height; y += 3) {
    for (let x = 1; x < v.width; x += 3) {
      const shape = filled[Math.floor(y / cell) * w + Math.floor(x / cell)];
      if (v.clear[y * v.width + x] > 0) {
        all++;
        good += shape;
      } else if (shape && v.sdf[y * v.width + x] < -1.5 * cell) all++;
    }
  }
  return good / Math.max(1, all);
}

// The independent test of the whole result: seen from every photo, the carved shape
// must fill the object's outline and not stand out beyond it. Repeating patterns can
// lead to camera positions that match all spots and are wrong all the same; then
// hardly anything of the shape is left. Returns the mean overlap (1 = perfect).
export function coverage(views, grid) {
  const solid = solidOf(grid);
  return views.reduce((sum, v) => sum + overlap(v, solid, grid.step), 0) / Math.max(1, views.length);
}

// How many outlines have to be taken for wrong? If a third of them show only the picture
// on a box, too little doubt leaves nothing but that picture, and the right outlines seem
// to be the wrong ones. The best answer is the one that most outlines agree with.
function doubtOf(views, trusted, ball) {
  const agreeing = (doubt) => {
    let some = trusted;
    let good = 0;
    for (let k = 0; k < 2; k++) {
      const grid = vote(some, ball, doubt);
      const solid = solidOf(grid);
      if (solid.length < 30) return 0;
      const fit = views.map((v) => overlap(v, solid, grid.step));
      good = fit.filter((f) => f >= GOOD).length;
      some = views.filter((_, i) => fit[i] > FAIR);
      if (some.length < 3) return 0;
    }
    return good;
  };
  let best = DOUBT;
  let most = agreeing(DOUBT);
  if (most >= 0.6 * views.length) return best;
  for (const doubt of [0.3, 0.4]) {
    const good = agreeing(doubt);
    if (good > most + 0.15 * views.length) [best, most] = [doubt, good];
  }
  return best;
}

// Has the photos whose outline does not fit the others looked at again, at the right
// place this time. views, ball: from locate() in arrange.js; spots: known points on the
// object. again: { look(number, points) -> outlines, crop(number, box) -> sharp cut-out }.
// Returns what changed:
// [{ number, mask, box, clear, sdf, tex, maybe, astray }].
export async function refocus({ views, ball, spots = [] }, again, tell) {
  const changed = new Set();
  const asked = new Map(); // view: how many others were trusted when it was looked at
  let trusted = views.filter((v) => v.trusted);
  let grid = null;
  let solid = null;
  const fits = (v) => overlap(v, solid, grid.step);
  const doubt = doubtOf(views, trusted, ball);
  const learn = () => {
    grid = vote(trusted, ball, doubt);
    solid = solidOf(grid);
    if (solid.length < 30) return false;
    trusted = views.filter((v) => fits(v) > FAIR);
    return trusted.length >= 3;
  };
  if (!learn() || !learn()) return [];
  if (views.every((v) => fits(v) >= GOOD)) return [];
  const most = 2 * views.length;
  const end = performance.now() + PATIENCE;
  for (let k = 0; k < most && performance.now() < end; k++) {
    // Those first that would be left out otherwise: time is short. From the photos that
    // are certain to those next to them: the shape is only known well as seen from there.
    const away = (v) => Math.min(...trusted.map((o) => (o === v ? Infinity : between(o.eye, v.eye))));
    const next = views
      .filter((v) => fits(v) < GOOD && (!asked.has(v) || (asked.get(v) < trusted.length - 2 && !trusted.includes(v))))
      .sort((a, b) => trusted.includes(a) - trusted.includes(b) || away(a) - away(b))[0];
    if (!next) break;
    asked.set(next, trusted.length);
    tell(Math.min(0.95, k / (views.length * 0.7)));
    const points = placesIn(next, solid, crossing(trusted.map(rayOf)));
    if (!points.length) continue;
    let best = fits(next) + 0.03;
    let better = false;
    const attempt = (mask) => {
      const known = next.hand ? mask.map((m, i) => (next.hand[i] ? 0 : m)) : mask;
      const box = boundingBox(known, next.width, next.height);
      if (!box) return;
      const clear = signedDistance(known, next.width, next.height);
      const sdf = next.hand ? signedDistance(mask.map((m, i) => m | next.hand[i]), next.width, next.height) : clear;
      const fit = fits({ ...next, clear, sdf });
      if (fit <= best) return;
      best = fit;
      better = true;
      Object.assign(next, { mask: known, box, clear, sdf, open: box.clipped, maybe: null });
    };
    const masks = await again.look(next.number, points);
    masks.forEach(attempt);
    // Often each look finds one part only, like the picture on a box: put them together,
    // and look once more where something is still missing.
    const join = (parts) => parts.forEach((mask) => {
      const both = mask.map((m, i) => (m || next.mask[i] ? 1 : 0));
      if (belongs(next, both, spots)) attempt(both);
    });
    if (best < GOOD) join(masks);
    if (best < GOOD) {
      const gaps = placesIn(next, solid.filter((X) => {
        const [x, y] = apply(next.P, X[0], X[1], X[2], [0, 0, 0]);
        return x > 0 && y > 0 && x < next.width && y < next.height && sample(next.sdf, next.width, next.height, x, y) < -3;
      }), null);
      if (gaps.length) join(await again.look(next.number, gaps));
    }
    if (!better) continue;
    changed.add(next);
    if (!learn()) break;
  }
  // Outlines that remain wrong are left out of everything.
  const result = views.filter((v) => !trusted.includes(v) && !changed.has(v)).map(({ number }) => ({ number, astray: true }));
  for (const v of changed) {
    const { number, mask, box, clear, sdf } = v;
    result.push({ number, mask, box, clear, sdf, maybe: null, astray: !trusted.includes(v), tex: await again.crop(number, box) });
  }
  return result;
}

// May the outline of v grow to this mask? Not if hardly any known point of the object
// lies in what is added, though it should: then it is the thing next to it, like the
// next box on the shelf. Where the object has few points, nothing can be said.
export function belongs(v, mask, spots) {
  const q = [0, 0, 0];
  const area = [0, 0]; // before, added
  const found = [0, 0];
  mask.forEach((m, i) => m && area[v.mask[i] ? 0 : 1]++);
  for (const X of spots) {
    apply(v.P, X[0], X[1], X[2], q);
    if (!(q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height)) continue;
    const i = Math.floor(q[1]) * v.width + Math.floor(q[0]);
    if (mask[i]) found[v.mask[i] ? 0 : 1]++;
  }
  const expected = (found[0] / Math.max(1, area[0])) * area[1];
  return expected < 10 || found[1] > 0.2 * expected;
}

// Where to point at the object in a photo (0..1): its middle, and either end.
function placesIn(v, solid, middle) {
  const q = [0, 0, 0];
  const centre = middle && apply(v.P, ...middle, q).slice(0, 2);
  const at = solid.flatMap((X) => (apply(v.P, X[0], X[1], X[2], q), q[0] > 2 && q[1] > 2 && q[0] < v.width - 2 && q[1] < v.height - 2 ? [[q[0], q[1]]] : []));
  if (at.length < 10) return [];
  const mean = (list) => [0, 1].map((k) => list.reduce((s, p) => s + p[k], 0) / list.length);
  const [x, y] = mean(at);
  let [a, b, c] = [0, 0, 0];
  for (const p of at) {
    a += (p[0] - x) ** 2;
    b += (p[0] - x) * (p[1] - y);
    c += (p[1] - y) ** 2;
  }
  const angle = Math.atan2(2 * b, a - c) / 2;
  const along = at.map((p) => [(p[0] - x) * Math.cos(angle) + (p[1] - y) * Math.sin(angle), p]).sort((p, r) => p[0] - r[0]).map(([, p]) => p);
  const part = (from, to) => mean(along.slice(Math.floor(from * along.length), Math.ceil(to * along.length)));
  return [centre, [x, y], part(0.1, 0.35), part(0.65, 0.9)].flatMap((p) => (p && p[0] > 0 && p[1] > 0 && p[0] < v.width && p[1] < v.height ? [[p[0] / v.width, p[1] / v.height]] : []));
}

// Finds photos whose outline is wrong (object cut off, something else recognised)
// and leaves their outline out; the photo stays for the surface. Every point known
// to lie on the object must be within the object's outline in all photos, even in
// those that show it from behind.
export function judgeOutlines(views, points, space) {
  const N = 40;
  const q = [0, 0, 0];
  const outside = (v, X, slack) => {
    apply(v.P, X[0], X[1], X[2], q);
    if (q[0] < 0 || q[1] < 0 || q[0] > v.width || q[1] > v.height) return !v.open;
    return sample(v.sdf, v.width, v.height, q[0], q[1]) < -slack - v.tolerance;
  };
  for (const v of views) v.carves = !v.astray;
  let least = 0.05;
  if (points.length < 60) {
    // Hardly any points: the space nearly all outlines agree on has to do.
    least = 0.25;
    const cell = (space.max[0] - space.min[0]) / N;
    points = [];
    for (let k = 0; k < N ** 3; k++) {
      const X = [k % N, ((k / N) | 0) % N, (k / N / N) | 0].map((c, a) => space.min[a] + (c + 0.5) * cell);
      let no = 0;
      for (const v of views) if (outside(v, X, 0) && ++no > views.length * 0.12) break;
      if (no <= views.length * 0.12) points.push(X);
    }
  }
  const share = views.map((v) => v.astray ? 0 : points.reduce((s, X) => s + (outside(v, X, 2) ? 1 : 0), 0) / Math.max(1, points.length));
  const usual = [...share].sort((a, b) => a - b)[share.length >> 1];
  const good = share.map((s) => s <= Math.max(least, 2 * usual));
  if (good.filter(Boolean).length >= Math.max(5, views.length * 0.4)) views.forEach((v, i) => (v.carves &&= good[i]));
}

