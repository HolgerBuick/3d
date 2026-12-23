// Distinctive spots in a photo and a description of their surroundings that
// stays the same when the thing is turned, moved closer or lit differently:
// SIFT (Lowe 2004) with the "RootSIFT" normalisation (Arandjelović 2012).
import { dice } from './pose.js';

const SCALES = 3; // steps per doubling of size
const SIGMA = 1.6;

function blur(src, w, h, sigma) {
  const r = Math.ceil(sigma * 3);
  const kernel = Float32Array.from({ length: r + 1 }, (_, k) => Math.exp(-(k * k) / (2 * sigma * sigma)));
  const sum = kernel.reduce((a, b) => a + b, 0) * 2 - 1;
  for (let k = 0; k <= r; k++) kernel[k] /= sum;
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const line = new Float32Array(Math.max(w, h) + 2 * r);
  for (let y = 0; y < h; y++) {
    for (let x = -r; x < w + r; x++) line[x + r] = src[y * w + (x < 0 ? 0 : x >= w ? w - 1 : x)];
    for (let x = 0; x < w; x++) {
      let v = kernel[0] * line[x + r];
      for (let k = 1; k <= r; k++) v += kernel[k] * (line[x + r - k] + line[x + r + k]);
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    const row = out.subarray(y * w, y * w + w);
    for (let k = -r; k <= r; k++) {
      const yy = y + k < 0 ? 0 : y + k >= h ? h - 1 : y + k;
      const f = kernel[Math.abs(k)];
      const from = yy * w;
      for (let x = 0; x < w; x++) row[x] += f * tmp[from + x];
    }
  }
  return out;
}

function halve(src, w, h) {
  const W = w >> 1;
  const H = h >> 1;
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[y * W + x] = src[y * 2 * w + x * 2];
  return { data: out, w: W, h: H };
}

// grey: { data (0..1), w, h, factor }, factor: how much it was enlarged; allowed(x, y, size) tells whether a spot counts.
// Returns { x, y, size, codes }: positions in pixels (0.5 = middle of the first
// pixel) and 128 numbers per spot, the strongest `most` spots.
export function detect({ data, w, h, factor = 1 }, allowed, most) {
  const spots = [];
  const octaves = [];
  let base = { data: blur(data, w, h, Math.sqrt(SIGMA ** 2 - (0.5 * Math.max(1, factor)) ** 2)), w, h };
  for (let o = 0; Math.min(base.w, base.h) >= 20 && o < 5; o++) {
    const { w: W, h: H } = base;
    const levels = [base.data];
    for (let s = 1; s < SCALES + 3; s++) {
      const before = SIGMA * 2 ** ((s - 1) / SCALES);
      levels.push(blur(levels[s - 1], W, H, before * Math.sqrt(2 ** (2 / SCALES) - 1)));
    }
    octaves.push({ levels, w: W, h: H });
    const diff = levels.slice(1).map((l, s) => {
      const below = levels[s];
      const d = new Float32Array(l.length);
      for (let i = 0; i < d.length; i++) d[i] = l[i] - below[i];
      return d;
    });
    const zoom = 2 ** o;
    for (let s = 1; s <= SCALES; s++) {
      const [A, B, D] = [diff[s - 1], diff[s], diff[s + 1]];
      for (let y = 5; y < H - 5; y++) {
        for (let x = 5; x < W - 5; x++) {
          const i = y * W + x;
          const v = B[i];
          if (Math.abs(v) < 0.004) continue;
          let top = true;
          for (let dy = -W; dy <= W && top; dy += W) {
            for (let dx = -1; dx <= 1; dx++) {
              const j = i + dy + dx;
              if (v > 0 ? A[j] >= v || D[j] >= v || (j !== i && B[j] >= v) : A[j] <= v || D[j] <= v || (j !== i && B[j] <= v)) {
                top = false;
                break;
              }
            }
          }
          if (!top) continue;
          // Exact place by fitting a paraboloid; edges are no distinctive spots.
          const gx = (B[i + 1] - B[i - 1]) / 2;
          const gy = (B[i + W] - B[i - W]) / 2;
          const gs = (D[i] - A[i]) / 2;
          const xx = B[i + 1] + B[i - 1] - 2 * v;
          const yy = B[i + W] + B[i - W] - 2 * v;
          const ss = D[i] + A[i] - 2 * v;
          const xy = (B[i + W + 1] - B[i + W - 1] - B[i - W + 1] + B[i - W - 1]) / 4;
          const det = xx * yy - xy * xy;
          if (det <= 0 || ((xx + yy) ** 2) / det > 12.1) continue;
          const px = Math.max(-0.6, Math.min(0.6, (-yy * gx + xy * gy) / det));
          const py = Math.max(-0.6, Math.min(0.6, (xy * gx - xx * gy) / det));
          const ps = Math.max(-0.5, Math.min(0.5, ss ? -gs / ss : 0));
          const strength = Math.abs(v + (gx * px + gy * py + gs * ps) / 2);
          if (strength < 0.006) continue;
          const size = SIGMA * 2 ** ((s + ps) / SCALES);
          const [X, Y] = [(x + px) * zoom + 0.5, (y + py) * zoom + 0.5];
          if (allowed(X, Y, size * zoom)) spots.push({ o, s, x: x + px, y: y + py, size, X, Y, strength });
        }
      }
    }
    base = halve(levels[SCALES], W, H);
  }
  spots.sort((a, b) => b.strength - a.strength);
  const x = [];
  const y = [];
  const size = [];
  const codes = new Uint8Array(most * 128);
  for (const spot of spots) {
    const picture = octaves[spot.o];
    for (const angle of directions(picture, spot)) {
      if (x.length >= most) break;
      describe(picture, spot, angle, codes.subarray(x.length * 128, x.length * 128 + 128));
      x.push(spot.X);
      y.push(spot.Y);
      size.push(spot.size * 2 ** spot.o);
    }
  }
  return { x: Float32Array.from(x), y: Float32Array.from(y), size: Float32Array.from(size), codes: codes.slice(0, x.length * 128) };
}

// The one or two main directions of the brightness changes around a spot.
function directions({ levels, w, h }, { s, x, y, size }) {
  const L = levels[s];
  const bins = new Float32Array(36);
  const sigma = 1.5 * size;
  const r = Math.round(3 * sigma);
  const [cx, cy] = [Math.round(x), Math.round(y)];
  for (let yy = Math.max(1, cy - r); yy <= Math.min(h - 2, cy + r); yy++) {
    for (let xx = Math.max(1, cx - r); xx <= Math.min(w - 2, cx + r); xx++) {
      const i = yy * w + xx;
      const dx = L[i + 1] - L[i - 1];
      const dy = L[i + w] - L[i - w];
      const weight = Math.exp(-((xx - x) ** 2 + (yy - y) ** 2) / (2 * sigma * sigma));
      bins[Math.floor(((Math.atan2(dy, dx) / (2 * Math.PI) + 1) * 36) % 36)] += weight * Math.hypot(dx, dy);
    }
  }
  let smooth = bins;
  for (let k = 0; k < 3; k++) smooth = smooth.map((v, i) => (smooth[(i + 35) % 36] + v + smooth[(i + 1) % 36]) / 3);
  const high = Math.max(...smooth);
  const peaks = [];
  for (let i = 0; i < 36; i++) {
    const [l, m, r2] = [smooth[(i + 35) % 36], smooth[i], smooth[(i + 1) % 36]];
    if (m < 0.8 * high || m <= l || m < r2) continue;
    peaks.push({ m, angle: ((i + 0.5 + (0.5 * (l - r2)) / (l - 2 * m + r2)) / 36) * 2 * Math.PI });
  }
  return peaks.sort((a, b) => b.m - a.m).slice(0, 2).map((p) => p.angle);
}

function describe({ levels, w, h }, { s, x, y, size }, angle, out) {
  const L = levels[s];
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const cell = 3 * size;
  const r = Math.round(cell * Math.SQRT2 * 2.5);
  const bins = new Float32Array(6 * 6 * 8);
  const [cx, cy] = [Math.round(x), Math.round(y)];
  for (let yy = Math.max(1, cy - r); yy <= Math.min(h - 2, cy + r); yy++) {
    for (let xx = Math.max(1, cx - r); xx <= Math.min(w - 2, cx + r); xx++) {
      const u = (cos * (xx - x) + sin * (yy - y)) / cell;
      const v = (-sin * (xx - x) + cos * (yy - y)) / cell;
      const bu = u + 2.5;
      const bv = v + 2.5;
      if (bu <= 0 || bv <= 0 || bu >= 5 || bv >= 5) continue;
      const i = yy * w + xx;
      const dx = L[i + 1] - L[i - 1];
      const dy = L[i + w] - L[i - w];
      const weight = Math.hypot(dx, dy) * Math.exp(-(u * u + v * v) / 8);
      const turn = ((((Math.atan2(dy, dx) - angle) / (2 * Math.PI)) % 1) + 1) % 1 * 8;
      const [iu, iv, it] = [Math.floor(bu), Math.floor(bv), Math.floor(turn)];
      const [fu, fv, ft] = [bu - iu, bv - iv, turn - it];
      for (let a = 0; a < 2; a++) {
        for (let b = 0; b < 2; b++) {
          const part = weight * (a ? fv : 1 - fv) * (b ? fu : 1 - fu);
          const at = ((iv + a) * 6 + iu + b) * 8;
          bins[at + (it & 7)] += part * (1 - ft);
          bins[at + ((it + 1) & 7)] += part * ft;
        }
      }
    }
  }
  const code = new Float32Array(128);
  for (let v = 0; v < 4; v++) for (let u = 0; u < 4; u++) for (let t = 0; t < 8; t++) code[(v * 4 + u) * 8 + t] = bins[((v + 1) * 6 + u + 1) * 8 + t];
  const length = Math.hypot(...code) || 1;
  let sum = 0;
  for (let k = 0; k < 128; k++) sum += code[k] = Math.min(0.2, code[k] / length);
  for (let k = 0; k < 128; k++) out[k] = Math.min(255, Math.round(512 * Math.sqrt(code[k] / (sum || 1))));
}

// 128 yes/no answers per spot ("on which side of a random plane?"): similar spots
// get similar answers, which can be compared extremely fast (Cheng 2014).
// The 38 is the usual size of the numbers.
let planes = null;
export function digest(codes) {
  if (!planes) {
    const random = dice(77);
    planes = Float32Array.from({ length: 128 * 128 }, () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random()));
  }
  const n = codes.length / 128;
  const bits = new Int32Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let b = 0; b < 128; b++) {
      let v = 0;
      for (let k = 0; k < 128; k++) v += planes[b * 128 + k] * (codes[i * 128 + k] - 38);
      if (v > 0) bits[i * 4 + (b >> 5)] |= 1 << (b & 31);
    }
  }
  return bits;
}
