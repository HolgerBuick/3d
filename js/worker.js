import { makeCrew } from './crew.js';
import { reconstruct, work } from './reconstruct.js';

let common = {}; // what several jobs in a row need

// At most some messages per second.
function gently(send) {
  let last = 0;
  return (...values) => {
    const now = performance.now();
    if (now - last < 120) return;
    last = now;
    send(...values);
  };
}

// Either a whole model ({ rounds, options }) or part of the work for another
// worker ({ name, job, shared }).
self.onmessage = async ({ data: { name, job, shared, rounds, options } }) => {
  let crew = null;
  try {
    if (name) {
      if (shared) common = shared;
      self.postMessage({ done: work[name]({ ...common, ...job }, gently((part) => self.postMessage({ part }))) });
      return;
    }
    const spawn = self.Worker && (() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
    crew = makeCrew(work, spawn, options.helpers);
    const model = await reconstruct(rounds, options, (step, part) => self.postMessage({ step, part }), crew);
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    // own: a message meant for people, not a breakdown.
    self.postMessage({ error: error.message, own: error.own ?? error.constructor === Error, clues: error.clues });
  } finally {
    crew?.close();
  }
};
