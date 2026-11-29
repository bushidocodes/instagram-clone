import { openDB } from "idb";

const dbPromise = openDB("posts-store", 1, {
  upgrade(db) {
    if (!db.objectStoreNames.contains("posts")) {
      db.createObjectStore("posts", { keyPath: "id" });
    }
    if (!db.objectStoreNames.contains("sync-posts")) {
      db.createObjectStore("sync-posts", { keyPath: "id" });
    }
  },
});

export async function writeItem(storeName: string, item: unknown): Promise<IDBValidKey> {
  return (await dbPromise).put(storeName, item);
}

export async function getItems(storeName: string): Promise<unknown[]> {
  return (await dbPromise).getAll(storeName);
}

export async function getItem(storeName: string, id: IDBKeyRange | IDBValidKey): Promise<unknown> {
  return (await dbPromise).get(storeName, id);
}

export async function deleteItems(storeName: string): Promise<void> {
  return (await dbPromise).clear(storeName);
}

/**
 * Replace every record in a store. The clear and the puts share one
 * transaction, and a failure aborts it, so a bad record cannot leave the
 * store empty.
 */
export async function replaceItems(storeName: string, items: readonly unknown[]): Promise<void> {
  const db = await dbPromise;
  const tx = db.transaction(storeName, "readwrite");
  const done = tx.done.then(
    () => undefined,
    () => undefined,
  );
  try {
    const pending: Promise<unknown>[] = [];
    const track = (request: Promise<unknown>) => {
      pending.push(request);
      // Swallow the request's own rejection when we abort before awaiting it.
      request.catch(() => undefined);
    };
    track(tx.store.clear());
    for (const item of items) track(tx.store.put(item));
    track(tx.done);
    await Promise.all(pending);
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // The transaction already aborted or finished.
    }
    await done;
    throw error;
  }
}

export async function deleteItem(storeName: string, id: IDBKeyRange | IDBValidKey): Promise<void> {
  return (await dbPromise).delete(storeName, id);
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function dataURItoBlob(dataURI: string): Blob {
  const byteString = atob(dataURI.split(",")[1]);
  const mimeString = dataURI.split(",")[0].split(":")[1].split(";")[0];
  const ab = new ArrayBuffer(byteString.length);
  const ia = new Uint8Array(ab);
  for (let i = 0; i < byteString.length; i++) {
    ia[i] = byteString.charCodeAt(i);
  }
  return new Blob([ab], { type: mimeString });
}
