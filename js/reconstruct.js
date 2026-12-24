// From photos with outlines to the finished, textured model.
//
// Two ways lead to the camera positions. The free way (sfm/) recognises spots on
// the object again in other photos; the object may be turned in the hand or walked
// around, in any order. The turntable way needs no pattern on the object, but a
// fixed phone and one full turn in order. What follows is the same for both.
import { byHandle } from './sfm/handled.js';
import { clearness, empty, handle, openness, rimmed, roomFor, shape as shapeRound } from './round.js';
import { carve, closeBehind, cut, flatten, hollow, sweep } from './carve.js';
import { deepen, measure } from './depth.js';
import { makeCrew } from './crew.js';
import { FITS, arrange, findSpots } from './sfm/arrange.js';
import { compare } from './sfm/match.js';
import { marry, search, settle } from './sfm/looks.js';
import { map } from './sfm/mapper.js';
import { follow } from './sfm/live.js';
import { toMesh } from './mesh.js';
import { maybePlate } from './steps.js';
import { paint } from './texture.js';
import { MISMATCH, joinRounds, readRound } from './turntable.js';

// What other workers can do for this one, see crew.js.
const NARROW = 50; // degrees; with less nothing can be said about the shape

export const work = {
  measure,
  compare,
  map,
  spots: findSpots,
  settle,
  handle: ({ photos }, tell) => byHandle(photos, tell),
  search,
  marry,
  follow,
  round: ({ round, options }, tell) => readRound(round, options, tell),
};

// rounds: [{ photos, first, free, fixed, elevation, elevationSure, fovLong }]; `first` is the
//   number of its first photo for messages; `free`: certainly not a full turn on a
//   plate; `fixed`: certainly one. photos: each with
//   width, height, mask  outline (1 = object)
//   hand   optional, 1 = covered by a hand
//   tex    { x, y, scale, width, height, rgba }  sharper cut-out for the surface;
//          x, y is its corner in mask pixels, scale its pixels per mask pixel
//   rgba   optional, the whole photo at mask size
//   maybe  optional, 1 = perhaps a part of the object the outline lacks
//   focal  optional, focal length in mask pixels, as noted in the photo file
// progress(step, part): the steps are named in steps.js.
// Returns the textured mesh plus a report about the photos. If that is impossible,
// throws an error with a reason and `clues`.
export async function reconstruct(rounds, options, progress = () => {}, crew = makeCrew(work)) {
  const scene = await findCameras(rounds, options, progress, crew);
  try {
    return await build(scene, options, progress, crew);
  } catch (error) {
    // Nothing is left of the shape. Perhaps there was a second opinion.
    if (!scene.instead) throw error;
    return build(scene.instead, options, progress, crew);
  }
}

async function findCameras(rounds, options, progress, crew) {
  const total = rounds.reduce((sum, r) => sum + r.photos.length, 0);
  const plates = rounds.filter(maybePlate);
  let problem = null;
  let turned; // undefined: not tried yet
  const turntable = async () => {
    if (turned !== undefined) return turned;
    turned = null;
    if (!plates.length || plates[0] !== rounds[0]) return null;
    try {
      const most = plates.length > 1 ? 0.5 : 1;
      progress('plate', 0);
      const read = await crew.run('round', plates.map((round) => ({ round, options })), (f) => progress('plate', most * f));
      turned = joinRounds(read, options, (f) => progress('plate', most + (1 - most) * f));
    } catch (error) {
      if (error.constructor !== Error) console.warn(error);
      else problem = error;
    }
    return turned;
  };

  // If it was a plate, or looks like one, and that explains the photos, nothing else
  // is needed.
  if (plates.length === rounds.length) {
    const scene = await turntable();
    if (scene && scene.report.error < (rounds.every((r) => r.fixed) ? 1 : 0.5) && scene.report.second?.used !== false) return scene;
  }
  const { scene: free, clues } = await arrange(rounds, options, progress, crew);
  if (free?.fit > 0.8 && free.report.spread < NARROW) {
    problem = new Error(`Die Fotos zeigen den Gegenstand fast nur von einer Seite (ungefähr ${Math.round(free.report.spread / 5) * 5}° statt 360°). Geh einmal ganz um ihn herum, oder drehe ihn einmal ganz.`);
    throw Object.assign(problem, { clues });
  }
  if (free?.report.cut > 0.6) {
    throw Object.assign(new Error('Auf den meisten Fotos ist der Gegenstand angeschnitten, oder die App hält seine Unterlage für einen Teil von ihm. Geh etwas weiter weg, sodass rundherum Platz bleibt. Zählt die Unterlage mit, hilft eine andere, zum Beispiel eine bunte Zeitung.'), { clues });
  }
  const share = free ? free.views.length / total : 0;
  if (share >= 0.8 && free.views.length >= 8 && free.fit > FITS) {
    // Beyond doubt, or without an alternative. Otherwise both ways have to compete.
    if (!plates.length || (free.fit > 0.95 && free.report.unseen < 0.5)) return free;
  }

  // Too little pattern, or photos that do not belong together.
  const scene = await turntable();
  const usable = free && free.views.length >= 6 && free.fit > 0.8;
  // Without any pattern a turntable is easily imagined: it has to be convincing.
  if (scene && (!usable || !free.report.looks || scene.report.error < 1) && (!free || free.views.length < 8 || free.fit < FITS || scene.report.error < (share > 0.5 ? 1 : 2.2))) return { ...scene, instead: usable ? free : null };
  if (usable) return free;
  throw Object.assign(problem ?? new Error(reason(clues, total)), { clues });
}

// Says why the photos could not be put together, and what helps.
function reason({ spots, linked, placed }, total) {
  if (total < 8) return 'Es sind zu wenige Fotos, auf denen der Gegenstand gut zu sehen ist. Nimm mindestens 20 auf.';
  if (spots < 150) return 'Der Gegenstand hat zu wenig Muster, oder die Fotos sind unscharf oder dunkel. Die App braucht viele markante Stellen, um die Fotos zusammenzusetzen. Nimm ihn „Auf einem Teller“ auf, oder stelle ihn auf eine bunte Zeitung und geh langsam darum herum.';
  if (linked < total * 0.6) return `Nur ${linked} von ${total} Fotos zeigen dieselben Stellen wie ein anderes Foto. Wahrscheinlich ging das Drehen zu schnell. Drehe langsamer, mach mehr Fotos und sorge für viel Licht.`;
  if (placed >= total * 0.6) return `Die App weiß, von wo die Fotos aufgenommen sind, aber nicht sicher, welcher Gegenstand gemeint ist oder wo er aufhört. Es hilft, ihn frei hinzustellen, ganz ins Bild zu nehmen und in der Mitte zu halten. Du kannst ihn auch im Vorschaubild antippen.`;
  return `Nur ${placed} von ${total} Fotos ließen sich zu einem Gegenstand zusammensetzen. Es hilft, ihn langsam und in einem Zug zu drehen, die Finger nur am Rand zu halten und mehr Fotos zu machen.`;
}

// Is there enough on the thing to compare photos by? Looks at small patches well inside
// the outlines: what is left there once an even change of light is taken away?
export function patterned(views) {
  const R = 3;
  const some = spread(views.filter((v) => v.rgba), 8);
  const shares = some.map(({ width, height, rgba, sdf, clear = sdf }) => {
    const grey = (i) => 0.3 * rgba[i * 4] + 0.55 * rgba[i * 4 + 1] + 0.15 * rgba[i * 4 + 2];
    const n = (2 * R + 1) ** 2;
    let [all, busy] = [0, 0];
    for (let y = R; y < height - R; y += 4) {
      for (let x = R; x < width - R; x += 4) {
        if (clear[y * width + x] < 2 * R) continue;
        let [sum, squares, across, down] = [0, 0, 0, 0];
        for (let b = -R; b <= R; b++) {
          for (let a = -R; a <= R; a++) {
            const v = grey((y + b) * width + x + a);
            sum += v;
            squares += v * v;
            across += v * a;
            down += v * b;
          }
        }
        all++;
        if (squares / n - (sum / n) ** 2 - (across ** 2 + down ** 2) / (4 * n * n) > 16) busy++;
      }
    }
    return all > 20 ? busy / all : 1;
  });
  return !shares.length || shares.sort((a, b) => a - b)[shares.length >> 1] > 0.35;
}

const spread = (list, most) => (list.length <= most ? list : Array.from({ length: most }, (_, k) => list[Math.floor(((k + 0.5) * list.length) / most)]));

// scene: { views, space, cameras, upright, neighbours, report }
//   views: as for carve(), plus eye, tex and `clear` (outline without hands);
//   `carves: false` = only for the surface
//   cameras: [{ height, distance }] from which the flat ends are judged
async function build({ views, space, floor, body, cameras, upright, neighbours, report }, options, progress, crew) {
  if (body) return round({ views, space, body, neighbours, report }, options, progress, crew);
  const carving = views.filter((v) => v.carves !== false);
  // Where the outlines contradict each other, a few of them are wrong and must not take
  // away what all others show. Cameras found from outlines alone are never quite right.
  const doubt = report.fit > 0.95 ? 0 : report.looks ? 0.08 : 0.06;
  const forgive = report.way === 'free' && carving.length >= 16 ? Math.round(carving.length * doubt) : 0;
  const grid = carve(carving, space, options.resolution, (f) => progress('shape', f), forgive);
  cut(grid, floor);
  const flat = upright && cameras.length;
  if (flat && options.flatBottom && floor === undefined) flatten(grid, cameras, false);
  if (flat && (options.flatTop || options.hollow)) flatten(grid, cameras, true);
  const whole = upright && options.hollow ? { ...grid, field: Float32Array.from(grid.field) } : null;
  // Without any pattern photos cannot be compared; gloss would only tear holes.
  if (options.deepen && !report.looks) {
    progress('depth', 0);
    if (report.way !== 'free' || patterned(views)) await deepen(views, neighbours, grid, crew, (f) => progress('depth', f));
  }
  if (whole) {
    hollow(whole, options.hollow);
    whole.field.forEach((v, i) => (grid.field[i] = Math.min(grid.field[i], v)));
  }
  sweep(grid);
  if (report.way === 'free') closeBehind(grid, views);
  progress('surface', 0);
  const shape = toMesh(grid);
  if (!shape.indices.length) throw new Error(MISMATCH);
  const model = paint(shape, views, grid, (f) => progress('surface', 0.1 + 0.9 * f));
  if (report.way === 'free') face(model, views.filter((v) => v.carves !== false).map((v) => v.eye));
  centre(model);
  model.report = report;
  return model;
}

// A round body, see round.js. Reflections do not matter here: comparing photos is only
// asked whether the inside is empty.
export async function round({ views, space, body, neighbours, report }, options, progress, crew) {
  const grip = handle(body, views);
  const { min, max } = grip ? roomFor(grip, body, space) : space;
  const step = Math.max(...[0, 1, 2].map((k) => max[k] - min[k])) / options.resolution;
  const size = [0, 1, 2].map((k) => Math.ceil((max[k] - min[k]) / step) + 5);
  const grid = { field: new Float32Array(size[0] * size[1] * size[2]), size, origin: min.map((m) => m - 2 * step), step };
  report.handle = shapeRound(body, grid, views, grip).handle;
  report.clear = clearness(body, views, report.cup);
  progress('shape', 1);
  let open = 0;
  if (options.deepen) {
    progress('depth', 0);
    const trial = { ...grid, field: Float32Array.from(grid.field) };
    await deepen(views, neighbours, trial, crew, (f) => progress('depth', f));
    open = openness(body, trial);
  }
  report.open = open;
  // Glass is no help when looking for its inside; a wide top is telling enough.
  report.glass = report.clear > 0.35;
  const most = Math.max(...body.radii);
  if (body.radii.at(-4) > 0.5 * most && (open > 0.3 || report.glass)) {
    body = rimmed(body);
    shapeRound(body, grid, views, grip);
    empty(body, grid);
  }
  progress('surface', 0);
  const model = paint(toMesh(grid), views, grid, (f) => progress('surface', 0.1 + 0.9 * f), body);
  face(model, views.map((v) => v.eye));
  centre(model);
  model.report = report;
  return model;
}

// Turns the model so that the side most photos show is seen first.
function face({ positions, normals }, eyes) {
  const flat = eyes.map(([x, , z]) => [x, z].map((v) => v / Math.max(1e-9, Math.hypot(x, z))));
  let [x, z] = [0, 1].map((k) => flat.reduce((sum, e) => sum + e[k], 0) / flat.length);
  if (Math.hypot(x, z) < 0.15) [x, z] = flat[0]; // from all around: as in the first photo
  const length = Math.hypot(x, z);
  const [s, c] = [x / length, z / length];
  for (const list of [positions, normals]) {
    for (let i = 0; i < list.length; i += 3) [list[i], list[i + 2]] = [c * list[i] - s * list[i + 2], s * list[i] + c * list[i + 2]];
  }
}

// A handy size and place: longest side 1, around the origin.
function centre({ positions }) {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => {
    lo[i % 3] = Math.min(lo[i % 3], v);
    hi[i % 3] = Math.max(hi[i % 3], v);
  });
  const scale = 1 / Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  positions.forEach((v, i) => (positions[i] = (v - (lo[i % 3] + hi[i % 3]) / 2) * scale));
}
