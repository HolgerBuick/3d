// Runs the recognition beside the user interface. A classic worker on purpose:
// the library needs importScripts, which module workers do not have.
self.onmessage = async ({ data: { id, photo, point } }) => {
  try {
    const { loadRecogniser, recognise } = await import('./look.js');
    if (!photo) {
      await loadRecogniser();
      self.postMessage({ id });
      return;
    }
    const sure = await recognise(photo, point);
    self.postMessage({ id, sure }, [sure.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error?.message ?? error) });
  }
};
