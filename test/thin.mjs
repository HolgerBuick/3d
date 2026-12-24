// A thin thing in one colour, turned on a table by uneven steps and laid down differently
// twice: are the cameras found from the outlines? Are bits of the table that stick to an
// outline removed, and is it seen whether the surroundings rest?
// Usage: node test/thin.mjs
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { signedDistance } from '../js/calibrate.js';
import { carve, sweep } from '../js/carve.js';
import { makeCrew } from '../js/crew.js';
import { patterned, work } from '../js/reconstruct.js';
import { boundingBox } from '../js/segment.js';
import { product, rotation } from '../js/sfm/linear.js';
import { byLooks } from '../js/sfm/looks.js';
import { resting } from '../js/sfm/resting.js';
import { trimmed } from '../js/sfm/trim.js';

let common = {};
const answer = ({ name, job, shared }) => {
  common = shared ?? common;
  parentPort.postMessage({ done: work[name]({ ...common, ...job }, () => {}) });
};

function helper() {
  const worker = new Worker(new URL(import.meta.url));
  const self = { postMessage: (m) => worker.postMessage(m), terminate: () => worker.terminate() };
  worker.on('message', (data) => self.onmessage({ data }));
  worker.on('error', () => self.onerror());
  return self;
}

const RAD = Math.PI / 180;
const [width, height, focal] = [120, 160, 126];

// Three bars, a hook with a foot: distance to its surface, Y down.
const bar = (x, y, z, l, h, w) => Math.max(Math.abs(x) - l, Math.abs(y) - h, Math.abs(z) - w);
const hook = (x, y, z) => Math.min(bar(x, y, z, 0.5, 0.07, 0.07), bar(x - 0.43, y, z - 0.17, 0.07, 0.07, 0.24), bar(x + 0.4, y - 0.12, z, 0.1, 0.14, 0.07));

function photograph(R, t) {
  const mask = new Uint8Array(width * height);
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  const at = (c) => hook(...[0, 1, 2].map((m) => R[m] * c[0] + R[3 + m] * c[1] + R[6 + m] * c[2]));
  for (let p = 0; p < mask.length; p++) {
    const d = [((p % width) + 0.5 - width / 2) / focal, (Math.floor(p / width) + 0.5 - height / 2) / focal, 1];
    for (let z = 1.2; z < 2.7; ) {
      const c = d.map((x, m) => x * z - t[m]);
      const s = at(c);
      if (s > 0.004) {
        z += Math.max(0.004, s * 0.8);
        continue;
      }
      const slope = [0, 1, 2].map((m) => at(c.map((x, k) => (k === m ? x + 0.01 : x))) - s);
      const light = 0.55 + 0.45 * Math.max(0, (0.3 * slope[0] - 0.8 * slope[1] - 0.5 * slope[2]) / Math.hypot(...slope));
      mask[p] = 1;
      rgba.set([235 * light, 238 * light, 225 * light], p * 4);
      break;
    }
  }
  return { width, height, focal, mask, rgba, R, box: boundingBox(mask, width, height) };
}

function photos() {
  let turn = 0;
  const list = [];
  for (const [count, lean, over] of [[13, 38, [0, 0, 0]], [11, 45, [0, 0, 90]], [8, 33, [180, 0, 0]]]) {
    for (let k = 0; k < count; k++) {
      turn += 24 + 9 * Math.sin(list.length * 2.3);
      const R = product(product(rotation([lean * RAD, 0, 0]), rotation([0, turn * RAD, 0])), rotation(over.map((a) => a * RAD)));
      list.push(photograph(R, [0.04 * Math.sin(k), 0.04 * Math.cos(2 * k), 1.95 + 0.05 * Math.sin(3 * k)]));
    }
  }
  return list;
}

const flip = (R) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
const angle = (R) => Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) / RAD;

async function cameras() {
  const list = photos();
  let last = 0;
  const found = await byLooks(list, makeCrew(work, helper), (f) => {
    assert.ok(f >= last && f <= 1, `progress goes from ${last} to ${f}`);
    last = f;
  });
  assert.ok(found, 'nothing found');
  const placed = list.flatMap((_, i) => (found.poses[i] ? [i] : []));
  // Compared with the photo that suits most others.
  const right = Math.max(...placed.map((a) => placed.filter((i) => angle(product(product(found.poses[i].R, flip(found.poses[a].R)), flip(product(list[i].R, flip(list[a].R))))) < 20).length));
  console.log(`thin: ${placed.length} of ${list.length} placed, ${right} rightly`);
  assert.ok(right >= 26 && right >= 0.9 * placed.length);
}

// A white disc on wood, in some photos with a piece of the wood in its outline.
function outlines() {
  const list = Array.from({ length: 12 }, (_, n) => {
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const [cx, cy] = [60 + 3 * Math.sin(n), 80 + 3 * Math.cos(n)];
    for (let p = 0; p < mask.length; p++) {
      const [x, y] = [p % width, Math.floor(p / width)];
      const on = Math.hypot(x - cx, y - cy) < 25;
      const stuck = n % 3 === 0 && x > cx && x < cx + 38 && Math.abs(y - cy) < 14;
      mask[p] = on || stuck ? 1 : 0;
      const grain = 14 * Math.sin(y / 3 + Math.sin(x / 9));
      rgba.set(on ? [232, 235, 224] : [120 + grain, 66 + grain / 2, 38 + grain / 3], p * 4);
    }
    return { width, height, mask, rgba, clear: signedDistance(mask, width, height), box: boundingBox(mask, width, height) };
  });
  const clean = trimmed(list);
  const disc = Math.PI * 25 ** 2;
  clean.forEach((mask, n) => {
    if (n % 3) assert.equal(mask, null, 'good outlines stay as they are');
    else assert.ok(Math.abs(mask.reduce((a, b) => a + b, 0) / disc - 1) < 0.06, 'the piece of wood is gone, the disc is not');
  });
}

function surroundings() {
  const view = (way) => (_, n) => {
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let p = 0; p < mask.length; p++) {
      const [x, y] = [(p % width) + (way ? 47 * n : Math.sin(n)), Math.floor(p / width) + (way ? 31 * n : Math.cos(n))];
      mask[p] = Math.hypot((p % width) - 60, Math.floor(p / width) - 80) < 20 ? 1 : 0;
      rgba.fill(110 + 40 * Math.sin(x / 17 + Math.cos(y / 23)) + 35 * Math.sin(y / 13 + x / 41), p * 4, p * 4 + 3);
    }
    return { width, height, mask, rgba, box: boundingBox(mask, width, height) };
  };
  assert.equal(resting(Array.from({ length: 16 }, view(0))), true, 'the camera stayed');
  assert.equal(resting(Array.from({ length: 16 }, view(1))), false, 'somebody walked around');
}

// One wrong outline among twelve must not wipe out a thin rod.
function outvoted() {
  const views = Array.from({ length: 12 }, (_, n) => {
    const [s, c] = [Math.sin(n / 2), Math.cos(n / 2)];
    const mask = new Uint8Array(100 * 100);
    for (let y = 10; y < 90; y++) for (let x = 48; x < 53; x++) mask[y * 100 + x + (n === 5 ? 12 : 0)] = 1;
    return { P: [100 * c + 50 * s, 0, 50 * c - 100 * s, 100, 50 * s, 100, 50 * c, 100, s, 0, c, 2], zoom: 50, sdf: signedDistance(mask, 100, 100), width: 100, height: 100, tolerance: 1, open: false };
  });
  const space = { min: [-0.3, -0.9, -0.3], max: [0.3, 0.9, 0.3] };
  const filled = (forgive) => carve(views, space, 60, () => {}, forgive).field.reduce((n, v) => n + (v > 0.5 ? 1 : 0), 0);
  assert.equal(filled(0), 0);
  assert.ok(filled(1) > 100);
}

// A crumb floating beside a block is swept away, the block and a second large part stay.
function swept() {
  const size = [40, 40, 40];
  const grid = { field: new Float32Array(40 ** 3), size };
  const block = (from, to) => {
    for (let z = from[2]; z < to[2]; z++) for (let y = from[1]; y < to[1]; y++) for (let x = from[0]; x < to[0]; x++) grid.field[x + 40 * (y + 40 * z)] = 1;
  };
  block([5, 5, 5], [15, 15, 15]);
  block([20, 5, 5], [27, 12, 12]);
  block([33, 33, 33], [35, 35, 35]);
  sweep(grid);
  assert.equal(grid.field.reduce((a, b) => a + b, 0), 1000 + 343);
}

// Something evenly white in uneven light has no pattern, print has.
function patterns() {
  const view = (print) => {
    const mask = new Uint8Array(width * height).fill(1);
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let p = 0; p < mask.length; p++) rgba.fill(120 + (p % width) / 2 + (print && ((p % width) >> 2) % 2 ? 60 : 0), p * 4, p * 4 + 3);
    return { width, height, rgba, clear: signedDistance(mask, width, height) };
  };
  assert.equal(patterned([view(false), view(false)]), false);
  assert.equal(patterned([view(true), view(true)]), true);
}

if (!isMainThread) parentPort.on('message', answer);
else {
  outlines();
  surroundings();
  outvoted();
  swept();
  patterns();
  await cameras();
  console.log('ok');
  process.exit(0);
}
