// Finds the object in photos without holding up the app: the work is done in a
// worker, or right here on phones where that does not work.
import * as here from './look.js';

const SILENT = 30; // seconds without any sign of life: the worker is stuck

// Two photos at a time where the phone has cores and memory to spare.
let most = (navigator.hardwareConcurrency ?? 1) >= 6 && (navigator.deviceMemory ?? 4) >= 4 ? 2 : 1;
let unable = false; // this phone cannot do it in a worker
let count = 0;
let loading = () => {};
let team = []; // { worker, waiting, quiet, ready }
let guard = 0;

// Calls back with the megabytes loaded and to load while the recognition is fetched.
export const onLoading = (tell) => (loading = tell);

// How many photos can be asked for at the same time.
export const atOnce = () => (unable ? 1 : most);
// To get by with less memory.
export const oneByOne = () => (most = 1);

// Gives up on a worker and on everything it was asked.
function drop(one, message, why) {
  team = team.filter((o) => o !== one);
  one.worker.terminate();
  const lost = [...one.waiting.values()];
  one.waiting.clear();
  for (const { reject } of lost) reject(Object.assign(new Error(message), why));
}

// Stops at once, whatever is going on. What was asked for fails with `abandoned`.
export const abandon = () => team.forEach((one) => drop(one, 'abandoned', { abandoned: true }));

function join() {
  const one = { worker: new Worker(new URL('./recognise-worker.js', import.meta.url)), waiting: new Map(), quiet: 0, ready: false };
  one.worker.onmessage = ({ data: { id, found, error, alive, loaded } }) => {
    one.quiet = 0;
    if (loaded) loading(...loaded);
    if (alive) return;
    const { resolve, reject } = one.waiting.get(id);
    one.waiting.delete(id);
    one.ready ||= !error;
    if (error) reject(new Error(error));
    else resolve(found);
  };
  one.worker.onerror = (event) => {
    event.preventDefault?.();
    most = 1; // perhaps memory was short
    drop(one, 'worker failed');
  };
  team.push(one);
  return one;
}

// Counted, not read from the clock: while the app is in the background nothing moves.
function watch() {
  guard ||= setInterval(() => {
    for (const one of team) {
      if (!one.waiting.size) one.quiet = 0;
      else if (++one.quiet >= SILENT) {
        most = 1;
        drop(one, 'worker is stuck', { stuck: true });
      }
    }
    if (team.every((one) => !one.waiting.size)) {
      clearInterval(guard);
      guard = 0;
    }
  }, 1000);
}

function ask(message) {
  // Whoever has least to do; a second one only once the first has got everything loaded.
  let [one] = [...team].sort((a, b) => a.waiting.size - b.waiting.size);
  if (!one || (one.waiting.size && team.length < most && team.every((o) => o.ready))) one = join();
  watch();
  const id = ++count;
  return new Promise((resolve, reject) => {
    one.waiting.set(id, { resolve, reject });
    one.worker.postMessage({ id, ...message });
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
  while (team.some((one) => one.waiting.size)) await new Promise((r) => setTimeout(r, 50));
  for (const one of team) one.worker.terminate();
  team = [];
  await here.releaseRecogniser();
}
