// Disposable stills are local to this renderer profile. The reply itself lives in Main.
const STORE = "previews";
const LIMIT = 32;
export interface ResponsePreview {
  key: string;
  image: Blob;
  height: number;
  savedAt: number;
}
async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("nodex-response-previews", 1);
    request.onupgradeneeded = () =>
      request.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("savedAt", "savedAt");
    request.onsuccess = () => resolve(request.result);
    request.addEventListener("error", () => reject(request.error));
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = run(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.addEventListener("abort", () => reject(transaction.error));
    });
  } finally {
    db.close();
  }
}
export const readResponsePreview = (key: string) =>
  withStore<ResponsePreview | undefined>("readonly", (store) => store.get(key));
export const saveResponsePreview = (value: ResponsePreview) =>
  withStore("readwrite", (store) => {
    const write = store.put(value);
    const cursor = store.index("savedAt").openKeyCursor(null, "prev");
    let count = 0;
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      if (++count > LIMIT) store.delete(row.primaryKey);
      row.continue();
    };
    return write;
  });
