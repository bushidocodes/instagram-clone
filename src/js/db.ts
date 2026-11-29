import { openDB } from "idb";

/**
 * One opener for the posts database. The page (`utils.ts`) and the service
 * worker (`sw.js`) both use this, so a version bump cannot drift between them.
 */
export const dbPromise = openDB("posts-store", 1, {
  upgrade(db) {
    if (!db.objectStoreNames.contains("posts")) {
      db.createObjectStore("posts", { keyPath: "id" });
    }
    if (!db.objectStoreNames.contains("sync-posts")) {
      db.createObjectStore("sync-posts", { keyPath: "id" });
    }
  },
});
