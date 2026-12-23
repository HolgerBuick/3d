// Bundle adjustment: moves all cameras and points at once so that every point is
// seen where the photos show it (Levenberg-Marquardt with Schur complement).
// Everything lives in flat number arrays, as this is where most time is spent.
import { cholesky, product, rotation } from './linear.js';

// cameras: [{ R, t, lens }], lenses: [{ focal, prior, loose }] (pixels; loose =
// how far, as a share, the focal length may be from the prior), points: [[x, y, z]],
// seen: [{ camera, point, x, y }] with x, y in pixels from the picture's centre, a
// point at most once per camera. Changes cameras, lenses and points in place.
export function adjust({ cameras, lenses, points, seen }, { rounds = 12, soft = 1, enough = 2e-4 } = {}) {
  const C = cameras.length;
  const L = lenses.length;
  const N = points.length;
  const M = seen.length;
  const size = C * 6 + L;
  const soft2 = soft * soft;

  // Observations sorted by point, then camera.
  const order = seen.map((_, i) => i).sort((a, b) => seen[a].point - seen[b].point || seen[a].camera - seen[b].camera);
  const from = new Int32Array(N + 1);
  const cam = new Int32Array(M);
  const of = new Int32Array(M);
  const x = new Float64Array(M);
  const y = new Float64Array(M);
  order.forEach((i, m) => {
    cam[m] = seen[i].camera;
    of[m] = seen[i].point;
    x[m] = seen[i].x;
    y[m] = seen[i].y;
    from[seen[i].point + 1] = m + 1;
  });
  for (let p = 1; p <= N; p++) from[p] = Math.max(from[p], from[p - 1]);
  const lensOf = Int32Array.from(cameras, (c) => c.lens);

  let pose = new Float64Array(C * 12); // R, t
  cameras.forEach(({ R, t }, c) => {
    pose.set(R, c * 12);
    pose.set(t, c * 12 + 9);
  });
  let focal = Float64Array.from(lenses, (l) => l.focal);
  let X = new Float64Array(N * 3);
  points.forEach((p, i) => X.set(p, i * 3));

  const cost = (T, f, P) => {
    let sum = 0;
    for (let m = 0; m < M; m++) {
      const a = cam[m] * 12;
      const p = of[m] * 3;
      const [px, py, pz] = [P[p], P[p + 1], P[p + 2]];
      const z = T[a + 6] * px + T[a + 7] * py + T[a + 8] * pz + T[a + 11];
      if (z <= 1e-6) {
        sum += 50;
        continue;
      }
      const q = f[lensOf[cam[m]]] / z;
      const u = q * (T[a] * px + T[a + 1] * py + T[a + 2] * pz + T[a + 9]) - x[m];
      const v = q * (T[a + 3] * px + T[a + 4] * py + T[a + 5] * pz + T[a + 10]) - y[m];
      sum += Math.log(1 + (u * u + v * v) / soft2); // Cauchy: outliers hardly pull
    }
    lenses.forEach(({ prior, loose }, l) => (sum += M * 0.02 * (Math.log(f[l] / prior) / loose) ** 2));
    return sum;
  };

  const S0 = new Float64Array(size * size);
  const S = new Float64Array(size * size);
  const b0 = new Float64Array(size);
  const V = new Float64Array(N * 6);
  const g = new Float64Array(N * 3);
  const W = new Float64Array(M * 18); // camera (6) by point (3)
  const F = new Float64Array(N * L * 3); // focal length by point
  const I = new Float64Array(N * 6);
  const J = new Float64Array(6);
  const Jp = new Float64Array(3);
  const WI = new Float64Array(C * 18 + L * 3);

  let now = cost(pose, focal, X);
  let damping = 1e-3;
  for (let round = 0; round < rounds; round++) {
    for (const a of [S0, b0, V, g, W, F]) a.fill(0);
    for (let m = 0; m < M; m++) {
      const a = cam[m] * 12;
      const n = of[m];
      const p = n * 3;
      const px = pose[a] * X[p] + pose[a + 1] * X[p + 1] + pose[a + 2] * X[p + 2];
      const py = pose[a + 3] * X[p] + pose[a + 4] * X[p + 1] + pose[a + 5] * X[p + 2];
      const pz = pose[a + 6] * X[p] + pose[a + 7] * X[p + 1] + pose[a + 8] * X[p + 2];
      const z = pz + pose[a + 11];
      if (z <= 1e-6) continue;
      const lens = lensOf[cam[m]];
      const f = focal[lens];
      const q = f / z;
      const u = (px + pose[a + 9]) / z;
      const v = (py + pose[a + 10]) / z;
      const eu = x[m] - f * u;
      const ev = y[m] - f * v;
      const weight = 1 / (soft2 + eu * eu + ev * ev);
      const at = cam[m] * 6;
      const own = C * 6 + lens;
      for (let axis = 0; axis < 2; axis++) {
        const r = axis ? v : u;
        const e = weight * (axis ? ev : eu);
        if (axis) {
          J[0] = q * (-pz - r * py);
          J[1] = q * r * px;
          J[2] = q * px;
          J[3] = 0;
          J[4] = q;
        } else {
          J[0] = -q * r * py;
          J[1] = q * (pz + r * px);
          J[2] = -q * py;
          J[3] = q;
          J[4] = 0;
        }
        J[5] = -q * r;
        const Jf = f * r; // for the logarithm of the focal length
        for (let j = 0; j < 3; j++) Jp[j] = q * (pose[a + axis * 3 + j] - r * pose[a + 6 + j]);
        for (let i = 0; i < 6; i++) {
          const w = weight * J[i];
          b0[at + i] += J[i] * e;
          const row = (at + i) * size + at;
          for (let j = 0; j <= i; j++) S0[row + j] += w * J[j];
          S0[own * size + at + i] += w * Jf;
          const k = m * 18 + i * 3;
          W[k] += w * Jp[0];
          W[k + 1] += w * Jp[1];
          W[k + 2] += w * Jp[2];
        }
        S0[own * size + own] += weight * Jf * Jf;
        b0[own] += Jf * e;
        for (let j = 0; j < 3; j++) {
          F[(n * L + lens) * 3 + j] += weight * Jf * Jp[j];
          g[p + j] += Jp[j] * e;
        }
        const k = n * 6;
        V[k] += weight * Jp[0] * Jp[0];
        V[k + 1] += weight * Jp[0] * Jp[1];
        V[k + 2] += weight * Jp[0] * Jp[2];
        V[k + 3] += weight * Jp[1] * Jp[1];
        V[k + 4] += weight * Jp[1] * Jp[2];
        V[k + 5] += weight * Jp[2] * Jp[2];
      }
    }
    lenses.forEach(({ prior, loose }, l) => {
      const at = C * 6 + l;
      const w = (M * 0.02) / loose ** 2;
      S0[at * size + at] += w;
      b0[at] -= w * Math.log(focal[l] / prior);
    });

    let better = false;
    let gain = 0;
    for (let trial = 0; trial < 6 && !better; trial++) {
      S.set(S0);
      const b = Float64Array.from(b0);
      for (let i = 0; i < size; i++) S[i * size + i] += damping * S0[i * size + i] + 1e-9;
      for (let n = 0; n < N; n++) {
        // Inverse of the point's own 3x3 part.
        const k = n * 6;
        const a = V[k] * (1 + damping) + 1e-12;
        const d = V[k + 3] * (1 + damping) + 1e-12;
        const h = V[k + 5] * (1 + damping) + 1e-12;
        const [o, c, e] = [V[k + 1], V[k + 2], V[k + 4]];
        const A = d * h - e * e;
        const B = c * e - o * h;
        const D = o * e - c * d;
        const det = a * A + o * B + c * D;
        const i0 = (I[k] = A / det);
        const i1 = (I[k + 1] = B / det);
        const i2 = (I[k + 2] = D / det);
        const i3 = (I[k + 3] = (a * h - c * c) / det);
        const i4 = (I[k + 4] = (o * c - a * e) / det);
        const i5 = (I[k + 5] = (a * d - o * o) / det);
        const [first, last] = [from[n], from[n + 1]];
        const rows = (last - first) * 6;
        for (let r = 0; r < rows + L; r++) {
          const source = r < rows ? W : F;
          const w = r < rows ? first * 18 + r * 3 : (n * L + r - rows) * 3;
          const [w0, w1, w2] = [source[w], source[w + 1], source[w + 2]];
          WI[r * 3] = w0 * i0 + w1 * i1 + w2 * i2;
          WI[r * 3 + 1] = w0 * i1 + w1 * i3 + w2 * i4;
          WI[r * 3 + 2] = w0 * i2 + w1 * i4 + w2 * i5;
        }
        const p = n * 3;
        for (let r = 0; r < rows + L; r++) {
          const l0 = WI[r * 3];
          const l1 = WI[r * 3 + 1];
          const l2 = WI[r * 3 + 2];
          if (!l0 && !l1 && !l2) continue;
          const place = r < rows ? cam[first + ((r / 6) | 0)] * 6 + (r % 6) : C * 6 + r - rows;
          b[place] -= l0 * g[p] + l1 * g[p + 1] + l2 * g[p + 2];
          const line = place * size;
          const until = Math.min(last, r < rows ? first + ((r / 6) | 0) + 1 : last);
          for (let m = first; m < until; m++) {
            const w = m * 18;
            const to = line + cam[m] * 6;
            for (let j = 0; j < 6; j++) S[to + j] -= l0 * W[w + j * 3] + l1 * W[w + j * 3 + 1] + l2 * W[w + j * 3 + 2];
          }
          if (r >= rows) {
            for (let l = 0; l <= r - rows; l++) {
              const w = (n * L + l) * 3;
              S[line + C * 6 + l] -= l0 * F[w] + l1 * F[w + 1] + l2 * F[w + 2];
            }
          }
        }
      }
      if (!cholesky(S, b, size)) {
        damping *= 10;
        continue;
      }
      const T = new Float64Array(C * 12);
      for (let c = 0; c < C; c++) {
        T.set(product(rotation([b[c * 6], b[c * 6 + 1], b[c * 6 + 2]]), pose.subarray(c * 12, c * 12 + 9)), c * 12);
        for (let k = 0; k < 3; k++) T[c * 12 + 9 + k] = pose[c * 12 + 9 + k] + b[c * 6 + 3 + k];
      }
      const f = focal.map((v, l) => v * Math.exp(Math.max(-0.2, Math.min(0.2, b[C * 6 + l]))));
      const Y = Float64Array.from(X);
      for (let n = 0; n < N; n++) {
        let [r0, r1, r2] = [g[n * 3], g[n * 3 + 1], g[n * 3 + 2]];
        for (let m = from[n]; m < from[n + 1]; m++) {
          for (let i = 0; i < 6; i++) {
            const s = b[cam[m] * 6 + i];
            r0 -= W[m * 18 + i * 3] * s;
            r1 -= W[m * 18 + i * 3 + 1] * s;
            r2 -= W[m * 18 + i * 3 + 2] * s;
          }
        }
        for (let l = 0; l < L; l++) {
          const s = b[C * 6 + l];
          r0 -= F[(n * L + l) * 3] * s;
          r1 -= F[(n * L + l) * 3 + 1] * s;
          r2 -= F[(n * L + l) * 3 + 2] * s;
        }
        const k = n * 6;
        Y[n * 3] += I[k] * r0 + I[k + 1] * r1 + I[k + 2] * r2;
        Y[n * 3 + 1] += I[k + 1] * r0 + I[k + 3] * r1 + I[k + 4] * r2;
        Y[n * 3 + 2] += I[k + 2] * r0 + I[k + 4] * r1 + I[k + 5] * r2;
      }
      const next = cost(T, f, Y);
      if (next < now) {
        better = true;
        [pose, focal, X] = [T, f, Y];
        damping = Math.max(1e-9, damping / 5);
        gain = (now - next) / now;
        now = next;
      } else damping *= 8;
    }
    if (!better || gain < enough) break;
  }
  cameras.forEach((c, i) => {
    c.R = [...pose.subarray(i * 12, i * 12 + 9)];
    c.t = [...pose.subarray(i * 12 + 9, i * 12 + 12)];
  });
  lenses.forEach((l, i) => (l.focal = focal[i]));
  points.forEach((_, i) => (points[i] = [...X.subarray(i * 3, i * 3 + 3)]));
  return now;
}
