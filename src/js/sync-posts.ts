import { STORE_POST_DATA_URL } from "./config.js";

const SYNC_STORE = "sync-posts";

export interface SyncPostsDatabase {
  getAll(store: string): Promise<unknown[]>;
  delete(store: string, id: string): Promise<unknown>;
}

interface SendablePost {
  id: string;
  title: string;
  location: string;
  picture: Blob;
  lat: number;
  lng: number;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function readSendable(value: unknown): { id: string | null; post: SendablePost | null } {
  if (!value || typeof value !== "object") return { id: null, post: null };
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" && record.id.length > 0 ? record.id : null;
  const loc = record.rawLocation;
  const lat = loc && typeof loc === "object" ? (loc as { lat?: unknown }).lat : undefined;
  const lng = loc && typeof loc === "object" ? (loc as { lng?: unknown }).lng : undefined;
  if (!id || !(record.picture instanceof Blob) || !finiteNumber(lat) || !finiteNumber(lng)) {
    return { id, post: null };
  }
  return {
    id,
    post: {
      id,
      title: typeof record.title === "string" ? record.title : "",
      location: typeof record.location === "string" ? record.location : "",
      picture: record.picture,
      lat,
      lng,
    },
  };
}

/** 408 and 429 can succeed on a later attempt. Other 4xx responses will not. */
function isPermanentSyncStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Send every queued post. A permanent 4xx or a post that cannot be sent
 * (for example a missing rawLocation) is dropped so it cannot fail the sync
 * tag forever. A 5xx, 408, 429, or network error leaves that row and rejects
 * so the tag retries.
 */
export async function syncQueuedPosts(
  db: SyncPostsDatabase,
  fetchImpl: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<void> {
  const queued = await db.getAll(SYNC_STORE);
  let retry = false;
  for (const value of queued) {
    const { id, post } = readSendable(value);
    if (!post) {
      if (id) await db.delete(SYNC_STORE, id);
      continue;
    }
    try {
      const body = new FormData();
      body.append("id", post.id);
      body.append("title", post.title);
      body.append("location", post.location);
      body.append("rawLocationLat", String(post.lat));
      body.append("rawLocationLng", String(post.lng));
      body.append("file", post.picture, post.id + ".png");
      const res = await fetchImpl(STORE_POST_DATA_URL, { method: "POST", body });
      if (res.ok || isPermanentSyncStatus(res.status)) {
        await db.delete(SYNC_STORE, post.id);
        continue;
      }
      retry = true;
    } catch {
      retry = true;
    }
  }
  if (retry) throw new Error("sync-new-posts will retry");
}
