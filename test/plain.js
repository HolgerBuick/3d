// Photos of a thing without any pattern, in two plain colours, turned unevenly on a table
// and laid on its side for the last ones. With the true rotations R.
import { boundingBox } from '../js/segment.js';
import { product, rotation } from '../js/sfm/linear.js';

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

export function plainPhotos(count = 22, over = 15) {
  let turn = 0;
  const ways = Array.from({ length: count }, (_, k) => ({ turn: (turn += 24 + 9 * Math.sin(k * 2.3)), lean: 42 + 6 * Math.sin(k), over: k > over ? 90 : 0 }));
  return ways.map(photograph).map((p) => ({ ...p, box: boundingBox(p.mask, width, height) }));
}
