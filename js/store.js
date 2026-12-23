// What stays on this phone (IndexedDB): finished models, and the photos and
// settings being worked on, because phones throw a page out of memory as soon as
// another app needs the space.
function open() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('photo-to-3d', 2);
    request.onupgradeneeded = ({ oldVersion }) => {
      const db = request.result;
      if (oldVersion < 1) db.createObjectStore('models', { keyPath: 'id', autoIncrement: true });
      if (oldVersion < 2) {
        db.createObjectStore('photos', { keyPath: 'id' });
        db.createObjectStore('work');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run(store, mode, action) {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(store, mode);
      const request = action(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

// entry: { name, date, thumb, glb }
export const saveModel = (entry) => run('models', 'readwrite', (s) => s.add(entry));
export const changeModel = (entry) => run('models', 'readwrite', (s) => s.put(entry));
export const listModels = () => run('models', 'readonly', (s) => s.getAll());
export const deleteModel = (id) => run('models', 'readwrite', (s) => s.delete(id));

// entry: { id, ... }
export const savePhoto = (entry) => run('photos', 'readwrite', (s) => s.put(entry));
export const readPhoto = (id) => run('photos', 'readonly', (s) => s.get(id));
export const listPhotoIds = () => run('photos', 'readonly', (s) => s.getAllKeys());
export const deletePhoto = (id) => run('photos', 'readwrite', (s) => s.delete(id));

export const saveWork = (work) => run('work', 'readwrite', (s) => s.put(work, 'current'));
export const readWork = () => run('work', 'readonly', (s) => s.get('current'));
