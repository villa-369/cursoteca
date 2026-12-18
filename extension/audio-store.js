// Audios de los resúmenes, guardados en IndexedDB: guarda el archivo tal cual (un WAV de 5 min pesa
// ~14 MB) sin pasarlo a texto como haría chrome.storage. Lo usan el panel y el service worker (al borrar).
const DB_NAME = "cursoteca-audio";
const STORE = "audio";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run(mode, action) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = action(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("No se pudo guardar el audio."));
    });
  } finally {
    db.close();
  }
}

// id: hashKey de la clase. Registro: { blob, textHash, model, createdAt }.
export const getAudio = (id) => run("readonly", (s) => s.get(id));
export const putAudio = (id, record) => run("readwrite", (s) => s.put(record, id));
export const deleteAudio = (id) => run("readwrite", (s) => s.delete(id));
