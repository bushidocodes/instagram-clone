import { beforeEach, describe, expect, it, vi } from "vitest";
import { type SyncPostsDatabase, syncQueuedPosts } from "./sync-posts.js";

function createDb(): SyncPostsDatabase & { put(value: { id: string }): void; ids(): string[] } {
  const rows = new Map<string, { id: string }>();
  return {
    put(value) {
      rows.set(value.id, value);
    },
    ids() {
      return [...rows.keys()].sort();
    },
    getAll() {
      return Promise.resolve([...rows.values()]);
    },
    delete(_store, id) {
      rows.delete(id);
      return Promise.resolve();
    },
  };
}

let db: ReturnType<typeof createDb>;

function postedId(init?: RequestInit): FormDataEntryValue | null {
  const body = init?.body;
  if (!(body instanceof FormData)) return null;
  return body.get("id");
}

function queued(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: "Pier",
    location: "Oakland, CA",
    picture: new Blob(["img"], { type: "image/png" }),
    rawLocation: { lat: 37.8, lng: -122.2 },
    ...extra,
  };
}

beforeEach(() => {
  db = createDb();
});

describe("syncQueuedPosts", () => {
  it("removes a post after the API accepts it", async () => {
    db.put(queued("ok"));
    const fetchImpl = vi.fn(async () => new Response(null, { status: 201 }));

    await syncQueuedPosts(db, fetchImpl);

    expect(db.ids()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("drops a permanent 400 and still sends the rest", async () => {
    db.put(queued("bad"));
    db.put(queued("ok"));
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const id = postedId(init);
      return new Response(JSON.stringify({ error: "No file uploaded" }), {
        status: id === "bad" ? 400 : 201,
        headers: { "content-type": "application/json" },
      });
    });

    await syncQueuedPosts(db, fetchImpl);

    expect(db.ids()).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps a 500 so the sync tag can retry", async () => {
    db.put(queued("later"));
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 500 }));

    await expect(syncQueuedPosts(db, fetchImpl)).rejects.toThrow(/retry/);
    expect(db.ids()).toEqual(["later"]);
  });

  it("keeps a post when the network fails", async () => {
    db.put(queued("offline"));
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("Failed to fetch");
    });

    await expect(syncQueuedPosts(db, fetchImpl)).rejects.toThrow(/retry/);
    expect(db.ids()).toEqual(["offline"]);
  });

  it("retries 429 and 408 instead of dropping the post", async () => {
    db.put(queued("rate"));
    const fetchImpl = vi.fn(async () => new Response(null, { status: 429 }));

    await expect(syncQueuedPosts(db, fetchImpl)).rejects.toThrow(/retry/);
    expect(db.ids()).toEqual(["rate"]);

    db = createDb();
    db.put(queued("timeout"));
    fetchImpl.mockResolvedValue(new Response(null, { status: 408 }));
    await expect(syncQueuedPosts(db, fetchImpl)).rejects.toThrow(/retry/);
    expect(db.ids()).toEqual(["timeout"]);
  });

  it("removes a queued post that has no rawLocation without calling the API", async () => {
    const broken = queued("broken");
    delete (broken as { rawLocation?: unknown }).rawLocation;
    db.put(broken);
    db.put(queued("ok"));
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      return new Response(null, { status: 201 });
    });

    await syncQueuedPosts(db, fetchImpl);

    expect(db.ids()).toEqual([]);
    const sent = fetchImpl.mock.calls.map((call) => postedId(call[1]));
    expect(sent).toEqual(["ok"]);
  });

  it("drops a bad post and a 400, keeps a 500, and still retries", async () => {
    const broken = queued("broken");
    delete (broken as { rawLocation?: unknown }).rawLocation;
    db.put(broken);
    db.put(queued("bad"));
    db.put(queued("later"));
    db.put(queued("ok"));
    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      const id = postedId(init);
      if (id === "bad") return new Response(null, { status: 400 });
      if (id === "later") return new Response(null, { status: 503 });
      return new Response(null, { status: 201 });
    });

    await expect(syncQueuedPosts(db, fetchImpl)).rejects.toThrow(/retry/);
    expect(db.ids()).toEqual(["later"]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
});
