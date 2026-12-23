import { makeCrew } from './crew.js';
import { reconstruct, work } from './reconstruct.js';

// Either a whole model ({ rounds, options }) or part of the work for another
// worker ({ name, job }).
self.onmessage = async ({ data: { name, job, rounds, options } }) => {
  try {
    if (name) {
      self.postMessage({ done: work[name](job) });
      return;
    }
    const spawn = self.Worker && (() => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }));
    const model = await reconstruct(rounds, options, (label, value) => self.postMessage({ progress: { label, value } }), makeCrew(work, spawn));
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
