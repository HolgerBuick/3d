// Which pixels show a hand that holds the object. The network only finds 21 joints
// per hand, and also guesses those behind the object. So: near the joints and
// bones, whatever has the colour of this hand.
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17], [0, 9], [0, 13],
];

// Colour without brightness.
const tint = (rgba, i) => {
  const [r, g, b] = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
  const y = 0.3 * r + 0.59 * g + 0.11 * b;
  return [(r - y) * 0.8, (b - y) * 0.7, y];
};

// hands: [[{ x, y }]] with 0..1 of width and height. Returns 1 = hand, or null.
export function handMask(hands, { rgba, width, height }) {
  if (!hands.length) return null;
  const mask = new Uint8Array(width * height);
  for (const joints of hands) {
    const p = joints.map(({ x, y }) => [x * width, y * height]);
    const palm = Math.max(Math.hypot(p[0][0] - p[9][0], p[0][1] - p[9][1]), 1.2 * Math.hypot(p[5][0] - p[17][0], p[5][1] - p[17][1]));
    // The colour most joints agree on; those behind the object show others.
    const samples = [];
    for (const [a, b] of BONES) {
      for (const f of [0.2, 0.5, 0.8]) {
        const x = Math.round(p[a][0] + f * (p[b][0] - p[a][0]));
        const y = Math.round(p[a][1] + f * (p[b][1] - p[a][1]));
        if (x >= 0 && y >= 0 && x < width && y < height) samples.push(tint(rgba, y * width + x));
      }
    }
    if (samples.length < 10) continue;
    const near = (s, t) => Math.hypot(s[0] - t[0], s[1] - t[1]) < 11 && Math.abs(s[2] - t[2]) < 75;
    let skin = null;
    let most = 0;
    for (const s of samples) {
      // Skin is always on the reddish side, whatever its brightness.
      const count = s[0] > 3 && s[1] < 2 ? samples.filter((t) => near(s, t)).length : 0;
      if (count > most) [skin, most] = [s, count];
    }
    if (!skin) continue;
    const members = samples.filter((t) => near(skin, t));
    skin = [0, 1, 2].map((k) => members.reduce((s, t) => s + t[k], 0) / members.length);

    const reach = 0.24 * palm; // generous: fingers are about 0.11 palm lengths thick to either side
    const x0 = Math.max(0, Math.floor(Math.min(...p.map((q) => q[0])) - reach));
    const x1 = Math.min(width - 1, Math.ceil(Math.max(...p.map((q) => q[0])) + reach));
    const y0 = Math.max(0, Math.floor(Math.min(...p.map((q) => q[1])) - reach));
    const y1 = Math.min(height - 1, Math.ceil(Math.max(...p.map((q) => q[1])) + reach));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const i = y * width + x;
        if (mask[i]) continue;
        const t = tint(rgba, i);
        const off = Math.hypot(t[0] - skin[0], t[1] - skin[1]);
        if (off > 16 || Math.abs(t[2] - skin[2]) > 95) continue;
        const close = BONES.some(([a, b]) => distance(x, y, p[a], p[b]) < reach) || within(x, y, [0, 5, 9, 13, 17].map((k) => p[k]));
        if (close) mask[i] = 1;
      }
    }
  }
  return tidy(mask, width, height);
}

function distance(x, y, [ax, ay], [bx, by]) {
  const [dx, dy] = [bx - ax, by - ay];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function within(x, y, corners) {
  let inside = false;
  corners.forEach(([ax, ay], k) => {
    const [bx, by] = corners[(k + 1) % corners.length];
    if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
  });
  return inside;
}

// Removes specks, closes gaps and adds a seam: at the edge of a finger, colours mix.
function tidy(mask, width, height) {
  const step = (from, enough) => {
    const to = new Uint8Array(from.length);
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        let n = 0;
        for (const d of [-width - 1, -width, -width + 1, -1, 0, 1, width - 1, width, width + 1]) n += from[i + d];
        to[i] = n >= enough ? 1 : 0;
      }
    }
    return to;
  };
  let out = step(mask, 5);
  out = step(out, 5);
  for (let k = 0; k < 3; k++) out = step(out, 1);
  return out.some(Boolean) ? out : null;
}

// Where the network missed the hand in single photos: skin colour as in the others,
// right beside the object. That is then not taken for background.
// photos: [{ rgba, width, height, hand }], masks: outlines. Changes `hand`.
export function spreadHands(photos, masks) {
  const known = photos.filter((p) => p.hand);
  if (known.length < 3 || known.length < photos.length * 0.25) return;
  const sum = [0, 0, 0];
  let count = 0;
  for (const { hand, rgba } of known) {
    for (let i = 0; i < hand.length; i += 7) {
      if (!hand[i]) continue;
      tint(rgba, i).forEach((v, k) => (sum[k] += v));
      count++;
    }
  }
  const skin = sum.map((v) => v / count);
  photos.forEach((photo, k) => {
    if (photo.hand) return;
    const { rgba, width, height } = photo;
    const object = masks[k];
    // Touching the object, and connected from there.
    const like = (i) => {
      const t = tint(rgba, i);
      return Math.hypot(t[0] - skin[0], t[1] - skin[1]) < 9 && Math.abs(t[2] - skin[2]) < 60;
    };
    const reached = new Uint8Array(object.length);
    let edge = [];
    for (let i = 0; i < object.length; i++) if (object[i]) edge.push(i);
    const reach = Math.sqrt(edge.length) * 0.5;
    for (let step = 0; step < reach && edge.length; step++) {
      const next = [];
      for (const i of edge) {
        const x = i % width;
        for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
          if (j < 0 || j >= object.length || object[j] || reached[j] || !like(j)) continue;
          reached[j] = 1;
          next.push(j);
        }
      }
      edge = next;
    }
    const hand = tidy(reached, width, height);
    if (hand) photo.hand = hand.map((v, i) => (object[i] ? 0 : v));
  });
}
