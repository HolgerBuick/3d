// Small linear algebra and polynomials. Matrices are flat arrays, row by row.
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const minus = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const unit = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const times = (M, v) => [
  M[0] * v[0] + M[1] * v[1] + M[2] * v[2],
  M[3] * v[0] + M[4] * v[1] + M[5] * v[2],
  M[6] * v[0] + M[7] * v[1] + M[8] * v[2],
];
export const flip = (M) => [M[0], M[3], M[6], M[1], M[4], M[7], M[2], M[5], M[8]]; // transposed
export function product(A, B) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) out[r * 3 + c] = A[r * 3] * B[c] + A[r * 3 + 1] * B[3 + c] + A[r * 3 + 2] * B[6 + c];
  return out;
}

// Rotation by the length of w about its direction.
export function rotation(w) {
  const angle = Math.hypot(...w);
  const [x, y, z] = angle > 1e-12 ? w.map((v) => v / angle) : [0, 0, 1];
  const s = Math.sin(angle);
  const c = Math.cos(angle);
  const k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, y * x * k + z * s, c + y * y * k, y * z * k - x * s, z * x * k - y * s, z * y * k + x * s, c + z * z * k];
}

// Inverse of a symmetric 3x3 matrix given as [xx, xy, xz, yy, yz, zz]; null if singular.
export function invertSymmetric([a, b, c, d, e, f]) {
  const A = d * f - e * e;
  const B = c * e - b * f;
  const C = b * e - c * d;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-300)) return null;
  return [A / det, B / det, C / det, (a * f - c * c) / det, (b * c - a * e) / det, (a * d - b * b) / det];
}

// Solves S x = b for a symmetric positive S (n x n) in place; false if it is not.
export function cholesky(S, b, n) {
  for (let i = 0; i < n; i++) {
    const ri = i * n;
    for (let j = 0; j <= i; j++) {
      const rj = j * n;
      let sum = S[ri + j];
      for (let k = 0; k < j; k++) sum -= S[ri + k] * S[rj + k];
      if (i === j) {
        if (!(sum > 0)) return false;
        S[ri + i] = Math.sqrt(sum);
      } else S[ri + j] = sum / S[rj + j];
    }
  }
  for (let i = 0; i < n; i++) {
    let sum = b[i];
    for (let k = 0; k < i; k++) sum -= S[i * n + k] * b[k];
    b[i] = sum / S[i * n + i];
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let k = i + 1; k < n; k++) sum -= S[k * n + i] * b[k];
    b[i] = sum / S[i * n + i];
  }
  return true;
}

// Gauss-Jordan with row exchange: turns the left square of an n x m matrix into
// the identity. false if that is impossible.
export function reduce(M, n, m) {
  for (let c = 0; c < n; c++) {
    let best = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r * m + c]) > Math.abs(M[best * m + c])) best = r;
    const pivot = M[best * m + c];
    if (!(Math.abs(pivot) > 1e-14)) return false;
    for (let k = c; k < m; k++) {
      const v = M[best * m + k] / pivot;
      M[best * m + k] = M[c * m + k];
      M[c * m + k] = v;
    }
    for (let r = 0; r < n; r++) {
      const f = M[r * m + c];
      if (r === c || !f) continue;
      for (let k = c; k < m; k++) M[r * m + k] -= f * M[c * m + k];
    }
  }
  return true;
}

// Real roots between -1 and 1 of p[0] + p[1] x + …: between two neighbouring
// roots of the derivative there is at most one.
function rootsWithin(p) {
  const value = (x) => {
    let v = 0;
    for (let k = p.length - 1; k >= 0; k--) v = v * x + p[k];
    return v;
  };
  if (p.length < 2) return [];
  if (p.length === 2) {
    const x = -p[0] / p[1];
    return x >= -1 && x <= 1 ? [x] : [];
  }
  const stops = [-1, ...rootsWithin(p.slice(1).map((v, k) => v * (k + 1))), 1];
  const found = [];
  for (let i = 1; i < stops.length; i++) {
    let [a, b] = [stops[i - 1], stops[i]];
    let fa = value(a);
    let fb = value(b);
    if (fa === 0) found.push(a);
    if (fa * fb >= 0) continue;
    // "Illinois" variant of the secant method, never leaves the interval
    for (let k = 0; k < 60 && b - a > 1e-13; k++) {
      const x = k % 3 === 2 ? (a + b) / 2 : (a * fb - b * fa) / (fb - fa);
      const f = value(x);
      if (f === 0) {
        a = b = x;
        break;
      }
      if (f * fb < 0) {
        a = x;
        fa = f;
        if (k % 3 !== 2) fb /= 2;
      } else {
        b = x;
        fb = f;
        if (k % 3 !== 2) fa /= 2;
      }
    }
    found.push((a + b) / 2);
  }
  return found;
}

export function realRoots(p) {
  const large = Math.max(...p.map(Math.abs));
  if (!(large > 0) || !Number.isFinite(large)) return [];
  const q = p.map((v) => v / large);
  return [...rootsWithin(q), ...rootsWithin([...q].reverse()).filter((x) => Math.abs(x) > 1e-9 && Math.abs(x) < 1).map((x) => 1 / x)];
}
