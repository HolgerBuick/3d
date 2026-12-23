// The free way: from photos in any order to a scene for build() in reconstruct.js.
import { boundingBox } from '../segment.js';
import { carve } from '../carve.js';
import { sample, signedDistance } from '../calibrate.js';
import { apply } from '../geometry.js';
import { detect, digest } from './features.js';
import { candidates } from './match.js';
import { repair } from './repair.js';
import { cross, dot, flip, invertSymmetric, minus, product, times, unit } from './linear.js';

const SIDE = 900; // longest side of the picture searched for spots
// Smaller pictures are enlarged first, as Lowe suggests: that way small details count
// too, which matters for things with little pattern.
const ENLARGED = 1200;
const SLANTED = 800; // the same for the much longer search of slanted surfaces
const MOST = 1000; // spots per photo
const LIMIT = 2; // pixels a match may be off
const RAD = Math.PI / 180;
const median = (list) => [...list].sort((p, q) => p - q)[list.length >> 1];
export const FITS = 0.85; // see coverage()
const ZOOMS = [62, 38, 20]; // picture angles to try, degrees


function brightness({ rgba, width: row }, x0, y0, width, height) {
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = ((y0 + y) * row + x0 + x) * 4;
      out[y * width + x] = (0.3 * rgba[i] + 0.55 * rgba[i + 1] + 0.15 * rgba[i + 2]) / 255;
    }
  }
  return out;
}

// Brightness of the part x0…, y0… of a picture, no larger than SIDE.
function greyOf({ rgba, width: row }, x0, y0, width, height, limit = Infinity) {
  const longest = Math.max(width, height);
  const factor = Math.min(limit / longest, longest > ENLARGED / 1.25 ? Math.min(1, SIDE / longest) : Math.min(2, ENLARGED / longest));
  const w = Math.round(width * factor);
  const h = Math.round(height * factor);
  const data = new Float32Array(w * h);
  const cell = 1 / factor;
  if (factor > 1) {
    const own = brightness({ rgba, width: row }, x0, y0, width, height);
    for (let y = 0; y < h; y++) {
      const Y = Math.max(0, Math.min(height - 1.001, (y + 0.5) * cell - 0.5));
      const top = Math.floor(Y) * width;
      const fy = Y - Math.floor(Y);
      for (let x = 0; x < w; x++) {
        const X = Math.max(0, Math.min(width - 1.001, (x + 0.5) * cell - 0.5));
        const i = top + Math.floor(X);
        const fx = X - Math.floor(X);
        data[y * w + x] = (own[i] * (1 - fx) + own[i + 1] * fx) * (1 - fy) + (own[i + width] * (1 - fx) + own[i + width + 1] * fx) * fy;
      }
    }
    return { data, w, h, factor };
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Mean of the covered area; one pixel if the size stays.
      const [left, top] = [x0 + Math.floor(x * cell), y0 + Math.floor(y * cell)];
      const right = Math.max(left + 1, x0 + Math.min(width, Math.floor((x + 1) * cell)));
      const bottom = Math.max(top + 1, y0 + Math.min(height, Math.floor((y + 1) * cell)));
      let sum = 0;
      for (let yy = top; yy < bottom; yy++) {
        for (let xx = left; xx < right; xx++) {
          const i = (yy * row + xx) * 4;
          sum += 0.3 * rgba[i] + 0.55 * rgba[i + 1] + 0.15 * rgba[i + 2];
        }
      }
      data[y * w + x] = sum / ((bottom - top) * (right - left)) / 255;
    }
  }
  return { data, w, h, factor };
}

// Surfaces seen at a slant look squashed, too much so to recognise their pattern.
// Searching the picture again, stretched in several directions, makes up for that
// ("Affine-SIFT", Morel & Yu 2009).
function stretched({ data, w, h }, turn) {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  const [long, short] = [1.5, 0.75];
  const m = (p, q) => [c * c * p + s * s * q, c * s * (p - q), s * s * p + c * c * q]; // symmetric
  const [a, b, d] = m(long, short);
  const [A, B, D] = m(1 / long, 1 / short);
  const W = Math.ceil(Math.abs(a) * w + Math.abs(b) * h);
  const H = Math.ceil(Math.abs(b) * w + Math.abs(d) * h);
  const back = (x, y) => [A * (x - W / 2) + B * (y - H / 2) + w / 2, B * (x - W / 2) + D * (y - H / 2) + h / 2];
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let [X, Y] = back(x + 0.5, y + 0.5);
      X = Math.max(0, Math.min(w - 1.001, X - 0.5));
      Y = Math.max(0, Math.min(h - 1.001, Y - 0.5));
      const i = (Y | 0) * w + (X | 0);
      const [fx, fy] = [X - (X | 0), Y - (Y | 0)];
      out[y * W + x] = (data[i] * (1 - fx) + data[i + 1] * fx) * (1 - fy) + (data[i + w] * (1 - fx) + data[i + w + 1] * fx) * fy;
    }
  }
  return { data: out, w: W, h: H, back };
}

function join(lists) {
  const codes = new Uint8Array(lists.reduce((sum, l) => sum + l.codes.length, 0));
  let at = 0;
  for (const l of lists) {
    codes.set(l.codes, at);
    at += l.codes.length;
  }
  const all = (name) => Float32Array.from(lists.flatMap((l) => [...l[name]]));
  return { x: all('x'), y: all('y'), size: all('size'), codes };
}

// Spots of one photo, in outline pixels; on the object, or (whole: true) anywhere.
// slanted: search closely for surfaces seen at a slant, too.
export function findSpots({ width, height, box, clear, tex, rgba, whole, slanted }) {
  const x0 = whole ? 0 : Math.max(0, Math.floor((box.x0 - 4 - tex.x) * tex.scale));
  const y0 = whole ? 0 : Math.max(0, Math.floor((box.y0 - 4 - tex.y) * tex.scale));
  const [left, top, scale] = whole ? [0, 0, 1] : [tex.x + x0 / tex.scale, tex.y + y0 / tex.scale, tex.scale];
  const look = (limit) => (whole
    ? greyOf({ rgba, width }, 0, 0, width, height, limit)
    : greyOf(tex, x0, y0, Math.min(tex.width - x0, Math.ceil((box.x1 - box.x0 + 9) * scale)), Math.min(tex.height - y0, Math.ceil((box.y1 - box.y0 + 9) * scale)), limit));
  // One search; `back` leads from the searched picture to the unstretched one.
  const search = (picture, factor, most, back = (x, y) => [x, y]) => {
    const place = (x, y) => back(x, y).map((v, k) => [left, top][k] + v / factor);
    const allowed = (x, y, size) => whole || sample(clear, width, height, ...place(x, y)) > 1 + size / factor;
    const found = detect(picture, allowed, most);
    found.x.forEach((x, i) => ([found.x[i], found.y[i]] = place(x, found.y[i])));
    found.size = found.size.map((v) => v / factor);
    return found;
  };
  const picture = look();
  let found = search(picture, picture.factor * scale, MOST);
  if (slanted) {
    const small = look(SLANTED);
    found = join([found, ...[0, 1, 2, 3].map((k) => {
      const view = stretched(small, (k * Math.PI) / 4);
      return search(view, small.factor * scale, MOST / 2, view.back);
    })]);
  }
  return { ...found, bits: digest(found.codes) };
}

// Returns { scene, clues }: scene as for build() in reconstruct.js, or null; clues: how
// many spots a photo has (typically), how many photos share spots with another one,
// how many could be put together.
export async function arrange(rounds, options, progress, crew) {
  const clues = { spots: 0, linked: 0, placed: 0 };
  // What a hand covers is unknown: it neither shows the object nor its edge.
  const photos = rounds.flatMap(({ photos: list, first, fovLong }) =>
    list.map((p, i) => {
      const { width, height, mask, hand } = p;
      const known = hand ? mask.map((v, k) => (hand[k] ? 0 : v)) : mask;
      const outside = hand ? mask.map((v, k) => v | hand[k]) : mask;
      const clear = signedDistance(known, width, height);
      return {
        ...p,
        mask: known,
        number: p.number ?? first + i,
        box: boundingBox(known, width, height),
        clear,
        sdf: hand ? signedDistance(outside, width, height) : clear,
        focal: p.focal ?? Math.max(width, height) / 2 / Math.tan((fovLong * RAD) / 2),
        known: Boolean(p.focal),
        loose: p.focal ? 0.05 : 0.15,
        group: `${p.focal ? Math.round(p.focal) : fovLong}/${Math.max(width, height)}`,
      };
    }),
  );
  const useful = photos.filter((p) => p.box);
  if (useful.length < 6) return { scene: null, clues };

  // First with spots on the object. If it is plain, whatever stands around it helps,
  // provided that was photographed from different sides too.
  let best = null;
  let most = 0;
  const around = rounds.every((r) => !r.fixed) && useful.every((p) => p.rgba);
  for (const whole of around ? [false, true] : [false]) {
    // The second time all of this is one step.
    const say = (step, from, to) => (f) => (whole ? progress('around', from + (to - from) * f) : progress(step, f));
    const [search, check, place] = [say('spots', 0, 0.25), say('compare', 0.25, 0.4), say('places', 0.4, 1)];
    search(0);
    const jobs = useful.map((p) => ({ width: p.width, height: p.height, whole, ...(whole ? { rgba: p.rgba } : { box: p.box, clear: p.clear, tex: p.tex }) }));
    const spots = await crew.run('spots', jobs, search);
    const link = async (list, pairs, tell) => {
      const slim = list.map(({ x, y, codes, bits, focal, cx, cy }) => ({ x, y, codes, bits, focal, cx, cy }));
      const matches = (await crew.run('compare', crew.split(pairs).map((part) => ({ pairs: part })), tell, { photos: slim, limit: LIMIT, still: whole })).flat();
      return matches.sort((a, b) => a.a - b.a || a.b - b.b); // same result however many workers
    };
    const seen = useful.map((p, i) => ({ ...spots[i], focal: p.focal, cx: p.width / 2, cy: p.height / 2, group: p.group, loose: p.loose }));
    check(0);
    const matches = await link(seen, candidates(seen), check);
    place(0);
    clues.spots = Math.max(clues.spots, median(spots.map((o) => o.x.length)));
    clues.linked = Math.max(clues.linked, new Set(matches.flatMap((m) => [m.a, m.b])).size);
    // Photo files often tell the focal length. If not: try several.
    const bare = (list) => list.map(({ x, y, focal, cx, cy, group, loose }) => ({ x, y, focal, cx, cy, group, loose }));
    const own = bare(seen);
    const zooms = useful.every((p) => p.known) ? [1] : [1, ...ZOOMS.map((fov) => Math.max(own[0].cx, own[0].cy) / Math.tan((fov * RAD) / 2) / own[0].focal).filter((z) => Math.abs(Math.log(z)) > 0.2)];
    const attempt = async (list, quick, tell) => {
      const tries = await crew.run('map', list.map((zoom) => ({ zoom })), tell, { photos: own, matches, limit: LIMIT, quick });
      return tries.filter(Boolean).sort((p, q) => q.agreement - p.agreement);
    };
    let promising = zooms;
    if (zooms.length > 2) {
      // Go on from the picture angle each try has arrived at; often it is the same.
      const tries = await attempt(zooms, true, (f) => place(0.35 * f));
      const reached = tries.map(({ poses, agreement }) => {
        const k = poses.findIndex(Boolean);
        return { zoom: poses[k].focal / own[k].focal, agreement };
      });
      promising = [];
      for (const { zoom, agreement } of reached) {
        if (promising.length < 2 && agreement > 0.85 * reached[0].agreement && promising.every((z) => Math.abs(Math.log(z / zoom)) > 0.08)) promising.push(zoom);
      }
      if (!promising.length) promising = [1];
    }

    const all = await attempt(promising, false, (f) => place(promising === zooms ? 0.95 * f : 0.35 + 0.6 * f));

    // Photos left over are often slanted views. Look at them more closely.
    const left = all.length ? useful.flatMap((_, i) => (all[0].poses[i] ? [] : [i])) : [];
    if (!whole && left.length > 1 && all[0].placed >= useful.length * 0.3) {
      progress('slanted', 0);
      const closer = await crew.run('spots', left.map((i) => ({ ...jobs[i], slanted: true })), (f) => progress('slanted', 0.4 * f));
      const again = [...seen];
      left.forEach((i, k) => (again[i] = { ...seen[i], ...closer[k] }));
      const fresh = await link(again, candidates(again, 10, left), (f) => progress('slanted', 0.4 + 0.3 * f));
      const kept = matches.filter((m) => !left.includes(m.a) && !left.includes(m.b));
      const zoom = median(all[0].poses.flatMap((p, i) => (p ? [p.focal / useful[i].focal] : [])));
      const [better] = await crew.run('map', [{ photos: bare(again), matches: [...kept, ...fresh], limit: LIMIT, zoom }], (f) => progress('slanted', 0.7 + 0.3 * f));
      if (better && better.placed > all[0].placed) all.unshift(better);
    }
    for (const found of all) {
      const result = found.placed >= 6 ? scene(useful, photos.length, { ...found, whole }) : null;
      clues.placed = Math.max(clues.placed, found.placed);
      const value = result ? result.views.length * result.fit ** 2 : 0;
      if (value > most) [best, most] = [result, value];
      if (best && best.fit > FITS && best.views.length >= useful.length * 0.7) return { scene: best, clues };
    }
  }
  return { scene: best, clues };
}

// Brings everything into handy coordinates (object at the origin, Y up, typical
// camera distance 1) and checks the outlines against each other.
function scene(photos, total, { poses, points, error, whole }) {
  let views = photos.flatMap((photo, i) => (poses[i] ? [{ ...photo, ...poses[i] }] : []));
  // Where the lines through the middle of the outlines meet.
  const A = [0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (const v of views) {
    const back = flip(v.R);
    const u = [((v.box.x0 + v.box.x1 + 1) / 2 - v.width / 2) / v.focal, ((v.box.y0 + v.box.y1 + 1) / 2 - v.height / 2) / v.focal, 1];
    const d = unit(times(back, u));
    const c = times(back, v.t).map((x) => -x);
    const m = [1 - d[0] * d[0], -d[0] * d[1], -d[0] * d[2], 1 - d[1] * d[1], -d[1] * d[2], 1 - d[2] * d[2]];
    m.forEach((x, k) => (A[k] += x));
    b[0] += m[0] * c[0] + m[1] * c[1] + m[2] * c[2];
    b[1] += m[1] * c[0] + m[3] * c[1] + m[4] * c[2];
    b[2] += m[2] * c[0] + m[4] * c[1] + m[5] * c[2];
  }
  const I = invertSymmetric(A);
  if (!I) return null;
  const middle = [I[0] * b[0] + I[1] * b[1] + I[2] * b[2], I[1] * b[0] + I[3] * b[1] + I[4] * b[2], I[2] * b[0] + I[4] * b[1] + I[5] * b[2]];
  const depth = (v) => times(v.R, middle)[2] + v.t[2];
  views = views.filter((v) => depth(v) > 0);
  if (views.length < 6) return null;
  const scale = 1 / median(views.map(depth));

  // Upright as in most photos; if they show it every way up, as in the first one.
  const mean = [0, 1, 2].map((k) => views.reduce((s, v) => s - v.R[3 + k], 0) / views.length);
  const upright = Math.hypot(...mean) > 0.55;
  const up = unit(upright ? uprightOf(views, unit(mean)) : views[0].R.slice(3, 6).map((v) => -v));
  const towards = views[0].R.slice(6, 9).map((v) => -v);
  const right = unit(cross(up, towards));
  const Q = [...right, ...up, ...cross(right, up)];
  views = views.map((v) => {
    const R = product(v.R, flip(Q));
    const t = times(v.R, middle).map((x, k) => (x + v.t[k]) * scale);
    const P = new Float64Array(12);
    for (let k = 0; k < 4; k++) {
      const column = k < 3 ? [R[k], R[3 + k], R[6 + k]] : t;
      P[k] = v.focal * column[0] + (v.width / 2) * column[2];
      P[4 + k] = v.focal * column[1] + (v.height / 2) * column[2];
      P[8 + k] = column[2];
    }
    return { ...v, R, t, P, eye: times(flip(R), t).map((x) => -x), zoom: v.focal / t[2], open: v.box.clipped, tolerance: Math.min(1.5, error) };
  });

  const radius = median(views.map((v) => (Math.hypot(v.box.x1 - v.box.x0, v.box.y1 - v.box.y0) / 2 / v.focal) * v.t[2])) * 1.6;
  const ball = { min: [-radius, -radius, -radius], max: [radius, radius, radius] };
  // Not if the surroundings stay with the object, like a cloth it stands on: they
  // look alike from all sides too, and colour alone cannot tell them apart.
  const repaired = whole ? 0 : repair(views, ball) + repair(views, ball); // the second time with better neighbours
  if (repaired) {
    for (const v of views) {
      v.clear = signedDistance(v.mask, v.width, v.height);
      v.sdf = v.hand ? signedDistance(v.mask.map((m, i) => m | v.hand[i]), v.width, v.height) : v.clear;
      v.box = boundingBox(v.mask, v.width, v.height);
      v.open = v.box.clipped;
    }
  }

  // Points on the object itself, as most photos that show them have it.
  const byNumber = new Map(views.map((v) => [v.number, v]));
  const q = [0, 0, 0];
  const onObject = points.flatMap(({ X, seen }) => {
    if (seen.length < 3) return [];
    const Y = times(Q, minus(X, middle)).map((x) => x * scale);
    let yes = 0;
    for (const i of seen) {
      const v = byNumber.get(photos[i].number);
      if (v) yes += sample(v.clear, v.width, v.height, ...apply(v.P, Y[0], Y[1], Y[2], q).slice(0, 2)) > 0 ? 1 : 0;
    }
    return yes > 0.6 * seen.length ? [Y] : [];
  });
  judgeOutlines(views, onObject, ball);
  const rough = carve(views.filter((v) => v.carves), ball, 64, () => {});
  const space = extent(rough);
  if (!space) return null;
  // Outlines that had to be left out for not fitting count against it as well; a few
  // are normal, recognition is not always right.
  const strange = views.filter((v) => !v.carves).length / views.length;
  const fit = coverage(views, rough) * (1 - Math.max(0, strange - 0.1));

  const placed = new Set(views.map((v) => v.number));
  const eyes = views.map((v) => v.eye);
  // Flat ends are only sought on things that stand: no camera tilted sideways, none
  // looking from below.
  const tilts = views.map((v) => Math.abs(v.R[1]));
  const standing = median(tilts) < 0.12 && eyes.every((e) => e[1] > space.min[1]);
  return {
    views,
    space,
    fit,
    upright,
    cameras: !standing ? [] : eyes.map(([x, y, z]) => ({ height: y, distance: Math.hypot(x, z) })),
    neighbours: neighboursOf(eyes),
    report: {
      way: 'free',
      whole,
      error,
      fit,
      repaired,
      placed: views.length,
      total,
      dropped: photos.filter((p) => !placed.has(p.number)).map((p) => p.number),
      outlines: views.filter((v) => !v.carves).map((v) => v.number),
      unseen: unseen(eyes),
      upright,
      focal: views.map((v) => v.focal / Math.max(v.width, v.height)),
      cameras: views.map((v) => ({ number: v.number, eye: v.eye, R: v.R })),
      points: points.length,
    },
  };
}

// On a table all cameras look from about the same height: then the direction square
// to their circle is exactly up. Otherwise the photos' own up has to do.
function uprightOf(views, up) {
  const eyes = views.map((v) => times(flip(v.R), v.t).map((x) => -x));
  const centre = [0, 1, 2].map((k) => eyes.reduce((s, e) => s + e[k], 0) / eyes.length);
  const d = eyes.map((e) => minus(e, centre));
  let normal = [0, 0, 0];
  for (let i = 0; i < d.length; i++) {
    for (let j = i + 1; j < d.length; j++) {
      const c = cross(d[i], d[j]);
      const s = dot(c, up) < 0 ? -1 : 1;
      normal = normal.map((v, k) => v + s * c[k]);
    }
  }
  normal = unit(normal);
  const spread = Math.sqrt(d.reduce((s, v) => s + dot(v, v), 0) / d.length);
  const off = Math.sqrt(d.reduce((s, v) => s + dot(v, normal) ** 2, 0) / d.length);
  return off < 0.12 * spread && dot(normal, up) > 0.6 ? normal : up;
}

// Finds photos whose outline is wrong (object cut off, something else recognised)
// and leaves their outline out; the photo stays for the surface. Every point known
// to lie on the object must be within the object's outline in all photos, even in
// those that show it from behind.
function judgeOutlines(views, points, space) {
  const N = 40;
  const q = [0, 0, 0];
  const outside = (v, X, slack) => {
    apply(v.P, X[0], X[1], X[2], q);
    if (q[0] < 0 || q[1] < 0 || q[0] > v.width || q[1] > v.height) return !v.open;
    return sample(v.sdf, v.width, v.height, q[0], q[1]) < -slack - v.tolerance;
  };
  for (const v of views) v.carves = true;
  let least = 0.05;
  if (points.length < 60) {
    // Hardly any points: the space nearly all outlines agree on has to do.
    least = 0.25;
    const cell = (space.max[0] - space.min[0]) / N;
    points = [];
    for (let k = 0; k < N ** 3; k++) {
      const X = [k % N, ((k / N) | 0) % N, (k / N / N) | 0].map((c, a) => space.min[a] + (c + 0.5) * cell);
      let no = 0;
      for (const v of views) if (outside(v, X, 0) && ++no > views.length * 0.12) break;
      if (no <= views.length * 0.12) points.push(X);
    }
  }
  const share = views.map((v) => points.reduce((s, X) => s + (outside(v, X, 2) ? 1 : 0), 0) / Math.max(1, points.length));
  const usual = [...share].sort((a, b) => a - b)[share.length >> 1];
  const good = share.map((s) => s <= Math.max(least, 2 * usual));
  if (good.filter(Boolean).length >= Math.max(5, views.length * 0.4)) views.forEach((v, i) => (v.carves = good[i]));
}

// The independent test of the whole result: seen from every photo, the carved shape
// must fill the object's outline and not stand out beyond it. Repeating patterns can lead to camera positions
// that match all spots and are wrong all the same; then hardly anything of the
// shape is left. Returns the mean overlap (1 = perfect).
function coverage(views, { field, size, origin, step }) {
  const [nx, ny] = size;
  const solid = [];
  for (let i = 0; i < field.length; i++) if (field[i] > 0.4) solid.push([i % nx, ((i / nx) | 0) % ny, (i / nx / ny) | 0].map((v, k) => origin[k] + v * step));
  const q = [0, 0, 0];
  let sum = 0;
  for (const v of views) {
    const cell = Math.max(2, 1.5 * step * v.zoom); // a little larger than a voxel appears
    const w = Math.ceil(v.width / cell) + 1;
    const filled = new Uint8Array(w * (Math.ceil(v.height / cell) + 1));
    for (const X of solid) {
      apply(v.P, X[0], X[1], X[2], q);
      if (q[0] >= 0 && q[1] >= 0 && q[0] < v.width && q[1] < v.height) filled[Math.floor(q[1] / cell) * w + Math.floor(q[0] / cell)] = 1;
    }
    let all = 0;
    let good = 0;
    for (let y = 1; y < v.height; y += 3) {
      for (let x = 1; x < v.width; x += 3) {
        const shape = filled[Math.floor(y / cell) * w + Math.floor(x / cell)];
        if (v.clear[y * v.width + x] > 0) {
          all++;
          good += shape;
        } else if (shape && v.sdf[y * v.width + x] < -1.5 * cell) all++;
      }
    }
    sum += good / Math.max(1, all);
  }
  return sum / views.length;
}

// Smallest box around the solid part of a grid, with a margin.
function extent({ field, size, origin, step }) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < field.length; i++) {
    if (field[i] <= 0.3) continue;
    [i % size[0], ((i / size[0]) | 0) % size[1], (i / size[0] / size[1]) | 0].forEach((v, k) => {
      lo[k] = Math.min(lo[k], v);
      hi[k] = Math.max(hi[k], v);
    });
  }
  if (!(hi[0] >= lo[0])) return null;
  return { min: lo.map((v, k) => origin[k] + (v - 1.5) * step), max: hi.map((v, k) => origin[k] + (v + 1.5) * step) };
}

// For depth.js: photos from a little to one side and to the other.
function neighboursOf(eyes) {
  const directions = eyes.map(unit);
  const angle = (i, j) => Math.acos(Math.max(-1, Math.min(1, dot(directions[i], directions[j])))) / RAD;
  // Of many photos, a well spread selection is enough.
  const chosen = [0];
  while (chosen.length < Math.min(24, eyes.length)) {
    let far = -1;
    let most = 4;
    directions.forEach((_, i) => {
      const near = Math.min(...chosen.map((c) => angle(i, c)));
      if (near > most) [far, most] = [i, near];
    });
    if (far < 0) break;
    chosen.push(far);
  }
  return eyes.map((_, i) => {
    if (!chosen.includes(i)) return { sides: [[], []], check: null };
    const near = eyes.map((_, j) => ({ j, a: angle(i, j) })).filter(({ a }) => a > 5 && a < 32).sort((p, q) => Math.abs(p.a - 14) - Math.abs(q.a - 14));
    const sides = [[], []];
    if (near.length) {
      const along = minus(directions[near[0].j], directions[i]);
      for (const { j } of near) {
        const side = sides[dot(minus(directions[j], directions[i]), along) >= 0 ? 0 : 1];
        if (side.length < 2) side.push(j);
      }
    }
    const check = chosen.filter((j) => j !== i && angle(i, j) < 50).sort((p, q) => angle(i, p) - angle(i, q)).slice(0, 5);
    return { sides, check };
  });
}

// Share of the surroundings (0..1) from which no photo looks at the object, not
// counting straight from below.
function unseen(eyes) {
  const directions = eyes.map(unit);
  let none = 0;
  let all = 0;
  for (let i = 0; i < 400; i++) {
    const y = 1 - (2 * (i + 0.5)) / 400;
    if (y < -0.3) continue;
    const r = Math.sqrt(1 - y * y);
    const d = [r * Math.cos(i * 2.39996), y, r * Math.sin(i * 2.39996)];
    all++;
    if (!directions.some((e) => dot(e, d) > 0.5)) none++;
  }
  return none / all;
}
