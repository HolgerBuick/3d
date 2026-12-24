// Cleans outlines with what all photos together know: bits of the table that stick to the
// thing in some photos have a colour that lies around it in all of them and is hardly
// ever on it. A single photo cannot tell; the idea of GrabCut (Rother et al. 2004), with
// the colours of all photos pooled.
const LIGHT = 10; // steps of brightness
const HUE = 14; // and of each of the two differences of colour
const RARE = 0.22; // a colour is foreign if so small a part of it lies on the thing
const MOST = 0.6; // of an outline; if more would go, it is left alone

const binOf = (r, g, b) => {
  const light = (r + g + b) / 3;
  const pale = 1 / (light + 40);
  const at = (x) => Math.max(0, Math.min(HUE - 1, Math.floor((x * pale * 1.3 + 0.5) * HUE)));
  return (Math.min(LIGHT - 1, Math.floor((light / 256) * LIGHT)) * HUE + at(r - g)) * HUE + at((r + g) / 2 - b);
};

// photos: { width, height, rgba, mask, clear: distance to the outline, positive inside,
// hand, box }. Returns new masks, or null for photos whose outline stays as it is.
export function trimmed(photos) {
  const inside = new Float32Array(LIGHT * HUE * HUE);
  const outside = new Float32Array(LIGHT * HUE * HUE);
  const bins = photos.map(({ width, height, rgba, clear, hand, box }) => {
    const reach = 0.2 * Math.max(box.x1 - box.x0, box.y1 - box.y0);
    const list = new Uint16Array(width * height);
    let [on, off] = [0, 0];
    for (let i = 0; i < list.length; i++) {
      list[i] = binOf(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
      if (clear[i] > 0) on++;
      else if (clear[i] > -reach && !hand?.[i]) off++;
    }
    // Every photo counts the same, the thing as much as what is around it.
    for (let i = 0; i < list.length; i++) {
      if (clear[i] > 0) inside[list[i]] += 1 / on;
      else if (clear[i] > -reach && !hand?.[i]) outside[list[i]] += 1 / (off || 1);
    }
    return list;
  });
  const soft = (list) => {
    const out = Float32Array.from(list);
    for (let i = 0; i < list.length; i++) {
      if (!list[i]) continue;
      for (const [step, size] of [[1, HUE], [HUE, HUE], [HUE * HUE, LIGHT]]) {
        const at = Math.floor(i / step) % size;
        if (at) out[i - step] += 0.3 * list[i];
        if (at < size - 1) out[i + step] += 0.3 * list[i];
      }
    }
    return out;
  };
  const [on, off] = [soft(inside), soft(outside)];
  const own = on.map((a, i) => (a + off[i] > 0 ? a / (a + off[i]) : 0.5));

  return photos.map(({ width, height, mask, clear }, n) => {
    // A pixel goes if those around it, 7 by 7, look foreign on average.
    const sums = new Float32Array((width + 1) * (height + 1) * 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        const o = ((y + 1) * (width + 1) + x + 1) * 2;
        const up = o - (width + 1) * 2;
        const here = clear[i] > 0;
        sums[o] = sums[o - 2] + sums[up] - sums[up - 2] + (here ? own[bins[n][i]] : 0);
        sums[o + 1] = sums[o - 1] + sums[up + 1] - sums[up - 1] + (here ? 1 : 0);
      }
    }
    const kept = new Uint8Array(mask.length);
    let [before, after] = [0, 0];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!mask[i]) continue;
        before++;
        const [x0, y0, x1, y1] = [Math.max(0, x - 3), Math.max(0, y - 3), Math.min(width, x + 4), Math.min(height, y + 4)];
        const sum = (k) => sums[(y1 * (width + 1) + x1) * 2 + k] - sums[(y0 * (width + 1) + x1) * 2 + k] - sums[(y1 * (width + 1) + x0) * 2 + k] + sums[(y0 * (width + 1) + x0) * 2 + k];
        if (0.5 * own[bins[n][i]] + (0.5 * sum(0)) / Math.max(1, sum(1)) < RARE) continue;
        kept[i] = 1;
        after++;
      }
    }
    return after < before * 0.985 && after > before * (1 - MOST) ? kept : null;
  });
}
