// Was the thing turned in front of a camera that stayed where it was, or did somebody
// walk around it? Tiny pictures of what surrounds it tell in no time, even if there is
// nothing but a dark table with a patch of light on it.
const SIDE = 32;
const SHIFT = 3; // small pixels the hand may have moved
const SOME = 8; // photos to look at
const ALIKE = 0.7;

// The surroundings very small; NaN where the thing is.
function tiny({ width, height, rgba, mask, hand, box }) {
  const cell = Math.max(width, height) / SIDE;
  const [w, h] = [Math.floor(width / cell), Math.floor(height / cell)];
  const sum = new Float32Array(w * h);
  const count = new Float32Array(w * h);
  const edge = 0.08 * Math.max(box.x1 - box.x0, box.y1 - box.y0);
  for (let y = 0; y < h * cell - 1; y += 2) {
    for (let x = 0; x < w * cell - 1; x += 2) {
      const o = Math.floor(y / cell) * w + Math.floor(x / cell);
      const i = y * width + x;
      const near = x > box.x0 - edge && x < box.x1 + edge && y > box.y0 - edge && y < box.y1 + edge;
      if (near || mask[i] || hand?.[i]) count[o] = -Infinity;
      sum[o] += rgba[i * 4] + rgba[i * 4 + 1] + rgba[i * 4 + 2];
      count[o]++;
    }
  }
  return { w, h, light: sum.map((v, o) => (count[o] > 0 ? v / count[o] : NaN)) };
}

// How well the changes of brightness agree (-1..1), at the best small shift.
function likeness(a, b) {
  if (a.w !== b.w || a.h !== b.h) return -1;
  const { w, h } = a;
  let best = -1;
  for (let dy = -SHIFT; dy <= SHIFT; dy++) {
    for (let dx = -SHIFT; dx <= SHIFT; dx++) {
      let [n, aa, bb, ab] = [0, 0, 0, 0];
      for (let y = Math.max(0, -dy); y < Math.min(h, h - dy) - 1; y++) {
        for (let x = Math.max(0, -dx); x < Math.min(w, w - dx) - 1; x++) {
          const i = y * w + x;
          const j = (y + dy) * w + x + dx;
          for (const next of [1, w]) {
            const p = a.light[i + next] - a.light[i];
            const q = b.light[j + next] - b.light[j];
            if (Number.isNaN(p) || Number.isNaN(q)) continue;
            n++;
            aa += p * p;
            bb += q * q;
            ab += p * q;
          }
        }
      }
      if (n > 200) best = Math.max(best, ab / Math.sqrt(aa * bb + 1e-9));
    }
  }
  return best;
}

// photos: { width, height, rgba, mask, hand, box }. The camera may have moved on once or
// twice: a good part of the pairs is enough.
export function resting(photos) {
  const some = Array.from({ length: Math.min(SOME, photos.length) }, (_, k) => tiny(photos[Math.floor(((k + 0.5) * photos.length) / Math.min(SOME, photos.length))]));
  const pairs = some.flatMap((a, k) => some.slice(k + 1).map((b) => likeness(a, b)));
  return pairs.filter((v) => v > ALIKE).length > 0.22 * pairs.length;
}
