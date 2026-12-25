// The free way: from photos in any order to a scene for build() in reconstruct.js.
import { boundingBox } from '../segment.js';
import { carve, cut } from '../carve.js';
import { sample, signedDistance } from '../calibrate.js';
import { apply } from '../geometry.js';
import { detect, digest } from './features.js';
import { candidates } from './match.js';
import { between } from './pose.js';
import { isRound, turnedBody } from '../round.js';
import { byLooks } from './looks.js';
import { consensus, contradicting } from '../consensus.js';
import { repair } from './repair.js';
import { resting } from './resting.js';
import { trimmed } from './trim.js';
import { coverage, focus, judgeOutlines, refocus, solidOf, vote } from './outlines.js';
import { around as aroundIt, ground, offTable } from './ground.js';
import { cross, dot, flip, minus, product, times, unit } from './linear.js';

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
const CONVINCING = 0.94;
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
  const worth = (result) => (result ? result.views.length * result.fit ** 2 * Math.min(1, (result.report.spread ?? 0) / 90) : 0);
  // Without any pattern: from outlines and colours alone.
  let tried = false;
  let clean = null;
  // The outlines are nearly all there is to go by then: clean them first.
  const cleaned = () => {
    if (clean) return clean;
    const list = useful.map((p) => ({ ...p }));
    for (let k = 0; k < 2; k++) {
      trimmed(list).forEach((mask, i) => {
        const { width, height, hand } = list[i];
        const whole = mask && largest(mask, width);
        if (!whole || whole.reduce((a, b) => a + b, 0) < 0.4 * list[i].mask.reduce((a, b) => a + (b ? 1 : 0), 0)) return;
        const clear = signedDistance(whole, width, height);
        Object.assign(list[i], { mask: whole, clear, sdf: hand ? signedDistance(whole.map((m, j) => m | hand[j]), width, height) : clear, box: boundingBox(whole, width, height), maybe: null });
      });
    }
    // The main camera of phones sees some 65 degrees.
    clean = { list, usual: list.map((p) => ({ ...p, focal: p.known ? p.focal : Math.max(p.width, p.height) / 2 / Math.tan(32.5 * RAD) })) };
    return clean;
  };
  // Is it a cup? Then every single outline tells from where it was seen.
  let asked = false;
  const cup = async () => {
    if (asked || !useful.every((p) => p.rgba)) return;
    asked = true;
    progress('looks', 0);
    const { usual } = cleaned();
    const slim = usual.map(({ mask, hand, width, height, focal, box }) => ({ mask, hand, width, height, focal, box }));
    const [found] = await crew.run('handle', [{ photos: slim }], (f) => progress('looks', 0.3 * f));
    if (found) settled(found.poses, found.ring);
  };
  const imagined = async () => {
    if (tried || !useful.every((p) => p.rgba)) return;
    tried = true;
    await cup();
    if (best?.report.looks && best.fit > CONVINCING) return;
    progress('looks', 0.3);
    const found = await byLooks(cleaned().usual, crew, (f) => progress('looks', 0.3 + 0.7 * f));
    if (found) settled(found.poses);
  };
  // Makes a scene of cameras found from outlines.
  const settled = (poses, handled = null) => {
    const { list } = cleaned();
    const build = (some) => {
      const place = locate(list, { poses: some, error: 1.5, standing: [0, 1, 0] });
      return place && scene(list, photos.length, { points: [], error: 1.5, whole: false, standing: false, handled }, place);
    };
    let result = build(poses);
    // Wrong outlines cut away what others show. Leave out those that fit worst as long
    // as the rest agrees better for it.
    for (let k = 0; result && k < 4 && result.fit < CONVINCING && result.views.length >= 12; k++) {
      const grid = carve(result.views.filter((v) => v.carves), result.space, 64, () => {});
      const order = result.views.map((v) => ({ number: v.number, share: coverage([v], grid) })).sort((a, b) => a.share - b.share);
      const worst = new Set(order.slice(0, Math.ceil(order.length * 0.12)).map((o) => o.number));
      const fewer = poses.map((p, i) => (worst.has(list[i].number) ? null : p));
      const next = build(fewer);
      if (!next || next.fit < result.fit + 0.01) break;
      [poses, result] = [fewer, next];
    }
    // A cup has to be round, or it is something else.
    if (!result || (handled && !result.body)) return;
    result.report.looks = true;
    result.report.cup = !!handled;
    clues.placed = Math.max(clues.placed, result.views.length);
    if (worth(result) > most) [best, most] = [result, worth(result)];
  };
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
    // Hardly anything around it moves from photo to photo? Then the object was turned
    // and not walked around, and its surroundings only mislead.
    const firm = matches.filter((m) => m.b - m.a > 2 && m.pairs.length >= 40).map(({ R }) => Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))));
    let still = whole && firm.length > useful.length && firm.filter((a) => a < 4 * RAD).length > 0.26 * firm.length;
    // On a plain thing few photos share spots. If its surroundings rest as well, the
    // long search for spots would be in vain.
    const sharing = new Set(matches.map((m) => m.a * useful.length + m.b)).size;
    if (!whole && around && useful.length >= 12 && sharing < 2.5 * useful.length) {
      await cup();
      if (best?.report.looks && best.fit > CONVINCING) return { scene: best, clues };
      still = resting(useful);
    }
    if (still) {
      await imagined();
      if (best?.report.looks && best.fit > 0.75 && best.views.length >= Math.max(8, useful.length * 0.35)) return { scene: best, clues };
    }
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
      // The main camera of phones sees some 65 degrees. If that explains the photos as
      // well as anything else, it is what they were taken with.
      const usual = (z) => Math.abs(Math.log((z * own[0].focal) / Math.max(own[0].cx, own[0].cy) / 2 / 0.78));
      promising.sort((a, b) => usual(a) - usual(b));
    }

    const all = [];
    for (const [k, zoom] of promising.entries()) {
      all.push(...(await attempt([zoom], false, (f) => place(0.35 + (0.6 * (k + f)) / promising.length))));
      if (all[0]?.placed >= 0.7 * useful.length) break;
    }
    all.sort((p, q) => q.agreement - p.agreement);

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
    let standing = false;
    for (const found of all) {
      let place = found.placed >= 6 ? locate(useful, found) : null;
      // Hardly anything fits: whatever comes next will do better.
      if (place && options.again && (whole || found.placed > 0.5 * useful.length)) {
        // Now that it is known where the object is, wrong outlines show; and where to look.
        const better = await refocus(place, options.again, (f) => progress('outlines', f));
        for (const v of better) Object.assign(useful.find((p) => p.number === v.number), v);
        if (better.length) place = locate(useful, found);
      }
      standing = false;
      if (place && around && (whole || found.placed > 0.5 * useful.length)) {
        progress('table', 0);
        const points = whole ? found.points.map(({ X }) => place.into(X)) : await aroundIt(place.views, crew, (f) => progress('table', f));
        standing = points.length > 100;
        const table = standing && ground(points, place.views, solidOf(vote(place.views.filter((v) => v.trusted), place.ball)), place.ball.max[0] / 1.6, [0, 1, 0]);
        const cleared = table ? offTable(place.views, table) : [];
        if (cleared.length) {
          const agree = (views) => coverage(views, carve(views, place.ball, 64, () => {}));
          const before = agree(place.views.filter((v) => v.trusted));
          const old = new Map(useful.map((p) => [p, { mask: p.mask, clear: p.clear, sdf: p.sdf, box: p.box, maybe: p.maybe }]));
          for (const { number, mask } of cleared) {
            const p = useful.find((o) => o.number === number);
            const whole = largest(mask, p.width);
            if (whole.reduce((sum, m) => sum + m, 0) < 0.1 * p.mask.reduce((sum, m) => sum + m, 0)) continue;
            const clear = signedDistance(whole, p.width, p.height);
            Object.assign(p, { mask: whole, clear, sdf: p.hand ? signedDistance(whole.map((m, i) => m | p.hand[i]), p.width, p.height) : clear, box: boundingBox(whole, p.width, p.height), maybe: null });
          }
          const to = place;
          place = locate(useful, found) ?? place;
          // What was cut away belonged to the object if the photos now contradict each other.
          if (place !== to && agree(place.views.filter((v) => v.trusted)) < before - 0.08) {
            for (const [p, o] of old) Object.assign(p, o);
            place = turned(to, table);
          } else if (place !== to) {
            // The same table, seen from the new middle of the object.
            const again = ground(points.map(to.back).map(place.into), place.views, solidOf(vote(place.views.filter((v) => v.trusted), place.ball)), place.ball.max[0] / 1.6, [0, 1, 0]);
            if (again) place = turned(place, again);
          }
        } else if (table) place = turned(place, table);
      }
      const result = place && scene(useful, photos.length, { ...found, whole, standing }, place);
      clues.placed = Math.max(clues.placed, found.placed);
      const spread = result?.report.spread ?? 0;
      if (worth(result) > most) [best, most] = [result, worth(result)];
      // Seen from one side only? Perhaps the surroundings know better.
      if (!whole && around && spread < 60) continue;
      if (best && best.fit > FITS && best.views.length >= useful.length * 0.7) return { scene: best, clues };
      // The cameras are known, nothing would change that.
      if (standing && found.placed >= useful.length * 0.85) return { scene: best, clues };
    }
  }
  if (!best || best.fit < FITS || best.views.length < useful.length * 0.6 || best.report.spread < 50) await imagined();
  return { scene: best, clues };
}

// Brings the cameras into handy coordinates: object at the origin, Y up, typical
// distance 1.
function locate(photos, { poses, error, standing = null }) {
  let views = photos.flatMap((photo, i) => (poses[i] ? [{ ...photo, ...poses[i] }] : []));
  const found = focus(views);
  if (!found) return null;
  const { middle, near } = found;
  const depth = (v) => times(v.R, middle)[2] + v.t[2];
  views = views.map((v, i) => ({ ...v, trusted: near[i] })).filter((v) => depth(v) > 0);
  if (views.length < 6 || views.filter((v) => v.trusted).length < 3) return null;
  const scale = 1 / median(views.map(depth));

  // Upright as in most photos; if they show it every way up, as in the first one.
  const mean = [0, 1, 2].map((k) => views.reduce((s, v) => s - v.R[3 + k], 0) / views.length);
  const upright = Math.hypot(...mean) > 0.55;
  const up = standing ?? unit(upright ? uprightOf(views) : views[0].R.slice(3, 6).map((v) => -v));
  const towards = views[0].R.slice(6, 9).map((v) => -v);
  const right = unit(cross(up, towards));
  const Q = [...right, ...up, ...cross(right, up)];
  views = views.map((v) => {
    const R = product(v.R, flip(Q));
    const t = times(v.R, middle).map((x, k) => (x + v.t[k]) * scale);
    return { ...v, R, t, P: projection(v, R, t), eye: times(flip(R), t).map((x) => -x), zoom: v.focal / t[2], open: v.box.clipped, tolerance: Math.min(1.5, error) };
  });

  const radius = median(views.filter((v) => v.trusted).map((v) => (Math.hypot(v.box.x1 - v.box.x0, v.box.y1 - v.box.y0) / 2 / v.focal) * v.t[2])) * 1.6;
  const ball = { min: [-radius, -radius, -radius], max: [radius, radius, radius] };
  return { views, ball, upright: upright || !!standing, into: (X) => times(Q, minus(X, middle)).map((x) => x * scale), back: (Y) => times(flip(Q), Y).map((y, k) => y / scale + middle[k]) };
}

// The largest connected part of an outline.
function largest(mask, width) {
  const out = new Uint8Array(mask.length);
  const seen = new Uint8Array(mask.length);
  let best = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const part = [start];
    seen[start] = 1;
    for (let k = 0; k < part.length; k++) {
      const p = part[k];
      for (const o of [p - width, p + width, p % width ? p - 1 : -1, (p + 1) % width ? p + 1 : -1]) {
        if (!mask[o] || seen[o]) continue;
        seen[o] = 1;
        part.push(o);
      }
    }
    if (part.length > best.length) best = part;
  }
  for (const p of best) out[p] = 1;
  return out;
}

function projection({ focal, width, height }, R, t) {
  const P = new Float64Array(12);
  for (let k = 0; k < 4; k++) {
    const column = k < 3 ? [R[k], R[3 + k], R[6 + k]] : t;
    P[k] = focal * column[0] + (width / 2) * column[2];
    P[4 + k] = focal * column[1] + (height / 2) * column[2];
    P[8 + k] = column[2];
  }
  return P;
}

// The same place with the table lying level. table: from ground.js.
function turned({ views, into, ...rest }, { up, height }) {
  const right = unit(cross(up, [0, 0, 1]));
  const Q = [...right, ...up, ...cross(right, up)];
  return {
    ...rest,
    upright: true,
    floor: height,
    into: (X) => times(Q, into(X)),
    views: views.map((v) => {
      const R = product(v.R, flip(Q));
      return { ...v, R, P: projection(v, R, v.t), eye: times(Q, v.eye) };
    }),
  };
}

// Takes over the outlines that all photos together speak for. Returns how many
// pixels changed, or null if nothing can be told.
function agreed(views, space) {
  const masks = consensus(views, space);
  if (!masks) return null;
  let changed = 0;
  views.forEach((v, i) => {
    const mask = largest(masks[i], v.width);
    if (!mask.some(Boolean)) return;
    for (let p = 0; p < mask.length; p++) if (!mask[p] !== !v.mask[p]) changed++;
    v.mask = mask;
  });
  return changed;
}

// Checks the outlines against each other and finds the space the object takes up.
function scene(photos, total, { points, error, whole, standing: still, handled }, { views, ball, upright, into, floor }) {
  // Outlines that contradict each other are all judged anew together. Otherwise only
  // parts the recognition missed are sought, and not if the surroundings stay with
  // the object, like a cloth it stands on: they look alike from all sides too.
  let repaired = !handled && contradicting(views, ball) ? agreed(views, ball) : null;
  // The second time with better neighbours.
  repaired ??= whole || still || handled ? 0 : repair(views, ball) + repair(views, ball);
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
    const Y = into(X);
    let yes = 0;
    for (const i of seen) {
      const v = byNumber.get(photos[i].number);
      if (v && !v.astray) yes += sample(v.clear, v.width, v.height, ...apply(v.P, Y[0], Y[1], Y[2], q).slice(0, 2)) > 0 ? 1 : 0;
    }
    return yes > 0.6 * seen.length ? [Y] : [];
  });
  // Something round? Then its outlines alone tell all, even if many are wrong.
  let body = upright ? turnedBody(views, ball.max[0]) : null;
  if (body && !isRound(body, views.length, spreadOf(views.map((v) => v.eye)))) body = null;
  judgeOutlines(views, onObject, ball);
  const rough = carve(views.filter((v) => v.carves), ball, 64, () => {});
  if (floor !== undefined) {
    // What the outlines show above the surface must still fill them.
    const carving = views.filter((v) => v.carves);
    const full = coverage(carving, rough);
    const above = { ...rough, field: Float32Array.from(rough.field) };
    cut(above, floor);
    if (coverage(carving, above) > full - 0.03) rough.field = above.field;
    else floor = undefined;
  }
  const space = body ? around(body, ball) : extent(rough);
  if (!space) return null;
  // Outlines that had to be left out for not fitting count against it as well; a few
  // are normal, recognition is not always right.
  if (body && handled) {
    const [a, b] = [into([0, 0, 0]), into([0, 1, 0])];
    body.ring = { points: handled.points.map(into), thick: handled.thick * Math.hypot(...minus(a, b)) };
  }
  const strange = views.filter((v) => !v.carves).length / views.length;
  // A turned body lacks its handle: not to be held against a cup.
  const fit = body && !handled ? median(body.shadows.map((s) => s.share)) : coverage(views.filter((v) => v.carves), rough) * (1 - Math.max(0, strange - (still ? 0.4 : 0.15)));

  const placed = new Set(views.map((v) => v.number));
  const eyes = views.map((v) => v.eye);
  // Flat ends are only sought on things that stand: no camera tilted sideways, none
  // looking from below.
  const tilts = views.map((v) => Math.abs(v.R[1]));
  const standing = median(tilts) < 0.12 && eyes.every((e) => e[1] > space.min[1]);
  return {
    views,
    space,
    floor: body ? undefined : floor,
    body,
    fit,
    upright,
    cameras: !standing ? [] : eyes.map(([x, y, z]) => ({ height: y, distance: Math.hypot(x, z) })),
    neighbours: neighboursOf(eyes),
    report: {
      way: 'free',
      whole,
      round: !!body,
      floor: floor !== undefined,
      error,
      fit,
      repaired,
      placed: views.length,
      total,
      dropped: photos.filter((p) => !placed.has(p.number)).map((p) => p.number),
      outlines: body ? [] : views.filter((v) => !v.carves).map((v) => v.number),
      unseen: unseen(eyes),
      cut: views.filter((v) => [v.box.x0 < 2, v.box.y0 < 2, v.box.x1 > v.width - 3, v.box.y1 > v.height - 3].filter(Boolean).length > 1).length / views.length,
      spread: spreadOf(views.filter((v) => v.carves || body).map((v) => v.eye)),
      upright,
      focal: views.map((v) => v.focal / Math.max(v.width, v.height)),
      cameras: views.map((v) => ({ number: v.number, eye: v.eye, R: v.R })),
      points: points.length,
    },
  };
}

// Hardly anyone tilts the phone sideways: up is square to the right edge of all
// photos. If that says nothing, it is square to the circle of the cameras, or else
// roughly between the photos' own up and the way back to the camera, as things on a
// table are looked at from above.
function uprightOf(views) {
  const up = unit([0, 1, 2].map((k) => views.reduce((s, v) => s - v.R[3 + k] - v.R[6 + k], 0)));
  const A = Array.from({ length: 9 }, (_, i) => views.reduce((s, v) => s + v.R[(i / 3) | 0] * v.R[i % 3], 0) / views.length - 0.1 * up[(i / 3) | 0] * up[i % 3]);
  // The direction that A shrinks most, by repeated multiplication with 1 - A.
  let level = up;
  for (let k = 0; k < 200; k++) level = unit(minus(level.map((x) => 1.1 * x), times(A, level)));
  if (dot(level, up) > 0.88) return level;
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

// Room for a round body and a handle on any side of it.
export function around({ axis, heights, radii }, ball) {
  const most = Math.max(...radii) * 1.75;
  const [low, high] = [heights[0], heights.at(-1)];
  const margin = 0.04 * (high - low) + 0.1 * most * Math.hypot(axis.a, axis.b);
  const at = (key, tilt) => [low, high].map((y) => axis[key] + axis[tilt] * y);
  const [x, z] = [at('x', 'a'), at('z', 'b')];
  const limit = ball.max[0] * 1.5;
  return { min: [Math.min(...x) - most, low - margin, Math.min(...z) - most].map((v) => Math.max(-limit, v)), max: [Math.max(...x) + most, high + margin, Math.max(...z) + most].map((v) => Math.min(limit, v)) };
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
export function neighboursOf(eyes) {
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

// The largest angle between two directions the object was photographed from, degrees.
function spreadOf(eyes) {
  let most = 0;
  for (const a of eyes) for (const b of eyes) most = Math.max(most, between(a, b));
  return most / RAD;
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
