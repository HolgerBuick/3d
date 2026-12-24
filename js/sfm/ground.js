// What a standing object stands on. The table is usually full of small details, and
// once the cameras are known these tell where its surface is: which way is up, where
// the object ends, and that the surroundings do not turn with it.
import { apply } from '../geometry.js';
import { between, dice, triangulate } from './pose.js';
import { cross, dot, minus, unit } from './linear.js';

const LOOKS = 14; // photos searched
const LIMIT = 2; // pixels
const TABLE = 0.15; // of what is certain in an outline; less is chance

// Points around the object that stay where they are while the camera moves; views as
// from locate() in arrange.js. Few or none if the object is turned in the hand.
export async function around(views, crew, tell) {
  const step = Math.max(1, views.length / LOOKS);
  const some = Array.from({ length: Math.min(LOOKS, views.length) }, (_, k) => views[Math.floor(k * step)]).filter((v) => v.rgba);
  const spots = await crew.run('spots', some.map(({ width, height, rgba }) => ({ width, height, rgba, whole: true })), (f) => tell(0.6 * f));
  const photos = spots.map(({ x, y, codes, bits }, i) => ({ x, y, codes, bits, focal: some[i].focal, cx: some[i].width / 2, cy: some[i].height / 2 }));
  const pairs = [];
  for (let a = 0; a < some.length; a++) {
    const near = some.map((v, b) => [between(some[a].eye, v.eye), b]).filter(([angle, b]) => b !== a && angle > 0.07 && angle < 0.7).sort((p, q) => Math.abs(p[0] - 0.25) - Math.abs(q[0] - 0.25));
    for (const [, b] of near.slice(0, 3)) if (!pairs.some(([c, d]) => (c === a && d === b) || (c === b && d === a))) pairs.push([a, b]);
  }
  if (!pairs.length) return [];
  const matches = (await crew.run('compare', crew.split(pairs).map((part) => ({ pairs: part })), (f) => tell(0.6 + 0.4 * f), { photos, limit: LIMIT, still: true })).flat();
  const points = [];
  const q = [0, 0, 0];
  const miss = (v, X, x, y) => (apply(v.P, X[0], X[1], X[2], q), Math.hypot(q[0] - x, q[1] - y));
  for (const { a, b, pairs: found } of matches) {
    const ray = (k, i) => [(photos[k].x[i] - photos[k].cx) / photos[k].focal, (photos[k].y[i] - photos[k].cy) / photos[k].focal];
    for (const [i, j] of found) {
      const X = triangulate([{ ...some[a], ray: ray(a, i) }, { ...some[b], ray: ray(b, j) }]);
      if (X && miss(some[a], X, photos[a].x[i], photos[a].y[i]) < LIMIT && miss(some[b], X, photos[b].x[j], photos[b].y[j]) < LIMIT) points.push(X);
    }
  }
  return points;
}

// The surface the object stands on: { up, height } (up * X = height on it), or null.
// points: see around(); solid: points filling the object; radius: its rough size.
export function ground(points, views, solid, radius, up) {
  const q = [0, 0, 0];
  const near = points.filter((X) => {
    if (Math.hypot(...X) > 3 * radius) return false;
    let on = 0;
    let all = 0;
    for (const v of views) {
      apply(v.P, X[0], X[1], X[2], q);
      if (q[0] < 0 || q[1] < 0 || q[0] >= v.width || q[1] >= v.height) continue;
      all++;
      on += v.mask[(q[1] | 0) * v.width + (q[0] | 0)] ? 1 : 0;
    }
    return on < 0.5 * all;
  });
  if (near.length < 25) return null;
  const random = dice(5);
  const thick = 0.03 * radius;
  // It is at the object's lower end, not somewhere behind it.
  const fits = (normal, height) => {
    const heights = solid.map((X) => dot(normal, X)).sort((a, b) => a - b);
    const [low, high] = [0.02, 0.98].map((s) => heights[Math.floor(s * heights.length)]);
    const share = (height - low) / (high - low);
    return share > -0.2 && share < 0.75;
  };
  let best = null;
  for (let k = 0; k < 1500; k++) {
    const [a, b, c] = [0, 1, 2].map(() => near[Math.floor(random() * near.length)]);
    const n = cross(minus(b, a), minus(c, a));
    if (Math.hypot(...n) < 0.05 * radius * radius) continue;
    let normal = unit(n);
    if (dot(normal, up) < 0) normal = normal.map((v) => -v);
    if (dot(normal, up) < 0.82) continue;
    const height = dot(normal, a);
    // Whoever takes photos of something on a table looks from above.
    if (views.filter((v) => dot(normal, v.eye) < height).length > 0.1 * views.length) continue;
    let count = 0;
    for (const X of near) if (Math.abs(dot(normal, X) - height) < thick) count++;
    // The expected direction is seldom off by more than 10 to 20 degrees.
    const score = count * Math.exp(-((Math.acos(Math.min(1, dot(normal, up))) / 0.3) ** 2));
    if (count < 30 || score <= (best?.score ?? 0) || !fits(normal, height)) continue;
    best = { up: normal, height, count, score };
  }
  return best && best.count > 0.04 * near.length ? { up: best.up, height: best.height } : null;
}

// The recognition often takes the cloth or newspaper under an object for a part of it,
// in all photos alike. But whatever lies on the table looks the same from two sides
// once the table's surface is laid from one photo onto the other; the object, standing
// above it, does not. Returns [{ number, mask }] of the outlines without the table, or
// nothing if there was hardly any of it in them.
export function offTable(views, { up, height }) {
  const S = 3; // pixels per cell
  const small = views.map((v) => {
    const [w, h] = [Math.floor(v.width / S), Math.floor(v.height / S)];
    const grey = new Float32Array(w * h);
    for (let y = 0; y < h * S; y++) for (let x = 0; x < w * S; x++) {
      const i = (y * v.width + x) * 4;
      grey[((y / S) | 0) * w + ((x / S) | 0)] += (0.3 * v.rgba[i] + 0.55 * v.rgba[i + 1] + 0.15 * v.rgba[i + 2]) / (S * S);
    }
    return { w, h, grey };
  });
  const angle = (a, b) => between(a.eye, b.eye);
  const q = [0, 0, 0];
  const R = 2; // cells around one that are compared with it
  const found = views.map((v, i) => {
    const { w, h, grey } = small[i];
    const label = new Int8Array(w * h); // 1 = object, -1 = table, 0 = cannot tell
    const near = views.map((_, j) => j).filter((j) => j !== i && angle(v, views[j]) > 0.12 && angle(v, views[j]) < 0.7).sort((a, b) => Math.abs(angle(v, views[a]) - 0.3) - Math.abs(angle(v, views[b]) - 0.3)).slice(0, 4);
    if (near.length < 2) return null;
    const side = dot(up, v.eye) - height;
    // Where the table's surface seen in each cell shows in the other photos.
    const warped = near.map((j) => {
      const o = small[j];
      const out = new Float32Array(w * h).fill(-1);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const r = [((x + 0.5) * S - v.width / 2) / v.focal, ((y + 0.5) * S - v.height / 2) / v.focal, 1];
          const d = [0, 1, 2].map((k) => v.R[k] * r[0] + v.R[3 + k] * r[1] + v.R[6 + k] * r[2]);
          const down = dot(up, d);
          if (down > -1e-3) continue;
          const t = -side / down;
          apply(views[j].P, v.eye[0] + t * d[0], v.eye[1] + t * d[1], v.eye[2] + t * d[2], q);
          const [X, Y] = [q[0] / S - 0.5, q[1] / S - 0.5];
          if (!(q[2] > 0 && X >= 0 && Y >= 0 && X < o.w - 1 && Y < o.h - 1)) continue;
          const [xi, yi] = [X | 0, Y | 0];
          const [fx, fy] = [X - xi, Y - yi];
          const k = yi * o.w + xi;
          out[y * w + x] = (o.grey[k] * (1 - fx) + o.grey[k + 1] * fx) * (1 - fy) + (o.grey[k + o.w] * (1 - fx) + o.grey[k + o.w + 1] * fx) * fy;
        }
      }
      return out;
    });
    for (let y = R; y < h - R; y++) {
      for (let x = R; x < w - R; x++) {
        let same = 0;
        let other = 0;
        for (const b of warped) {
          let [n, sa, sb, saa, sbb, sab] = [0, 0, 0, 0, 0, 0];
          for (let dy = -R; dy <= R; dy++) {
            for (let dx = -R; dx <= R; dx++) {
              const p = (y + dy) * w + x + dx;
              if (b[p] < 0) continue;
              n++;
              sa += grey[p];
              sb += b[p];
              saa += grey[p] * grey[p];
              sbb += b[p] * b[p];
              sab += grey[p] * b[p];
            }
          }
          if (n < 20) continue;
          const va = saa / n - (sa / n) ** 2;
          const vb = sbb / n - (sb / n) ** 2;
          if (va < 40 && vb < 40) continue; // nothing to compare
          const alike = (sab / n - (sa / n) * (sb / n)) / Math.sqrt((va + 10) * (vb + 10));
          if (alike > 0.75) same++;
          else if (alike < 0.45) other++;
        }
        label[y * w + x] = same >= 2 && same > other ? -1 : other >= 2 && other > same ? 1 : 0;
      }
    }
    return { label, w, h };
  });
  // How much of each outline certainly is table. One wrong outline says nothing about the
  // others; something plain is hard to tell from paper of the same colour.
  const part = found.map((f, i) => {
    if (!f) return 0;
    let [table, known, all] = [0, 0, 0];
    f.label.forEach((l, p) => {
      if (!views[i].mask[((p / f.w) | 0) * S * views[i].width + (p % f.w) * S]) return;
      all++;
      if (l) known++;
      if (l < 0) table++;
    });
    return table < TABLE * known || table < 0.06 * all ? 0 : table / known;
  });
  if (!part.some(Boolean)) return [];
  return found.flatMap((f, i) => {
    if (!part[i]) return [];
    const v = views[i];
    const side = spread(f, small[i].grey, v, S);
    const mask = v.mask.map((m, p) => (m && side[Math.min(f.h - 1, (p / v.width / S) | 0) * f.w + Math.min(f.w - 1, ((p % v.width) / S) | 0)] > 0 ? 1 : 0));
    return [{ number: v.number, mask }];
  });
}

// Plain areas belong to whatever they reach first without crossing an edge.
function spread({ label, w, h }, grey, v, S) {
  const colour = (p) => ((((p / w) | 0) * S + 1) * v.width + (p % w) * S + 1) * 4;
  const cost = new Float32Array(w * h).fill(Infinity);
  const side = new Int8Array(w * h);
  // Single cells may be wrong: only those most of whose neighbours say the same start.
  const buckets = [[]];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x;
      if (!label[p]) continue;
      let sum = 0;
      for (const d of [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1]) sum += label[p + d] * label[p];
      if (sum < 4) continue;
      cost[p] = 0;
      side[p] = label[p];
      buckets[0].push(p);
    }
  }
  for (let level = 0; level < buckets.length; level++) {
    for (const p of buckets[level] ?? []) {
      if (cost[p] < level) continue;
      const a = colour(p);
      for (const d of [1, -1, w, -w]) {
        const o = p + d;
        if (o < 0 || o >= w * h || (Math.abs(d) === 1 && ((o / w) | 0) !== ((p / w) | 0))) continue;
        const b = colour(o);
        const step = 1 + Math.round((Math.abs(v.rgba[a] - v.rgba[b]) + Math.abs(v.rgba[a + 1] - v.rgba[b + 1]) + Math.abs(v.rgba[a + 2] - v.rgba[b + 2])) / 6);
        if (level + step >= cost[o]) continue;
        cost[o] = level + step;
        side[o] = side[p];
        (buckets[level + step] ??= []).push(o);
      }
    }
  }
  return side;
}
