// Recognises the object with a small neural network that runs on the phone
// (MediaPipe "Magic Touch", about 16 MB, loaded on first use), and hands holding it
// with a second one ("Hand Landmarker", 8 MB).
import { handMask } from './hands.js';

let engine = null;
let handEngine = null;

const at = (file) => new URL(`../vendor/vision/${file}`, import.meta.url).href;
const code = () => ({ wasmLoaderPath: at('vision_wasm_internal.js'), wasmBinaryPath: at('vision_wasm_internal.wasm') });

export function loadRecogniser() {
  engine ??= (async () => {
    const { InteractiveSegmenter } = await import('../vendor/vision/vision_bundle.js');
    return InteractiveSegmenter.createFromOptions(
      code(),
      { baseOptions: { modelAssetPath: at('magic_touch.tflite'), delegate: 'CPU' }, outputConfidenceMasks: true, outputCategoryMask: false },
    );
  })();
  engine.catch(() => (engine = null)); // try again next time, e.g. once online
  return engine;
}

function loadHands() {
  handEngine ??= (async () => {
    const { HandLandmarker } = await import('../vendor/vision/vision_bundle.js');
    return HandLandmarker.createFromOptions(code(), {
      baseOptions: { modelAssetPath: at('hand_landmarker.task'), delegate: 'CPU' },
      numHands: 2, minHandDetectionConfidence: 0.3, minHandPresenceConfidence: 0.3,
    });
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

function once(segmenter, image, [x, y]) {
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
  return points.map((at) => once(segmenter, image, at));
}

// How surely each pixel belongs to the thing at `point` (0..1 of width and
// height): 0 = not at all, 255 = certainly.
export async function recognise({ rgba, width, height }, point) {
  const segmenter = await loadRecogniser();
  const image = new ImageData(new Uint8ClampedArray(rgba), width, height);
  const glance = (at) => once(segmenter, image, at);
  const first = glance(point);
  // Large areas of doubt: look again from other places, one of them in the
  // doubtful area itself. What two looks agree on counts.
  let certain = 0;
  let doubtful = 0;
  for (const v of first) {
    if (v > 230) certain++;
    else if (v > 25) doubtful++;
  }
  if (!certain || doubtful < 12 * Math.sqrt(certain) * 0.6) return first;
  const looks = [first, ...places(first, width, height).map(glance)];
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

// Object and, if wanted, the hand holding it.
export async function look(photo, point, hands) {
  const sure = await recognise(photo, point);
  let hand = null;
  if (hands) {
    try {
      hand = await findHands(photo);
    } catch (error) {
      console.warn(error); // offline before the hand network was ever loaded, say
    }
  }
  return { sure, hand };
}
