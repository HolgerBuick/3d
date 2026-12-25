// A box with a picture on it: in a third of the photos the recognition takes only
// that picture for the object, and wherever it is asked there it gives one part of the
// box. Are the whole outlines found again, and the right ones left alone?
// And a box standing beside it on the shelf must not be added to it.
// Usage: node test/parts.mjs
import assert from 'node:assert/strict';
import { boundingBox } from '../js/segment.js';
import { signedDistance } from '../js/calibrate.js';
import { belongs, refocus } from '../js/sfm/outlines.js';

const [width, height, focal, count] = [180, 240, 230, 24];
const half = [0.27, 0.36, 0.1];

// Which part of the box is seen along a line: 0 none, 1 picture, 2 above it, 3 the sides.
function partAt(eye, to) {
  let [near, far, axis] = [-Infinity, Infinity, 0];
  for (let k = 0; k < 3; k++) {
    const [a, b] = [(-half[k] - eye[k]) / to[k], (half[k] - eye[k]) / to[k]].sort((p, q) => p - q);
    if (a > near) [near, axis] = [a, k];
    far = Math.min(far, b);
  }
  if (near > far) return 0;
  return axis !== 2 ? 3 : eye[1] + near * to[1] < 0.02 ? 1 : 2;
}

const outlineOf = (mask) => {
  const clear = signedDistance(mask, width, height);
  return { mask, clear, sdf: clear, box: boundingBox(mask, width, height) };
};
const [truth, parts] = [[], []];
const views = Array.from({ length: count }, (_, i) => {
  const [turn, up] = [((i / (count - 1)) * 130 - 65) * (Math.PI / 180), 0.45];
  const eye = [Math.cos(up) * Math.sin(turn), Math.sin(up), Math.cos(up) * Math.cos(turn)];
  const z = eye.map((v) => -v);
  const x = [Math.cos(turn), 0, -Math.sin(turn)];
  const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
  const R = [...x, ...y, ...z];
  const t = [0, 0, 1];
  const [cx, cy] = [width / 2, height / 2];
  const row = (a, c) => [...a.map((v, k) => focal * v + c * z[k]), c];
  const P = [...row(x, cx), ...row(y, cy), ...z, 1];
  const seen = new Uint8Array(width * height);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) seen[v * width + u] = partAt(eye, z.map((d, k) => d + ((u + 0.5 - cx) / focal) * x[k] + ((v + 0.5 - cy) / focal) * y[k]));
  }
  parts.push(seen);
  truth.push(seen.map((p) => (p ? 1 : 0)));
  const misread = Math.abs(i - (count - 1) / 2) < 3.6;
  return { number: i + 1, width, height, focal, R, t, P, eye, zoom: focal, trusted: true, open: false, misread, ...outlineOf(misread ? seen.map((p) => (p === 1 ? 1 : 0)) : truth[i]) };
});
const same = (a, b) => {
  let [both, any] = [0, 0];
  for (let k = 0; k < a.length; k++) [both, any] = [both + (a[k] && b[k] ? 1 : 0), any + (a[k] || b[k] ? 1 : 0)];
  return both / any;
};
const before = views.map((v, i) => same(v.mask, truth[i]));
const wrong = views.filter((v) => v.misread).length;
assert.ok(wrong === count / 3 && before.filter((s) => s < 0.7).length === wrong, 'a third is misread');

// Known points all over the front of the box.
const spots = Array.from({ length: 600 }, (_, i) => [(((i * 0.618) % 1) * 2 - 1) * half[0], (((i * 0.4142) % 1) * 2 - 1) * half[1], half[2]]);

// Its picture may grow to the whole box, but the box not to the one beside it.
const middle = views[count / 2];
const beside = truth[count / 2].map((m, i) => (m || (i % width > width * 0.75 && i > width * 60 && i < width * 180) ? 1 : 0));
assert.ok(middle.misread && belongs(middle, truth[count / 2], spots), 'the rest of the box belongs to it');
assert.ok(!belongs({ ...middle, mask: truth[count / 2] }, beside, spots), 'the thing beside it does not');
assert.ok(belongs({ ...middle, mask: truth[count / 2] }, beside, []), 'without points nothing can be said');

let looks = 0;
const again = {
  look: async (number, points) => points.map(([px, py]) => {
    looks++;
    const seen = parts[number - 1];
    const part = seen[Math.floor(py * height) * width + Math.floor(px * width)];
    return seen.map((p) => (part && p === part ? 1 : 0));
  }),
  crop: async () => null,
};
await refocus({ views, spots, ball: { min: [-0.6, -0.6, -0.6], max: [0.6, 0.6, 0.6] } }, again, () => {});
const after = views.map((v, i) => same(v.mask, truth[i]));
console.log({ misread: wrong, before: Math.min(...before).toFixed(2), after: Math.min(...after).toFixed(2), looks });
assert.ok(Math.min(...after) > 0.85, 'every outline shows the whole box');
console.log('ok');
