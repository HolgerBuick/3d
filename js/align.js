// Fits a second round of photos, taken from another height, to the first one.
// Phone and object may both have been moved in between; only "upright" stays.
// Unknown are size ratio, turn, height and sideways shift.
import { apply, eyePosition, fromFirst, makeCamera, onRay, photoMatrix, project, ray, toFirst } from './geometry.js';
import { outlinePoints, sample } from './calibrate.js';

const CAP = 12; // pixels

// Lines of sight through the outline, as the stretch of points that all photos
// of the same round accept.
function sightLines(round, photos, perPhoto) {
  const { views, setup: { cam, trig }, half } = round;
  const direction = [0, 0];
  const out = [0, 0, 0];
  const lines = [];
  for (let k = 0; k < photos; k++) {
    const i = Math.floor((k * views.length) / photos);
    const points = outlinePoints(views[i].mask, views[i].width, views[i].height);
    for (let m = 0; m < perPhoto; m++) {
      const point = points[Math.floor(((m + 0.5) * points.length) / perPhoto)];
      ray(cam, point[0], point[1], direction);
      const line = [];
      for (let q = -24; q <= 24; q++) {
        const t = 1 + (q / 24) * half;
        const p = onRay(cam, trig[i], direction, t);
        let low = 0;
        for (let j = 0; j < views.length && low > -3; j++) {
          project(cam, trig[j], ...p, out);
          low = Math.min(low, sample(views[j].sdf, views[j].width, views[j].height, out[0], out[1]));
        }
        if (low > -3) line.push(p);
      }
      if (line.length) lines.push(line);
    }
  }
  return lines;
}

// How far (pixels) the lines miss the object as seen by the photos of the other round.
function misses(lines, map, round, matrices) {
  const out = [0, 0, 0];
  let total = 0;
  for (const line of lines) {
    let best = -CAP;
    for (const point of line) {
      const p = map(point);
      let low = 0;
      for (let j = 0; j < matrices.length && low > best; j++) {
        apply(matrices[j], p[0], p[1], p[2], out);
        const view = round.views[j];
        low = Math.min(low, sample(view.sdf, view.width, view.height, out[0], out[1]));
      }
      if (low > best) best = low;
      if (best >= 0) break;
    }
    total -= best;
  }
  return total / lines.length;
}

// Very small colour copy of a photo, only object pixels.
function thumbnail({ tex, mask, width, box }) {
  const cell = Math.max(2, Math.round((box.x1 - box.x0) * 0.016));
  const w = Math.ceil(tex.width / tex.scale / cell) + 1;
  const h = Math.ceil(tex.height / tex.scale / cell) + 1;
  const sum = new Float32Array(w * h * 4);
  for (let y = 0; y < tex.height; y += 2) {
    for (let x = 0; x < tex.width; x += 2) {
      const u = (x / tex.scale) | 0;
      const v = (y / tex.scale) | 0;
      if (!mask[(tex.y + v) * width + tex.x + u]) continue;
      const at = (((v / cell) | 0) * w + ((u / cell) | 0)) * 4;
      for (let k = 0; k < 3; k++) sum[at + k] += tex.rgba[(y * tex.width + x) * 4 + k];
      sum[at + 3]++;
    }
  }
  return (u, v, out) => {
    const x = (u - tex.x) / cell - 0.5;
    const y = (v - tex.y) / cell - 0.5;
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    if (xi < 0 || yi < 0 || xi >= w - 1 || yi >= h - 1) return false;
    const fx = x - xi;
    const fy = y - yi;
    const at = (yi * w + xi) * 4;
    const mix = (k) =>
      (sum[at + k] * (1 - fx) + sum[at + 4 + k] * fx) * (1 - fy) + (sum[at + w * 4 + k] * (1 - fx) + sum[at + w * 4 + 4 + k] * fx) * fy;
    const hits = mix(3);
    if (hits < 0.5) return false;
    for (let k = 0; k < 3; k++) out[k] = mix(k) / hits;
    return true;
  };
}

// Mean colour of surface points over the photos that face them.
function surfaceColours(points, matrices, eyes, looks) {
  const out = [0, 0, 0];
  const rgb = [0, 0, 0];
  return points.map(({ p, n }) => {
    const sum = [0, 0, 0, 0];
    matrices.forEach((P, i) => {
      const d = [eyes[i][0] - p[0], eyes[i][1] - p[1], eyes[i][2] - p[2]];
      const dot = (d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / Math.hypot(...d);
      if (dot < 0.35) return;
      apply(P, p[0], p[1], p[2], out);
      if (!looks[i](out[0], out[1], rgb)) return;
      const w = dot ** 4;
      for (let k = 0; k < 3; k++) sum[k] += w * rgb[k];
      sum[3] += w;
    });
    return sum[3] ? sum.slice(0, 3).map((v) => v / sum[3]) : null;
  });
}

// 1 = same colour pattern, 0 = unrelated.
function likeness(a, b) {
  const pairs = a.map((v, i) => [v, b[i]]).filter(([x, y]) => x && y);
  if (pairs.length < 40) return 0;
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let k = 0; k < 3; k++) {
    const ma = pairs.reduce((s, p) => s + p[0][k], 0) / pairs.length;
    const mb = pairs.reduce((s, p) => s + p[1][k], 0) / pairs.length;
    for (const [x, y] of pairs) {
      ab += (x[k] - ma) * (y[k] - mb);
      aa += (x[k] - ma) ** 2;
      bb += (y[k] - mb) ** 2;
    }
  }
  return Math.max(0, ab / (Math.sqrt(aa * bb) + 60 * pairs.length));
}

// Centre, spread and lowest point of a rough model.
function measure({ field, size, origin, step }) {
  const [nx, ny, nz] = size;
  let count = 0;
  let x1 = 0;
  let z1 = 0;
  let squares = 0;
  let bottom = Infinity;
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        if (field[x + nx * (y + ny * z)] <= 0.5) continue;
        const px = origin[0] + x * step;
        const pz = origin[2] + z * step;
        count++;
        x1 += px;
        z1 += pz;
        squares += px * px + pz * pz;
        bottom = Math.min(bottom, origin[1] + y * step);
      }
    }
  }
  x1 /= count;
  z1 /= count;
  return { x: x1, z: z1, bottom, spread: Math.sqrt(squares / count - x1 * x1 - z1 * z1) };
}

// The second round on its own knows its camera and angles only roughly. With the
// first round as reference, every photo and the camera can be corrected.
function settle(first, second, pose, { points, coloursA, looksB, matricesA }, progress) {
  const { views, setup } = second;
  const outlines = views.map((v) => {
    const all = outlinePoints(v.mask, v.width, v.height);
    return all.filter((_, i) => i % 2 === 0);
  });
  const out = [0, 0, 0];
  const rgb = [0, 0, 0];
  const direction = [0, 0];
  const { parameters } = setup;
  const { width, height } = views[0];
  const cameraOf = (g) => makeCamera({ width, height, elevation: g[0], fovLong: g[1], axisU: g[2], roll: g[3] });
  const poseOf = (g) => ({ scale: g[4], phi: g[5], shift: [g[6], g[7], g[8]] });

  const outlineError = (cam, place, at, i) => {
    let total = 0;
    for (const point of outlines[i]) {
      ray(cam, point[0], point[1], direction);
      let best = -CAP;
      const test = (t) => {
        const p = toFirst(at, onRay(cam, place, direction, t));
        let low = 0;
        for (let j = 0; j < matricesA.length && low > best; j++) {
          apply(matricesA[j], p[0], p[1], p[2], out);
          const view = first.views[j];
          low = Math.min(low, sample(view.sdf, view.width, view.height, out[0], out[1]));
        }
        if (low <= best) return false;
        best = low;
        return true;
      };
      let middle = 1;
      let step = second.half / 8;
      for (let q = -8; q <= 8 && best < 0; q++) if (test(1 + q * step)) middle = 1 + q * step;
      for (let r = 0; r < 4 && best < 0; r++) {
        step /= 2;
        const from = middle;
        if (test(from - step)) middle = from - step;
        if (test(from + step)) middle = from + step;
      }
      total -= best;
    }
    return total / outlines[i].length;
  };
  const colourError = (cam, angle, at, i) => {
    const P = photoMatrix(cam, angle, at);
    const eye = toFirst(at, eyePosition(cam, angle));
    const seen = points.map(({ p, n }, k) => {
      if (!coloursA[k]) return null;
      const d = [eye[0] - p[0], eye[1] - p[1], eye[2] - p[2]];
      if ((d[0] * n[0] + d[1] * n[1] + d[2] * n[2]) / Math.hypot(...d) < 0.35) return null;
      apply(P, p[0], p[1], p[2], out);
      return looksB[i](out[0], out[1], rgb) ? [...rgb] : null;
    });
    return 1 - likeness(coloursA, seen);
  };
  const placeOf = (angle, i) => [Math.sin(angle), Math.cos(angle), ...slips[i]];
  const photoError = (g, cam, angle, i) => {
    const t = placeOf(angle, i);
    const at = poseOf(g);
    return outlineError(cam, t, at, i) + 3 * colourError(cam, t, at, i);
  };

  const slips = setup.trig.map(([, , x = 0, z = 0]) => [x, z]);
  const slipping = slips.some(([x, z]) => x || z);
  let angles = setup.trig.map(([s, c]) => Math.atan2(s, c));
  let g = [parameters.elevation, parameters.fovLong, parameters.axisU, parameters.roll, pose.scale, pose.phi, ...pose.shift];
  const starting = [...g];
  const total = (values) => {
    const cam = cameraOf(values);
    let sum = 0;
    for (let i = 0; i < views.length; i++) sum += photoError(values, cam, angles[i], i);
    return sum / views.length + 0.05 * (((values[0] - starting[0]) / 8) ** 2 + ((values[1] - starting[1]) / 6) ** 2);
  };
  const size = second.half;
  let steps = [1.5, 1.5, 1.5, 0.4, 0.03, 0.02, 0.05 * size, 0.05 * size, 0.05 * size];
  let turn = (2 * Math.PI) / views.length / 14;
  let slide = 0.03 * size;
  const ROUNDS = 6;
  for (let r = 0; r < ROUNDS; r++) {
    const cam = cameraOf(g);
    angles = angles.map((a, i) => {
      let best = photoError(g, cam, a, i);
      let found = a;
      const reach = r ? 3 : 10; // first look around widely, then only nearby
      for (let k = -reach; k <= reach; k++) {
        const e = k ? photoError(g, cam, a + k * turn, i) : best;
        if (e < best) {
          best = e;
          found = a + k * turn;
        }
      }
      return found;
    });
    if (slipping) {
      angles.forEach((a, i) => {
        let best = photoError(g, cam, a, i);
        for (let pass = 0; pass < 3; pass++) {
          for (const k of [0, 1]) {
            for (const sign of [1, -1]) {
              slips[i][k] += (sign * slide) / (pass + 1);
              const e = photoError(g, cam, a, i);
              if (e < best - 1e-5) best = e;
              else slips[i][k] -= (sign * slide) / (pass + 1);
            }
          }
        }
      });
      slide /= 1.6;
    }
    turn /= 1.8;
    let best = total(g);
    for (let pass = 0; pass < 2; pass++) {
      for (let k = 0; k < g.length; k++) {
        for (const sign of [1, -1]) {
          const next = [...g];
          next[k] += sign * steps[k];
          const e = total(next);
          if (e < best - 1e-5) {
            best = e;
            g = next;
            break;
          }
        }
      }
    }
    steps = steps.map((s) => s / 1.6);
    progress((r + 1) / ROUNDS);
  }
  const cam = cameraOf(g);
  const trig = angles.map(placeOf);
  const at = poseOf(g);
  const mean = (f) => views.reduce((s, _, i) => s + f(cam, trig[i], at, i), 0) / views.length;
  return {
    pose: at, cam, trig, angles,
    parameters: { elevation: g[0], fovLong: g[1], axisU: g[2], roll: g[3] },
    misfit: views.map((_, i) => outlineError(cam, trig[i], at, i) + 3 * colourError(cam, trig[i], at, i)),
    error: mean(outlineError),
    likeness: 1 - mean(colourError),
  };
}

// first, second: { views, setup, half, grid, shape }. Returns the pose and the corrected
// camera and angles of the second round, with error (pixels) and likeness (0..1).
export function align(first, second, progress = () => {}) {
  const a = measure(first.grid);
  const b = measure(second.grid);
  const own = (round) => round.setup.trig.map((t) => photoMatrix(round.setup.cam, t));
  const matricesA = own(first);
  const matricesB = own(second);
  const eyesB = second.setup.trig.map((t) => eyePosition(second.setup.cam, t));
  const looksB = second.views.map(thumbnail);

  const { positions, normals } = first.shape;
  const skip = Math.max(1, Math.floor(positions.length / 3 / 900)) * 3;
  const points = [];
  for (let v = 0; v < positions.length; v += skip) {
    // The upper and lower ends of an outline model are guesswork: leave them out.
    if (Math.abs(normals[v + 1]) > 0.6) continue;
    points.push({ p: [...positions.subarray(v, v + 3)], n: [...normals.subarray(v, v + 3)] });
  }
  const coloursA = surfaceColours(points, matricesA, first.setup.trig.map((t) => eyePosition(first.setup.cam, t)), first.views.map(thumbnail));
  const alike = (pose) => {
    const turn = { scale: 1, phi: pose.phi, shift: [0, 0, 0] };
    const moved = points.map(({ p, n }) => ({ p: fromFirst(pose, p), n: fromFirst(turn, n) }));
    return likeness(coloursA, surfaceColours(moved, matricesB, eyesB, looksB));
  };

  const few = [sightLines(first, 6, 8), sightLines(second, 6, 8)];
  const many = [sightLines(first, 12, 16), sightLines(second, 12, 16)];
  const miss = (pose, [linesA, linesB]) =>
    (misses(linesA, (p) => fromFirst(pose, p), second, matricesB) + misses(linesB, (p) => toFirst(pose, p), first, matricesA)) / 2;

  // Pose that puts centre and foot of both rough models together.
  const make = (scale, phi, lift, dx = 0, dz = 0) => {
    const centre = toFirst({ scale, phi, shift: [0, 0, 0] }, [b.x, b.bottom, b.z]);
    return { scale, phi, shift: [a.x - centre[0] + dx, a.bottom - centre[1] + lift, a.z - centre[2] + dz] };
  };
  const ratio = a.spread / b.spread;
  const TURNS = 48;
  const found = [];
  for (let k = 0; k < TURNS; k++) {
    const phi = (k * 2 * Math.PI) / TURNS;
    let best = null;
    for (const s of [0.88, 0.94, 1, 1.06, 1.12, 1.2]) {
      for (const l of [-0.3, 0, 0.3]) {
        const values = [ratio * s, phi, l * a.spread, 0, 0];
        const e = miss(make(...values), few);
        if (!best || e < best.e) best = { e, values };
      }
    }
    // Round objects fit at any turn: there the colours decide.
    best.total = best.e + 3 * (1 - alike(make(...best.values)));
    found.push(best);
    progress((0.6 * (k + 1)) / TURNS);
  }
  found.sort((x, y) => x.total - y.total);
  const starts = [];
  for (const f of found) {
    const near = (g) => Math.abs(Math.atan2(Math.sin(f.values[1] - g.values[1]), Math.cos(f.values[1] - g.values[1]))) < 0.2;
    if (starts.length < 4 && !starts.some(near)) starts.push(f);
  }
  const refine = (values, lines, steps, rounds) => {
    const cost = (v) => miss(make(...v), lines) + 3 * (1 - alike(make(...v)));
    let best = cost(values);
    for (let r = 0; r < rounds; r++) {
      let improved = false;
      for (let k = 0; k < 5; k++) {
        for (const sign of [1, -1]) {
          const next = [...values];
          next[k] += sign * steps[k];
          const e = cost(next);
          if (e < best - 1e-5) {
            best = e;
            values = next;
            improved = true;
            break;
          }
        }
      }
      if (!improved) steps = steps.map((s) => s / 2);
    }
    return { values, total: best };
  };
  const size = a.spread;
  let best = starts
    .map((s, i) => {
      progress(0.6 + (0.2 * i) / starts.length);
      return refine(s.values, few, [0.05 * ratio, 0.07, 0.1 * size, 0.06 * size, 0.06 * size], 14);
    })
    .sort((x, y) => x.total - y.total)[0];
  progress(0.85);
  best = refine(best.values, many, [0.015 * ratio, 0.02, 0.03 * size, 0.02 * size, 0.02 * size], 16);
  const pose = make(...best.values);
  const settled = settle(first, second, pose, { points, coloursA, looksB, matricesA }, (f) => progress(0.88 + 0.12 * f));
  return settled;
}

