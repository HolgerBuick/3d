// From photos with outlines to the finished, textured model.
//
// Two ways lead to the camera positions. The free way (sfm/) recognises spots on
// the object again in other photos; the object may be turned in the hand or walked
// around, in any order. The turntable way needs no pattern on the object, but a
// fixed phone and one full turn in order. What follows is the same for both.
import { carve, flatten, hollow } from './carve.js';
import { deepen, measure } from './depth.js';
import { makeCrew } from './crew.js';
import { FITS, arrange, findSpots } from './sfm/arrange.js';
import { compare } from './sfm/match.js';
import { map } from './sfm/mapper.js';
import { toMesh } from './mesh.js';
import { paint } from './texture.js';
import { MISMATCH, joinRounds, readRound } from './turntable.js';

// What other workers can do for this one, see crew.js.
export const work = {
  measure,
  compare,
  map,
  spots: findSpots,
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
  return build(scene, options, progress, crew);
}

async function findCameras(rounds, options, progress, crew) {
  const total = rounds.reduce((sum, r) => sum + r.photos.length, 0);
  const plates = rounds.filter(({ photos, free: loose }) => !loose && photos.length >= 8 && photos.every((p) => p.width === photos[0].width && p.height === photos[0].height));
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
  const share = free ? free.views.length / total : 0;
  if (share >= 0.8 && free.views.length >= 8 && free.fit > FITS) {
    // Beyond doubt, or without an alternative. Otherwise both ways have to compete.
    if (!plates.length || (free.fit > 0.95 && free.report.unseen < 0.5)) return free;
  }

  // Too little pattern, or photos that do not belong together.
  const scene = await turntable();
  if (scene && (!free || free.views.length < 8 || free.fit < FITS || scene.report.error < (share > 0.5 ? 1 : 2.2))) return scene;
  if (free && free.views.length >= 6 && free.fit > 0.8) return free;
  throw Object.assign(problem ?? new Error(reason(clues, total)), { clues });
}

// Says why the photos could not be put together, and what helps.
function reason({ spots, linked, placed }, total) {
  if (total < 8) return 'Es sind zu wenige Fotos, auf denen der Gegenstand gut zu sehen ist. Nimm mindestens 20 auf.';
  if (spots < 150) return 'Der Gegenstand hat zu wenig Muster, oder die Fotos sind unscharf oder dunkel. Die App braucht viele markante Stellen, um die Fotos zusammenzusetzen. Nimm ihn „Auf einem Teller“ auf, oder stelle ihn auf eine bunte Zeitung und geh langsam darum herum.';
  if (linked < total * 0.6) return `Nur ${linked} von ${total} Fotos zeigen dieselben Stellen wie ein anderes Foto. Wahrscheinlich ging das Drehen zu schnell. Drehe langsamer, mach mehr Fotos und sorge für viel Licht.`;
  return `Nur ${placed} von ${total} Fotos ließen sich zu einem Gegenstand zusammensetzen. Es hilft, ihn langsam und in einem Zug zu drehen, die Finger nur am Rand zu halten und mehr Fotos zu machen.`;
}

// scene: { views, space, cameras, upright, neighbours, report }
//   views: as for carve(), plus eye, tex and `clear` (outline without hands);
//   `carves: false` = only for the surface
//   cameras: [{ height, distance }] from which the flat ends are judged
async function build({ views, space, cameras, upright, neighbours, report }, options, progress, crew) {
  const grid = carve(views.filter((v) => v.carves !== false), space, options.resolution, (f) => progress('shape', f));
  const flat = upright && cameras.length;
  if (flat && options.flatBottom) flatten(grid, cameras, false);
  if (flat && (options.flatTop || options.hollow)) flatten(grid, cameras, true);
  const whole = upright && options.hollow ? { ...grid, field: Float32Array.from(grid.field) } : null;
  if (options.deepen) {
    progress('depth', 0);
    await deepen(views, neighbours, grid, crew, (f) => progress('depth', f));
  }
  if (whole) {
    hollow(whole, options.hollow);
    whole.field.forEach((v, i) => (grid.field[i] = Math.min(grid.field[i], v)));
  }
  progress('surface', 0);
  const shape = toMesh(grid);
  if (!shape.indices.length) throw new Error(MISMATCH);
  const model = paint(shape, views, grid, (f) => progress('surface', 0.1 + 0.9 * f));
  centre(model);
  model.report = report;
  return model;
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
