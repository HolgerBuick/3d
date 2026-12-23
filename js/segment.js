// Separates the object from the background. Works on plain RGBA arrays.

// Colour difference that counts brightness less than hue, so soft shadows of
// the object on the table are less likely to be taken for the object.
function difference(r1, g1, b1, r2, g2, b2) {
  const y1 = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
  const y2 = 0.299 * r2 + 0.587 * g2 + 0.114 * b2;
  const dy = y1 - y2;
  const db = b1 - y1 - (b2 - y2);
  const dr = r1 - y1 - (r2 - y2);
  return Math.sqrt(0.35 * dy * dy + 1.6 * (db * db + dr * dr));
}

function median(values) {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

// Without an empty photo: assume each row's background looks like that row's
// left and right edges (copes with a table edge or a lighting gradient).
function backgroundFromEdges(rgba, width, height) {
  const bg = new Uint8ClampedArray(rgba.length);
  const band = Math.max(2, Math.round(width * 0.04));
  for (let y = 0; y < height; y++) {
    const sides = [[0, band], [width - band, width]].map(([from, to]) =>
      [0, 1, 2].map((ch) => {
        const v = [];
        for (let x = from; x < to; x++) v.push(rgba[(y * width + x) * 4 + ch]);
        return median(v);
      }),
    );
    for (let x = 0; x < width; x++) {
      const t = x / (width - 1);
      const i = (y * width + x) * 4;
      for (let ch = 0; ch < 3; ch++) bg[i + ch] = sides[0][ch] * (1 - t) + sides[1][ch] * t;
    }
  }
  return bg;
}

// Otsu's threshold on a histogram of the differences.
function otsu(diff) {
  const hist = new Float64Array(256);
  for (let i = 0; i < diff.length; i++) hist[Math.min(255, diff[i] | 0)]++;
  let total = 0;
  for (let i = 0; i < 256; i++) total += i * hist[i];
  let weight = 0;
  let sum = 0;
  let best = 0;
  let threshold = 0;
  for (let i = 0; i < 256; i++) {
    weight += hist[i];
    sum += i * hist[i];
    const rest = diff.length - weight;
    if (!weight || !rest) continue;
    const between = weight * rest * (sum / weight - (total - sum) / rest) ** 2;
    if (between > best) {
      best = between;
      threshold = i;
    }
  }
  return threshold;
}

function morph(mask, width, height, keep) {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const xx = Math.min(width - 1, Math.max(0, x + dx));
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          n += mask[yy * width + xx];
        }
      }
      out[y * width + x] = keep(n) ? 1 : 0;
    }
  }
  return out;
}

// Connected regions of pixels equal to `value`.
function regions(mask, width, value) {
  const seen = new Uint8Array(mask.length);
  const found = [];
  for (let start = 0; start < mask.length; start++) {
    if (seen[start] || mask[start] !== value) continue;
    const pixels = [start];
    let border = false;
    seen[start] = 1;
    for (let k = 0; k < pixels.length; k++) {
      const p = pixels[k];
      const x = p % width;
      const next = [p - width, p + width, x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1];
      for (const q of next) {
        if (q < 0 || q >= mask.length) border = true;
        else if (!seen[q] && mask[q] === value) {
          seen[q] = 1;
          pixels.push(q);
        }
      }
    }
    found.push({ pixels, border });
  }
  return found;
}

// rgba, background: width*height*4 bytes (background may be null).
// sensitivity: -1 (stricter) .. 1 (picks up more).
export function segment(rgba, background, width, height, sensitivity = 0) {
  const bg = background ?? backgroundFromEdges(rgba, width, height);

  // Undo exposure changes between the empty photo and this one.
  const gain = [1, 1, 1];
  if (background) {
    for (let ch = 0; ch < 3; ch++) {
      const ratios = [];
      for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4) {
          if (x > width * 0.1 && x < width * 0.9 && y > height * 0.1) continue;
          const i = (y * width + x) * 4 + ch;
          ratios.push((rgba[i] + 1) / (bg[i] + 1));
        }
      }
      gain[ch] = median(ratios);
    }
  }

  const diff = new Float32Array(width * height);
  for (let p = 0, i = 0; p < diff.length; p++, i += 4) {
    diff[p] = difference(rgba[i], rgba[i + 1], rgba[i + 2], bg[i] * gain[0], bg[i + 1] * gain[1], bg[i + 2] * gain[2]);
  }
  const threshold = Math.max(8, Math.min(70, Math.max(14, otsu(diff) * 0.8)) * 2 ** -sensitivity);

  let mask = new Uint8Array(diff.length);
  for (let p = 0; p < diff.length; p++) mask[p] = diff[p] > threshold ? 1 : 0;
  mask = morph(mask, width, height, (n) => n >= 5); // remove specks
  mask = morph(mask, width, height, (n) => n > 0); // close small gaps
  mask = morph(mask, width, height, (n) => n === 9);

  const parts = regions(mask, width, 1);
  const largest = parts.reduce((m, r) => Math.max(m, r.pixels.length), 0);
  let area = 0;
  for (const part of parts) {
    if (part.pixels.length < largest * 0.2) for (const p of part.pixels) mask[p] = 0;
    else area += part.pixels.length;
  }
  // Real openings, like a cup handle, must stay open: they show exactly the
  // background. Light print on the object only resembles it, and gets filled.
  const outside = [];
  for (let p = 0; p < diff.length; p += 7) if (!mask[p]) outside.push(diff[p]);
  const usual = outside.length ? median(outside) : 0;
  // A narrow opening is mostly blurred edge: judge it by its clearest pixels.
  const clearest = (list) => list.sort((a, b) => a - b)[Math.floor(list.length * 0.15)];
  const filled = (hole) =>
    hole.pixels.length < area * (background ? 0.0004 : 0.004) ||
    (background && clearest(hole.pixels.map((p) => diff[p])) > usual * 1.8 + 2.5);
  for (const hole of regions(mask, width, 0)) {
    if (!hole.border && filled(hole)) for (const p of hole.pixels) mask[p] = 1;
  }
  return mask;
}

export function boundingBox(mask, width, height) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  let area = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!mask[y * width + x]) continue;
      area++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (!area) return null;
  return { x0, y0, x1, y1, area, clipped: x0 <= 0 || y0 <= 0 || x1 >= width - 1 || y1 >= height - 1 };
}

// Outline from the recogniser's result. sensitivity: -1.5 (less) .. 1.5 (more).
export function outline(sure, rgba, width, height, sensitivity = 0) {
  const threshold = 128 - sensitivity * 65;
  let mask = Uint8Array.from(sure, (v) => (v > threshold ? 1 : 0));
  mask = morph(mask, width, height, (n) => n >= 5);
  const parts = regions(mask, width, 1);
  if (!parts.length) return mask;
  const main = parts.reduce((a, b) => (b.pixels.length > a.pixels.length ? b : a));
  for (const part of parts) if (part !== main) for (const p of part.pixels) mask[p] = 0;

  // Openings (a cup handle) look like the surroundings; other gaps are mistakes.
  const colour = (pixels) => [0, 1, 2].map((k) => median(pixels.map((p) => rgba[p * 4 + k])));
  const around = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (mask[p]) continue;
      const near = (dx, dy) => {
        const xx = x + dx;
        const yy = y + dy;
        return xx >= 0 && yy >= 0 && xx < width && yy < height && mask[yy * width + xx];
      };
      if (near(8, 0) || near(-8, 0) || near(0, 8) || near(0, -8)) around.push(p);
    }
  }
  const holes = regions(mask, width, 0);
  const inner = new Set(holes.filter((h) => !h.border).flatMap((h) => h.pixels));
  const outside = around.filter((p) => !inner.has(p));
  const usual = outside.length ? colour(outside) : null;
  for (const hole of holes) {
    if (hole.border) continue;
    const small = hole.pixels.length < main.pixels.length * 0.004;
    if (small || !usual || difference(...colour(hole.pixels), ...usual) > 14) for (const p of hole.pixels) mask[p] = 1;
  }
  return mask;
}

// The recogniser sometimes leaves out a part, such as a cup handle in another
// colour. The camera stands still, so all photos together show the empty scene:
// at every pixel, the usual colour while the object is elsewhere. What differs
// from that, touches the object and has colours that count as object in other
// photos is added. Changes the masks; returns the added pixels per photo.
export function complete(photos, masks) {
  const { width, height } = photos[0];
  const size = width * height;
  const n = photos.length;
  const none = photos.map(() => []);
  if (n < 6 || photos.some((p) => p.width !== width || p.height !== height)) return none;

  const scene = new Uint8ClampedArray(size * 4); // alpha 0 = never seen empty
  const seen = [[], [], []];
  for (let p = 0; p < size; p++) {
    for (const list of seen) list.length = 0;
    for (let i = 0; i < n; i++) {
      if (!masks[i][p]) for (let k = 0; k < 3; k++) seen[k].push(photos[i].rgba[p * 4 + k]);
    }
    if (seen[0].length < 4) continue;
    for (let k = 0; k < 3; k++) scene[p * 4 + k] = seen[k].sort((a, b) => a - b)[seen[k].length >> 1];
    scene[p * 4 + 3] = 255;
  }

  const bin = (rgba, p) => ((rgba[p * 4] >> 4) << 8) | ((rgba[p * 4 + 1] >> 4) << 4) | (rgba[p * 4 + 2] >> 4);
  const inside = new Float64Array(4096);
  const total = new Float64Array(4096);
  for (let i = 0; i < n; i++) {
    for (let p = 0; p < size; p++) {
      const b = bin(photos[i].rgba, p);
      total[b]++;
      if (masks[i][p]) inside[b]++;
    }
  }

  return photos.map(({ rgba }, i) => {
    const mask = masks[i];
    const area = mask.reduce((a, b) => a + b, 0);
    let odd = new Uint8Array(size);
    for (let p = 0; p < size; p++) {
      if (mask[p] || !scene[p * 4 + 3]) continue;
      const b = bin(rgba, p);
      if (inside[b] < 0.2 * total[b]) continue;
      const o = p * 4;
      if (difference(rgba[o], rgba[o + 1], rgba[o + 2], scene[o], scene[o + 1], scene[o + 2]) > 22) odd[p] = 1;
    }
    odd = morph(odd, width, height, (count) => count >= 5);
    const added = [];
    for (const { pixels } of regions(odd, width, 1)) {
      if (pixels.length < Math.max(30, area * 0.004)) continue;
      const touching = pixels.filter((p) => mask[p - 2] || mask[p + 2] || mask[p - 2 * width] || mask[p + 2 * width]).length;
      if (touching < 4) continue;
      for (const p of pixels) added.push(p);
    }
    for (const p of added) mask[p] = 1;
    return added;
  });
}

// What touches the object and stands out from a plain background just like it, but
// was not recognised as part of it: perhaps a handle. null if that is hard to say.
export function besides(rgba, mask, hand, width, height) {
  const all = segment(rgba, null, width, height);
  const rest = all.map((v, i) => (v && !mask[i] && !hand?.[i] ? 1 : 0));
  const area = mask.reduce((a, b) => a + b, 0);
  const out = new Uint8Array(mask.length);
  let count = 0;
  for (const { pixels } of regions(rest, width, 1)) {
    if (pixels.length < area * 0.003 || !pixels.some((p) => mask[p + 1] || mask[p - 1] || mask[p + width] || mask[p - width])) continue;
    for (const p of pixels) out[p] = 1;
    count += pixels.length;
  }
  return count && count < area * 0.4 ? out : null;
}
