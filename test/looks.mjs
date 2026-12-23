// A thing without any pattern, in two plain colours, turned unevenly on a table and laid
// on its side for the last photos: are the cameras found from outlines and colours
// alone, and is nothing claimed about photos that do not belong together?
// Usage: node test/looks.mjs
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { makeCrew } from '../js/crew.js';
import { product, rotation } from '../js/sfm/linear.js';
import { byLooks } from '../js/sfm/looks.js';
import { work } from '../js/reconstruct.js';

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

// An angular thing: a red block with a step in it and a larger blue lid. Y down.
const colourAt = (x, y, z) => {
  if (y > -0.32 && y < -0.14 && Math.abs(x) < 0.5 && Math.abs(z) < 0.36) return x > 0.22 && z > 0.1 ? 0 : [30, 170, 190];
  if (y >= -0.14 && y < 0.32 && Math.abs(x) < 0.42 && Math.abs(z) < 0.28) return x < -0.1 && y > 0.1 ? 0 : [190, 25, 40];
  return 0;
};

// turn: around the upright axis, lean: from how far above, over: laid on its side.
function photograph({ turn, lean, over = 0 }, k) {
  const R = product(product(rotation([lean * RAD, 0, 0]), rotation([0, turn * RAD, 0])), rotation([0, 0, over * RAD]));
  const t = [0.08 * Math.sin(k), 0.08 * Math.cos(2 * k), 2.3 + 0.1 * Math.sin(3 * k)];
  const mask = new Uint8Array(width * height);
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let v = 0; v < height; v++) {
    for (let u = 0; u < width; u++) {
      const d = [(u + 0.5 - width / 2) / focal, (v + 0.5 - height / 2) / focal, 1];
      for (let z = 1.5; z < 3.1; z += 0.012) {
        const c = d.map((x, m) => x * z - t[m]);
        const colour = colourAt(...[0, 1, 2].map((m) => R[m] * c[0] + R[3 + m] * c[1] + R[6 + m] * c[2]));
        if (!colour) continue;
        const p = v * width + u;
        mask[p] = 1;
        for (let m = 0; m < 3; m++) rgba[p * 4 + m] = colour[m];
        break;
      }
    }
  }
  return { width, height, focal, mask, rgba, R };
}

if (!isMainThread) parentPort.on('message', answer);
else {
  const { boundingBox } = await import('../js/segment.js');
  let turn = 0;
  const ways = Array.from({ length: 22 }, (_, k) => ({ turn: (turn += 24 + 9 * Math.sin(k * 2.3)), lean: 42 + 6 * Math.sin(k), over: k > 15 ? 90 : 0 }));
  const photos = ways.map(photograph).map((p) => ({ ...p, box: boundingBox(p.mask, width, height) }));
  const crew = makeCrew(work, helper);
  const start = performance.now();
  let last = 0;
  const found = await byLooks(photos, crew, (f) => {
    assert.ok(f >= last - 1e-9 && f <= 1, `progress goes from ${last} to ${f}`);
    last = f;
  });
  assert.ok(found, 'nothing found');
  // How far the angles between the photos are off.
  const flip = (R) => [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]];
  const angle = (R) => Math.acos(Math.max(-1, Math.min(1, (R[0] + R[4] + R[8] - 1) / 2))) / RAD;
  const first = found.poses.findIndex(Boolean);
  const off = found.poses.flatMap((p, i) => (p && i !== first ? [angle(product(product(p.R, flip(found.poses[first].R)), flip(product(photos[i].R, flip(photos[first].R)))))] : []));
  const right = off.filter((a) => a < 15).length + 1;
  console.log(`looks: ${off.length + 1} of ${photos.length} placed, ${right} rightly, off by ${off.sort((a, b) => a - b)[off.length >> 1].toFixed(1)}°, ${((performance.now() - start) / 1000).toFixed(0)} s`);
  assert.ok(right >= 14, 'too few photos placed rightly');
  assert.ok(right >= 0.85 * (off.length + 1), 'too many photos placed wrongly');
  process.exit(0);
}
