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
  spots: (photos) => photos.map(findSpots),
  round: ({ round, options }) => readRound(round, options),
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
// Returns the textured mesh plus a report about the photos.
export async function reconstruct(rounds, options, progress = () => {}, crew = makeCrew(work)) {
  const scene = await findCameras(rounds, options, progress, crew);
  return build(scene, options, progress, crew);
}

async function findCameras(rounds, options, progress, crew) {
  const total = rounds.reduce((sum, r) => sum + r.photos.length, 0);
  const free = await arrange(rounds, options, (label, f) => progress(label, 0.4 * f), crew);
  const share = free ? free.views.length / total : 0;
  if (share >= 0.8 && free.views.length >= 8 && free.fit > FITS) return free;

  // Too little pattern, or photos that do not belong together.
  const plates = rounds.filter(({ photos, free: loose }) => !loose && photos.length >= 8 && photos.every((p) => p.width === photos[0].width && p.height === photos[0].height));
  let problem = new Error(FEW);
  if (plates.length && plates[0] === rounds[0]) {
    try {
      progress('Kamera und Drehung werden bestimmt', 0.42);
      const read = await crew.run('round', plates.map((round) => ({ round, options })));
      const scene = joinRounds(read, options, (f) => progress('Die zweite Runde wird eingepasst', 0.5 + 0.12 * f));
      if (!free || free.views.length < 8 || free.fit < FITS || scene.report.error < (share > 0.5 ? 1 : 2.2)) return scene;
    } catch (error) {
      problem = error;
    }
  }
  if (free && free.views.length >= 6 && free.fit > 0.75) return free;
  throw problem;
}
const FEW =
  'Die App hat auf den Fotos zu wenige gemeinsame Stellen gefunden. Hilfreich sind mehr Fotos in kleineren Schritten, helles Licht und ein Gegenstand mit Muster oder Schrift. Einfarbige Dinge gelingen besser auf einem Teller, der sich dreht.';

// scene: { views, space, cameras, upright, neighbours, report }
//   views: as for carve(), plus eye, tex and `clear` (outline without hands);
//   `carves: false` = only for the surface
//   cameras: [{ height, distance }] from which the flat ends are judged
async function build({ views, space, cameras, upright, neighbours, report }, options, progress, crew) {
  const grid = carve(views.filter((v) => v.carves !== false), space, options.resolution, (f) => progress('Die Form wird geschnitzt', 0.62 + f * 0.08));
  const flat = upright && cameras.length;
  if (flat && options.flatBottom) flatten(grid, cameras, false);
  if (flat && (options.flatTop || options.hollow)) flatten(grid, cameras, true);
  const whole = upright && options.hollow ? { ...grid, field: Float32Array.from(grid.field) } : null;
  if (options.deepen) {
    progress('Vertiefungen werden gemessen', 0.7);
    await deepen(views, neighbours, grid, crew);
  }
  if (whole) {
    hollow(whole, options.hollow);
    whole.field.forEach((v, i) => (grid.field[i] = Math.min(grid.field[i], v)));
  }
  progress('Die Oberfläche entsteht', 0.78);
  const shape = toMesh(grid);
  if (!shape.indices.length) throw new Error(MISMATCH);
  progress('Die Fotos werden aufgetragen', 0.82);
  const model = paint(shape, views, grid);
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
