// Made-up photos with known truth: a few shapes on a patterned table, seen from all
// round, and their outlines spoilt in the ways the recognition gets them wrong.
import { signedDistance } from '../js/calibrate.js';

const [width, height] = [200, 200];
const FOCAL = 330;
const FAR = 1;

export function random(seed) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

const box = (x, y, z, [a, b, c]) => Math.abs(x) < a && Math.abs(y) < b && Math.abs(z) < c;
const post = (x, z, r) => x * x + z * z < r * r;
const bow = (x, y, z) => Math.abs(z) < 0.016 && Math.abs(Math.hypot(x - 0.1, y) - 0.055) < 0.017 && x > 0.1;

// Each: is a point part of it, its colour, and `part`: a piece the recognition
// likes to leave out.
export const THINGS = {
  mug: {
    inside: (x, y, z) => (post(x, z, 0.1) && Math.abs(y) < 0.11) || bow(x, y, z),
    part: (x, y, z) => bow(x, y, z) && !post(x, z, 0.1),
    colour: (x, y, z) => (bow(x, y, z) && !post(x, z, 0.1) ? [40, 70, 170] : Math.sin(Math.atan2(z, x) * 5) * Math.sin(y * 70) > 0 ? [200, 60, 50] : [225, 200, 80]),
  },
  toy: {
    inside: (x, y, z) => box(x, y + 0.04, z, [0.14, 0.06, 0.08]) || box(x + 0.05, y - 0.06, z, [0.06, 0.04, 0.06]),
    part: (x, y) => y > 0.02,
    colour: (x, y) => (y > 0.02 ? [50, 140, 70] : x > 0 ? [190, 50, 60] : [60, 90, 180]),
  },
  // White on a light table: colour hardly helps.
  white: {
    inside: (x, y, z) => box(x, y, z, [0.15, 0.04, 0.05]) || box(x - 0.1, y - 0.07, z, [0.04, 0.04, 0.04]),
    part: (x, y) => y > 0.04,
    colour: () => [232, 232, 226],
  },
};

const TABLES = {
  toy: (x, z) => (Math.sin(x * 40) * Math.sin(z * 40) > 0 ? [120, 100, 80] : [150, 135, 110]),
  white: (x, z) => (Math.sin(x * 130) * Math.sin(z * 25) > 0.55 ? [70, 70, 70] : [222, 218, 208]),
  mug: (x, z) => (Math.sin(x * 25 + z * 9) > 0 ? [90, 120, 100] : [140, 150, 130]),
};

const unit = (v) => v.map((x) => x / Math.hypot(...v));
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

// count photos all round at changing heights. views: as arrange() hands them on,
// with `truth` (the right outline) and `lacking` (the right one without the part).
export function photograph(name, count = 20, seed = 7) {
  const { inside, part, colour } = THINGS[name];
  const chance = random(seed);
  const low = name === 'mug' ? -0.11 : name === 'toy' ? -0.1 : -0.04;
  return Array.from({ length: count }, (_, i) => {
    const around = (i / count) * 2 * Math.PI + chance() * 0.1;
    const up = ((20 + 25 * (i % 2) + 8 * chance()) * Math.PI) / 180;
    const eye = [FAR * Math.cos(up) * Math.sin(around), FAR * Math.sin(up), FAR * Math.cos(up) * Math.cos(around)];
    const forward = unit(eye.map((v) => -v));
    const right = unit(cross(forward, [0, 1, 0]));
    const down = cross(forward, right);
    const R = [...right, ...down, ...forward];
    const t = [-dot(right, eye), -dot(down, eye), -dot(forward, eye)];
    const P = new Float64Array(12);
    for (let k = 0; k < 4; k++) {
      const column = k < 3 ? [R[k], R[3 + k], R[6 + k]] : t;
      P[k] = FOCAL * column[0] + (width / 2) * column[2];
      P[4 + k] = FOCAL * column[1] + (height / 2) * column[2];
      P[8 + k] = column[2];
    }
    const truth = new Uint8Array(width * height);
    const lacking = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const light = 0.85 + 0.3 * chance();
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const p = v * width + u;
        const d = unit([0, 1, 2].map((k) => forward[k] + (right[k] * (u + 0.5 - width / 2) + down[k] * (v + 0.5 - height / 2)) / FOCAL));
        let shade = null;
        const near = -dot(eye, d);
        for (let s = near - 0.24; s < near + 0.24; s += 0.003) {
          const [x, y, z] = [eye[0] + s * d[0], eye[1] + s * d[1], eye[2] + s * d[2]];
          if (!inside(x, y, z)) continue;
          truth[p] = 1;
          lacking[p] = part(x, y, z) ? 0 : 1;
          shade = colour(x, y, z);
          break;
        }
        if (!shade) {
          const s = d[1] < 0 ? (low - eye[1]) / d[1] : null;
          shade = s ? TABLES[name](eye[0] + s * d[0], eye[2] + s * d[2]) : [170, 160, 150];
        }
        const noise = (chance() - 0.5) * 14;
        rgba.set(shade.map((c) => c * light + noise), p * 4);
      }
    }
    return { number: i + 1, width, height, rgba, truth, lacking, P, R, eye, focal: FOCAL, zoom: FOCAL / FAR, tolerance: 0.5, open: false };
  });
}

const grow = (mask, by) => {
  const d = signedDistance(mask, width, height);
  return mask.map((_, p) => (d[p] > -by ? 1 : 0));
};

// Gives every view an outline: the right one, spoilt as `fault` says.
export function spoil(views, fault, seed = 11) {
  const chance = random(seed);
  for (const v of views) {
    let mask = Uint8Array.from(v.truth);
    const roll = chance();
    const side = chance() < 0.5 ? -1 : 1;
    // A piece of table that sticks to the thing.
    const blob = () => {
      const on = mask.reduce((list, m, p) => (m && list.push(p), list), []);
      const at = on[Math.floor(chance() * on.length)];
      const [cx, cy, r] = [(at % width) + side * 25, Math.floor(at / width) + 14, 16 + 14 * chance()];
      mask.forEach((_, p) => {
        if (Math.hypot((p % width) - cx, Math.floor(p / width) - cy) < r) mask[p] = 1;
      });
    };
    // Half of it missing.
    const half = () => {
      const on = mask.reduce((list, m, p) => (m && list.push(p % width), list), []).sort((a, b) => a - b);
      const middle = on[on.length >> 1];
      mask = mask.map((m, p) => (side * ((p % width) - middle) > 0 ? 0 : m));
    };
    if (fault === 'part' && roll < 0.65) mask = Uint8Array.from(v.lacking);
    if (fault === 'table' && roll < 0.35) blob();
    if (fault === 'half' && roll < 0.2) half();
    if (fault === 'mixed') {
      if (roll < 0.2) blob();
      else if (roll < 0.32) half();
      else if (roll < 0.6) mask = Uint8Array.from(v.lacking);
    }
    if (fault === 'loose') mask = grow(mask, 5);
    v.mask = mask;
    refresh(v);
  }
  return views;
}

export function refresh(v) {
  v.clear = v.sdf = signedDistance(v.mask, v.width, v.height);
}

export const FAULTS = ['none', 'part', 'table', 'half', 'mixed', 'loose'];
export const SPACE = { min: [-0.24, -0.24, -0.24], max: [0.24, 0.24, 0.24] };

// How much of a voxel grid and the true thing coincide (0..1).
export function likeness(name, { field, size: [nx, ny], origin, step }) {
  const { inside } = THINGS[name];
  let [both, either] = [0, 0];
  for (let i = 0; i < field.length; i++) {
    const found = field[i] > 0.5;
    const is = inside(origin[0] + (i % nx) * step, origin[1] + (((i / nx) | 0) % ny) * step, origin[2] + ((i / nx / ny) | 0) * step);
    if (found && is) both++;
    if (found || is) either++;
  }
  return both / Math.max(1, either);
}
