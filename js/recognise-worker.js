// Runs the recognition beside the user interface. A classic worker on purpose:
// the library needs importScripts, which module workers do not have.
self.onmessage = async ({ data: { id, photo, point, points, hands } }) => {
  try {
    const { glances, loadRecogniser, look, onSign } = await import('./look.js');
    onSign((loaded) => self.postMessage({ alive: true, loaded }));
    if (!photo) {
      await loadRecogniser();
      self.postMessage({ id });
      return;
    }
    if (points) {
      self.postMessage({ id, found: await glances(photo, points) });
      return;
    }
    const found = await look(photo, point, hands);
    self.postMessage({ id, found }, [found.sure.buffer, ...(found.hand ? [found.hand.buffer] : [])]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
