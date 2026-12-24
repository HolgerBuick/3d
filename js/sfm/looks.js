// Cameras for things without any pattern, from outlines and large areas of colour.
// A small foggy cube of cells, each with a density and a colour, and the cameras are
// changed together, a little at a time, until the cube looks like every photo: the idea
// of neural radiance fields ("NeRF", Mildenhall et al. 2020; with the cameras unknown:
// "BARF", Lin et al. 2021) with plain cells instead of a network, as in "Plenoxels"
// (Fridovich-Keil et al. 2022). Pictures of 20 by 20 pixels are enough for that. The
// steps down the slope (Adam) need derivatives, worked out by hand below.
import { product, rotation } from './linear.js';

const RAD = Math.PI / 180;
const REACH = 1.3; // the cube goes from -1 to 1; fog is looked for this far around its middle
const DENSE = 52; // density of a cell at softplus = 1, per unit of length

// A photo made small: { size, on (share of the object), colour (times on), cx, cy, step }.
// Pixel (u, v) looks along (cx + (u + 0.5 - size / 2) * step, cy + …, 1).
export function small({ rgba, mask, width, height, focal, box }, size) {
  const step = (1.25 * Math.max(box.x1 - box.x0 + 1, box.y1 - box.y0 + 1)) / size;
  const [mx, my] = [(box.x0 + box.x1 + 1) / 2, (box.y0 + box.y1 + 1) / 2];
  const on = new Float32Array(size * size);
  const colour = new Float32Array(size * size * 3);
  const fine = Math.max(1, Math.min(8, Math.round(step)));
  for (let v = 0; v < size; v++) {
    for (let u = 0; u < size; u++) {
      const c = [0, 0, 0];
      let n = 0;
      for (let b = 0; b < fine; b++) {
        for (let a = 0; a < fine; a++) {
          const x = Math.floor(mx + (u - size / 2 + (a + 0.5) / fine) * step);
          const y = Math.floor(my + (v - size / 2 + (b + 0.5) / fine) * step);
          if (x < 0 || y < 0 || x >= width || y >= height || !mask[y * width + x]) continue;
          n++;
          for (let k = 0; k < 3; k++) c[k] += rgba[(y * width + x) * 4 + k];
        }
      }
      const p = v * size + u;
      on[p] = n / (fine * fine);
      if (!n) continue;
      // Brightness says little, hue a lot: the light changes when things are turned.
      const [r, g, b] = c.map((x) => x / n / 255);
      const light = (r + g + b) / 3;
      const pale = 0.6 / (light + 0.25);
      [0.35 * light, (r - g) * pale, ((r + g) / 2 - b) * pale].forEach((x, k) => (colour[p * 3 + k] = x * on[p]));
    }
  }
  return { size, on, colour, step: step / focal, cx: (mx - width / 2) / focal, cy: (my - height / 2) / focal };
}

// ---------- The cube ----------

// cells: four numbers each: density (before softplus), colour.
export function fog(side, tone = [0, 0, 0]) {
  const cells = new Float32Array(side ** 3 * 4);
  for (let i = 0; i < cells.length; i += 4) cells.set([-2, ...tone], i);
  return { side, cells };
}

// The same fog in finer or coarser cells.
export function resized({ side, cells }, to) {
  const out = fog(to);
  const place = Array.from({ length: to }, (_, i) => {
    const x = Math.max(0, Math.min(side - 1.001, ((i + 0.5) / to) * side - 0.5));
    return [Math.floor(x), x - Math.floor(x)];
  });
  for (let z = 0, o = 0; z < to; z++) for (let y = 0; y < to; y++) for (let x = 0; x < to; x++, o += 4) {
    out.cells[o] = 0;
    for (let k = 0; k < 8; k++) {
      const [a, b, c] = [k & 1, (k >> 1) & 1, k >> 2];
      const w = (a ? place[x][1] : 1 - place[x][1]) * (b ? place[y][1] : 1 - place[y][1]) * (c ? place[z][1] : 1 - place[z][1]);
      const i = (((place[z][0] + c) * side + place[y][0] + b) * side + place[x][0] + a) * 4;
      for (let m = 0; m < 4; m++) out.cells[o + m] += w * cells[i + m];
    }
  }
  return out;
}

const MOST = 96; // samples per ray at most
const at = new Int32Array(MOST);
const [fx, fy, fz, raw, w, thick, deep] = Array.from({ length: 7 }, () => new Float64Array(MOST));
const tint = new Float64Array(MOST * 3);
const EMPTY = -7; // cells below hide nothing

// Looks at the fog with camera { R, t } and compares with the photo. Returns the error.
// slope: null, or where to add the derivatives for the cells; turn: null, or six
// numbers to add those for the camera to (small rotation in camera axes, then t).
// picture: null, or { area, x, y } to fill in for what is seen.
// This is where all the time goes: no small arrays in here, please.
export function compareLooks({ side, cells }, view, { R, t }, samples, slope = null, turn = null, picture = null) {
  const { size, on, colour, cx, cy, step } = view;
  const row = side * 4;
  const layer = side * side * 4;
  const half = side / 2;
  const last = side - 1.0001;
  const pace = (2 * REACH) / samples;
  const thickness = (DENSE / 2.6) * pace;
  const share = 1 / (size * size);
  const r0 = R[0], r1 = R[1], r2 = R[2], r3 = R[3], r4 = R[4], r5 = R[5], r6 = R[6], r7 = R[7], r8 = R[8];
  const t0 = t[0], t1 = t[1], t2 = t[2];
  const from = t2 - REACH + 0.5 * pace;
  // Where the camera is, in cells.
  const ox = (1 - (r0 * t0 + r3 * t1 + r6 * t2)) * half - 0.5;
  const oy = (1 - (r1 * t0 + r4 * t1 + r7 * t2)) * half - 0.5;
  const oz = (1 - (r2 * t0 + r5 * t1 + r8 * t2)) * half - 0.5;
  let error = 0;
  for (let v = 0, p = 0; v < size; v++) {
    const ry = cy + (v + 0.5 - size / 2) * step;
    for (let u = 0; u < size; u++, p++) {
      const rx = cx + (u + 0.5 - size / 2) * step;
      const dx = (r0 * rx + r3 * ry + r6) * half;
      const dy = (r1 * rx + r4 * ry + r7) * half;
      const dz = (r2 * rx + r5 * ry + r8) * half;
      // The part of the ray inside the cube.
      let near = from;
      let far = t2 + REACH;
      const ax = (0 - ox) / dx, bx = (last - ox) / dx;
      if (ax < bx) { if (ax > near) near = ax; if (bx < far) far = bx; } else { if (bx > near) near = bx; if (ax < far) far = ax; }
      const ay = (0 - oy) / dy, by = (last - oy) / dy;
      if (ay < by) { if (ay > near) near = ay; if (by < far) far = by; } else { if (by > near) near = by; if (ay < far) far = ay; }
      const az = (0 - oz) / dz, bz = (last - oz) / dz;
      if (az < bz) { if (az > near) near = az; if (bz < far) far = bz; } else { if (bz > near) near = bz; if (az < far) far = az; }
      let n = 0;
      let through = 1;
      let seen = 0, c0 = 0, c1 = 0, c2 = 0;
      for (let z = from + Math.ceil((near - from) / pace) * pace; z < far && through > 0.01 && n < MOST; z += pace) {
        const X = ox + dx * z;
        const Y = oy + dy * z;
        const Z = oz + dz * z;
        if (!(X >= 0 && Y >= 0 && Z >= 0 && X < last && Y < last && Z < last)) continue;
        const x = X | 0, y = Y | 0, zz = Z | 0;
        const a = X - x, b = Y - y, c = Z - zz;
        const i = zz * layer + y * row + x * 4;
        const w1 = (1 - b) * (1 - c), w2 = b * (1 - c), w3 = (1 - b) * c, w4 = b * c, e = 1 - a;
        const i2 = i + row, i3 = i + layer, i4 = i3 + row;
        const value = (cells[i] * e + cells[i + 4] * a) * w1 + (cells[i2] * e + cells[i2 + 4] * a) * w2 + (cells[i3] * e + cells[i3 + 4] * a) * w3 + (cells[i4] * e + cells[i4 + 4] * a) * w4;
        if (value < EMPTY) continue;
        const stop = 1 - Math.exp(-Math.log1p(Math.exp(value)) * thickness);
        const weight = through * stop;
        at[n] = i;
        fx[n] = a;
        fy[n] = b;
        fz[n] = c;
        raw[n] = value;
        w[n] = weight;
        through *= 1 - stop;
        thick[n] = through;
        deep[n] = z;
        const k = n * 3;
        if (weight < 1e-4) tint[k] = tint[k + 1] = tint[k + 2] = 0;
        else {
          for (let m = 1; m < 4; m++) {
            const d = (cells[i + m] * e + cells[i + 4 + m] * a) * w1 + (cells[i2 + m] * e + cells[i2 + 4 + m] * a) * w2 + (cells[i3 + m] * e + cells[i3 + 4 + m] * a) * w3 + (cells[i4 + m] * e + cells[i4 + 4 + m] * a) * w4;
            tint[k + m - 1] = d;
          }
          c0 += weight * tint[k];
          c1 += weight * tint[k + 1];
          c2 += weight * tint[k + 2];
        }
        seen += weight;
        n++;
      }
      const miss = seen - on[p];
      const e0 = c0 - colour[p * 3], e1 = c1 - colour[p * 3 + 1], e2 = c2 - colour[p * 3 + 2];
      error += share * (miss * miss + 0.5 * (Math.abs(e0) + Math.abs(e1) + Math.abs(e2)));
      if (picture) {
        picture.area += seen;
        picture.x += seen * rx;
        picture.y += seen * ry;
      }
      if (!n || !(slope || turn)) continue;
      const da = 2 * share * miss;
      const strong = 0.5 * share;
      const d0 = strong * Math.max(-1, Math.min(1, e0 * 50));
      const d1 = strong * Math.max(-1, Math.min(1, e1 * 50));
      const d2 = strong * Math.max(-1, Math.min(1, e2 * 50));
      let behind = 0; // sum of w * dw further back
      for (let k = n - 1; k >= 0; k--) {
        const wk = w[k];
        const dw = da + d0 * tint[k * 3] + d1 * tint[k * 3 + 1] + d2 * tint[k * 3 + 2];
        const ds = ((thick[k] * dw - behind) * thickness) / (1 + Math.exp(-raw[k]));
        behind += wk * dw;
        const i = at[k];
        const a = fx[k], b = fy[k], c = fz[k], e = 1 - a;
        const w1 = (1 - b) * (1 - c), w2 = b * (1 - c), w3 = (1 - b) * c, w4 = b * c;
        let gx = 0, gy = 0, gz = 0;
        const kinds = wk < 1e-4 ? 1 : 4;
        for (let m = 0; m < kinds; m++) {
          const g = m === 0 ? ds : wk * (m === 1 ? d0 : m === 2 ? d1 : d2);
          const j1 = i + m, j2 = j1 + row, j3 = j1 + layer, j4 = j3 + row;
          if (slope) {
            slope[j1] += g * e * w1;
            slope[j1 + 4] += g * a * w1;
            slope[j2] += g * e * w2;
            slope[j2 + 4] += g * a * w2;
            slope[j3] += g * e * w3;
            slope[j3 + 4] += g * a * w3;
            slope[j4] += g * e * w4;
            slope[j4 + 4] += g * a * w4;
          }
          if (turn) {
            const l1 = cells[j1] * e + cells[j1 + 4] * a, l2 = cells[j2] * e + cells[j2 + 4] * a;
            const l3 = cells[j3] * e + cells[j3 + 4] * a, l4 = cells[j4] * e + cells[j4 + 4] * a;
            gx += g * ((cells[j1 + 4] - cells[j1]) * w1 + (cells[j2 + 4] - cells[j2]) * w2 + (cells[j3 + 4] - cells[j3]) * w3 + (cells[j4 + 4] - cells[j4]) * w4);
            gy += g * ((l2 - l1) * (1 - c) + (l4 - l3) * c);
            gz += g * ((l3 - l1) * (1 - b) + (l4 - l2) * b);
          }
        }
        if (!turn) continue;
        const qx = (r0 * gx + r1 * gy + r2 * gz) * half;
        const qy = (r3 * gx + r4 * gy + r5 * gz) * half;
        const qz = (r6 * gx + r7 * gy + r8 * gz) * half;
        const z = deep[k];
        const X = rx * z - t0, Y = ry * z - t1, Z = z - t2;
        turn[0] -= Y * qz - Z * qy;
        turn[1] -= Z * qx - X * qz;
        turn[2] -= X * qy - Y * qx;
        turn[3] -= qx;
        turn[4] -= qy;
        turn[5] -= qz;
      }
    }
  }
  return error;
}

// Fog has no reason to be grainy: adds the slope of the sum of differences between
// neighbouring cells (total variation) of density and colour.
function smooth({ side, cells }, slope, weight) {
  const n = side ** 3;
  const solid = new Float32Array(n);
  for (let i = 0; i < n; i++) solid[i] = 1 / (1 + Math.exp(-cells[i * 4]));
  const by = weight / (n * 4);
  const pull = (i, j) => {
    const [p, q] = [solid[i], solid[j]];
    let [ds, dt] = [0, 0]; // for the densities
    const s = Math.max(-1, Math.min(1, (p - q) * 50)) * by;
    ds += s;
    dt -= s;
    for (let m = 1; m < 4; m++) {
      const [a, b] = [cells[i * 4 + m], cells[j * 4 + m]];
      const e = Math.max(-1, Math.min(1, (a * p - b * q) * 50)) * by;
      ds += e * a;
      dt -= e * b;
      slope[i * 4 + m] += e * p;
      slope[j * 4 + m] -= e * q;
    }
    slope[i * 4] += ds * p * (1 - p);
    slope[j * 4] += dt * q * (1 - q);
  };
  for (let z = 0, i = 0; z < side; z++) for (let y = 0; y < side; y++) for (let x = 0; x < side; x++, i++) {
    if (x + 1 < side) pull(i, i + 1);
    if (y + 1 < side) pull(i, i + side);
    if (z + 1 < side) pull(i, i + side * side);
  }
}

// Adam (Kingma & Ba 2015): steps of about the same length whatever the slope.
function descent(count) {
  const [m, v] = [new Float32Array(count), new Float32Array(count)];
  let [bm, bv] = [1, 1];
  return (slope, pace, move) => {
    bm *= 0.9;
    bv *= 0.98;
    for (let i = 0; i < count; i++) {
      m[i] = 0.9 * m[i] + 0.1 * slope[i];
      v[i] = 0.98 * v[i] + 0.02 * slope[i] * slope[i];
      if (m[i]) move(i, (-pace * (m[i] / (1 - bm))) / (Math.sqrt(v[i] / (1 - bv)) + 1e-8));
    }
  };
}

// Moves a camera: d = small rotation, sideways shift, share of the distance.
const moved = ({ R, t }, d) => ({ R: product(rotation([d[0], d[1], d[2]]), R), t: [t[0] + d[3], t[1] + d[4], t[2] * Math.exp(d[5])] });

// Changes fog and cameras until they agree with the photos. Returns { fog, poses,
// errors: per photo }.
export function settle({ fog: from, views, poses, steps, samples, wait = 15, pace = 0.02, still = false }) {
  const { side } = from;
  const cells = Float32Array.from(from.cells);
  const shape = { side, cells };
  let now = poses;
  const forCells = descent(cells.length);
  const forCameras = descent(views.length * 6);
  let errors = [];
  for (let k = 0; k < steps; k++) {
    const slope = new Float32Array(cells.length);
    const turns = new Float32Array(views.length * 6);
    // Not always along the same rays: crumbs would hide between them.
    const aside = k === steps - 1 ? [0, 0] : [((k % 3) - 1) / 3, (((k / 3) | 0) % 3 - 1) / 3];
    errors = views.map((seen, i) => {
      const view = { ...seen, cx: seen.cx + aside[0] * seen.step, cy: seen.cy + aside[1] * seen.step };
      const turn = still ? null : new Float32Array(6);
      const e = compareLooks(shape, view, now[i], samples, slope, turn);
      if (turn) {
        turn[5] *= now[i].t[2];
        turns.set(turn, i * 6);
      }
      return e;
    });
    for (let i = 0; i < slope.length; i++) slope[i] /= views.length;
    smooth(shape, slope, 0.02);
    // Bolder at first, finer in the end.
    const calm = Math.min(1, (2 * (steps - k)) / steps);
    forCells(slope, 0.15, (i, d) => (cells[i] += d));
    if (k < wait || still) continue;
    const step = new Float32Array(views.length * 6);
    forCameras(turns, pace * calm, (i, d) => (step[i] = d * (i % 6 < 3 ? 2 : 0.6)));
    now = now.map((p, i) => moved(p, step.subarray(i * 6, i * 6 + 6)));
  }
  return { fog: shape, poses: now, errors };
}

// ---------- The beginning ----------

// Outlines as seen from straight above, if they lay flat on the table and the camera
// looked down on it at the height angle: how much of the thing lies in which direction
// from its middle, near it, further out and far away.
const PARTS = 72;
const RINGS = 5;
function fromAbove({ size, on, cx, cy, step }, height) {
  const [s, c] = [Math.sin(height), Math.cos(height)];
  const list = [];
  let [mx, my, sum] = [0, 0, 0];
  for (let p = 0; p < on.length; p++) {
    if (on[p] < 0.1) continue;
    const y = cy + (((p / size) | 0) + 0.5 - size / 2) * step;
    const down = y * c + s;
    if (down < 0.12) return null; // the horizon
    const x = (cx + ((p % size) + 0.5 - size / 2) * step) / down;
    const z = (c - s * y) / down;
    const w = on[p] / down ** 3; // what is far away covers less of the photo
    list.push([x, z, w]);
    [mx, my, sum] = [mx + w * x, my + w * z, sum + w];
  }
  [mx, my] = [mx / sum, my / sum];
  const wide = Math.sqrt(list.reduce((a, [x, z, w]) => a + w * ((x - mx) ** 2 + (z - my) ** 2), 0) / sum);
  const rings = new Float32Array(PARTS * RINGS);
  for (const [x, z, w] of list) {
    const far = Math.hypot(x - mx, z - my) / wide;
    const a = ((Math.atan2(z - my, x - mx) / (2 * Math.PI) + 1) * PARTS) % PARTS;
    const ring = Math.min(RINGS - 1, Math.floor(far * 2.2));
    // Spread out a little, small shifts are normal.
    for (let k = -2; k <= 3; k++) rings[ring * PARTS + ((Math.floor(a) + k + PARTS) % PARTS)] += (w * far * Math.exp(-((Math.floor(a) + k - a) ** 2) / 3)) / sum;
  }
  const long = Math.hypot(...rings);
  return rings.map((x) => x / long);
}

// By how much the thing was turned between two photos, for every step how well (0..1)
// the outlines seen from above agree.
function likeness(from, to) {
  return Float32Array.from({ length: PARTS }, (_, k) => {
    let sum = 0;
    for (let r = 0; r < RINGS; r++) for (let a = 0; a < PARTS; a++) sum += from[r * PARTS + a] * to[r * PARTS + ((a + k) % PARTS)];
    return sum;
  });
}

const signed = (k) => (((k + PARTS / 2) % PARTS) - PARTS / 2) * ((2 * Math.PI) / PARTS);

// The step between two photos taken one after the other, and how sure that is. Nobody
// turns much further than 70 degrees from photo to photo.
function stepBetween(from, to) {
  const like = likeness(from, to);
  let [turn, sure] = [0, -1];
  for (let k = 0; k < PARTS; k++) {
    const a = signed(k);
    if (Math.abs(a) < 72 * RAD && like[k] - 0.02 * Math.abs(a) > sure) [turn, sure] = [a, like[k] - 0.02 * Math.abs(a)];
  }
  return { turn, sure };
}

// The turns of photos in a row, from the first one on. null if it cannot be so.
export function turnsOf(views, height) {
  const seen = views.map((v) => fromAbove(v, height));
  if (seen.includes(null)) return null;
  let turn = 0;
  return seen.map((to, i) => (i ? (turn += stepBetween(seen[i - 1], to).turn) : 0));
}

const HEIGHTS = [28, 42, 58]; // degrees, from which people look down on a table

// Photos in a row that show the thing lying on the same side: [[number, …], …], the
// longest first. The first photo after laying it down differently fits badly, or it
// seems turned the other way than all the others. `weak`: where a run may still have to
// be cut in two.
export function runsOf(views) {
  const seen = HEIGHTS.map((h) => views.map((v) => fromAbove(v, h * RAD)));
  const steps = views.map((_, i) => seen.reduce((best, one) => {
    const step = i && one[i - 1] && one[i] ? stepBetween(one[i - 1], one[i]) : best;
    return step.sure > best.sure ? step : best;
  }, { turn: 0, sure: 0 }));
  const same = Math.max(0.76, middle(steps.slice(1).map((s) => s.sure)) - 0.1);
  const usual = middle(steps.slice(1).filter((s) => s.sure >= same).map((s) => s.turn).concat(0));
  const list = [];
  steps.forEach(({ turn, sure }, i) => {
    const back = Math.abs(usual) > 8 * RAD && turn * Math.sign(usual) < 3 * RAD;
    if (!i || sure < same || back) list.push([]);
    list.at(-1).push(i);
  });
  return list.filter((run) => run.length >= 5).sort((p, q) => q.length - p.length).map((run) => {
    const inside = run.slice(5, -4);
    const weak = inside.length ? inside.reduce((a, i) => (steps[i].sure < steps[a].sure ? i : a)) : null;
    return Object.assign(run, { weak: weak !== null && steps[weak].sure < same + 0.06 ? weak : null });
  });
}

// The object stands on a table and is turned there, or somebody walks around it: seen
// from the height angle, by `turn` more with every photo, or by the turns in a list.
function onTable(views, height, turn) {
  const [s, c] = [Math.sin(height), Math.cos(height)];
  const above = (v) => -v.cy * c - s;
  const [first] = views;
  const far = 1.24 / ((first.size * first.step) / 1.25);
  return views.map((v, k) => {
    const [sa, ca] = [Math.sin(turn[k] ?? k * turn), Math.cos(turn[k] ?? k * turn)];
    const z = (far * above(first)) / above(v);
    return { R: product([1, 0, 0, 0, -c, s, 0, -s, -c], [ca, 0, sa, 0, 1, 0, -sa, 0, ca]), t: [v.cx * z, v.cy * z, z] };
  });
}

// The colour of the object on average: what a side that no photo shows most likely has.
function toneOf(views) {
  const sum = [0, 0, 0, 0];
  for (const { on, colour } of views) {
    for (let p = 0; p < on.length; p++) {
      sum[3] += on[p];
      for (let k = 0; k < 3; k++) sum[k] += colour[p * 3 + k];
    }
  }
  return sum.slice(0, 3).map((x) => x / sum[3]);
}

// One supposition about photos taken one after the other, for settle() to try.
export const suppose = ({ views, height, turn, steps }) => ({ fog: fog(16, toneOf(views)), views, poses: onTable(views, height * RAD, Array.isArray(turn) ? turn : turn * RAD), steps, samples: 24, wait: 15, pace: 0.02 });

// ---------- Any other photo ----------

// Directions all around, each with the picture turned in steps: about 22 degrees apart.
function everyWay() {
  const list = [];
  const DIRECTIONS = 90;
  const ROLLS = 16;
  for (let k = 0; k < DIRECTIONS; k++) {
    const z = 1 - (2 * k + 1) / DIRECTIONS;
    const across = Math.sqrt(1 - z * z);
    const a = k * 2.399963;
    const [x, y] = [across * Math.cos(a), across * Math.sin(a)];
    // The rotation that brings (x, y, z) to the front.
    const tip = rotation([-y, x, 0].map((v) => (v / (across || 1)) * -Math.acos(z)));
    for (let r = 0; r < ROLLS; r++) list.push(product(rotation([0, 0, (2 * Math.PI * (r + (k % 2) / 2)) / ROLLS]), tip));
  }
  return list;
}

// Puts the camera where the fog appears at the place and in the size that the photo shows.
function centred(shape, view, R, far) {
  let pose = { R, t: [view.cx * far, view.cy * far, far] };
  let area = 0;
  let sx = 0;
  let sy = 0;
  let sum = 0;
  for (let p = 0, v = 0; v < view.size; v++) {
    for (let u = 0; u < view.size; u++, p++) {
      sum += view.on[p];
      sx += view.on[p] * (view.cx + (u + 0.5 - view.size / 2) * view.step);
      sy += view.on[p] * (view.cy + (v + 0.5 - view.size / 2) * view.step);
    }
  }
  for (let k = 0; k < 2; k++) {
    const seen = { area: 0, x: 0, y: 0 };
    compareLooks(shape, view, pose, 14, null, null, seen);
    area = seen.area;
    if (area < 1) return null;
    const z = pose.t[2] * Math.max(0.7, Math.min(1.4, Math.sqrt(area / sum)));
    pose = { R, t: [(pose.t[0] / pose.t[2] + sx / sum - seen.x / area) * z, (pose.t[1] / pose.t[2] + sy / sum - seen.y / area) * z, z] };
  }
  return pose;
}

// Moves only this camera until the fog looks like the photo.
function follow(shape, view, pose, steps, samples) {
  const forCamera = descent(6);
  let best = { pose, error: Infinity };
  let now = pose;
  for (let k = 0; k <= steps; k++) {
    const slope = new Float32Array(6);
    const error = compareLooks(shape, view, now, samples, null, slope);
    if (error < best.error) best = { pose: now, error };
    slope[5] *= now.t[2];
    const d = [];
    forCamera(slope, 0.03 * Math.min(1, (1.5 * (steps - k)) / steps + 0.1), (i, x) => (d[i] = x * (i < 3 ? 2 : 0.6)));
    now = moved(now, [0, 1, 2, 3, 4, 5].map((i) => d[i] ?? 0));
  }
  return best;
}

const turnBetween = (A, B) => Math.acos(Math.max(-1, Math.min(1, (A.reduce((s, a, i) => s + a * B[i], 0) - 1) / 2)));

// Finds the camera for photos of which nothing is known. jobs: [{ coarse, view, starts:
// poses worth trying }]. Can run elsewhere. Returns for each the best few [{ pose, error }].
export function search({ fog: shape, jobs, far }, tell = () => {}) {
  const ways = everyWay();
  const rough = resized(shape, 12);
  return jobs.map(({ coarse, view, starts }, n) => {
    tell(n / jobs.length);
    const tries = ways.flatMap((R) => {
      const pose = centred(rough, coarse, R, far);
      return pose ? [{ pose, error: compareLooks(rough, coarse, pose, 14) }] : [];
    });
    tries.sort((p, q) => p.error - q.error);
    const chosen = starts.map((pose) => ({ pose: centred(rough, coarse, pose.R, far) ?? pose }));
    for (const one of tries) {
      if (chosen.length >= starts.length + 9) break;
      if (chosen.every((o) => turnBetween(o.pose.R, one.pose.R) > 25 * RAD)) chosen.push(one);
    }
    const ends = chosen.map(({ pose }) => follow(shape, view, pose, 30, 24)).sort((p, q) => p.error - q.error);
    const best = [];
    for (const end of ends) if (best.length < 4 && best.every((o) => turnBetween(o.pose.R, end.pose.R) > 20 * RAD)) best.push(end);
    return best;
  });
}

// Two models of the same thing, each from photos of its own: how does one have to be
// turned to look like the other? views: small pictures from the second, turns: the
// rotations of their cameras there. Several photos at once say it far more surely than
// one. Returns the best few [{ poses: for these views in the first }]. Can run elsewhere.
export function marry({ fog: shape, views, turns, far }) {
  const rough = resized(shape, 12);
  const tries = everyWay().map((Q) => {
    let error = 0;
    const poses = [];
    for (const [k, view] of views.entries()) {
      const pose = centred(rough, view, product(turns[k], Q), far);
      if (!pose) return { error: Infinity };
      poses.push(pose);
      error += compareLooks(rough, view, pose, 14);
    }
    return { Q, poses, error };
  }).filter((o) => o.error < Infinity).sort((p, q) => p.error - q.error);
  const best = [];
  for (const one of tries) if (best.length < 10 && best.every((o) => turnBetween(o.Q, one.Q) > 24 * RAD)) best.push(one);
  return best;
}

// ---------- All together ----------

const PATIENCE = 240; // seconds to look for more photos; a slow phone shall finish too
const HOPELESS = 0.05; // not even photos in a row agree about a shape
const WORST = 0.11; // share of what a photo shows; one that is further off does the shape more harm than good
const CLEAR = 0.045; // the same share: nothing better is to be expected
const UNDECIDED = 0.85; // turned the other way round explains them almost as well: nothing is known

const middle = (list) => [...list].sort((p, q) => p - q)[list.length >> 1];
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
const spaced = (list, most) => (list.length <= most ? list : Array.from({ length: most }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / most)]));

// photos: with mask, rgba, box, focal, in the order they were taken. Returns { poses: per
// photo { R, t, focal } or null, error, fog } or null if nothing convincing was found.
export async function byLooks(photos, crew, say = () => {}, log = () => {}) {
  let done = 0;
  const tell = (f) => say((done = Math.max(done, f)));
  const n = photos.length;
  if (n < 8) return null;
  const views = photos.map((p) => small(p, 20));
  const coarse = photos.map((p) => small(p, 10));
  const sharp = photos.map((p) => small(p, 32));
  const size = (model) => model.poses.size;
  const shown = middle(views.map(({ on, colour }) => (on.reduce((a, b) => a + b, 0) + 0.5 * colour.reduce((a, b) => a + Math.abs(b), 0)) / on.length));
  const worst = WORST * shown;
  const end = performance.now() + PATIENCE * 1000;

  // The beginning: photos in a row. How fast it was turned is unknown, and which way.
  const begin = async (rows, say) => {
    const part = (row) => row.map((i) => views[i]);
    const tries = rows.flatMap((row) => [30, 55].flatMap((height) => [-40, -24, -11, 11, 24, 40].map((turn) => ({ row, height, turn }))));
    const quick = await crew.run('settle', tries.map((o) => suppose({ height: o.height, turn: o.turn, views: part(o.row), steps: 60 })), (f) => say(0.6 * f));
    const order = tries.map((o, k) => ({ ...o, ...quick[k] })).sort((p, q) => mean(p.errors) - mean(q.errors)).slice(0, 8);
    const longer = (await crew.run('settle', order.map((o) => ({ fog: o.fog, views: part(o.row), poses: o.poses, steps: 110, samples: 24, wait: 0 })), (f) => say(0.6 + 0.4 * f))).map((r, k) => ({ ...order[k], ...r }));
    longer.sort((p, q) => mean(p.errors) - mean(q.errors));
    const [best] = longer;
    log({ begin: [best.row[0], best.height, best.turn], tries: longer.map((o) => [o.row[0], o.height, o.turn, mean(o.errors)]) });
    const good = mean(best.errors);
    const doubt = good / Math.min(...longer.filter((o) => o.row === best.row && o.turn * best.turn < 0).map((o) => mean(o.errors)));
    return { fog: best.fog, poses: new Map(best.row.map((i, k) => [i, best.poses[k]])), good, doubt, limit: 1.8 * good };
  };

  // The same if the outlines tell how far it was turned: then all photos in the run at once.
  const beginRun = async (run, say) => {
    const row = spaced(run, 11);
    const part = row.map((i) => views[i]);
    const tries = HEIGHTS.flatMap((height) => {
      const turns = turnsOf(run.map((i) => views[i]), height * RAD);
      return turns ? [1, -1].map((way) => ({ height, way, turns: turns.map((a) => a * way) })) : [];
    });
    if (!tries.length) return null;
    const quick = await crew.run('settle', tries.map((o) => suppose({ height: o.height, turn: row.map((i) => o.turns[run.indexOf(i)]), views: part, steps: 90 })), (f) => say(0.6 * f));
    const order = tries.map((o, k) => ({ ...o, ...quick[k] })).sort((p, q) => mean(p.errors) - mean(q.errors));
    const chosen = [1, -1].flatMap((way) => order.filter((o) => o.way === way).slice(0, 2));
    const longer = (await crew.run('settle', chosen.map((o) => ({ fog: o.fog, views: part, poses: o.poses, steps: 110, samples: 24, wait: 0 })), (f) => say(0.6 + 0.3 * f))).map((r, k) => ({ ...chosen[k], ...r }));
    longer.sort((p, q) => mean(p.errors) - mean(q.errors));
    const [best] = longer;
    const good = mean(best.errors);
    const other = longer.find((o) => o.way !== best.way);
    const model = { fog: best.fog, poses: new Map(row.map((i, k) => [i, best.poses[k]])), good, doubt: good / mean(other.errors), limit: 1.8 * good };
    log({ run: [run[0], run.at(-1)], good, doubt: model.doubt, tries: longer.map((o) => [o.height, o.way, mean(o.errors)]) });
    // The rest of the run: turned further from the nearest one that is in.
    const up = [0, -Math.cos(best.height * RAD), -Math.sin(best.height * RAD)];
    for (const [k, i] of run.entries()) {
      if (model.poses.has(i)) continue;
      const near = row.reduce((a, o) => (Math.abs(o - i) < Math.abs(a - i) ? o : a));
      const by = best.turns[k] - best.turns[run.indexOf(near)];
      const pose = best.poses[row.indexOf(near)];
      const start = centred(best.fog, coarse[i], product(rotation(up.map((x) => x * by)), pose.R), pose.t[2]);
      if (start) model.poses.set(i, start);
    }
    for (const [i, e] of await improve(model, 60)) if (e > 1.6 * model.limit) model.poses.delete(i);
    say(1);
    return model;
  };

  const improve = async (model, steps, side = 20, sharper = views, samples = 24, pace = 0.012) => {
    const used = [...model.poses.keys()].sort((a, b) => a - b);
    const [r] = await crew.run('settle', [{ fog: model.fog.side === side ? model.fog : resized(model.fog, side), views: used.map((i) => sharper[i]), poses: used.map((i) => model.poses.get(i)), steps, samples, wait: 0, pace }]);
    model.fog = r.fog;
    model.limit = Math.min(1.8 * middle(r.errors), 3.4 * model.good, worst);
    used.forEach((i, k) => model.poses.set(i, r.poses[k]));
    return used.map((i, k) => [i, r.errors[k]]);
  };

  // Everything else is held against what is known of the shape so far. A new photo may
  // show a side that none has shown yet. So the best guesses are tried out: the right
  // one lets the fog agree with the new photo and all others.
  const grow = async (model, all, say) => {
    const total = all.length;
    const tired = new Map(); // photo: how often it was tried in vain
    for (let round = 0; round < 12 && performance.now() < end; round++) {
      const left = all.filter((i) => !model.poses.has(i) && (tired.get(i) ?? 0) < 2);
      if (!left.length) break;
      const { limit } = model;
      const used = [...model.poses.keys()];
      const far = middle(used.map((i) => model.poses.get(i).t[2]));
      const part = (f) => say(1 - (left.length * (1 - f * 0.4)) / total);
      const beside = (i) => Math.min(...used.map((o) => Math.abs(o - i)));
      const jobs = left.map((i) => ({ i, coarse: coarse[i], view: views[i], starts: [i - 1, i + 1].flatMap((o) => (model.poses.has(o) ? [model.poses.get(o)] : [])) }));
      const parts = crew.split(jobs);
      const found = (await crew.run('search', parts.map((list) => ({ jobs: list })), (f) => part(0.5 * f), { fog: model.fog, far })).flatMap((r, a) => r.map((ways, b) => ({ i: parts[a][b].i, ways })));
      // First those that already look right or come next in the row.
      const rank = ({ i, ways }) => ways[0].error * (1 + 0.15 * Math.min(4, beside(i)));
      const next = found.sort((p, q) => rank(p) - rank(q)).slice(0, 8);
      const some = spaced(used, 12);
      const trials = next.flatMap(({ i, ways }) => ways.slice(0, 3).map(({ pose }) => ({ i, pose })));
      const results = await crew.run('settle', trials.map(({ i, pose }) => ({ views: [...some, i].map((k) => views[k]), poses: [...some.map((k) => model.poses.get(k)), pose], steps: 36, samples: 24, wait: 3, pace: 0.015 })), (f) => part(0.5 + 0.5 * f), { fog: model.fog });
      const best = next.map(({ i }) => {
        const mine = results.flatMap((r, k) => (trials[k].i === i ? [{ i, pose: r.poses.at(-1), error: r.errors.at(-1) }] : [])).sort((p, q) => p.error - q.error);
        return { ...mine[0], doubt: mine[1] ? mine[0].error / mine[1].error : 0.7 };
      });
      log({ round, limit, best: best.map((o) => [o.i, o.error, o.doubt]) });
      // Clearly better than any other way round. If there is none, the best alone, and
      // the next round sees more.
      let good = best.filter((o) => (o.error < limit && o.doubt < 0.78) || (o.error < 2 * limit && o.doubt < 0.72));
      if (!good.length) good = best.filter((o) => o.error < 1.3 * limit && o.doubt < 0.88).sort((p, q) => p.doubt - q.doubt).slice(0, 1);
      if (!good.length) break;
      for (const o of best) if (!good.includes(o)) tired.set(o.i, (tired.get(o.i) ?? 0) + 1);
      for (const o of good) model.poses.set(o.i, o.pose);
      let lost = 0;
      for (const [i, e] of await improve(model, 60)) {
        if (e <= 1.6 * model.limit) continue;
        model.poses.delete(i);
        tired.set(i, (tired.get(i) ?? 0) + 1);
        lost++;
      }
      if (lost >= good.length) break;
    }
    return model;
  };

  // Two models of the same thing, from different photos, become one.
  const join = async (model, other, say) => {
    if (other.good > 3 * model.good) return false;
    const some = spaced([...other.poses.keys()], 6);
    const far = middle([...model.poses.values()].map((p) => p.t[2]));
    const [ways] = await crew.run('marry', [{ fog: model.fog, views: some.map((i) => coarse[i]), turns: some.map((i) => other.poses.get(i).R), far }]);
    const mine = spaced([...model.poses.keys()], 9);
    const results = await crew.run('settle', ways.map(({ poses }) => ({ views: [...mine, ...some].map((i) => views[i]), poses: [...mine.map((i) => model.poses.get(i)), ...poses], steps: 60, samples: 24, wait: 3, pace: 0.015 })), say, { fog: model.fog });
    const order = results.map((r, k) => ({ ...r, Q: ways[k].Q, error: mean(r.errors) })).sort((p, q) => p.error - q.error);
    log({ marry: order.map((o) => o.error) });
    if (!(order[0]?.error < 2.5 * model.good)) return false;
    let [best] = order;
    // Front and back are often much alike. Then small things decide, seen more sharply.
    const close = order.filter((o) => o.error < 1.35 * best.error).slice(0, 4);
    if (close.length > 1) {
      const finer = await crew.run('settle', close.map((o) => ({ fog: resized(o.fog, 28), views: [...mine, ...some].map((i) => sharp[i]), poses: o.poses, steps: 50, samples: 40, wait: 0, pace: 0.008 })));
      finer.forEach((o, k) => (close[k].fine = mean(o.errors)));
      log({ fine: close.map((o) => o.fine) });
      close.sort((p, q) => p.fine - q.fine);
      [best] = close;
    }
    if ((best.fine ?? best.error) > 1.8 * Math.max(model.good, other.good)) return false;
    const Q = product(flipped(other.poses.get(some[0]).R), best.poses[mine.length].R);
    for (const [i, pose] of other.poses) {
      const known = some.indexOf(i);
      const better = known < 0 ? centred(resized(best.fog, 12), coarse[i], product(pose.R, Q), far) : best.poses[mine.length + known];
      if (better) model.poses.set(i, better);
    }
    mine.forEach((i, k) => model.poses.set(i, best.poses[k]));
    model.fog = best.fog;
    for (const [i, e] of await improve(model, 80)) if (e > 1.6 * model.limit) model.poses.delete(i);
    return true;
  };

  const everything = photos.map((_, i) => i);
  const length = Math.min(9, n);
  const rows = [0, ...(n >= 16 ? [Math.floor((n - length) / 2)] : [])].map((from) => everything.slice(from, from + length));
  const parts = [];
  const runs = runsOf(views).slice(0, 4);
  for (const [k, run] of runs.entries()) {
    const one = await beginRun(run, (f) => tell((0.2 * (k + f)) / runs.length));
    // Laid down differently at the weak place? Then two models agree far better than one.
    const halves = [];
    if (one && run.weak !== null) for (const part of [run.filter((i) => i < run.weak), run.filter((i) => i >= run.weak)]) halves.push(await beginRun(part, () => {}));
    const better = halves.length && halves.every((h) => h && h.doubt < UNDECIDED) && mean(halves.map((h) => h.good)) < 0.75 * one.good;
    parts.push(...(better ? halves : [one]).filter((o) => o && o.good < HOPELESS && o.doubt < UNDECIDED));
  }
  parts.sort((p, q) => size(q) - size(p));
  let [first] = parts;
  // Tall things look distorted from above. Unless all is clear, the other beginning
  // competes; it has fewer photos to explain and must be so much the better.
  if (!first || first.good > CLEAR * shown) {
    const other = await begin(rows, (f) => tell(0.2 * f));
    if (!first || (other.doubt < UNDECIDED && other.good < 0.8 * first.good)) {
      first = other;
      parts.length = 0;
    }
  }
  if (first.good > HOPELESS || first.doubt > UNDECIDED) return null;
  for (const other of parts.slice(1)) await join(first, other, () => {});
  const model = await grow(first, everything, (f) => tell(0.2 + 0.35 * f));

  // Perhaps it was laid on another side halfway: what is left makes a model of its own,
  // and that one is joined to the first.
  const left = everything.filter((i) => !model.poses.has(i));
  if (left.length >= 7 && performance.now() < end) {
    // Those taken one after the other, from either end.
    const rows = left.flatMap((_, k) => (k + 7 <= left.length ? [left.slice(k, k + 9)] : [])).sort((p, q) => (p.at(-1) - p[0]) / p.length - (q.at(-1) - q[0]) / q.length);
    const other = await grow(await begin(rows.slice(0, 2), (f) => tell(0.55 + 0.1 * f)), left, (f) => tell(0.65 + 0.12 * f));
    log({ other: size(other), good: other.good });
    if (!(await join(model, other, (f) => tell(0.77 + 0.08 * f)))) {
      if (size(other) > size(model) && other.doubt < UNDECIDED) Object.assign(model, other);
    } else await grow(model, everything, (f) => tell(0.85 + 0.07 * f));
  }

  tell(0.92);
  for (const [i, e] of await improve(model, 50, 28, sharp, 40, 0.006)) if (e > 1.4 * model.limit) model.poses.delete(i);
  tell(1);
  log({ placed: size(model), limit: model.limit, shown });
  return { poses: photos.map((p, i) => (model.poses.has(i) ? { ...model.poses.get(i), focal: p.focal } : null)), error: model.limit / 1.8, fog: model.fog };
}

const flipped = (R) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
