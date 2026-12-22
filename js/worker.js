import { reconstruct } from './carve.js';

self.onmessage = ({ data: { views, options } }) => {
  try {
    const model = reconstruct(views, options, (label, value) => self.postMessage({ progress: { label, value } }));
    self.postMessage({ model }, [model.positions.buffer, model.indices.buffer, model.normals.buffer, model.colors.buffer]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
