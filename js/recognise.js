// Finds the object in photos without holding up the app: the work is done in a
// worker, or right here on phones where that does not work.
import * as here from './look.js';

let worker = null;
let unable = false; // this phone cannot do it in a worker
let count = 0;
const waiting = new Map();

function ask(message) {
  if (!worker) {
    worker = new Worker(new URL('./recognise-worker.js', import.meta.url));
    worker.onmessage = ({ data: { id, sure, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(sure);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      const lost = [...waiting.values()];
      waiting.clear();
      worker = null;
      for (const { reject } of lost) reject(new Error('worker failed'));
    };
  }
  const id = ++count;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...message });
  });
}

// See look.js for the result.
export async function recognise({ rgba, width, height }, point) {
  if (!unable) {
    try {
      return await ask({ photo: { rgba, width, height }, point });
    } catch (error) {
      console.warn(error);
      const sure = await here.recognise({ rgba, width, height }, point);
      unable = true; // it works here, so the worker was the problem
      return sure;
    }
  }
  return here.recognise({ rgba, width, height }, point);
}

// Loads everything ahead of the first photo.
export function warmUp() {
  if (!unable) ask({}).catch(() => {}); // recognise() deals with problems
}

// Gives the memory (well over 100 MB) back; it is loaded again when needed.
export async function releaseRecogniser() {
  while (waiting.size) await new Promise((r) => setTimeout(r, 50));
  worker?.terminate();
  worker = null;
  await here.releaseRecogniser();
}
