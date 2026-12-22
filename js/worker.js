import { combine, readRound } from './carve.js';
import { measure } from './depth.js';

// Has part of the work done in another worker, to use several processor cores.
// Results in null if that is impossible here.
function elsewhere(task) {
  return new Promise((resolve, reject) => {
    const helper = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (action, value) => {
      helper.terminate();
      action(value);
    };
    helper.onmessage = ({ data }) => (data.error ? finish(reject, new Error(data.error)) : finish(resolve, data.done));
    helper.onerror = () => finish(resolve, null); // then it is done here instead
    helper.postMessage(task);
  });
}

self.onmessage = async ({ data: { rounds, read, depth, options } }) => {
  try {
    if (read) {
      self.postMessage({ done: readRound(read, options) });
      return;
    }
    if (depth) {
      self.postMessage({ done: measure(depth) });
      return;
    }
    const progress = (label, value) => self.postMessage({ progress: { label, value } });
    const others = rounds.slice(1).map((r) => (self.Worker ? elsewhere({ read: r, options }) : Promise.resolve(null)));
    const failed = Promise.all(others).then(() => null, (error) => error);
    const done = [readRound(rounds[0], options, (f) => progress('Kamera und Drehung werden bestimmt', 0.5 * f))];
    const error = await failed;
    if (error) throw error;
    for (const [i, other] of others.entries()) done.push((await other) ?? readRound(rounds[i + 1], options));
    const spare = self.Worker ? Math.max(0, Math.min(3, (navigator.hardwareConcurrency || 2) - 1)) : 0;
    const helpers = Array.from({ length: spare }, () => (job) => elsewhere({ depth: job }));
    const model = await combine(done, options, progress, helpers);
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
