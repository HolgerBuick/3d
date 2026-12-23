// Where photos were taken from, computed from points seen in them: the standard
// minimal solvers of multi-view geometry, each inside a RANSAC loop, which finds
// the answer most points agree on and so copes with wrong matches.
//
// A camera sees object point X at R X + t; picture coordinates here are "rays"
// (x, y) = position relative to the centre, divided by the focal length.
import { cross, dot, flip, minus, product, realRoots, reduce, rotation, times, unit, cholesky } from './linear.js';

// Repeatable pseudo-random numbers: same photos, same model.
export function dice(seed = 1) {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

function pick(random, count, n) {
  const set = [];
  while (set.length < count) {
    const k = Math.floor(random() * n);
    if (!set.includes(k)) set.push(k);
  }
  return set;
}

// ---------- Two photos: essential matrix from five points (Nistér 2004) ----------

// Monomials of x, y, z up to third degree, in Nistér's order.
const CUBIC = ['xxx', 'yyy', 'xxy', 'xyy', 'xxz', 'xx', 'yyz', 'yy', 'xyz', 'xy', 'xzz', 'xz', 'x', 'yzz', 'yz', 'y', 'zzz', 'zz', 'z', ''];
const QUADRATIC = ['xx', 'xy', 'xz', 'x', 'yy', 'yz', 'y', 'zz', 'z', ''];
const LINEAR = ['x', 'y', 'z', ''];
const table = (a, b, to) => a.map((p) => b.map((q) => to.indexOf([...p, ...q].sort().join(''))));
const TO2 = table(LINEAR, LINEAR, QUADRATIC);
const TO3 = table(QUADRATIC, LINEAR, CUBIC);

function multiply(p, q, to, size, out = new Float64Array(size), factor = 1) {
  for (let i = 0; i < p.length; i++) {
    const v = p[i] * factor;
    if (v) for (let j = 0; j < 4; j++) out[to[i][j]] += v * q[j];
  }
  return out;
}

// a, b: five rays each [[x, y]]. Returns up to ten matrices E with b' E a = 0.
export function fivePoint(a, b) {
  // The 9 unknowns of E, 5 equations: a four-dimensional family remains.
  const M = new Float64Array(45);
  for (let i = 0; i < 5; i++) {
    const [x, y] = a[i];
    const [u, v] = b[i];
    M.set([u * x, u * y, u, v * x, v * y, v, x, y, 1], i * 9);
  }
  // Reduce with column exchange, for precision.
  const order = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  for (let c = 0; c < 5; c++) {
    let best = [0, c, c];
    for (let r = c; r < 5; r++) for (let k = c; k < 9; k++) if (Math.abs(M[r * 9 + k]) > best[0]) best = [Math.abs(M[r * 9 + k]), r, k];
    if (best[0] < 1e-12) return [];
    for (let r = 0; r < 5; r++) [M[r * 9 + c], M[r * 9 + best[2]]] = [M[r * 9 + best[2]], M[r * 9 + c]];
    [order[c], order[best[2]]] = [order[best[2]], order[c]];
    for (let k = 0; k < 9; k++) [M[c * 9 + k], M[best[1] * 9 + k]] = [M[best[1] * 9 + k], M[c * 9 + k]];
    const pivot = M[c * 9 + c];
    for (let k = c; k < 9; k++) M[c * 9 + k] /= pivot;
    for (let r = 0; r < 5; r++) {
      const f = M[r * 9 + c];
      if (r !== c && f) for (let k = c; k < 9; k++) M[r * 9 + k] -= f * M[c * 9 + k];
    }
  }
  const basis = [];
  for (let k = 5; k < 9; k++) {
    const v = new Float64Array(9);
    v[order[k]] = 1;
    for (let r = 0; r < 5; r++) v[order[r]] = -M[r * 9 + k];
    for (const other of basis) {
      const share = v.reduce((s, x, i) => s + x * other[i], 0);
      for (let i = 0; i < 9; i++) v[i] -= share * other[i];
    }
    const length = Math.hypot(...v);
    basis.push(v.map((x) => x / length));
  }
  // E = x B0 + y B1 + z B2 + B3 must satisfy ten cubic equations.
  const e = Array.from({ length: 9 }, (_, i) => basis.map((v) => v[i]));
  const EEt = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const sum = new Float64Array(10);
      for (let k = 0; k < 3; k++) multiply(e[r * 3 + k], e[c * 3 + k], TO2, 10, sum);
      EEt.push(sum);
    }
  }
  const half = EEt[0].map((v, i) => (v + EEt[4][i] + EEt[8][i]) / 2);
  for (const d of [0, 4, 8]) for (let i = 0; i < 10; i++) EEt[d][i] -= half[i];
  const A = new Float64Array(200);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      const row = A.subarray((r * 3 + c) * 20, (r * 3 + c + 1) * 20);
      for (let k = 0; k < 3; k++) multiply(EEt[r * 3 + k], e[k * 3 + c], TO3, 20, row);
    }
  }
  const last = A.subarray(180, 200);
  for (const [i, j, k, l, m] of [[1, 5, 2, 4, 6], [2, 3, 0, 5, 7], [0, 4, 1, 3, 8]]) {
    const minor = multiply(e[i], e[j], TO2, 10);
    multiply(e[k], e[l], TO2, 10, minor, -1);
    multiply(minor, e[m], TO3, 20, last);
  }
  if (!reduce(A, 10, 20)) return [];
  // Three equations in x and y whose coefficients are polynomials in z.
  const B = [[4, 5], [6, 7], [8, 9]].map(([top, low]) => {
    const p = A.subarray(top * 20 + 10, top * 20 + 20);
    const q = A.subarray(low * 20 + 10, low * 20 + 20);
    return [
      [p[2], p[1] - q[2], p[0] - q[1], -q[0]],
      [p[5], p[4] - q[5], p[3] - q[4], -q[3]],
      [p[9], p[8] - q[9], p[7] - q[8], p[6] - q[7], -q[6]],
    ];
  });
  const poly = (p, q, factor = 1, out = new Array(p.length + q.length - 1).fill(0)) => {
    for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length; j++) out[i + j] += factor * p[i] * q[j];
    return out;
  };
  const minor = (r, s, i, j) => poly(B[s][i], B[r][j], -1, poly(B[r][i], B[s][j]));
  const total = poly(minor(0, 1, 0, 1), B[2][2]);
  poly(minor(1, 2, 0, 1), B[0][2], 1, total);
  poly(minor(0, 2, 0, 1), B[1][2], -1, total);
  return realRoots(total).flatMap((z) => {
    const at = B.map((row) => row.map((p) => p.reduceRight((v, k) => v * z + k, 0)));
    let v = [0, 0, 0];
    for (const [r, s] of [[0, 1], [0, 2], [1, 2]]) {
      const w = cross(at[r], at[s]);
      if (dot(w, w) > dot(v, v)) v = w;
    }
    if (Math.abs(v[2]) < 1e-14) return [];
    const [x, y] = [v[0] / v[2], v[1] / v[2]];
    const E = e.map((c) => c[0] * x + c[1] * y + c[2] * z + c[3]);
    const length = Math.hypot(...E);
    return length > 0 && Number.isFinite(length) ? [E.map((c) => c / length)] : [];
  });
}

// Squared distance (Sampson) of a match from the epipolar geometry.
function sampson(E, a, b) {
  const [x, y] = a;
  const [u, v] = b;
  const p = E[0] * x + E[1] * y + E[2];
  const q = E[3] * x + E[4] * y + E[5];
  const r = E[6] * x + E[7] * y + E[8];
  const s = E[0] * u + E[3] * v + E[6];
  const t = E[1] * u + E[4] * v + E[7];
  const d = u * p + v * q + r;
  return (d * d) / (p * p + q * q + s * s + t * t);
}

// The two rotations and two directions E allows.
function motions(E) {
  const rows = [E.slice(0, 3), E.slice(3, 6), E.slice(6, 9)];
  const cofactors = [...cross(rows[1], rows[2]), ...cross(rows[2], rows[0]), ...cross(rows[0], rows[1])];
  const half = E.reduce((s, v) => s + v * v, 0) / 2;
  const T = [0, 1, 2].map((r) => [0, 1, 2].map((c) => (r === c ? half : 0) - dot(rows[r], rows[c])));
  const k = [0, 1, 2].reduce((m, i) => (T[i][i] > T[m][m] ? i : m), 0);
  const root = Math.sqrt(Math.max(1e-30, T[k][k]));
  const t = T[k].map((v) => v / root);
  return [1, -1].flatMap((sign) => {
    const s = t.map((v) => v * sign);
    const tE = product([0, -s[2], s[1], s[2], 0, -s[0], -s[1], s[0], 0], E);
    const R = cofactors.map((v, i) => (v - tE[i]) / dot(t, t));
    return [{ R, t: unit(t) }, { R, t: unit(t).map((v) => -v) }];
  });
}

// Point seen along two or more rays; shots: [{ R, t, ray: [x, y] }]
export function triangulate(shots) {
  // Least distance from all rays, then a few Gauss-Newton steps on the pictures.
  const A = [0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (const { R, t, ray } of shots) {
    const back = flip(R);
    const d = unit(times(back, [...ray, 1]));
    const c = times(back, t).map((v) => -v);
    const m = [1 - d[0] * d[0], -d[0] * d[1], -d[0] * d[2], 1 - d[1] * d[1], -d[1] * d[2], 1 - d[2] * d[2]];
    for (let k = 0; k < 6; k++) A[k] += m[k];
    b[0] += m[0] * c[0] + m[1] * c[1] + m[2] * c[2];
    b[1] += m[1] * c[0] + m[3] * c[1] + m[4] * c[2];
    b[2] += m[2] * c[0] + m[4] * c[1] + m[5] * c[2];
  }
  let X = solve3(A, b);
  for (let round = 0; X && round < 3; round++) {
    const H = [0, 0, 0, 0, 0, 0];
    const g = [0, 0, 0];
    for (const { R, t, ray } of shots) {
      const p = times(R, X);
      const z = p[2] + t[2];
      if (z <= 1e-9) return null;
      for (const [axis, r] of [[0, (p[0] + t[0]) / z], [1, (p[1] + t[1]) / z]]) {
        const J = [0, 1, 2].map((k) => (R[axis * 3 + k] - r * R[6 + k]) / z);
        const e = ray[axis] - r;
        H[0] += J[0] * J[0];
        H[1] += J[0] * J[1];
        H[2] += J[0] * J[2];
        H[3] += J[1] * J[1];
        H[4] += J[1] * J[2];
        H[5] += J[2] * J[2];
        for (let k = 0; k < 3; k++) g[k] += J[k] * e;
      }
    }
    const step = solve3(H, g);
    if (!step) break;
    X = X.map((v, k) => v + step[k]);
  }
  return X;
}

function solve3([a, b, c, d, e, f], g) {
  const S = [a, b, c, b, d, e, c, e, f];
  const x = [...g];
  return cholesky(S, x, 3) && x.every(Number.isFinite) ? x : null;
}

// Rays a[i] and b[i] of matched points; limit: allowed error (ray units).
// Returns { R, t, inliers, angle } (camera b relative to a, |t| = 1) or null.
export function relativePose(a, b, limit, random) {
  const n = a.length;
  if (n < 8) return null;
  const most = limit * limit;
  let best = { cost: Infinity };
  let rounds = 400;
  for (let k = 0; k < rounds; k++) {
    const set = pick(random, 5, n);
    for (const E of fivePoint(set.map((i) => a[i]), set.map((i) => b[i]))) {
      let cost = 0;
      let count = 0;
      for (let i = 0; i < n && cost < best.cost; i++) {
        const e = sampson(E, a[i], b[i]);
        if (e < most) count++;
        cost += Math.min(1, e / most);
      }
      if (cost >= best.cost) continue;
      best = { cost, E, count };
      rounds = Math.min(rounds, Math.ceil(Math.log(0.002) / Math.log(1 - Math.min(0.999, (count / n) ** 5))) + 5);
    }
  }
  if (!best.E) return null;
  const close = a.map((_, i) => i).filter((i) => sampson(best.E, a[i], b[i]) < most);
  if (close.length < 8) return null;
  let found = null;
  for (const { R, t } of motions(best.E)) {
    const inliers = [];
    const angles = [];
    const centre = times(flip(R), t).map((v) => -v);
    for (const i of close) {
      const X = triangulate([{ R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0], ray: a[i] }, { R, t, ray: b[i] }]);
      if (!X || X[2] <= 0 || times(R, X)[2] + t[2] <= 0) continue;
      inliers.push(i);
      angles.push(between(X, minus(X, centre)));
    }
    if (inliers.length > (found?.inliers.length ?? 0)) {
      angles.sort((p, q) => p - q);
      found = { E: best.E, R, t, inliers, angle: angles[angles.length >> 1] };
    }
  }
  return found;
}

// Angle between two directions.
export const between = (u, v) => Math.atan2(Math.hypot(...cross(u, v)), dot(u, v));

// ---------- One more photo: pose from three known points (Grunert) ----------

// X: three points, d: unit rays to them. Returns up to four { R, t }.
export function threePoint(X, d) {
  const a2 = square(minus(X[1], X[2]));
  const b2 = square(minus(X[0], X[2]));
  const c2 = square(minus(X[0], X[1]));
  if (!(Math.min(a2, b2, c2) > 1e-18)) return [];
  const [ca, cb, cg] = [dot(d[1], d[2]), dot(d[0], d[2]), dot(d[0], d[1])];
  const q = (a2 - c2) / b2;
  const s = (a2 + c2) / b2;
  const quartic = [
    (1 + q) ** 2 - (4 * a2 * cg * cg) / b2,
    4 * (-q * (1 + q) * cb + (2 * a2 * cg * cg * cb) / b2 - (1 - s) * ca * cg),
    2 * (q * q - 1 + 2 * q * q * cb * cb + (2 * (b2 - c2) * ca * ca) / b2 - 4 * s * ca * cb * cg + (2 * (b2 - a2) * cg * cg) / b2),
    4 * (q * (1 - q) * cb - (1 - s) * ca * cg + (2 * c2 * ca * ca * cb) / b2),
    (q - 1) ** 2 - (4 * c2 * ca * ca) / b2,
  ];
  const F = frame(X);
  return realRoots(quartic).flatMap((v) => {
    if (v <= 0) return [];
    const u = ((q - 1) * v * v - 2 * q * cb * v + 1 + q) / (2 * (cg - v * ca));
    const s1 = Math.sqrt(b2 / (1 + v * v - 2 * v * cb));
    if (!(u > 0) || !Number.isFinite(s1 * u)) return [];
    const Y = [d[0].map((k) => k * s1), d[1].map((k) => k * s1 * u), d[2].map((k) => k * s1 * v)];
    const R = product(flip(frame(Y)), F);
    const moved = times(R, X[0]);
    return [{ R, t: minus(Y[0], moved) }];
  });
}
const square = (v) => dot(v, v);

// Axes (as rows) fixed to a triangle.
function frame([p, q, r]) {
  const x = unit(minus(q, p));
  const z = unit(cross(x, minus(r, p)));
  return [...x, ...cross(z, x), ...z];
}

// Pose of a photo from known points X[i] and rays[i]; limit in ray units.
// Returns { R, t, inliers } or null.
export function absolutePose(X, rays, limit, random) {
  const n = X.length;
  if (n < 6) return null;
  const most = limit * limit;
  const miss = ({ R, t }, i) => {
    const p = X[i];
    const z = R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2];
    if (z <= 0) return Infinity;
    const x = (R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0]) / z - rays[i][0];
    const y = (R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1]) / z - rays[i][1];
    return x * x + y * y;
  };
  const lines = rays.map((r) => unit([...r, 1]));
  let best = { cost: Infinity };
  let rounds = 1500;
  for (let k = 0; k < rounds; k++) {
    const set = pick(random, 3, n);
    for (const pose of threePoint(set.map((i) => X[i]), set.map((i) => lines[i]))) {
      let cost = 0;
      let count = 0;
      for (let i = 0; i < n && cost < best.cost; i++) {
        const e = miss(pose, i);
        if (e < most) count++;
        cost += Math.min(1, e / most);
      }
      if (cost >= best.cost) continue;
      best = { cost, pose };
      rounds = Math.min(rounds, Math.ceil(Math.log(0.001) / Math.log(1 - Math.min(0.999, (count / n) ** 3))) + 10);
    }
  }
  let { pose } = best;
  if (!pose) return null;
  const inside = () => X.map((_, i) => i).filter((i) => miss(pose, i) < most);
  for (let round = 0; round < 3; round++) {
    const set = inside();
    if (set.length < 6) return null;
    pose = polish(pose, set.map((i) => X[i]), set.map((i) => rays[i]));
  }
  return { ...pose, inliers: inside() };
}

// Least squares for a single photo.
function polish({ R, t }, X, rays) {
  for (let round = 0; round < 4; round++) {
    const H = new Float64Array(36);
    const g = new Float64Array(6);
    for (let i = 0; i < X.length; i++) {
      const p = times(R, X[i]);
      const [x, y, z] = [p[0] + t[0], p[1] + t[1], p[2] + t[2]];
      const [u, v] = [x / z, y / z];
      const Ju = [(-u * p[1]) / z, p[2] / z + (u * p[0]) / z, -p[1] / z, 1 / z, 0, -u / z];
      const Jv = [-p[2] / z - (v * p[1]) / z, (v * p[0]) / z, p[0] / z, 0, 1 / z, -v / z];
      for (const [J, e] of [[Ju, rays[i][0] - u], [Jv, rays[i][1] - v]]) {
        for (let r = 0; r < 6; r++) {
          g[r] += J[r] * e;
          for (let c = 0; c < 6; c++) H[r * 6 + c] += J[r] * J[c];
        }
      }
    }
    for (let k = 0; k < 6; k++) H[k * 7] *= 1 + 1e-9;
    if (!cholesky(H, g, 6)) break;
    R = product(rotation([g[0], g[1], g[2]]), R);
    t = [t[0] + g[3], t[1] + g[4], t[2] + g[5]];
  }
  return { R, t };
}
