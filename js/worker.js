import { reconstruct } from './carve.js';

self.onmessage = ({ data: { views, options } }) => {
  try {
    const model = reconstruct(views, options, (label, value) => self.postMessage({ progress: { label, value } }));
    self.postMessage({ model }, [
      model.positions.buffer, model.normals.buffer, model.uvs.buffer, model.indices.buffer, model.atlas.rgba.buffer,
    ]);
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
