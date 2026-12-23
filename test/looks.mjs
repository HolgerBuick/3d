// A thing without any pattern, in two plain colours, turned unevenly on a table and laid
// on its side for the last photos: are the cameras found from outlines and colours
// alone, and is nothing claimed about photos that do not belong together?
// Usage: node test/looks.mjs
import assert from 'node:assert/strict';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { makeCrew } from '../js/crew.js';
import { product } from '../js/sfm/linear.js';
import { byLooks } from '../js/sfm/looks.js';
import { work } from '../js/reconstruct.js';
import { plainPhotos } from './plain.js';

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

if (!isMainThread) parentPort.on('message', answer);
else {
  const photos = plainPhotos();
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
