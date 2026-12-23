// Nonsense outlines must lead to a model or a readable message, never to an
// internal error. Usage: node test/robust.mjs
import assert from 'node:assert/strict';
import { reconstruct } from '../js/reconstruct.js';

let seed = 7;
const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const [width, height] = [240, 320];
const seen = { model: 0, message: 0 };
for (let round = 0; round < 40; round++) {
  const tall = 0.2 + random() * 0.8;
  const low = random();
  const photos = Array.from({ length: 8 }, () => {
    const mask = new Uint8Array(width * height);
    for (let blob = 0; blob < 3; blob++) {
      const [cx, cy] = [width * (0.2 + 0.6 * random()), height * (low * 0.6 + 0.4 * random())];
      const [a, b] = [10 + random() * 120, 10 + random() * 170 * tall];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) if (((x - cx) / a) ** 2 + ((y - cy) / b) ** 2 < 1) mask[y * width + x] = 1;
      }
    }
    const rgba = new Uint8ClampedArray(width * height * 4).fill(99);
    return { width, height, mask, tex: { x: 0, y: 0, scale: 1, width, height, rgba } };
  });
  const elevation = [15, 45, 70][round % 3];
  try {
    await reconstruct([{ photos, first: 1, elevation, elevationSure: round % 2 === 0, fovLong: 67 }], {
      direction: 0, flatTop: false, flatBottom: true, hollow: 0, deepen: true, resolution: 60,
    });
    seen.model++;
  } catch (error) {
    assert.match(error.message, /^(Die Fotos passen nicht|Auf Foto \d+ wurde kein)/);
    seen.message++;
  }
}
console.log('ok', seen);
