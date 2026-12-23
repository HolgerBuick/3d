// Runs the recognition beside the user interface. A classic worker on purpose:
// the library needs importScripts, which module workers do not have.
self.onmessage = async ({ data: { id, photo, point, hands } }) => {
  try {
    const { loadRecogniser, look } = await import('./look.js');
    if (!photo) {
      await loadRecogniser();
      self.postMessage({ id });
      return;
    }
    const found = await look(photo, point, hands);
    self.postMessage({ id, found }, [found.sure.buffer, ...(found.hand ? [found.hand.buffer] : [])]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
