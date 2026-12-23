// Camera and turntable model shared by the reconstruction and the demo renderer.
//
// The phone stays still; the object turns about a vertical axis. World Y is up,
// the camera sits at the origin looking towards -Z, pitched down by `elevation`
// and tilted sideways by `roll` (both in degrees). The turning axis stands at
// (axisX, *, -1): all lengths are measured in units of the horizontal
// camera-to-axis distance, because photos carry no scale. Object coordinates
// have their origin on that axis, at the height where the middle of the picture
// meets it.
//
// A photo's place on the turntable is [sine, cosine, slipX, slipZ]: its angle and
// how far the plate has slid across the table, sideways and towards the camera.
const RAD = Math.PI / 180;

export function makeCamera({ width, height, fovLong, elevation, axisU, roll = 0 }) {
  const focal = Math.max(width, height) / 2 / Math.tan((fovLong * RAD) / 2);
  const e = elevation * RAD;
  const cam = {
    focal,
    cx: width / 2,
    cy: height / 2,
    sin: Math.sin(e),
    cos: Math.cos(e),
    rollSin: Math.sin(roll * RAD),
    rollCos: Math.cos(roll * RAD),
    originY: -Math.tan(e),
  };
  cam.axisX = ((axisU ?? cam.cx) - cam.cx) / focal / cam.cos;
  return cam;
}

// Object point (x, y, z) seen in the photo with the given place. Positive angles are counter-clockwise seen from above.
// Writes pixel position and depth into out[0..2].
export function project(cam, [s, c, slipX = 0, slipZ = 0], x, y, z, out) {
  const wx = c * x + s * z + cam.axisX + slipX;
  const wy = y + cam.originY;
  const wz = -s * x + c * z - 1 + slipZ;
  const depth = -cam.sin * wy - cam.cos * wz;
  const du = (cam.focal * wx) / depth;
  const dv = (cam.focal * (cam.sin * wz - cam.cos * wy)) / depth;
  out[0] = cam.cx + cam.rollCos * du - cam.rollSin * dv;
  out[1] = cam.cy + cam.rollSin * du + cam.rollCos * dv;
  out[2] = depth;
  return out;
}

// World direction of the ray through pixel (u, v), scaled so that its Z is -1.
export function ray(cam, u, v, out) {
  const a = (u - cam.cx) / cam.focal;
  const b = (v - cam.cy) / cam.focal;
  const du = cam.rollCos * a + cam.rollSin * b;
  const dv = cam.rollCos * b - cam.rollSin * a;
  const back = cam.cos - dv * cam.sin;
  out[0] = du / back;
  out[1] = (-cam.sin - dv * cam.cos) / back;
  return out;
}

// Height (object coordinates) at which the ray through image row v meets the axis.
export function axisHeightAtRow(cam, v) {
  return ray(cam, cam.cx, v, [0, 0])[1] - cam.originY;
}

// 3x4 projection matrix (row by row) and camera position for one photo, in
// object coordinates. `pose` places this round of photos in the coordinates of
// the first round: X_first = scale * turn(phi) * X + shift.
export const SAME = { scale: 1, phi: 0, shift: [0, 0, 0] };

export function toFirst({ scale, phi, shift }, [x, y, z]) {
  const s = Math.sin(phi) * scale;
  const c = Math.cos(phi) * scale;
  return [c * x + s * z + shift[0], scale * y + shift[1], -s * x + c * z + shift[2]];
}

export function fromFirst({ scale, phi, shift }, [x, y, z]) {
  const s = Math.sin(phi) / scale;
  const c = Math.cos(phi) / scale;
  const dx = x - shift[0];
  const dz = z - shift[2];
  return [c * dx - s * dz, (y - shift[1]) / scale, s * dx + c * dz];
}

export function photoMatrix(cam, place, pose = SAME) {
  const out = [0, 0, 0];
  const at = (point) => {
    project(cam, place, ...fromFirst(pose, point), out);
    return [out[0] * out[2], out[1] * out[2], out[2]];
  };
  const zero = at([0, 0, 0]);
  const axes = [at([1, 0, 0]), at([0, 1, 0]), at([0, 0, 1])];
  const P = new Float64Array(12);
  for (let row = 0; row < 3; row++) {
    for (let k = 0; k < 3; k++) P[row * 4 + k] = axes[k][row] - zero[row];
    P[row * 4 + 3] = zero[row];
  }
  return P;
}

// Same result as project(), from the matrix.
export function apply(P, x, y, z, out) {
  const w = P[8] * x + P[9] * y + P[10] * z + P[11];
  out[0] = (P[0] * x + P[1] * y + P[2] * z + P[3]) / w;
  out[1] = (P[4] * x + P[5] * y + P[6] * z + P[7]) / w;
  out[2] = w;
  return out;
}

export function eyePosition(cam, place) {
  return onRay(cam, place, [0, 0], 0);
}

// Object coordinates of the point at distance t along a ray() of a photo.
export function onRay(cam, [s, c, slipX = 0, slipZ = 0], direction, t) {
  const wx = direction[0] * t - cam.axisX - slipX;
  const wz = 1 - t - slipZ;
  return [c * wx - s * wz, direction[1] * t - cam.originY, s * wx + c * wz];
}
