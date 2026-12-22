import { combine, readRound } from './carve.js';

// Reads a round in a worker of its own, so that two rounds use two processor cores.
function readElsewhere(round, options) {
  return new Promise((resolve, reject) => {
    const helper = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const finish = (action, value) => {
      helper.terminate();
      action(value);
    };
    helper.onmessage = ({ data }) => (data.error ? finish(reject, new Error(data.error)) : finish(resolve, data.read));
    helper.onerror = () => finish(resolve, null); // then it is done here instead
    helper.postMessage({ read: round, options });
  });
}

self.onmessage = async ({ data: { rounds, read, options } }) => {
  try {
    if (read) {
      self.postMessage({ read: readRound(read, options) });
      return;
    }
    const progress = (label, value) => self.postMessage({ progress: { label, value } });
    const others = rounds.slice(1).map((r) => (self.Worker ? readElsewhere(r, options) : Promise.resolve(null)));
    const failed = Promise.all(others).then(() => null, (error) => error);
    const done = [readRound(rounds[0], options, (f) => progress('Kamera und Drehung werden bestimmt', 0.5 * f))];
    const error = await failed;
    if (error) throw error;
    for (const [i, other] of others.entries()) done.push((await other) ?? readRound(rounds[i + 1], options));
    const model = combine(done, options, progress);
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
