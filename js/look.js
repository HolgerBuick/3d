// Recognises the object with a small neural network that runs on the phone
// (MediaPipe "Magic Touch", about 16 MB, loaded on first use), and hands holding it
// with a second one ("Hand Landmarker", 8 MB).
import { handMask } from './hands.js';

let engine = null;
let handEngine = null;

const at = (file) => new URL(`../vendor/vision/${file}`, import.meta.url).href;

// Called whenever something has got on: after every look, and while files are loaded,
// then with [megabytes so far, of all].
let sign = () => {};
export const onSign = (tell) => (sign = tell);

const STALLED = 20000; // ms without a single byte

// Fetches a file. A connection that has died must not keep everybody waiting.
async function bring(file) {
  const control = new AbortController();
  let timer = setTimeout(() => control.abort(), STALLED);
  try {
    const response = await fetch(at(file), { signal: control.signal });
    if (!response.ok) throw new Error(`${file}: ${response.status}`);
    const all = Number(response.headers.get('content-length')) || 0;
    const parts = [];
    let size = 0;
    let told = 0;
    for (const reader = response.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(() => control.abort(), STALLED);
      parts.push(value);
      size += value.length;
      if (size - told < 3e5) continue;
      told = size;
      // Packed files are larger than announced.
      await sign([size / 1e6, Math.max(all, size) / 1e6]);
    }
    return new Blob(parts, { type: file.endsWith('.wasm') ? 'application/wasm' : '' });
  } finally {
    clearTimeout(timer);
  }
}

const bytes = async (file) => new Uint8Array(await (await bring(file)).arrayBuffer());

// Runs `make` with the program both networks need.
async function withCode(make) {
  const url = URL.createObjectURL(await bring('vision_wasm_internal.wasm'));
  try {
    return await make({ wasmLoaderPath: at('vision_wasm_internal.js'), wasmBinaryPath: url });
  } finally {
    URL.revokeObjectURL(url);
    await sign([0, 0]); // nothing left to load
  }
}

export function loadRecogniser() {
  engine ??= (async () => {
    const { InteractiveSegmenter } = await import('../vendor/vision/vision_bundle.js');
    const modelAssetBuffer = await bytes('magic_touch.tflite');
    return withCode((code) => InteractiveSegmenter.createFromOptions(
      code,
      { baseOptions: { modelAssetBuffer, delegate: 'CPU' }, outputConfidenceMasks: true, outputCategoryMask: false },
    ));
  })();
  engine.catch(() => (engine = null)); // try again next time, e.g. once online
  return engine;
}

function loadHands() {
  handEngine ??= (async () => {
    const { HandLandmarker } = await import('../vendor/vision/vision_bundle.js');
    const modelAssetBuffer = await bytes('hand_landmarker.task');
    return withCode((code) => HandLandmarker.createFromOptions(code, {
      baseOptions: { modelAssetBuffer, delegate: 'CPU' },
      numHands: 2, minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3,
    }));
  })();
  handEngine.catch(() => (handEngine = null));
  return handEngine;
}

// 1 = hand, or null if there is none.
export async function findHands({ rgba, width, height }) {
  const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
  const { landmarks } = (await loadHands()).detect(image);
  return handMask(landmarks, { rgba, width, height });
}

// Gives its memory (well over 100 MB) back; it is loaded again when needed.
export async function releaseRecogniser() {
  const old = [engine, handEngine];
  engine = handEngine = null;
  for (const e of old) await e?.then((it) => it.close()).catch(() => {});
}

async function once(segmenter, image, [x, y]) {
  await sign();
  const result = segmenter.segment(image, { keypoint: { x, y } });
  try {
    return Uint8Array.from(result.confidenceMasks[0].getAsFloat32Array(), (v) => Math.max(0, Math.min(255, Math.round(v * 255))));
  } finally {
    result.close?.();
  }
}

// One plain look at each of several points; whoever asks picks the best.
export async function glances({ rgba, width, height }, points) {
  const segmenter = await loadRecogniser();
  const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
  const found = [];
  for (const at of points) found.push(await once(segmenter, image, at));
  return found;
}

const PATIENCE = 12000; // ms for one photo on slow phones
const UNSURE = 0.65; // share of clear pixels; well recognised things have 0.8 and more

// The same look at a part of the photo only: small things are seen far better enlarged.
// centre, at: 0..1 of the photo, size: of its shorter side. Nothing is found outside.
async function closer(segmenter, { rgba, width, height }, centre, size, at) {
  const side = Math.round(Math.min(width, height) * Math.min(1, size));
  const [x0, y0] = [[centre[0], width], [centre[1], height]].map(([c, all]) => Math.max(0, Math.min(all - side, Math.round(c * all - side / 2))));
  const part = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) part.set(rgba.subarray(((y0 + y) * width + x0) * 4, ((y0 + y) * width + x0 + side) * 4), y * side * 4);
  const found = await once(segmenter, new ImageData(part, side, side), [(at[0] * width - x0) / side, (at[1] * height - y0) / side]);
  const sure = new Uint8Array(width * height);
  for (let y = 0; y < side; y++) sure.set(found.subarray(y * side, (y + 1) * side), (y0 + y) * width + x0);
  return { sure, ...extent(found, side, side), share: extent(sure, width, height).share };
}

// How surely each pixel belongs to the thing at `point` (0..1 of width and
// height): 0 = not at all, 255 = certainly.
export async function recognise(photo, point) {
  const { rgba, width, height } = photo;
  const segmenter = await loadRecogniser();
  const started = performance.now();
  const found = await several(segmenter, photo, point);
  // The table instead of the thing on it: it lies elsewhere, or is too small to be seen
  // from afar. Look closely at whatever stands out and take what is a thing of its own.
  // The same if it is far from sure, as with a patch of light beside the thing.
  const { share, edge, crisp } = extent(found, width, height);
  const lost = edge > 0.5 || (edge > 0.2 && share > 0.4 && crisp < 0.75);
  if (lost || crisp < UNSURE) {
    let best = null;
    for (const at of standouts(rgba, width, height).slice(0, 5)) {
      for (const size of [0.7, 0.5]) {
        const one = await closer(segmenter, photo, at, size, at);
        if (one.share < 0.002 || one.edge > 0.03) continue;
        one.value = one.crisp * Math.min(1, one.share / 0.01) * Math.exp(-Math.hypot(at[0] - point[0], at[1] - point[1]));
        if (!best || one.value > best.value) best = one;
      }
      if (best && (best.value > 0.88 || performance.now() - started > PATIENCE)) break;
    }
    if (best && (lost || best.value > crisp + 0.15)) return best.sure;
    if (lost) return found;
  }
  return nearer(segmenter, photo, found);
}

// Looks at a small thing once more, enlarged. That counts if it is the same thing with a
// clearer outline.
async function nearer(segmenter, photo, found) {
  const { width, height } = photo;
  let [x0, y0, x1, y1] = [width, height, 0, 0];
  let inside = 0;
  for (let p = 0; p < found.length; p++) {
    if (found[p] <= 128) continue;
    const [x, y] = [p % width, (p / width) | 0];
    inside++;
    [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  const size = (1.5 * Math.max(x1 - x0, y1 - y0)) / Math.min(width, height);
  if (!inside || size > 0.8) return found;
  // The place furthest inside.
  let [at, most] = [null, 0];
  for (let y = y0; y <= y1; y += 3) {
    for (let x = x0; x <= x1; x += 3) {
      if (found[y * width + x] < 230) continue;
      let r = 1;
      while (r < 40 && [[r, 0], [-r, 0], [0, r], [0, -r]].every(([a, b]) => (found[(y + b) * width + x + a] ?? 0) > 128)) r++;
      if (r > most) [at, most] = [[(x + 0.5) / width, (y + 0.5) / height], r];
    }
  }
  if (!at) return found;
  const near = await closer(segmenter, photo, [(x0 + x1) / 2 / width, (y0 + y1) / 2 / height], Math.max(0.3, size), at);
  let both = 0;
  let either = 0;
  for (let p = 0; p < found.length; p++) {
    const [a, b] = [found[p] > 128, near.sure[p] > 128];
    if (a && b) both++;
    if (a || b) either++;
  }
  return both > 0.6 * either && near.edge < 0.02 && near.crisp > extent(found, width, height).crisp ? near.sure : found;
}

// One look, and more of them where that leaves doubts.
async function several(segmenter, { rgba, width, height }, point) {
  const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
  const glance = (at) => once(segmenter, image, at);
  const first = await glance(point);
  // Large areas of doubt: look again from other places, one of them in the
  // doubtful area itself. What two looks agree on counts.
  let certain = 0;
  let doubtful = 0;
  for (const v of first) {
    if (v > 230) certain++;
    else if (v > 25) doubtful++;
  }
  if (!certain || doubtful < 12 * Math.sqrt(certain) * 0.6) return first;
  const looks = [first];
  for (const at of places(first, width, height)) looks.push(await glance(at));
  if (looks.length < 3) return first;
  return first.map((_, i) => {
    let best = 0;
    let next = 0;
    for (const l of looks) {
      if (l[i] > best) {
        next = best;
        best = l[i];
      } else if (l[i] > next) next = l[i];
    }
    return next;
  });
}

// How much of the photo and of its edge something takes up, and how clear its outline is.
export function extent(sure, width, height) {
  let [inside, clear, some, edge] = [0, 0, 0, 0];
  for (let p = 0; p < sure.length; p++) {
    if (sure[p] > 50) some++;
    if (sure[p] > 200) clear++;
    if (sure[p] <= 128) continue;
    inside++;
    const x = p % width;
    if (!x || x === width - 1 || p < width || p >= sure.length - width) edge++;
  }
  return { share: inside / sure.length, edge: edge / (2 * (width + height) - 4), crisp: clear / Math.max(1, some) };
}

// Up to eight places (0..1) that differ most from what is around them, the best first.
export function standouts(rgba, width, height) {
  const cell = Math.max(1, Math.round(Math.max(width, height) / 64));
  const [w, h] = [Math.floor(width / cell), Math.floor(height / cell)];
  const colour = [0, 1, 2].map((k) => {
    const list = new Float32Array(w * h);
    for (let y = 0; y < h * cell; y++) for (let x = 0; x < w * cell; x++) list[((y / cell) | 0) * w + ((x / cell) | 0)] += rgba[(y * width + x) * 4 + k] / cell ** 2;
    return list;
  });
  const middle = (list) => list.sort((a, b) => a - b)[list.length >> 1];
  const found = [];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let off = 0;
      for (const list of colour) {
        const around = [];
        for (let k = 0; k < 24; k++) {
          const r = k % 2 ? 9 : 14;
          const [a, b] = [Math.round(x + r * Math.cos(k * 0.2618)), Math.round(y + r * Math.sin(k * 0.2618))];
          if (a >= 0 && b >= 0 && a < w && b < h) around.push(list[b * w + a]);
        }
        off += Math.abs(list[y * w + x] - middle(around));
      }
      found.push({ x, y, off });
    }
  }
  found.sort((a, b) => b.off - a.off);
  const best = [];
  for (const one of found) {
    if (best.length === 8 || one.off < 30) break;
    if (best.every((o) => Math.hypot(o.x - one.x, o.y - one.y) > 5)) best.push(one);
  }
  return best.map(({ x, y }) => [((x + 0.5) * cell) / width, ((y + 0.5) * cell) / height]);
}

// The middle of the doubt, and two spots well inside the object, one in each half
// of its longer side.
function places(sure, width, height) {
  const all = [];
  for (let p = 0; p < sure.length; p++) if (sure[p] > 230) all.push([p % width, (p / width) | 0]);
  const range = (k) => all.reduce(([lo, hi], q) => [Math.min(lo, q[k]), Math.max(hi, q[k])], [Infinity, -Infinity]);
  const [x, y] = [range(0), range(1)];
  const along = x[1] - x[0] > y[1] - y[0] ? 0 : 1;
  const [lo, hi] = along ? y : x;
  let doubt = null;
  let most = 0;
  const r = 6;
  for (let cy = r; cy < height - r; cy += 4) {
    for (let cx = r; cx < width - r; cx += 4) {
      let sum = 0;
      for (let dy = -r; dy <= r; dy += 2) {
        for (let dx = -r; dx <= r; dx += 2) {
          const v = sure[(cy + dy) * width + cx + dx];
          if (v > 25 && v <= 230) sum++;
        }
      }
      if (sum > most) {
        most = sum;
        doubt = [(cx + 0.5) / width, (cy + 0.5) / height];
      }
    }
  }
  const inside = [0.25, 0.75].flatMap((share) => {
    const at = Math.round(lo + share * (hi - lo));
    const across = all.filter((q) => q[along] === at).map((q) => q[1 - along]).sort((a, b) => a - b);
    if (!across.length) return [];
    const middle = across[Math.floor(across.length * 0.6)];
    const spot = along ? [middle, at] : [at, middle];
    return [[(spot[0] + 0.5) / width, (spot[1] + 0.5) / height]];
  });
  return doubt ? [doubt, ...inside] : inside;
}

let handsAgain = 0;

// Object and, if wanted, the hand holding it.
export async function look(photo, point, hands) {
  const sure = await recognise(photo, point);
  let hand = null;
  if (hands && performance.now() > handsAgain) {
    await sign();
    try {
      hand = await findHands(photo);
    } catch (error) {
      handsAgain = performance.now() + 120000; // not the same wait with every photo
      console.warn(error); // offline before the hand network was ever loaded, say
    }
  }
  return { sure, hand };
}
