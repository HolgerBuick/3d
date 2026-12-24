// Cups, mugs, jugs: something round with a handle. A single outline already tells from
// where such a thing is seen: the rim how far from above, the handle from which side.
// So the photos need no pattern, no order and no small steps. A simple model (a turned
// body and a ring at its side) is fitted to all outlines at once.
const RAD = Math.PI / 180;
const G = 56; // cells of the small outlines compared
const AROUND = 20; // points per ring
const N = 24; // cells of the even smaller ones for the first guess
const ELEVATIONS = [6, 16, 26, 36, 46, 56, 68, 82];
const SIDES = 24;
const ROLLS = 36;
const ROUNDS = 3;
const LIKELY = 0.86; // how alike the best cup in stock has to be,
const POOR = 0.88; // how alike the fitted one
const GOOD = 0.92; // and how alike in the end
const HANDLE = 0.045; // share of the outline the handle explains; other things reach 0.04

const circle = Array.from({ length: AROUND }, (_, k) => [Math.cos((2 * Math.PI * k) / AROUND), Math.sin((2 * Math.PI * k) / AROUND)]);

// The model, one unit high, its middle at 0: radii at the bottom, halfway and at the
// top; the ring: how far out and how high its middle is, its two half axes, how thick.
// pose: [elevation, side, roll, x, y, log distance]; x, y: tangents.
export function rotation([e, a, r]) {
  const [ce, se, ca, sa, cr, sr] = [Math.cos(e), Math.sin(e), Math.cos(a), Math.sin(a), Math.cos(r), Math.sin(r)];
  const right = [ca, 0, -sa];
  const back = [ce * sa, se, ce * ca];
  const down = [se * sa, -ce, se * ca];
  return [...right.map((v, k) => cr * v - sr * down[k]), ...right.map((v, k) => sr * v + cr * down[k]), ...back.map((v) => -v)];
}
export const shift = (pose) => {
  const d = Math.exp(pose[5]);
  return [pose[3] * d, pose[4] * d, d];
};

function hull(points) {
  points.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const half = (list) => {
    const out = [];
    for (const p of list) {
      while (out.length > 1) {
        const [a, b] = [out[out.length - 2], out[out.length - 1]];
        if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) > 0) break;
        out.pop();
      }
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(points), ...half([...points].reverse())];
}

function span(out, size, row, left, right) {
  if (row < 0 || row >= size || !(right > left)) return;
  const from = Math.max(0, Math.floor(left));
  const to = Math.min(size - 1, Math.floor(right));
  for (let x = from; x <= to; x++) {
    const share = Math.min(right, x + 1) - Math.max(left, x);
    const i = row * size + x;
    if (share > out[i]) out[i] = share;
  }
}

// The outline of the model as shares of size × size cells; view: { cell, x, y, focal }
// (cells per picture unit, corner). Row by row, at each row's middle.
export function draw(shape, pose, { scale, x0, y0 }, size, out = new Float32Array(size * size)) {
  out.fill(0);
  const [bottom, middle, top, far, high, wide, tall, thick] = shape;
  const R = rotation(pose);
  const t = shift(pose);
  const project = (x, y, z) => {
    const d = Math.max(0.05, R[6] * x + R[7] * y + R[8] * z + t[2]);
    return [((R[0] * x + R[1] * y + R[2] * z + t[0]) / d) * scale - x0, ((R[3] * x + R[4] * y + R[5] * z + t[1]) / d) * scale - y0, d];
  };
  const rings = [[bottom, -0.5], [middle, 0], [top, 0.5]].map(([r, y]) => circle.map(([c, s]) => project(r * c, y, r * s)));
  for (let k = 0; k < 2; k++) {
    const h = hull([...rings[k], ...rings[k + 1]]);
    let [low, up] = [Infinity, -Infinity];
    for (const p of h) {
      low = Math.min(low, p[1]);
      up = Math.max(up, p[1]);
    }
    for (let row = Math.max(0, Math.ceil(low - 0.5)); row <= Math.min(size - 1, up - 0.5); row++) {
      let [left, right] = [Infinity, -Infinity];
      for (let i = 0; i < h.length; i++) {
        const p = h[i];
        const q = h[(i + 1) % h.length];
        if (p[1] > row + 0.5 === q[1] > row + 0.5) continue;
        const X = p[0] + ((row + 0.5 - p[1]) * (q[0] - p[0])) / (q[1] - p[1]);
        left = Math.min(left, X);
        right = Math.max(right, X);
      }
      span(out, size, row, left, right);
    }
  }
  if (thick > 0) {
    for (let k = 0; k < 28; k++) {
      const a = (k / 28) * 2 * Math.PI;
      const [x, y] = [far + wide * Math.cos(a), high + tall * Math.sin(a)];
      const p = project(0, y, x);
      const r = (thick * scale) / p[2];
      for (let row = Math.max(0, Math.ceil(p[1] - r - 0.5)); row <= Math.min(size - 1, p[1] + r - 0.5); row++) {
        const w = Math.sqrt(Math.max(0, r * r - (row + 0.5 - p[1]) ** 2));
        span(out, size, row, p[0] - w, p[0] + w);
      }
    }
  }
  return out;
}

// An outline small: shares of the object, and which cells the photo shows at all.
function small({ mask, hand, width, height, focal, box }) {
  const cell = (1.35 * Math.max(box.x1 - box.x0, box.y1 - box.y0, 8)) / G;
  const [x0, y0] = [(box.x0 + box.x1) / 2 - (cell * G) / 2, (box.y0 + box.y1) / 2 - (cell * G) / 2];
  const on = new Float32Array(G * G);
  const known = new Float32Array(G * G);
  const S = 4;
  for (let y = 0; y < G * S; y++) {
    for (let x = 0; x < G * S; x++) {
      const [X, Y] = [Math.floor(x0 + ((x + 0.5) * cell) / S), Math.floor(y0 + ((y + 0.5) * cell) / S)];
      if (X < 0 || Y < 0 || X >= width || Y >= height || hand?.[Y * width + X]) continue;
      const i = ((y / S) | 0) * G + ((x / S) | 0);
      known[i] += 1 / S / S;
      if (mask[Y * width + X]) on[i] += 1 / S / S;
    }
  }
  return { on, known, scale: focal / cell, x0: (x0 - width / 2) / cell, y0: (y0 - height / 2) / cell, clipped: known.some((v) => v < 1) };
}

const agree = (view, seen) => {
  let [both, either] = [0, 0];
  for (let i = 0; i < seen.length; i++) {
    const [a, b] = [view.on[i], Math.min(seen[i], view.known[i])];
    both += Math.min(a, b);
    either += Math.max(a, b);
  }
  return both / Math.max(1e-6, either);
};

function blur(data, size) {
  const out = new Float32Array(data.length);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sum = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) sum += data[Math.min(size - 1, Math.max(0, y + b)) * size + Math.min(size - 1, Math.max(0, x + a))];
      out[y * size + x] = sum / 9;
    }
  }
  return out;
}

const miss = (view, shape, pose) => {
  const seen = draw(shape, pose, view, G);
  for (let i = 0; i < seen.length; i++) seen[i] = (seen[i] - view.on[i]) * (view.known[i] > 0.99 ? 1 : 0);
  return blur(seen, G);
};
const total = (r) => r.reduce((s, v) => s + v * v, 0);

// Solves (A + damping) x = -g.
function solve(A, g, damp) {
  const n = g.length;
  const M = Array.from({ length: n }, (_, i) => [...A.slice(i * n, i * n + n), -g[i]]);
  for (let i = 0; i < n; i++) M[i][i] = M[i][i] * (1 + damp) + 1e-6;
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    [M[i], M[p]] = [M[p], M[i]];
    if (!M[i][i]) return null;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = M[j][i] / M[i][i];
      if (f) for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Levenberg-Marquardt with slopes measured by trying.
function descend(x, steps, value, rounds) {
  const n = x.length;
  let r = value(x);
  let best = total(r);
  let damp = 0.01;
  for (let round = 0; round < rounds; round++) {
    const J = steps.map((h, k) => {
      const up = value(x.map((v, i) => (i === k ? v + h : v)));
      const low = value(x.map((v, i) => (i === k ? v - h : v)));
      for (let i = 0; i < up.length; i++) up[i] = (up[i] - low[i]) / 2 / h;
      return up;
    });
    const A = new Float64Array(n * n);
    const g = J.map((j) => j.reduce((s, v, i) => s + v * r[i], 0));
    for (let a = 0; a < n; a++) for (let b = a; b < n; b++) A[a * n + b] = A[b * n + a] = J[a].reduce((s, v, i) => s + v * J[b][i], 0);
    let better = false;
    for (let k = 0; k < 4 && !better; k++) {
      const d = solve(A, g, damp);
      if (!d) break;
      const next = x.map((v, i) => v + Math.max(-15 * steps[i], Math.min(15 * steps[i], d[i])));
      const now = value(next);
      const sum = total(now);
      if (sum < best) {
        better = best - sum > 1e-3 * best;
        [x, r, best, damp] = [next, now, sum, damp * 0.3];
        if (!better) return { x, best };
      } else damp *= 8;
    }
    if (!better) break;
  }
  return { x, best };
}

const POSE = [1.5 * RAD, 2 * RAD, 1.5 * RAD, 0.004, 0.004, 0.01];
const SHAPE = [0.01, 0.01, 0.01, 0.015, 0.015, 0.015, 0.015, 0.01];

const inside = (pose) => {
  const p = [...pose];
  p[0] = Math.max(2 * RAD, Math.min(89 * RAD, p[0]));
  return p;
};
const turnIn = (view, shape, pose, rounds) => {
  const { x } = descend(pose, POSE, (p) => miss(view, shape, inside(p)), rounds);
  const p = inside(x);
  return { pose: p, share: agree(view, draw(shape, p, view, G)) };
};

// Bits of an outline brought to one size and place, turned by `roll`.
function stamp(on, size, roll) {
  let [sum, cx, cy] = [0, 0, 0];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = on[y * size + x];
      sum += v;
      cx += v * (x + 0.5);
      cy += v * (y + 0.5);
    }
  }
  cx /= sum;
  cy /= sum;
  const unit = Math.sqrt(sum); // cells
  const step = (1.9 * unit) / N;
  const [c, s] = [Math.cos(roll) * step, Math.sin(roll) * step];
  const bits = new Int32Array(N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const [a, b] = [x + 0.5 - N / 2, y + 0.5 - N / 2];
      const X = Math.floor(cx + c * a - s * b);
      const Y = Math.floor(cy + s * a + c * b);
      if (X >= 0 && Y >= 0 && X < size && Y < size && on[Y * size + X] > 0.5) bits[y] |= 1 << x;
    }
  }
  return { bits, unit, cx, cy };
}
const count = (v) => {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};
const alike = (a, b) => {
  let [both, either] = [0, 0];
  for (let i = 0; i < N; i++) {
    both += count(a[i] & b[i]);
    either += count(a[i] | b[i]);
  }
  return both / either;
};

// How the model looks from everywhere.
function catalogue(shape, distance) {
  const list = [];
  const view = { scale: 24 * distance, x0: -G / 2, y0: -G / 2 };
  for (const e of ELEVATIONS) {
    for (let k = 0; k < SIDES; k++) {
      const pose = [e * RAD, (k * 2 * Math.PI) / SIDES, 0, 0, 0, Math.log(distance)];
      const { bits, unit, cx, cy } = stamp(draw(shape, pose, view, G), G, 0);
      list.push({ pose, bits, size: unit / view.scale, x: (cx - G / 2) / view.scale, y: (cy - G / 2) / view.scale });
    }
  }
  return list;
}

// Poses that look most like the outline, different ones.
function guesses(view, book, most) {
  const found = [];
  view.stamps.forEach(({ bits }, k) => {
    for (const entry of book) {
      const share = alike(bits, entry.bits);
      if (share > 0.6) found.push({ share, entry, k });
    }
  });
  found.sort((a, b) => b.share - a.share);
  const kept = [];
  for (const f of found) {
    if (kept.length === most) break;
    if (kept.every((o) => Math.min((f.k - o.k + ROLLS) % ROLLS, (o.k - f.k + ROLLS) % ROLLS) > 2 || Math.abs(Math.sin((f.entry.pose[1] - o.entry.pose[1]) / 2)) > 0.3 || Math.abs(f.entry.pose[0] - o.entry.pose[0]) > 0.4)) kept.push(f);
  }
  return kept.map(({ share, entry, k }) => {
    const { unit, cx, cy } = view.stamps[k];
    const roll = (k * 2 * Math.PI) / ROLLS;
    const zoom = unit / view.scale / entry.size;
    const [c, s] = [Math.cos(roll), Math.sin(roll)];
    const pose = [...entry.pose];
    pose[2] = roll;
    pose[5] -= Math.log(zoom);
    pose[3] = (cx + view.x0) / view.scale - zoom * (c * entry.x - s * entry.y);
    pose[4] = (cy + view.y0) / view.scale - zoom * (s * entry.x + c * entry.y);
    return { share, pose };
  });
}

const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

export function shapes() {
  const list = [];
  for (const r of [0.3, 0.4, 0.5, 0.65, 0.9]) {
    for (const taper of [0.7, 0.95]) {
      for (const [far, wide, tall] of [[0.12, 0.2, 0.22], [0.12, 0.26, 0.33], [0.2, 0.32, 0.25]]) list.push([r * taper, (r * (1 + taper)) / 2, r, r * (1 + taper) / 2 + far, 0, wide, tall, 0.055]);
    }
  }
  return list;
}

// photos: [{ mask, hand, width, height, focal, box }]. Returns null if that is something
// else, or { shape, ring, poses, value }: ring: the middle line
// of the handle and its thickness; poses: from where each photo was taken, { R, t, focal }, null
// where that is not clear; value: how well the outlines agree with the model.
export function byHandle(photos, tell = () => {}, log = () => {}) {
  const views = photos.map((p) => {
    const v = small(p);
    v.stamps = Array.from({ length: ROLLS }, (_, k) => stamp(v.on, G, (k * 2 * Math.PI) / ROLLS));
    v.distance = v.scale / v.stamps[0].unit;
    return v;
  });
  const whole = views.filter((v) => !v.clipped);
  if (whole.length < 8) return null;
  const distance = Math.max(1.6, 1.1 * middle(whole.map((v) => v.distance)));
  // Which cup is most like it?
  const list = shapes();
  const tried = list.map((shape, k) => {
    tell((0.2 * k) / list.length);
    const book = catalogue(shape, distance);
    const shares = whole.map((v) => v.stamps.reduce((most, s) => book.reduce((m, o) => Math.max(m, alike(s.bits, o.bits)), most), 0)).sort((a, b) => b - a);
    const most = shares.slice(0, Math.ceil(shares.length * 0.7));
    return { shape, book, value: most.reduce((a, b) => a + b, 0) / most.length };
  }).sort((a, b) => b.value - a.value);
  log({ first: tried[0].value, shape: tried[0].shape });
  if (tried[0].value < LIKELY) return null;

  // Turns: from where is each photo seen, and what is the shape then?
  let { shape, book } = tried[0];
  let found = views.map(() => null);
  const level = () => middle(found.map((f) => f?.share ?? 0));
  for (let round = 0; round < ROUNDS; round++) {
    if (round) book = catalogue(shape, distance);
    found = views.map((v, i) => {
      tell(0.2 + (0.7 * (round + i / views.length)) / ROUNDS);
      const tries = guesses(v, book, round ? 4 : 3).map(({ pose }) => turnIn(v, shape, pose, round ? 8 : 5));
      if (found[i]) tries.push(turnIn(v, shape, found[i].pose, 6));
      return tries.sort((a, b) => b.share - a.share)[0] ?? null;
    });
    if (level() < POOR) return null;
    // Wrong outlines have no say.
    const good = found.flatMap((f, i) => (f && f.share >= level() - 0.02 ? [i] : []));
    const cells = G * G;
    shape = descend(shape, SHAPE, (s) => {
      const all = new Float32Array(good.length * cells);
      good.forEach((i, k) => all.set(miss(views[i], s, found[i].pose), k * cells));
      return all;
    }, 5).x;
    shape[7] = Math.max(0.01, shape[7]);
    log({ round, level: level(), shape });
  }
  found = found.map((f, i) => {
    tell(0.9 + (0.1 * i) / views.length);
    return f && turnIn(views[i], shape, f.pose, 8);
  });

  const value = level();
  const usual = middle(found.map((f) => f?.pose[5] ?? 0));
  const bare = [...shape.slice(0, 7), 0];
  const clear = found.map((f, i) => {
    if (!f || f.share < Math.max(0.88, value - 0.03) || Math.abs(f.pose[5] - usual) > Math.log(1.9)) return false;
    // Behind the cup the handle says nothing.
    const without = draw(bare, f.pose, views[i], G);
    const seen = draw(shape, f.pose, views[i], G).reduce((s, v, k) => s + Math.max(0, v - without[k]), 0);
    f.handle = seen / without.reduce((s, v) => s + v, 0);
    f.gain = f.share - agree(views[i], without);
    return f.handle > 0.012 && f.gain > 0.004;
  });
  const kept = found.filter((_, i) => clear[i]);
  log({ value, kept: kept.length, gain: middle(kept.map((f) => f.gain)), left: clear.flatMap((c, i) => (c ? [] : [i])) });
  if (value < GOOD || kept.length < Math.max(8, photos.length * 0.5) || middle(kept.map((f) => f.gain)) < HANDLE) return null;
  const [, , , far, high, wide, tall, thick] = shape;
  const points = Array.from({ length: 28 }, (_, k) => [0, high + tall * Math.sin((k * Math.PI) / 14), far + wide * Math.cos((k * Math.PI) / 14)]);
  return { shape, value, found, ring: { points, thick }, poses: found.map((f, i) => (clear[i] ? { R: rotation(f.pose), t: shift(f.pose), focal: photos[i].focal } : null)) };
}
