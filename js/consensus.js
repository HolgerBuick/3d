// Outlines from all photos together. The recognition sees one photo at a time and
// is wrong in many ways: a part left out, a piece of table stuck to the thing, half
// of it missed. Instead of a remedy for each, one estimate (after Kolev, Brox &
// Cremers 2011 and GrabCut, Rother et al. 2004): every pixel is judged by what the
// recognition said, by its colour, and by whether there can be anything at this
// place at all. The colours of the thing and of what is around it, and the shape in
// space, are learned from each other in turns, lenient first and strict at the end.
import { signedDistance } from './calibrate.js';
import { carve } from './carve.js';
import { coverage } from './sfm/outlines.js';
import { apply } from './geometry.js';

// Outlines that agree fill each other's shape to this share at least.
const AGREE = 0.93;
// Colours of the thing and of its surroundings that overlap more than this cannot
// tell them apart: white on a newspaper. Better not to touch the outlines then.
const ALIKE = 0.25;
const N = 56; // the rough shape is this many voxels wide
// Share of the photos that may see nothing where the shape is, round after round.
const LENIENT = [0.62, 0.45, 0.3, 0.18];
const SAID = 1.4; // how much the word of the recognition counts (log odds)
const DOUBT = 0.4; // where it stands out from the background next to it
const MOST = 3.5; // and at most the colour
const LIGHT = 10; // bins of brightness
const HUE = 14; // and of each of the two differences of colour
const BINS = LIGHT * HUE * HUE;

// Do the outlines contradict each other? Then the shape they have in common does
// not fill them. views: as for carve(), plus `clear`.
export function contradicting(views, space) {
  const shape = carve(views, space, 64, () => {}, Math.round(views.length * 0.06));
  return coverage(views, shape) < AGREE;
}

export function colourBin(r, g, b) {
  const light = (r + g + b) / 3;
  const pale = 1 / (light + 40);
  const at = (x) => Math.max(0, Math.min(HUE - 1, Math.floor((x * pale * 1.3 + 0.5) * HUE)));
  return (Math.min(LIGHT - 1, Math.floor((light / 256) * LIGHT)) * HUE + at(r - g)) * HUE + at((r + g) / 2 - b);
}

// Neighbouring colours count a little as the same.
function soften(list) {
  const out = Float32Array.from(list);
  for (let i = 0; i < list.length; i++) {
    if (!list[i]) continue;
    for (const [step, size] of [[1, HUE], [HUE, HUE], [HUE * HUE, LIGHT]]) {
      const at = Math.floor(i / step) % size;
      if (at) out[i - step] += 0.3 * list[i];
      if (at < size - 1) out[i + step] += 0.3 * list[i];
    }
  }
  const sum = out.reduce((a, b) => a + b, 0) || 1;
  return out.map((v) => v / sum);
}

// views: [{ P, width, height, rgba, mask, maybe, hand, open }], space: { min, max } that
// holds the thing. Returns a new outline for every view, or null where nothing
// can be told. The views are left as they are.
export function consensus(views, { min, max }) {
  if (views.length < 8 || views.some((v) => !v.rgba)) return null;
  const size = max.map((m, a) => m - min[a]);
  const step = Math.max(...size) / N;
  const count = size.map((s) => Math.ceil(s / step));
  const voxels = count[0] * count[1] * count[2];

  // Where every voxel appears in every photo: pixel number, -1 outside the picture.
  const q = [0, 0, 0];
  const seen = views.map((v) => {
    const at = new Int32Array(voxels);
    for (let i = 0, z = 0; z < count[2]; z++) {
      for (let y = 0; y < count[1]; y++) {
        for (let x = 0; x < count[0]; x++, i++) {
          apply(v.P, min[0] + (x + 0.5) * step, min[1] + (y + 0.5) * step, min[2] + (z + 0.5) * step, q);
          at[i] = q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height ? (q[1] | 0) * v.width + (q[0] | 0) : -1;
        }
      }
    }
    return at;
  });
  // How large a voxel appears, in pixels: the shape is only known that well.
  const cells = views.map((v) => {
    const c = min.map((m, a) => m + size[a] / 2);
    const [x, y] = apply(v.P, ...c, q);
    let most = 2;
    for (let a = 0; a < 3; a++) {
      const d = [...c];
      d[a] += step;
      const [u, w] = apply(v.P, ...d, q);
      most = Math.max(most, Math.ceil(Math.hypot(u - x, w - y)));
    }
    return most;
  });
  const colours = views.map(({ rgba, width, height }) => {
    const list = new Uint16Array(width * height);
    for (let i = 0; i < list.length; i++) list[i] = colourBin(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
    return list;
  });

  let masks = views.map((v) => v.mask);
  const solid = new Uint8Array(voxels);
  let shadows = null;
  for (const lenient of LENIENT) {
    // The shape: wherever not too many photos see nothing.
    const allowed = Math.floor(lenient * views.length);
    let filled = 0;
    for (let i = 0; i < voxels; i++) {
      let no = 0;
      let yes = 0;
      for (let k = 0; k < views.length && no <= allowed; k++) {
        const p = seen[k][i];
        if (p < 0) no += views[k].open ? 0 : 1;
        else if (masks[k][p] || views[k].hand?.[p]) yes++;
        else no++;
      }
      solid[i] = no <= allowed && yes >= 3 ? 1 : 0;
      filled += solid[i];
    }
    if (filled < 20) return null;
    // Its shadow in every photo.
    shadows = views.map((v, k) => shadow(seen[k], solid, v, cells[k]));
    // Colours of the thing: where the shape and the outline agree. Around it: close
    // to its shadow, but outside.
    const inside = new Float32Array(BINS);
    const outside = new Float32Array(BINS);
    const near = views.map((v, k) => {
      const far = signedDistance(shadows[k], v.width, v.height);
      const around = new Float32Array(BINS);
      let on = 0;
      let off = 0;
      for (let p = 0; p < far.length; p++) {
        if (v.hand?.[p]) continue;
        if (far[p] > cells[k] / 2 && masks[k][p]) on++;
        else if (far[p] < -cells[k] && far[p] > -10 * cells[k]) off++;
      }
      for (let p = 0; p < far.length; p++) {
        if (v.hand?.[p]) continue;
        if (far[p] > cells[k] / 2 && masks[k][p]) inside[colours[k][p]] += 1 / on;
        else if (far[p] < -cells[k] && far[p] > -10 * cells[k]) around[colours[k][p]] += 1 / off;
      }
      around.forEach((a, b) => (outside[b] += a));
      return around;
    });
    const thing = soften(inside);
    const all = soften(outside);
    if (thing.reduce((sum, v, b) => sum + Math.min(v, all[b]), 0) > ALIKE) return null;
    const floor = 0.2 / BINS;
    // Every pixel anew.
    masks = views.map((v, k) => {
      const here = soften(near[k]);
      // What stands around it in this photo weighs as much as in all of them.
      const tell = new Float32Array(BINS);
      for (let b = 0; b < BINS; b++) tell[b] = Math.max(-MOST, Math.min(MOST, Math.log((thing[b] + floor) / ((here[b] + all[b]) / 2 + floor))));
      return judge(v, colours[k], tell, shadows[k], cells[k]);
    });
  }
  return masks;
}

// The pixels the solid voxels cover.
function shadow(at, solid, { width, height }, cell) {
  const out = new Uint8Array(width * height);
  const half = Math.ceil(cell / 2);
  for (let i = 0; i < solid.length; i++) {
    if (!solid[i] || at[i] < 0) continue;
    const x = at[i] % width;
    const y = (at[i] / width) | 0;
    for (let v = Math.max(0, y - half); v <= Math.min(height - 1, y + half); v++) {
      out.fill(1, v * width + Math.max(0, x - half), v * width + Math.min(width - 1, x + half) + 1);
    }
  }
  return out;
}

// A new outline: colour and the word of the recognition together, evened out over
// small squares, and nothing where the shape cannot be.
function judge({ width, height, mask, maybe, hand }, colours, tell, allowed, cell) {
  const sums = new Float64Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += tell[colours[y * width + x]];
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const R = 2;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!allowed[p] || hand?.[p]) continue;
      const [x0, y0, x1, y1] = [Math.max(0, x - R), Math.max(0, y - R), Math.min(width, x + R + 1), Math.min(height, y + R + 1)];
      const even = (sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]) / ((x1 - x0) * (y1 - y0));
      // Its own colour keeps edges sharp, those around it keep speckles away.
      out[p] = 0.5 * tell[colours[p]] + 0.5 * even + (mask[p] ? SAID : maybe?.[p] ? -DOUBT : -SAID) > 0 ? 1 : 0;
    }
  }
  return out;
}
