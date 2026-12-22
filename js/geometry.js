// Camera and turntable model shared by the reconstruction and the demo renderer.
//
// The phone stays still; the object turns about a vertical axis. World Y is up,
// the camera sits at the origin looking towards -Z, pitched down by `elevation`.
// The turning axis stands at (axisX, *, -1): all lengths are measured in units
// of the horizontal camera-to-axis distance, because photos carry no scale.
// Object coordinates have their origin on that axis, at the height where the
// middle of the picture meets it.

export function makeCamera({ width, height, fovLong, elevation, axisU }) {
  const focal = Math.max(width, height) / 2 / Math.tan((fovLong * Math.PI) / 360);
  const e = (elevation * Math.PI) / 180;
  const cam = {
    width,
    height,
    focal,
    cx: width / 2,
    cy: height / 2,
    sin: Math.sin(e),
    cos: Math.cos(e),
    originY: -Math.tan(e),
  };
  cam.axisX = (((axisU ?? cam.cx) - cam.cx) / focal) / cam.cos;
  return cam;
}

// Turntable angle of photo i out of n. Positive = counter-clockwise seen from above.
export function viewAngle(i, n, direction = 1) {
  return (direction * 2 * Math.PI * i) / n;
}

// Object point (x, y, z) seen in the photo taken at turntable angle (s, c).
// Writes pixel position and depth into out[0..2].
export function project(cam, s, c, x, y, z, out) {
  const wx = c * x + s * z + cam.axisX;
  const wy = y + cam.originY;
  const wz = -s * x + c * z - 1;
  const depth = -cam.sin * wy - cam.cos * wz;
  const down = -cam.cos * wy + cam.sin * wz;
  out[0] = cam.cx + (cam.focal * wx) / depth;
  out[1] = cam.cy + (cam.focal * down) / depth;
  out[2] = depth;
  return out;
}

// Height (object coordinates) at which the ray through image row v meets the axis.
export function axisHeightAtRow(cam, v) {
  const t = (v - cam.cy) / cam.focal;
  const s = 1 / (cam.cos - t * cam.sin);
  return s * (-cam.sin - t * cam.cos) - cam.originY;
}
