// Photographs a speckled cylinder, once solid and once with a pit in its top, and
// checks that the pit, invisible in any outline, is found and nothing else is
// taken away. Usage: node test/depth.mjs
import assert from 'node:assert/strict';
import { makeCamera, eyePosition, ray } from '../js/geometry.js';
import { reconstruct } from '../js/reconstruct.js';

const [width, height, n] = [220, 170, 24];
const radius = 0.2;
const tall = 0.14;
const pit = { radius: 0.13, depth: 0.09 };
const cam = makeCamera({ width, height, fovLong: 37, elevation: 38, axisU: width / 2 });
const top = 0.07;

// Smooth random pattern in space.
const hash = (x, y, z) => {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
const noise = (x, y, z) => {
  const [a, b, c] = [x, y, z].map(Math.floor);
  const [f, g, h] = [x - a, y - b, z - c].map((t) => t * t * (3 - 2 * t));
  let sum = 0;
  for (let k = 0; k < 8; k++) {
    const [i, j, l] = [k & 1, (k >> 1) & 1, k >> 2];
    sum += hash(a + i, b + j, c + l) * (i ? f : 1 - f) * (j ? g : 1 - g) * (l ? h : 1 - h);
  }
  return sum;
};

function photograph(hollow) {
  const inside = (x, y, z) => {
    const r = Math.hypot(x, z);
    return r < radius && y < top && y > top - tall && !(hollow && r < pit.radius && y > top - pit.depth);
  };
  return Array.from({ length: n }, (_, i) => {
    const angle = (2 * Math.PI * i) / n;
    const [s, c] = [Math.sin(angle), Math.cos(angle)];
    const eye = eyePosition(cam, [s, c]);
    const mask = new Uint8Array(width * height);
    const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
    const d = [0, 0];
    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        ray(cam, u + 0.5, v + 0.5, d);
        const dir = [c * d[0] + s, d[1], s * d[0] - c];
        for (let t = 0.75; t < 1.25; t += 0.003) {
          const x = eye[0] + t * dir[0];
          const y = eye[1] + t * dir[1];
          const z = eye[2] + t * dir[2];
          if (!inside(x, y, z)) continue;
          const p = v * width + u;
          mask[p] = 1;
          const fine = noise(x * 60 + 50, y * 60 + 50, z * 60 + 50);
          const coarse = noise(x * 20 + 90, y * 20 + 90, z * 20 + 90);
          rgba[p * 4] = 40 + 200 * fine;
          rgba[p * 4 + 1] = 40 + 200 * coarse;
          rgba[p * 4 + 2] = 40 + 100 * (fine + coarse);
          break;
        }
      }
    }
    return { width, height, mask, tex: { x: 0, y: 0, scale: 1, width, height, rgba } };
  });
}

// Volume in cylinders of the true size.
function volume({ positions: p, indices }) {
  let sum = 0;
  let wide = 0;
  for (let i = 0; i < p.length; i += 3) wide = Math.max(wide, Math.hypot(p[i], p[i + 2]));
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t] * 3, indices[t + 1] * 3, indices[t + 2] * 3];
    sum += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
  }
  return Math.abs(sum) / 6 / (wide / radius) ** 3 / (Math.PI * radius ** 2 * tall);
}

const build = async (hollow) =>
  volume(await reconstruct([{ photos: photograph(hollow), first: 1, elevation: 38, elevationSure: true, fovLong: 37 }], {
    direction: 1, flatTop: true, flatBottom: true, hollow: 0, deepen: true, resolution: 90,
  }));
const solid = await build(false);
const pitted = await build(true);
const truth = (pit.radius ** 2 * pit.depth) / (radius ** 2 * tall);
console.log({ solid, pitted, missing: 1 - pitted / solid, truth });
assert.ok(solid > 0.9 && solid < 1.12, 'solid body stays whole');
assert.ok(Math.abs(1 - pitted / solid - truth) < 0.1, 'pit found');
console.log('ok');
