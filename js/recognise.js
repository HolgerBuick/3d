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
    worker.onmessage = ({ data: { id, found, error } }) => {
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(found);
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

// Returns { sure, hand }, see look.js; hand is null unless `hands` is true and one is
// holding the object.
export async function recognise({ rgba, width, height }, point, hands) {
  const photo = { rgba, width, height };
  if (!unable) {
    try {
      return await ask({ photo, point, hands }).catch((error) => {
        console.warn(error); // often only for a moment
        return ask({ photo, point, hands });
      });
    } catch (error) {
      console.warn(error);
      const found = await here.look(photo, point, hands);
      unable = true; // it works here, so the worker was the problem
      return found;
    }
  }
  return here.look(photo, point, hands);
}

// One plain look at each of several points; returns as many lists of certainties.
export async function lookAgain({ rgba, width, height }, points) {
  const photo = { rgba, width, height };
  return unable ? here.glances(photo, points) : ask({ photo, points });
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
