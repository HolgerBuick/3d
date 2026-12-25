// A loose piece that no photo shows, below the thing: is it left out of the model,
// and nothing else? Usage: node test/phantom.mjs
import assert from 'node:assert/strict';
import { signedDistance } from '../js/calibrate.js';
import { carve } from '../js/carve.js';
import { toMesh } from '../js/mesh.js';
import { paint } from '../js/texture.js';

const views = photograph(20);
const grid = carve(views, { min: [-0.24, -0.24, -0.24], max: [0.24, 0.24, 0.24] }, 64, () => {});
const whole = paint(toMesh(grid), views, grid);

// A closed block below the thing, where the outlines show nothing.
const [nx, ny, nz] = grid.size;
for (let z = 8; z < nz - 8; z++) for (let y = 3; y < 9; y++) for (let x = 8; x < nx - 8; x++) grid.field[x + nx * (y + ny * z)] = 1;
const blind = views.map((v) => ({ ...v, clear: v.clear.map(() => -1) }));
const lowest = (model) => model.positions.reduce((low, value, i) => (i % 3 === 1 ? Math.min(low, value) : low), Infinity);
const mesh = toMesh(grid);
const low = lowest(mesh);
assert.ok(low < lowest(whole) - 0.04, 'the test block is missing');
// The photos show the thing, but nothing of the block.
const model = paint(mesh, views, grid);
assert.ok(lowest(model) > low + 0.04, 'the unseen block is left in the model');
assert.ok(model.indices.length > 0.9 * whole.indices.length, 'the thing itself is gone');
assert.ok(model.indices.every((i) => i * 3 < model.positions.length), 'broken mesh');
// With no photo showing anything at all, the shape stays as it is.
assert.equal(paint(mesh, blind, grid).indices.length, mesh.indices.length);
console.log('phantom: ok');

// Made-up photos from all round of a box with a smaller one on top.
function photograph(count) {
  const [width, height, focal] = [200, 200, 330];
  const inside = (x, y, z) => (Math.abs(x) < 0.14 && Math.abs(y + 0.04) < 0.06 && Math.abs(z) < 0.08) || (Math.abs(x + 0.05) < 0.06 && Math.abs(y - 0.06) < 0.04 && Math.abs(z) < 0.06);
  const unit = (v) => v.map((x) => x / Math.hypot(...v));
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Array.from({ length: count }, (_, i) => {
    const around = (i / count) * 2 * Math.PI;
    const up = ((20 + 25 * (i % 2)) * Math.PI) / 180;
    const eye = [Math.cos(up) * Math.sin(around), Math.sin(up), Math.cos(up) * Math.cos(around)];
    const forward = unit(eye.map((v) => -v));
    const right = unit(cross(forward, [0, 1, 0]));
    const down = cross(forward, right);
    const R = [...right, ...down, ...forward];
    const t = [-dot(right, eye), -dot(down, eye), -dot(forward, eye)];
    const P = new Float64Array(12);
    for (let k = 0; k < 4; k++) {
      const column = k < 3 ? [R[k], R[3 + k], R[6 + k]] : t;
      P[k] = focal * column[0] + (width / 2) * column[2];
      P[4 + k] = focal * column[1] + (height / 2) * column[2];
      P[8 + k] = column[2];
    }
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const p = v * width + u;
        const d = unit([0, 1, 2].map((k) => forward[k] + (right[k] * (u + 0.5 - width / 2) + down[k] * (v + 0.5 - height / 2)) / focal));
        for (let s = 0.76; s < 1.24 && !mask[p]; s += 0.003) if (inside(...eye.map((e, k) => e + s * d[k]))) mask[p] = 1;
        rgba.set(mask[p] ? [60 + (u % 40) * 4, 90, 180] : [150, 135, 110], p * 4);
      }
    }
    const clear = signedDistance(mask, width, height);
    return { width, height, rgba, mask, clear, sdf: clear, P, eye, zoom: focal, tolerance: 0.5, open: false, tex: { x: 0, y: 0, scale: 1, width, height, rgba } };
  });
}
