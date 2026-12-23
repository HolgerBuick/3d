// Measures how far the object turned between neighbouring photos by comparing
// the pattern on its surface. Outlines cannot tell this for round objects.
import { project } from './geometry.js';

// Brightness of a photo at outline size, slightly and strongly blurred.
// Pixels outside the object are NaN.
function brightness({ tex, mask, width, height, box }) {
  const sum = new Float32Array(width * height);
  const hits = new Uint16Array(width * height);
  for (let y = 0; y < tex.height; y += 1 + (tex.scale > 1.9)) {
    const yy = Math.min(height - 1, (tex.y + y / tex.scale) | 0);
    for (let x = 0; x < tex.width; x += 1 + (tex.scale > 1.9)) {
      const i = yy * width + Math.min(width - 1, (tex.x + x / tex.scale) | 0);
      if (!mask[i]) continue;
      const k = (y * tex.width + x) * 4;
      sum[i] += 0.3 * tex.rgba[k] + 0.55 * tex.rgba[k + 1] + 0.15 * tex.rgba[k + 2];
      hits[i]++;
    }
  }
  // Mean over object pixels only, via running sums in both directions.
  const mean = (value, weight, r) => {
    const pass = (from, count, stride, lines, jump) => {
      const to = new Float32Array(from.length);
      for (let l = 0; l < lines; l++) {
        let total = 0;
        for (let k = -r; k < count; k++) {
          if (k + r < count) total += from[l * jump + (k + r) * stride];
          if (k - r - 1 >= 0) total -= from[l * jump + (k - r - 1) * stride];
          if (k >= 0) to[l * jump + k * stride] = total;
        }
      }
      return to;
    };
    const both = (a) => pass(pass(a, width, 1, height, width), height, width, width, 1);
    const v = both(value);
    const w = both(weight);
    return v.map((x, i) => (w[i] > 0.5 ? x / w[i] : 0));
  };
  const weight = Float32Array.from(hits, (h) => (h ? 1 : 0));
  const value = sum.map((s, i) => (hits[i] ? s / hits[i] : 0));
  const wide = box.x1 - box.x0;
  return [1, Math.max(3, Math.round(wide * 0.035))].map((r) => mean(value, weight, r).map((v, i) => (weight[i] ? v : NaN)));
}

// Takes out what stays put while the object turns: light and shadow, gloss, and
// stripes running round the object. That is just the mean of all photos.
function onlyTurning(images) {
  for (const layer of [0, 1]) {
    const size = images[0][layer].length;
    for (let k = 0; k < size; k++) {
      let sum = 0;
      let count = 0;
      for (const image of images) {
        const v = image[layer][k];
        if (v === v) {
          sum += v;
          count++;
        }
      }
      for (const image of images) image[layer][k] = image[layer][k] === image[layer][k] ? image[layer][k] - sum / count : 0;
    }
  }
  return images;
}

// shape: rough mesh, grid: the volume it was made from. Returns per photo i the measured turn to photo i + 1
// ({ turn, weight }, radians); weight 0 where the surface shows no usable pattern.
export function measureTurns(views, { cam, trig, parameters: { direction } }, shape, grid) {
  const n = views.length;
  const { width, height } = views[0];
  const { positions, normals } = shape;
  const images = onlyTurning(views.map(brightness));
  const angles = trig.map(([s, c]) => Math.atan2(s, c));
  const skip = Math.max(1, Math.floor(positions.length / 3 / 5000)) * 3;
  const q = [0, 0, 0];
  const look = (image, place, v) => {
    project(cam, place, positions[v], positions[v + 1], positions[v + 2], q);
    const x = q[0] - 0.5;
    const y = q[1] - 0.5;
    const xi = x | 0;
    const yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= width - 1 || yi >= height - 1) return 0;
    const fx = x - xi;
    const fy = y - yi;
    const i = yi * width + xi;
    return (image[i] * (1 - fx) + image[i + 1] * fx) * (1 - fy) + (image[i + width] * (1 - fx) + image[i + width + 1] * fx) * fy;
  };
  // Which surface points can be seen, for every 5 degrees of turning.
  const BINS = 72;
  const { field, size, origin, step: cell } = grid;
  let picked = [];
  for (let v = 0; v < positions.length; v += skip) picked.push(v);
  // The upper and lower ends of an outline model are guesswork (a cup's opening
  // looks like a lid): rely on the sides if there is enough of them.
  const sides = picked.filter((v) => Math.abs(normals[v + 1]) < 0.6);
  if (sides.length > 400) picked = sides;
  const visible = Array.from({ length: BINS }, (_, b) => {
    const s = Math.sin((b * 2 * Math.PI) / BINS);
    const c = Math.cos((b * 2 * Math.PI) / BINS);
    const eye = [-c * cam.axisX - s, -cam.originY, -s * cam.axisX + c];
    return Uint8Array.from(picked, (v) => {
      const d = [0, 1, 2].map((k) => eye[k] - positions[v + k]);
      const length = Math.hypot(...d);
      if ((d[0] * normals[v] + d[1] * normals[v + 1] + d[2] * normals[v + 2]) / length < 0.35) return 0;
      for (let k = 2.5; ; k++) {
        const g = [0, 1, 2].map((a) => Math.round((positions[v + a] + (d[a] / length) * k * cell - origin[a]) / cell));
        if (g.some((x, a) => x < 0 || x >= size[a])) return 1;
        if (field[g[0] + size[0] * (g[1] + size[1] * g[2])] > 0.5) return 0;
      }
    });
  });
  const visibleAt = (a) => visible[((Math.round((a * BINS) / (2 * Math.PI)) % BINS) + BINS) % BINS];

  const choices = views.map((_, i) => {
    const j = (i + 1) % n;
    let expected = angles[j] - angles[i];
    expected -= 2 * Math.PI * Math.round(expected / (2 * Math.PI));
    const here = visibleAt(angles[i]);
    const points = picked.map((v, k) => (here[k] ? k : -1)).filter((k) => k >= 0);
    const first = images[i].map((image) => points.map((k) => look(image, trig[i], picked[k])));
    // Fine detail gives precision. The blurred layer ignores small repeating
    // patterns, which would fit equally well one repeat further on.
    const matchLayer = (layer, place, there) => {
      let count = 0;
      let ab = 0;
      let aa = 0;
      let bb = 0;
      points.forEach((point, k) => {
        if (!there[point]) return;
        const b = look(images[j][layer], place, picked[point]);
        count++;
        ab += first[layer][k] * b;
        aa += first[layer][k] ** 2;
        bb += b * b;
      });
      // The constant keeps faint noise from passing as a pattern.
      return ab / (Math.sqrt(aa * bb) + 4 * count + 1);
    };
    const match = (turn) => {
      const place = [Math.sin(angles[i] + turn), Math.cos(angles[i] + turn), trig[j][2], trig[j][3]];
      const there = visibleAt(angles[i] + turn);
      return (matchLayer(0, place, there) + 2 * matchLayer(1, place, there)) / 3;
    };
    const step = Math.min(0.012, (2 * Math.PI) / n / 20);
    // Search around an even step: the outline's estimate may be far off.
    const even = (direction * 2 * Math.PI) / n;
    const reach = Math.ceil((Math.abs(even) * 0.95) / step);
    const values = [];
    for (let k = -reach; k <= reach; k++) values.push(match(even + k * step));
    const peaks = [];
    for (let k = 1; k < values.length - 1; k++) {
      const [l, m, r] = [values[k - 1], values[k], values[k + 1]];
      if (m < 0.3 || m <= l || m < r) continue;
      const peak = (0.5 * (l - r)) / (l - 2 * m + r);
      peaks.push({ turn: even + (k - reach + peak) * step, weight: Math.min(1, (m - 0.3) / 0.3), score: m });
    }
    peaks.sort((a, b) => b.score - a.score);
    if (!peaks.length) return [{ turn: expected, weight: 0, score: 0 }];
    return peaks.filter((p) => p.score > peaks[0].score - 0.3);
  });

  // Repeating patterns can fit at several turns. All turns together must make
  // one full circle, and steps are roughly even: switch choices while that helps.
  const spacing = (2 * Math.PI) / n;
  const value = (p) => p.score - 0.08 * ((p.turn - direction * spacing) / (0.4 * spacing)) ** 2;
  const picks = choices.map((c) => c[0]);
  for (let round = 0; round < 2 * n; round++) {
    const rest = picks.reduce((t, p) => t + p.turn, 0) - direction * 2 * Math.PI;
    const moves = choices.flatMap((c, i) =>
      c.filter((p) => p !== picks[i]).map((p) => ({ i, p, by: p.turn - picks[i].turn, plus: value(p) - value(picks[i]) })),
    );
    let gain = 1e-6;
    let best = null;
    const consider = (list) => {
      const after = list.reduce((t, m) => t + m.by, rest);
      const g = list.reduce((t, m) => t + m.plus, 0) + (rest ** 2 - after ** 2) / spacing ** 2;
      if (g > gain) {
        gain = g;
        best = list;
      }
    };
    // Two at once as well: opposite mistakes hide each other in the sum.
    moves.forEach((a, k) => {
      consider([a]);
      for (const b of moves.slice(k + 1)) if (b.i !== a.i) consider([a, b]);
    });
    if (!best) break;
    for (const { i, p } of best) picks[i] = p;
  }
  return picks;
}
