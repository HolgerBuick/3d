// Finds the object in photos without holding up the app: the work is done in a
// worker, or right here on phones where that does not work.
import * as here from './look.js';

const SILENT = 30; // seconds without any sign of life: the worker is stuck

let worker = null;
let unable = false; // this phone cannot do it in a worker
let count = 0;
const waiting = new Map();
let quiet = 0;
let guard = 0;
let loading = () => {};

// Calls back with the megabytes loaded and to load while the recognition is fetched.
export const onLoading = (tell) => (loading = tell);

// Gives up on everything the worker was asked, and on the worker.
function drop(message, why) {
  const lost = [...waiting.values()];
  waiting.clear();
  worker?.terminate();
  worker = null;
  clearInterval(guard);
  guard = 0;
  for (const { reject } of lost) reject(Object.assign(new Error(message), why));
}

// Stops at once, whatever is going on. What was asked for fails with `abandoned`.
export const abandon = () => drop('abandoned', { abandoned: true });

function ask(message) {
  if (!worker) {
    worker = new Worker(new URL('./recognise-worker.js', import.meta.url));
    worker.onmessage = ({ data: { id, found, error, alive, loaded } }) => {
      quiet = 0;
      if (loaded) loading(...loaded);
      if (alive) return;
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error));
      else resolve(found);
    };
    worker.onerror = (event) => {
      event.preventDefault?.();
      drop('worker failed');
    };
  }
  if (!guard) {
    quiet = 0;
    // Counted, not read from the clock: while the app is in the background nothing moves.
    guard = setInterval(() => {
      if (!waiting.size) {
        clearInterval(guard);
        guard = 0;
      } else if (++quiet >= SILENT) drop('worker is stuck', { stuck: true });
    }, 1000);
  }
  const id = ++count;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    worker.postMessage({ id, ...message });
  });
}

// On the page itself: let it breathe between two looks, or no button works.
here.onSign((loaded) => {
  if (loaded) loading(...loaded);
  return new Promise((resume) => setTimeout(resume));
});

// Returns { sure, hand }, see look.js; hand is null unless `hands` is true and one is
// holding the object.
export async function recognise({ rgba, width, height }, point, hands) {
  const photo = { rgba, width, height };
  if (!unable) {
    // Where the worker gets stuck the page would, too, and freeze: leave that to the caller.
    const grave = (error) => {
      if (error.stuck || error.abandoned) throw error;
      console.warn(error);
    };
    try {
      return await ask({ photo, point, hands }).catch((error) => {
        grave(error); // often only for a moment
        return ask({ photo, point, hands });
      });
    } catch (error) {
      grave(error);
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
