// Finds out how the photos were really taken: camera tilt, position of the
// turning axis and the angle of every single photo.
//
// Principle: the line of sight through any point on an object's outline must
// touch the object, so somewhere along it there is a point that lies inside the
// outlines of all other photos. How far this is violated, in pixels, is the
// error that gets minimised.
import { makeCamera, onRay, photoMatrix, ray } from './geometry.js';

const CAP = 10; // pixels; a hopeless ray counts no more than this
const RAYS = 32; // per photo
const SLIPPING = 0.5; // pixels; larger errors: the plate probably slid about

// Signed distance to the outline in pixels, positive inside (3-4 chamfer).
export function signedDistance(mask, width, height) {
  const run = (inside) => {
    const d = new Float32Array(mask.length);
    for (let i = 0; i < d.length; i++) d[i] = Boolean(mask[i]) === inside ? 1e6 : 0;
    const relax = (i, x, y, dx, dy, cost) => {
      const xx = x + dx;
      const yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= width || yy >= height) return;
      const v = d[yy * width + xx] + cost;
      if (v < d[i]) d[i] = v;
    };
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * width + x;
        if (!d[i]) continue;
        relax(i, x, y, -1, 0, 0.955);
        relax(i, x, y, 0, -1, 0.955);
        relax(i, x, y, -1, -1, 1.369);
        relax(i, x, y, 1, -1, 1.369);
      }
    }
    for (let y = height - 1; y >= 0; y--) {
      for (let x = width - 1; x >= 0; x--) {
        const i = y * width + x;
        if (!d[i]) continue;
        relax(i, x, y, 1, 0, 0.955);
        relax(i, x, y, 0, 1, 0.955);
        relax(i, x, y, 1, 1, 1.369);
        relax(i, x, y, -1, 1, 1.369);
      }
    }
    return d;
  };
  const inner = run(true);
  const outer = run(false);
  for (let i = 0; i < inner.length; i++) inner[i] = mask[i] ? inner[i] - 0.5 : 0.5 - outer[i];
  return inner;
}

export function sample(img, width, height, u, v) {
  const x = u - 0.5;
  const y = v - 0.5;
  if (!(x >= 0 && y >= 0 && x < width - 1 && y < height - 1)) return -1e3;
  const xi = x | 0;
  const yi = y | 0;
  const fx = x - xi;
  const fy = y - yi;
  const i = yi * width + xi;
  return (
    (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + width] * (1 - fx) + img[i + width + 1] * fx) * fy
  );
}

export function outlinePoints(mask, width, height) {
  const all = [];
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      if (mask[i] && !(mask[i - 1] && mask[i + 1] && mask[i - width] && mask[i + width])) {
        all.push([x + 0.5, y + 0.5, 0]);
      }
    }
  }
  if (!all.length) return all;
  // Order around the centre, then pick evenly: covers the outline on all sides.
  const cx = all.reduce((s, p) => s + p[0], 0) / all.length;
  const cy = all.reduce((s, p) => s + p[1], 0) / all.length;
  for (const p of all) p[2] = Math.atan2(p[1] - cy, p[0] - cx);
  all.sort((a, b) => a[2] - b[2]);
  const n = Math.min(RAYS, all.length);
  return Array.from({ length: n }, (_, k) => all[Math.floor(((k + 0.5) * all.length) / n)]);
}

// views: [{ mask, width, height, sdf }]; box: union of all outlines.
// hint: { elevation, elevationSure, fovLong, direction: 1 | -1 | 0 (unknown) }
// known: { parameters, turns } to improve an earlier result.
export function calibrate(views, box, hint, progress = () => {}, known = null) {
  const spacing = (2 * Math.PI) / views.length;
  const { width, height } = views[0];
  const n = views.length;
  const outlines = views.map((v) => outlinePoints(v.mask, width, height));
  const start = {
    elevation: hint.elevation,
    axisU: (box.u0 + box.u1) / 2,
    roll: 0,
    span: 1,
    fovLong: hint.fovLong,
  };
  const reach = (p) => ((box.u1 - box.u0) / 2 / makeCamera({ width, height, ...p }).focal) * 1.25;

  const anglesOf = (p) => Array.from({ length: n }, (_, i) => p.direction * ((2 * Math.PI * p.span * i) / n + p.offsets[i]));

  // Mean error in pixels of the outline rays of photo i.
  let last = 0;
  const direction = [0, 0];
  // Where each ray touched the object last time: usually still a good place.
  const touch = outlines.map((points) => new Float64Array(points.length).fill(1));
  const viewError = ({ cam, trig, P }, i, half, every) => {
    const points = outlines[i];
    if (!points.length) return CAP;
    let total = 0;
    let count = 0;
    for (let k = 0; k < points.length; k += every) {
      ray(cam, points[k][0], points[k][1], direction);
      let best = -CAP;
      const test = (t) => {
        const [x, wy, z] = onRay(cam, trig[i], direction, t);
        // The photo that rejected the previous point often rejects this one too.
        let low = 0;
        for (let step = 0; step < n; step++) {
          // Jump around the circle: photos at right angles reject soonest.
          const j = step ? (i + step * jump) % n : last;
          if (j === i) continue;
          const m = P[j];
          const w = m[8] * x + m[9] * wy + m[10] * z + m[11];
          const v = sample(
            views[j].sdf, width, height,
            (m[0] * x + m[1] * wy + m[2] * z + m[3]) / w,
            (m[4] * x + m[5] * wy + m[6] * z + m[7]) / w,
          );
          if (v < low) {
            low = v;
            if (low <= best) {
              last = j;
              return false;
            }
          }
        }
        best = low;
        return true;
      };
      let at = touch[i][k];
      test(at);
      let width_ = half / 10;
      for (let q = -10; q <= 10 && best < 0; q++) if (test(1 + q * width_)) at = 1 + q * width_;
      for (let r = 0; r < 5 && best < 0; r++) {
        width_ /= 2;
        const middle = at;
        if (test(middle - width_)) at = middle - width_;
        if (test(middle + width_)) at = middle + width_;
      }
      touch[i][k] = at;
      total -= best;
      count++;
    }
    return total / count;
  };
  // A step size with no common divisor visits every photo once.
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  let jump = Math.max(1, Math.round(n / 4));
  while (gcd(jump, n) !== 1) jump++;

  const setup = (p) => {
    const cam = makeCamera({ width, height, ...p });
    const trig = anglesOf(p).map((a, i) => [Math.sin(a), Math.cos(a), ...(p.slips?.[i] ?? [0, 0])]);
    return { cam, trig, P: trig.map((t) => photoMatrix(cam, t)) };
  };
  const prior = (p) =>
    0.05 *
    (((p.elevation - hint.elevation) / (hint.elevationSure ? 2 : 12)) ** 2 +
      ((p.fovLong - hint.fovLong) / 6) ** 2 +
      (p.roll / 3) ** 2 +
      ((p.span - 1) / 0.08) ** 2);
  // Gives up (Infinity) as soon as the result cannot stay below `limit`; starting
  // with the photo that was changed makes that quick.
  const error = (p, every = 2, limit = Infinity, from = 0) => {
    const now = setup(p);
    // Every row of the outlines must be able to meet the turning axis at all.
    const { cam } = now;
    for (const v of [box.v0, box.v1]) if (cam.cos - ((v - cam.cy) / cam.focal) * cam.sin < 0.2) return 1e3;
    const half = reach(p);
    const base = prior(p);
    let sum = 0;
    for (let k = 0; k < n; k++) {
      sum += viewError(now, (from + k * jump) % n, half, every);
      if (sum / n + base >= limit) return Infinity;
    }
    return sum / n + base;
  };

  const limits = { elevation: [-10, 75], roll: [-8, 8], span: [0.75, 1.25], fovLong: [9, 85], axisU: [0, width] };
  const refineGlobal = (p, steps, rounds) => {
    let best = error(p);
    for (let r = 0; r < rounds; r++) {
      let improved = false;
      for (const key of Object.keys(steps)) {
        for (const sign of [1, -1]) {
          for (;;) {
            const next = { ...p, [key]: p[key] + sign * steps[key] };
            if (next[key] < limits[key][0] || next[key] > limits[key][1]) break;
            const e = error(next, 2, best - 1e-4);
            if (e >= best - 1e-4) break;
            best = e;
            p = next;
            improved = true;
          }
        }
      }
      if (!improved) for (const key of Object.keys(steps)) steps[key] /= 2;
    }
    return p;
  };
  // Every photo's angle in turn, always judged by all photos together: otherwise
  // neighbours whose angles are still wrong would mislead it.
  const polishAngles = (p, step, rounds, every, tell, turns) => {
    let best = error(p, every) + penalty(p.offsets);
    function penalty(offsets) {
      let sum = 0;
      for (let i = 0; i < n; i++) {
        sum += 0.03 * (offsets[i] / (0.3 * spacing)) ** 2;
        if (!turns?.[i].weight) continue;
        const next = i + 1 < n ? spacing * p.span + offsets[i + 1] : 2 * Math.PI - spacing * p.span * (n - 1) + offsets[0];
        const off = (next - offsets[i] - p.direction * turns[i].turn) / (0.1 * spacing);
        sum += turns[i].weight * Math.min(4, off * off);
      }
      return sum / n;
    }
    for (let r = 0; r < rounds; r++) {
      let improved = 0;
      for (let k = 0; k < n; k++) {
        const i = (k * jump) % n;
        for (const sign of [1, -1]) {
          const offsets = [...p.offsets];
          offsets[i] += sign * step;
          if (Math.abs(offsets[i]) > 0.7 * spacing) continue;
          const next = { ...p, offsets };
          const extra = penalty(offsets);
          const e = error(next, every, best - 1e-5 - extra, i) + extra;
          if (e < best - 1e-5) {
            best = e;
            p = next;
            improved++;
            break;
          }
        }
      }
      if (improved < n / 5) step /= 2;
      tell((r + 1) / rounds);
    }
    return p;
  };

  // A plate turned by hand slides about as well. Finds for every photo how far,
  // again judged by all photos together. steps in units of the object's size.
  const polishSlips = (p, step, rounds, every) => {
    const size = reach(p);
    const cost = (slips) => slips.reduce((s, [x, z]) => s + 0.02 * ((x * x + z * z) / (0.1 * size) ** 2), 0) / n;
    p = { ...p, slips: p.slips ?? Array.from({ length: n }, () => [0, 0]) };
    let best = error(p, every) + cost(p.slips);
    for (let r = 0; r < rounds; r++) {
      let improved = 0;
      for (let k = 0; k < n; k++) {
        const i = (k * jump) % n;
        for (const axis of [0, 1]) {
          for (const sign of [1, -1]) {
            const slips = p.slips.map((s) => [...s]);
            slips[i][axis] += sign * step * size * (axis ? 2 : 1);
            const next = { ...p, slips };
            const extra = cost(slips);
            const e = error(next, every, best - 1e-5 - extra, i) + extra;
            if (e < best - 1e-5) {
              best = e;
              p = next;
              improved++;
              break;
            }
          }
        }
      }
      if (improved < n / 3) step /= 2;
    }
    return p;
  };

  const finish = (p) => {
    const now = setup(p);
    const half = reach(p);
    const errors = views.map((_, i) => viewError(now, i, half, 1));
    return { cam: now.cam, trig: now.trig, errors, parameters: { ...p, total: error(p, 1) } };
  };

  // Second pass, once the turns between photos are known from the pattern.
  if (known) {
    let p = { ...known.parameters };
    const { turns } = known;
    // Chain the measured turns, spread the closing error, then settle.
    if (turns.filter((t) => t.weight > 0).length >= 0.7 * n) {
      const total = turns.reduce((s, t) => s + p.direction * t.turn, 0);
      const missing = (2 * Math.PI - total) / n;
      let angle = 0;
      const offsets = turns.map((t, i) => {
        const o = angle - spacing * i;
        angle += p.direction * t.turn + missing;
        return o;
      });
      const mean = offsets.reduce((s, o) => s + o, 0) / n;
      const old = p.offsets.reduce((s, o, i) => s + o + spacing * (p.span - 1) * i, 0) / n;
      if (offsets.every((o) => Math.abs(o - mean + old) < 0.7 * spacing)) {
        p = { ...p, span: 1, offsets: offsets.map((o) => o - mean + old) };
      }
    }
    // Perhaps the steps were simply even, and the first pass got lost in details.
    const even = refineGlobal({ ...p, span: 1, offsets: new Array(n).fill(0) }, { elevation: 1, axisU: 1, roll: 0.2, fovLong: 3 }, 4);
    if (error(even) < error(p)) p = even;
    p = polishAngles(p, spacing * 0.04, 5, 2, progress, turns);
    p = refineGlobal(p, { elevation: 0.5, axisU: 0.5, roll: 0.2, fovLong: 1 }, 3);
    if (p.slips) {
      for (let r = 0; r < 3; r++) {
        p = polishSlips(p, 0.02 / (r + 1), 3, 2);
        p = polishAngles(p, (spacing * 0.05) / (r + 1), 2, 2, () => {}, turns);
        p = refineGlobal(p, { elevation: 1 / (r + 1), axisU: 0.5, roll: 0.2, fovLong: 1 }, 3);
      }
    }
    return finish(p);
  }

  const directions = hint.direction ? [hint.direction] : [1, -1];
  const results = directions.map((sign, d) => {
    const base = { ...start, direction: sign, offsets: new Array(n).fill(0) };
    const tilts = hint.elevationSure ? [hint.elevation] : [hint.elevation, 3, 12, 22, 32, 42, 54];
    let p = tilts.map((elevation) => ({ ...base, elevation })).map((q) => [error(q), q]).sort((a, b) => a[0] - b[0])[0][1];
    p = refineGlobal(p, { elevation: 4, axisU: 4, roll: 1, span: 0.03 }, 5);
    progress((0.15 * (d + 1)) / directions.length);
    return { ...p, total: error(p, 1) };
  });
  // Clockwise only on clear evidence; for round objects both fit equally well.
  let p = results[0];
  if (results[1] && results[1].total < 0.85 * p.total - 0.03) p = results[1];
  p = polishAngles(p, spacing * 0.2, 6, 3, (f) => progress(0.15 + 0.4 * f));
  p = refineGlobal(p, { elevation: 1.5, axisU: 1.5, roll: 0.4, span: 0.01, fovLong: 2 }, 5);
  p = polishAngles(p, spacing * 0.1, 6, 2, (f) => progress(0.6 + 0.4 * f));
  p = refineGlobal(p, { elevation: 0.5, axisU: 0.5, roll: 0.2, fovLong: 1 }, 3);
  if (!known && error(p, 1) > SLIPPING) {
    for (let r = 0; r < 4; r++) {
      p = polishSlips(p, 0.06 / (r + 1), 4, 2);
      p = polishAngles(p, (spacing * 0.15) / (r + 1), 2, 2, () => {});
      p = refineGlobal(p, { elevation: 2 / (r + 1), axisU: 1, roll: 0.4, fovLong: 1 }, 3);
    }
  }
  return finish(p);
}
