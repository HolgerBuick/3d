// Outlines of a mug with a handle, some of them wrong, and of a box: is the mug found,
// with the right shape and its handle, and the box left alone? Is glass told from
// painted ware? Do the three looks make valid files? Usage: node test/round.mjs
import assert from 'node:assert/strict';
import { apply, eyePosition, makeCamera, photoMatrix, ray } from '../js/geometry.js';
import { signedDistance } from '../js/calibrate.js';
import { clearness, empty, handle, isRound, roomFor, shape, turnedBody } from '../js/round.js';
import { lookOf, toGlb, withLook } from '../js/glb.js';

const [width, height, n] = [240, 200, 18];
const cam = makeCamera({ width, height, fovLong: 37, elevation: 22, axisU: width / 2 });
const [low, high] = [-0.12, 0.12];
const wall = (y) => 0.1 + 0.12 * (y - low);
const grip = { angle: 1, from: -0.07, to: 0.07, out: 0.075 };
const mug = (x, y, z) => {
  if (y < low || y > high) return false;
  if (Math.hypot(x, z) < wall(y)) return true;
  const [c, s] = [Math.cos(grip.angle), Math.sin(grip.angle)];
  const r = x * c + z * s;
  if (y < grip.from || y > grip.to || Math.abs(x * s - z * c) > 0.012 || r < 0 || r > wall(y) + grip.out) return false;
  return y < grip.from + 0.022 || y > grip.to - 0.022 || r > wall(y) + grip.out - 0.022; // a bow, not a plate
};
const box = (x, y, z) => Math.abs(x) < 0.15 && Math.abs(z) < 0.07 && y > low && y < high;

function photograph(inside, { glass = false, wrong = [] } = {}) {
  return Array.from({ length: n }, (_, i) => {
    const angle = (2 * Math.PI * i) / n;
    const [s, c] = [Math.sin(angle), Math.cos(angle)];
    const eye = eyePosition(cam, [s, c]);
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const d = [0, 0];
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const p = v * width + u;
        ray(cam, u + 0.5, v + 0.5, d);
        const dir = [c * d[0] + s, d[1], s * d[0] - c];
        for (let t = 0.7; t < 1.3 && !mask[p]; t += 0.004) if (inside(...eye.map((e, k) => e + t * dir[k]))) mask[p] = 1;
        // What stands behind it: something else in every photo.
        const behind = 128 + 90 * Math.sin(u / 60 + i * 2.4) * Math.cos(v / 45 + i);
        rgba.fill(mask[p] ? (glass ? 0.7 * behind + 40 : 128 + 60 * Math.sin(u / 9 + i * 5)) : behind, p * 4, p * 4 + 3);
        // A wrong outline: a second thing beside it, or half of it missing.
        if (wrong.includes(i)) mask[p] = i % 2 ? mask[p] & (v > height / 2) : mask[p] | (u < 60 && v > 60);
      }
    }
    const sdf = signedDistance(mask, width, height);
    return { width, height, rgba, sdf, clear: sdf, P: photoMatrix(cam, [s, c]), eye };
  });
}

const reach = 0.3;
const views = photograph(mug, { wrong: [2, 7, 11] });
const q = apply(views[0].P, 0, 0, 0, [0, 0, 0]);
assert.ok(Math.abs(q[0] - width / 2) < 1 && q[1] > 60 && q[1] < 140, 'test photos do not show the middle');
const body = turnedBody(views, reach);
assert.ok(isRound(body, n, 360), `mug not recognised as round: ${JSON.stringify({ ...body, heights: 0, radii: 0, shadows: 0 })}`);
const middle = [0, 0.05, -0.05].map((y) => {
  const k = body.heights.findIndex((h) => h > y);
  return [body.radii[k], wall(y)];
});
for (const [found, true_] of middle) assert.ok(Math.abs(found - true_) < 0.006, `radius ${found} instead of ${true_}`);

const step = 0.006;
const side = 80;
const grid = () => ({ field: new Float32Array(side ** 3), size: [side, side, side], origin: [-0.24, -0.24, -0.24], step });
const value = ({ field }, x, y, z) => field[[z, y, x].reduce((sum, c) => sum * side + Math.round((c + 0.24) / step), 0)];
const solid = grid();
const found = handle(body, views);
assert.ok(found, 'handle not found');
const tight = { min: [-0.15, low, -0.15], max: [0.15, high, 0.15] };
const room = roomFor(found, body, tight);
const tip = [0, 1].map((k) => [Math.cos, Math.sin][k](grip.angle) * (wall(0) + grip.out));
assert.ok(room.max[0] >= tip[0] - 0.005 && room.max[2] >= tip[1] - 0.005 && room.max[2] < tip[1] + 0.06, `no room for the handle: ${JSON.stringify(room)}`);
assert.deepEqual(room.min, tight.min);
shape(body, solid, views, found);
const at = (r, angle) => [r * Math.cos(angle), 0, r * Math.sin(angle)];
assert.ok(value(solid, ...at(wall(0) + 0.064, grip.angle)) > 0.5, 'handle missing');
for (const off of [1.5, 3, 4.5]) assert.ok(value(solid, ...at(wall(0) + 0.03, grip.angle + off)) < 0.5, 'something sticks out where nothing is');
empty(body, solid);
assert.ok(value(solid, 0, 0.05, 0) < 0.5, 'inside not empty');
assert.ok(value(solid, ...at(wall(0) - 0.006, 3)) > 0.5, 'wall missing');

const crate = turnedBody(photograph(box), reach);
assert.ok(!isRound(crate, n, 360), 'box taken for round');

const painted = clearness(body, views);
const glass = clearness(body, photograph(mug, { glass: true }));
assert.ok(painted < 0.35 && glass > 0.35, `see-through: glass ${glass}, painted ${painted}`);

const model = { positions: new Float32Array(9).map((_, i) => i % 4), normals: new Float32Array(9), uvs: new Float32Array(6), indices: new Uint32Array([0, 1, 2]), steady: new Uint8Array(3) };
const file = toGlb(model, new Uint8Array([1, 2, 3]));
for (const look of ['glass', 'shine', 'photo']) {
  const other = withLook(file, look);
  assert.equal(lookOf(other), look);
  assert.equal(new DataView(other.buffer).getUint32(8, true), other.length);
  assert.equal(other.length % 4, 0);
}
assert.deepEqual(withLook(withLook(file, 'glass'), 'photo'), file);
assert.equal(lookOf(new Uint8Array(40)), null);
console.log(`round: off ${body.off.toFixed(3)}, box off ${crate?.off.toFixed(3)}, see-through: glass ${glass.toFixed(2)}, painted ${painted.toFixed(2)}`);
