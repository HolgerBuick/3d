// Camera and turntable model shared by the reconstruction and the demo renderer.
//
// The phone stays still; the object turns about a vertical axis. World Y is up,
// the camera sits at the origin looking towards -Z, pitched down by `elevation`
// and tilted sideways by `roll` (both in degrees). The turning axis stands at
// (axisX, *, -1): all lengths are measured in units of the horizontal
// camera-to-axis distance, because photos carry no scale. Object coordinates
// have their origin on that axis, at the height where the middle of the picture
// meets it.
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

// Object point (x, y, z) seen in the photo whose turntable angle has sine s and
// cosine c. Positive angles are counter-clockwise seen from above.
// Writes pixel position and depth into out[0..2].
export function project(cam, s, c, x, y, z, out) {
  const wx = c * x + s * z + cam.axisX;
  const wy = y + cam.originY;
  const wz = -s * x + c * z - 1;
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
