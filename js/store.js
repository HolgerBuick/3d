// Finished models, kept on this phone (IndexedDB).
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('photo-to-3d', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('models', { keyPath: 'id', autoIncrement: true });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('models', mode);
      const request = action(transaction.objectStore('models'));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// entry: { name, date, thumb, glb }
export const saveModel = (entry) => run('readwrite', (s) => s.add(entry));
export const listModels = () => run('readonly', (s) => s.getAll());
export const deleteModel = (id) => run('readwrite', (s) => s.delete(id));
