// The recognition network sometimes leaves out a part, such as a handle of another
// colour. Once the cameras are known, the photos can settle that among themselves:
// a doubtful spot belongs to the object if there is a place in space where the
// neighbouring photos show the same colour on the object as well.
import { apply } from '../geometry.js';
import { boundingBox } from '../segment.js';
import { dot, times, unit, flip } from './linear.js';

const MOST = 0.35; // a missing part is smaller than this share of the object; more is background
const LIKE = 32; // difference of colour (0..441) that still counts as the same

// Turning the object changes how brightly a spot is lit, but not its hue.
function difference(r, g, b, R, G, B) {
  const gain = Math.max(0.55, Math.min(1.8, (r * R + g * G + b * B) / (R * R + G * G + B * B + 1)));
  return Math.hypot(r - gain * R, g - gain * G, b - gain * B) / Math.max(1, gain);
}

// views: [{ P, eye, R, width, height, rgba, mask, maybe, hand }]; mask 1 = object, maybe
// 1 = stands out from the background next to it. space: { min, max } containing
// everything. Adds to the masks; returns how many pixels.
export function repair(views, { min, max }) {
  if (views.some((v) => !v.rgba)) return 0;
  const N = 72;
  const cell = (max[0] - min[0]) / N;
  const q = [0, 0, 0];
  const wide = views.map((v) => (v.maybe ? v.mask.map((m, i) => m | v.maybe[i]) : v.mask));
  // Only places that a good part of the photos sees on the object for certain.
  const possible = new Uint8Array(N ** 3);
  const least = Math.max(3, views.length * 0.25);
  for (let k = 0; k < possible.length; k++) {
    const X = [k % N, ((k / N) | 0) % N, (k / N / N) | 0].map((c, a) => min[a] + (c + 0.5) * cell);
    let yes = 0;
    for (let i = 0; i < views.length && yes < least && yes + views.length - i >= least; i++) {
      const v = views[i];
      apply(v.P, X[0], X[1], X[2], q);
      if (q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height && v.mask[(q[1] | 0) * v.width + (q[0] | 0)]) yes++;
    }
    if (yes >= least) possible[k] = 1;
  }

  const eyes = views.map((v) => unit(v.eye));
  const added = views.map((v, i) => {
    const near = views.map((_, j) => j).filter((j) => j !== i && dot(eyes[i], eyes[j]) > 0.6).sort((a, b) => dot(eyes[i], eyes[b]) - dot(eyes[i], eyes[a])).slice(0, 12);
    const plus = new Uint8Array(v.mask.length);
    if (near.length < 3) return plus;
    const back = flip(v.R);
    const reach = Math.hypot(...max.map((m, a) => m - min[a])) / 2;
    const far = Math.hypot(...v.eye);
    const usual = surroundings(v, wide[i]);
    const box = boundingBox(v.mask, v.width, v.height);
    const around = 0.5 * Math.max(box.x1 - box.x0, box.y1 - box.y0);
    const [left, top] = [Math.max(1, Math.floor(box.x0 - around)), Math.max(1, Math.floor(box.y0 - around))];
    const [right, bottom] = [Math.min(v.width - 1, box.x1 + around), Math.min(v.height - 1, box.y1 + around)];
    for (let y = top; y < bottom; y += 2) {
      for (let x = left; x < right; x += 2) {
        const p = y * v.width + x;
        if (v.mask[p] || v.hand?.[p]) continue;
        const [r, g, b] = [v.rgba[p * 4], v.rgba[p * 4 + 1], v.rgba[p * 4 + 2]];
        if (!v.maybe?.[p] && difference(r, g, b, ...usual) < LIKE) continue;
        const d = unit(times(back, [(x + 0.5 - v.width / 2) / v.focal, (y + 0.5 - v.height / 2) / v.focal, 1]));
        for (let t = far - reach; t < far + reach; t += cell) {
          const X = [v.eye[0] + d[0] * t, v.eye[1] + d[1] * t, v.eye[2] + d[2] * t];
          const [cx, cy, cz] = [Math.floor((X[0] - min[0]) / cell), Math.floor((X[1] - min[1]) / cell), Math.floor((X[2] - min[2]) / cell)];
          if (cx < 0 || cy < 0 || cz < 0 || cx >= N || cy >= N || cz >= N || !possible[cx + N * (cy + N * cz)]) continue;
          // The same colour on the object speaks for it. The same colour next to the
          // object: that outline may lack the part too. Another colour next to it:
          // there is nothing at this place. Another colour on it: something is in front.
          let on = 0;
          let beside = 0;
          let nothing = 0;
          for (const j of near) {
            if (nothing > near.length / 3) break;
            const o = views[j];
            apply(o.P, X[0], X[1], X[2], q);
            if (!(q[0] >= 0 && q[1] >= 0 && q[0] < o.width && q[1] < o.height)) continue;
            const s = (q[1] | 0) * o.width + (q[0] | 0);
            if (o.hand?.[s]) continue;
            const same = difference(r, g, b, o.rgba[s * 4], o.rgba[s * 4 + 1], o.rgba[s * 4 + 2]) < LIKE;
            if (same && o.mask[s]) on++;
            else if (same) beside++;
            else if (!wide[j][s]) nothing++;
          }
          if (on >= 3 && on > 0.6 * beside && on + beside > 2 * nothing && nothing <= near.length / 3) {
            plus[p] = plus[p + 1] = plus[p + v.width] = plus[p + v.width + 1] = 1;
            break;
          }
        }
      }
    }
    const part = tidy(complete(plus, v), v);
    const area = (m) => m.reduce((a, b) => a + b, 0);
    return area(part) < MOST * area(v.mask) ? part : new Uint8Array(part.length);
  });
  let count = 0;
  views.forEach((v, i) => {
    v.mask = v.mask.map((m, p) => {
      if (m || !added[i][p]) return m;
      count++;
      return 1;
    });
  });
  return count;
}

// A doubtful piece that was confirmed for a good part belongs to the object as a whole.
function complete(plus, { maybe, width }) {
  if (!maybe) return plus;
  const out = Uint8Array.from(plus);
  const visited = new Uint8Array(plus.length);
  for (let start = 0; start < maybe.length; start++) {
    if (!maybe[start] || visited[start]) continue;
    const part = [start];
    let sure = 0;
    visited[start] = 1;
    for (let k = 0; k < part.length; k++) {
      if (plus[part[k]]) sure++;
      for (const o of [part[k] - 1, part[k] + 1, part[k] - width, part[k] + width]) {
        if (!maybe[o] || visited[o]) continue;
        visited[o] = 1;
        part.push(o);
      }
    }
    if (sure > part.length * 0.3) for (const i of part) out[i] = 1;
    else if (sure < part.length * 0.1) for (const i of part) out[i] = 0;
  }
  return out;
}

// Usual colour of the picture away from the object.
function surroundings({ rgba, width, height }, mask) {
  const lists = [[], [], []];
  for (let y = 4; y < height; y += 9) for (let x = 4; x < width; x += 9) if (!mask[y * width + x]) for (let k = 0; k < 3; k++) lists[k].push(rgba[(y * width + x) * 4 + k]);
  return lists.map((l) => l.sort((a, b) => a - b)[l.length >> 1] ?? 0);
}

// Keeps what is connected, of some size, and touches the object; closes pinholes.
function tidy(plus, { mask, width, height }) {
  const next = [1, -1, width, -width];
  const out = new Uint8Array(plus.length);
  const visited = new Uint8Array(plus.length);
  const least = mask.reduce((a, b) => a + b, 0) * 0.002;
  for (let start = 0; start < plus.length; start++) {
    if (!plus[start] || visited[start]) continue;
    const part = [start];
    let touches = 0;
    visited[start] = 1;
    for (let k = 0; k < part.length; k++) {
      for (const d of next) {
        const o = part[k] + d;
        if (mask[o]) touches++;
        else if (plus[o] && !visited[o]) {
          visited[o] = 1;
          part.push(o);
        }
      }
    }
    if (touches > 3 && part.length > least) for (const i of part) out[i] = 1;
  }
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (!out[i] && !mask[i] && next.filter((d) => out[i + d] || mask[i + d]).length >= 3) out[i] = 1;
    }
  }
  return out;
}
