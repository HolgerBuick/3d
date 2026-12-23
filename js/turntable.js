// Photos taken on a turntable: the phone stands still, the object turns once
// round in order. Works from outlines alone, so also for plain things without
// any pattern, for which the free way (sfm/) finds nothing to hold on to.
import { axisHeightAtRow, eyePosition, photoMatrix, toFirst } from './geometry.js';
import { boundingBox } from './segment.js';
import { calibrate, signedDistance } from './calibrate.js';
import { align } from './align.js';
import { carve, flatten } from './carve.js';
import { measureTurns } from './pattern.js';
import { toMesh } from './mesh.js';

// The rectangle that contains the outlines of all photos.
function unionBox(views) {
  const box = { u0: Infinity, u1: -Infinity, v0: Infinity, v1: -Infinity };
  for (const { x0, x1, y0, y1 } of views.map((v) => v.box)) {
    box.u0 = Math.min(box.u0, x0);
    box.u1 = Math.max(box.u1, x1 + 1);
    box.v0 = Math.min(box.v0, y0);
    box.v1 = Math.max(box.v1, y1 + 1);
  }
  return box;
}

export const MISMATCH =
  'Die Fotos passen nicht zusammen. Bitte prüfe die Umrisse. Wichtig: Das Handy muss fest stehen und nur der Gegenstand wird gedreht, einmal ganz herum.';

// The part of space that can contain the object.
function bounds(cam, box, axisU) {
  const wide = Math.max(axisU - box.u0, box.u1 - axisU);
  const radius = Math.min(0.9, (wide / cam.focal / cam.cos) * 1.15);
  const slack = radius * Math.abs(cam.sin / cam.cos) + radius * 0.15 + 0.02;
  const min = [-radius, axisHeightAtRow(cam, box.v1) - slack, -radius];
  const max = [radius, axisHeightAtRow(cam, box.v0) + slack, radius];
  const height = max[1] - min[1];
  if (!(radius > 0 && height > 0 && height < 6)) throw new Error(MISMATCH);
  return { min, max };
}

// Everything one full turn of photos tells by itself.
export function readRound({ photos: input, first, ...hint }, common, progress = () => {}) {
  const options = { ...common, ...hint };
  let views = input.map((v, i) => ({ ...v, number: v.number ?? first + i, box: boundingBox(v.mask, v.width, v.height) }));
  if (views.some((v) => !v.box)) {
    throw new Error(`Auf Foto ${views.find((v) => !v.box).number} wurde kein Gegenstand gefunden.`);
  }
  for (const v of views) v.sdf = signedDistance(v.mask, v.width, v.height);
  const box = unionBox(views);
  let setup = calibrate(views, box, options, (f) => progress(f * 0.7));
  const prepare = () => {
    const { cam, trig, parameters } = setup;
    views.forEach((v, i) => {
      v.P = photoMatrix(cam, trig[i]);
      v.eye = eyePosition(cam, trig[i]);
      v.zoom = cam.focal * cam.cos;
      v.tolerance = Math.min(1.5, setup.errors.reduce((a, b) => a + b, 0) / views.length);
    });
    return bounds(cam, box, parameters.axisU);
  };
  // A rough model is enough to follow the pattern on the surface.
  const sketch = () => {
    const space = prepare();
    const grid = carve(views, space, 72, () => {});
    return { space, grid, shape: toMesh(grid) };
  };
  let rough = sketch();
  if (rough.shape.indices.length) {
    const turns = measureTurns(views, setup, rough.shape, rough.grid);
    if (turns.some((t) => t.weight > 0)) {
      setup = calibrate(views, box, options, (f) => progress(0.75 + f * 0.25), { parameters: setup.parameters, turns });
      rough = sketch();
    }
  }

  // Leave out single photos that clearly contradict the others.
  const sorted = [...setup.errors].sort((a, b) => a - b);
  const limit = Math.max(2.5, 3 * sorted[sorted.length >> 1]);
  let keep = views.map((_, i) => setup.errors[i] <= limit);
  if (keep.filter(Boolean).length < views.length * 0.8) keep = keep.map(() => true);
  const dropped = views.filter((_, i) => !keep[i]).map((v) => v.number);
  const only = (list) => list.filter((_, i) => keep[i]);
  views = only(views);
  setup = { ...setup, trig: only(setup.trig), errors: only(setup.errors) };
  const error = setup.errors.reduce((a, b) => a + b, 0) / views.length;
  for (const v of views) v.tolerance = Math.min(1.5, error);
  return {
    views, setup, dropped, error, ...rough,
    half: (rough.space.max[0] - rough.space.min[0]) / 2,
    camera: { height: -setup.cam.originY, distance: 1 },
  };
}

// read: results of readRound, one per round. Brings a second round into the
// coordinates of the first. Returns the scene for build() in reconstruct.js.
export function joinRounds(read, options, progress = () => {}) {
  const [main, extra] = read;
  let { views } = main;
  const cameras = [main.camera];
  let second = null;
  if (extra) {
    for (const round of read) if (options.flatBottom) flatten(round.grid, [round.camera], false);
    second = align(main, extra, progress);
    // Slips give so much freedom that outlines alone can be made to fit anything.
    const slipping = read.some((r) => r.setup.parameters.slips);
    second.used = second.error < 4 && !(slipping && second.likeness < 0.5);
    if (second.used) {
      const { pose, error, cam, trig } = second;
      extra.views.forEach((v, i) => {
        v.P = photoMatrix(cam, trig[i], pose);
        v.eye = toFirst(pose, eyePosition(cam, trig[i]));
        v.zoom = (cam.focal * cam.cos) / pose.scale;
        v.tolerance = Math.min(2, v.tolerance + error / 2);
      });
      for (const v of main.views) v.tolerance = Math.min(2, v.tolerance + error / 4);
      // Single photos that do not match the first round would only smear.
      const sorted = [...second.misfit].sort((a, b) => a - b);
      const limit = Math.max(0.6, 1.8 * sorted[sorted.length >> 1]);
      const poor = extra.views.filter((_, i) => second.misfit[i] > limit);
      if (poor.length <= extra.views.length * 0.3) {
        extra.dropped.push(...poor.map((v) => v.number));
        extra.views = extra.views.filter((v) => !poor.includes(v));
      }
      views = [...main.views, ...extra.views];
      cameras.push({ height: -cam.originY * pose.scale + pose.shift[1], distance: pose.scale });
    }
  }

  return {
    views,
    space: main.space,
    cameras,
    upright: true,
    neighbours: ringNeighbours(second?.used ? [main.views.length, extra.views.length] : [main.views.length]),
    report: {
      way: 'turntable',
      error: Math.max(...read.map((r) => r.error)),
      dropped: read.flatMap((r) => r.dropped),
      rounds: read.map((r) => r.setup.parameters),
      second: second && { used: second.used, error: second.error, likeness: second.likeness, misfit: second.misfit, angles: second.angles, pose: second.pose, ...second.parameters },
    },
  };
}

// For depth.js: which photos were taken next to which. counts: photos per round.
export function ringNeighbours(counts) {
  let first = 0;
  return counts.flatMap((n) => {
    const at = (i) => start + ((i + 2 * n) % n);
    const start = first;
    first += n;
    const reach = Math.max(1, Math.min(2, Math.floor(n / 12))); // up to about 30° away
    const every = n >= 24 ? 2 : 1; // of many photos, every other one is enough
    return Array.from({ length: n }, (_, i) => ({
      sides: [1, -1].map((sign) => Array.from({ length: reach }, (_, k) => at(i + sign * (k + 1)))),
      check: i % every ? null : [-2, -1, 1, 2].map((k) => at(i + k * every)),
    }));
  });
}
