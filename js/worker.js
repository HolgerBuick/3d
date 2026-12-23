import { makeCrew } from './crew.js';
import { reconstruct, work } from './reconstruct.js';
import { withChip } from './sfm/gpu.js';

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
// Questions to the page, which has the photos and the recognition.
const waiting = [];
const ask = (question) => new Promise((resolve, reject) => {
  waiting.push({ resolve, reject });
  self.postMessage({ question });
});
const again = {
  look: (number, points) => ask({ number, points }),
  crop: (number, box) => ask({ number, box }),
};

self.onmessage = async ({ data: { name, job, shared, rounds, options, answer, failed } }) => {
  if (answer || failed) {
    const { resolve, reject } = waiting.shift();
    if (failed) reject(new Error(failed));
    else resolve(answer);
    return;
  }
  let crew = null;
  let chip = null; // how the graphics chip did, for the report
  try {
    if (name) {
      if (shared) common = shared;
      self.postMessage({ done: work[name]({ ...common, ...job }, gently((part) => self.postMessage({ part }))) });
      return;
    }
    const spawn = self.Worker && (() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
    crew = makeCrew(work, spawn, options.helpers);
    const quick = withChip(crew, (found) => (chip = found));
    const model = await reconstruct(rounds, options.again ? { ...options, again } : options, (step, part) => self.postMessage({ step, part }), quick);
    quick.close();
    if (chip) model.report.chip = chip;
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    // own: a message meant for people, not a breakdown.
    self.postMessage({ error: error.message, own: error.own ?? error.constructor === Error, clues: chip ? { ...error.clues, chip } : error.clues });
  } finally {
    crew?.close();
  }
};
