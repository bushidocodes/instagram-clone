// @vitest-environment node

import fs from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type CreateAppOptions, createApp } from "./app.ts";
import { MAX_UPLOAD_BYTES } from "./upload.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface Running {
  base: string;
  uploadsDir: string;
  db: ReturnType<typeof createApp>["db"];
  pushEnabled: boolean;
  close: () => Promise<void>;
}

function trackTempFiles() {
  const created: string[] = [];
  const original = fs.createWriteStream;
  fs.createWriteStream = ((file: fs.PathLike) => {
    created.push(String(file));
    return original(file);
  }) as typeof fs.createWriteStream;
  return {
    created,
    restore() {
      fs.createWriteStream = original;
    },
  };
}

async function startServer(options: CreateAppOptions = {}): Promise<Running> {
  const uploadsDir = await mkdtemp(path.join(os.tmpdir(), "pwagram-uploads-"));
  const ctx = createApp({
    databasePath: null,
    uploadsDir,
    pushEnabled: false,
    ...options,
  });
  const server: Server = ctx.app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => resolve());
  });
  const address = server.address() as AddressInfo;
  let closed = false;
  return {
    base: `http://127.0.0.1:${address.port}`,
    uploadsDir,
    db: ctx.db,
    pushEnabled: ctx.pushEnabled,
    async close() {
      if (closed) return;
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      try {
        ctx.db.close();
      } catch {
        // The failure-path tests close the handle first.
      }
      await rm(uploadsDir, { recursive: true, force: true });
    },
  };
}

function imageForm(
  fields: Record<string, string>,
  files: Array<{ type: string; body: Buffer; filename: string }> = [
    { type: "image/png", body: PNG, filename: "pic.png" },
  ],
): FormData {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.append(key, value);
  for (const file of files) {
    body.append("file", new Blob([new Uint8Array(file.body)], { type: file.type }), file.filename);
  }
  return body;
}

async function readError(response: Response): Promise<{ error?: string }> {
  return (await response.json()) as { error?: string };
}

describe("posts API", () => {
  let running: Running;
  let tracker: ReturnType<typeof trackTempFiles> | undefined;

  afterEach(async () => {
    tracker?.restore();
    tracker = undefined;
    if (running) await running.close();
  });

  it("answers /healthcheck and allows the UI origin", async () => {
    running = await startServer();
    const health = await fetch(`${running.base}/healthcheck`, {
      headers: { Origin: "http://127.0.0.1:1338" },
    });
    expect(health.status).toBe(200);
    expect(health.headers.get("access-control-allow-origin")).toBe("*");

    const preflight = await fetch(`${running.base}/posts`, { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
  });

  it("returns the seeded posts", async () => {
    running = await startServer();
    const response = await fetch(`${running.base}/posts`);
    expect(response.status).toBe(200);
    const posts = (await response.json()) as Array<{ title: string; image: string; id: string }>;
    expect(posts.map((post) => post.title)).toEqual([
      "Sailboats at the pier",
      "A walk downtown",
      "Evening on the waterfront",
    ]);
    expect(posts.every((post) => post.id && post.image.startsWith("/src/images/"))).toBe(true);
  });

  it("rejects every method except GET and POST", async () => {
    running = await startServer();
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const response = await fetch(`${running.base}/posts`, { method });
      expect(response.status).toBe(405);
      expect(await readError(response)).toEqual({ error: "Method not allowed" });
    }
  });

  it("rejects a non-image and deletes the temp file", async () => {
    running = await startServer();
    tracker = trackTempFiles();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ title: "Pier", location: "San Francisco" }, [
        { type: "text/plain", body: Buffer.from("not an image"), filename: "notes.txt" },
      ]),
    });
    expect(response.status).toBe(400);
    expect((await readError(response)).error).toBe("Only JPEG, PNG, and WebP images are allowed");
    expect(tracker.created.length).toBe(1);
    expect(fs.existsSync(tracker.created[0] ?? "")).toBe(false);
    expect(await readdir(running.uploadsDir)).toEqual([]);
  });

  it("accepts jpeg and webp uploads", async () => {
    for (const type of ["image/jpeg", "image/webp"]) {
      if (running) await running.close();
      running = await startServer();
      const response = await fetch(`${running.base}/posts`, {
        method: "POST",
        body: imageForm({ title: "Pier", location: "San Francisco" }, [
          { type, body: PNG, filename: "pic" },
        ]),
      });
      expect(response.status).toBe(201);
      const posts = (await (await fetch(`${running.base}/posts`)).json()) as Array<{
        image: string;
      }>;
      const uploaded = posts.find((post) => post.image.includes("/uploads/"));
      expect(uploaded?.image.endsWith(type === "image/jpeg" ? ".jpg" : ".webp")).toBe(true);
    }
  });

  it("rejects a missing title or location and deletes the temp file", async () => {
    running = await startServer();
    tracker = trackTempFiles();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ title: "   ", location: "San Francisco" }),
    });
    expect(response.status).toBe(400);
    expect((await readError(response)).error).toBe("Title and location are required");
    expect(fs.existsSync(tracker.created[0] ?? "")).toBe(false);
    expect(await readdir(running.uploadsDir)).toEqual([]);
  });

  it("rejects an oversized image and deletes the temp file", async () => {
    running = await startServer();
    tracker = trackTempFiles();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ title: "Pier", location: "San Francisco" }, [
        {
          type: "image/png",
          body: Buffer.alloc(MAX_UPLOAD_BYTES + 32, 7),
          filename: "huge.png",
        },
      ]),
    });
    expect(response.status).toBe(400);
    expect((await readError(response)).error).toBe("File is too large");
    expect(tracker.created.length).toBeGreaterThanOrEqual(1);
    for (const file of tracker.created) expect(fs.existsSync(file)).toBe(false);
    expect(await readdir(running.uploadsDir)).toEqual([]);
  });

  it("deletes every temp file when more than one file is uploaded", async () => {
    running = await startServer();
    tracker = trackTempFiles();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ title: "Pier", location: "San Francisco" }, [
        { type: "image/png", body: PNG, filename: "a.png" },
        { type: "image/webp", body: PNG, filename: "b.webp" },
      ]),
    });
    expect(response.status).toBe(400);
    expect((await readError(response)).error).toBe("Only one image can be uploaded");
    expect(tracker.created.length).toBe(2);
    for (const file of tracker.created) expect(fs.existsSync(file)).toBe(false);
  });

  it("returns a generic 500 body when saving fails and deletes the temp file", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    running = await startServer();
    tracker = trackTempFiles();
    running.db.close();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ title: "Pier", location: "San Francisco", id: "post-1" }),
    });
    expect(response.status).toBe(500);
    const body = await readError(response);
    expect(body).toEqual({ error: "Internal Server Error" });
    expect(JSON.stringify(body).includes("SQLite")).toBe(false);
    expect(fs.existsSync(tracker.created[0] ?? "")).toBe(false);
    expect(await readdir(running.uploadsDir)).toEqual([]);
    vi.restoreAllMocks();
  });

  it("stops accepting posts after the per-minute limit and writes no extra file", async () => {
    running = await startServer({ postsPerMinute: 2 });
    tracker = trackTempFiles();
    const send = () =>
      fetch(`${running.base}/posts`, {
        method: "POST",
        body: imageForm({ title: "Pier", location: "San Francisco" }),
      });

    expect((await send()).status).toBe(201);
    expect((await send()).status).toBe(201);
    const limited = await send();
    expect(limited.status).toBe(429);
    expect(await readError(limited)).toEqual({ error: "Too many posts. Try again in a minute." });
    expect(limited.headers.get("access-control-allow-origin")).toBe("*");

    const posts = (await (await fetch(`${running.base}/posts`)).json()) as Array<{ title: string }>;
    expect(posts.filter((post) => post.title === "Pier")).toHaveLength(2);
    expect(await readdir(running.uploadsDir)).toHaveLength(2);
    for (const file of tracker.created) expect(fs.existsSync(file)).toBe(false);
  });

  it("stores one image with the fields the client sends and serves the file", async () => {
    running = await startServer();
    tracker = trackTempFiles();
    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({
        id: "post-1",
        title: " Pier ",
        location: " San Francisco ",
        rawLocationLat: "37.8",
        rawLocationLng: "-122.4",
      }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: "Data stored", id: "post-1" });
    expect(fs.existsSync(tracker.created[0] ?? "")).toBe(false);

    const posts = (await (await fetch(`${running.base}/posts`)).json()) as Array<{
      id: string;
      title: string;
      location: string;
      image: string;
      rawLocation: { lat: string | null; lng: string | null };
    }>;
    const saved = posts.find((post) => post.id === "post-1");
    expect(saved?.title).toBe("Pier");
    expect(saved?.location).toBe("San Francisco");
    expect(saved?.rawLocation).toEqual({ lat: "37.8", lng: "-122.4" });
    expect(saved?.image.startsWith(`${running.base}/uploads/`)).toBe(true);

    const image = await fetch(saved?.image ?? "");
    expect(image.status).toBe(200);
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("saves the post and skips push when VAPID_PRIVATE_KEY is missing", async () => {
    const previous = process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    const sent: string[] = [];
    try {
      running = await startServer({
        pushEnabled: undefined,
        sendNotification: (subscription) => {
          sent.push(subscription.endpoint);
          return Promise.resolve();
        },
      });
      running.db
        .prepare(
          "INSERT INTO subscriptions (endpoint, auth, p256dh, created_at) VALUES (?, ?, ?, ?)",
        )
        .run("https://push.example/sub", "authkey", "p256dhkey", new Date().toISOString());

      const response = await fetch(`${running.base}/posts`, {
        method: "POST",
        body: imageForm({ title: "Pier", location: "San Francisco" }),
      });
      expect(response.status).toBe(201);
      expect(running.pushEnabled).toBe(false);
      expect(sent).toEqual([]);
      const posts = (await (await fetch(`${running.base}/posts`)).json()) as Array<{
        title: string;
      }>;
      expect(posts.some((post) => post.title === "Pier")).toBe(true);
    } finally {
      if (previous === undefined) delete process.env.VAPID_PRIVATE_KEY;
      else process.env.VAPID_PRIVATE_KEY = previous;
    }
  });

  it("still stores the post when one subscription cannot be notified", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: string[] = [];
    running = await startServer({
      pushEnabled: true,
      sendNotification: (subscription) => {
        sent.push(subscription.endpoint);
        if (subscription.endpoint.endsWith("/stale")) {
          return Promise.reject(new Error("stale endpoint"));
        }
        return Promise.resolve();
      },
    });
    const insert = running.db.prepare(
      "INSERT INTO subscriptions (endpoint, auth, p256dh, created_at) VALUES (?, ?, ?, ?)",
    );
    const now = new Date().toISOString();
    insert.run("https://push.example/ok", "authkey", "p256dhkey", now);
    insert.run("https://push.example/stale", "authkey", "p256dhkey", now);
    insert.run("https://push.example/empty", "", "p256dhkey", now);

    const response = await fetch(`${running.base}/posts`, {
      method: "POST",
      body: imageForm({ id: "post-1", title: "Pier", location: "San Francisco" }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: "Data stored", id: "post-1" });
    expect(sent).toEqual(["https://push.example/ok", "https://push.example/stale"]);
    vi.restoreAllMocks();
  });
});

describe("subscriptions API", () => {
  let running: Running;

  afterEach(async () => {
    vi.restoreAllMocks();
    if (running) await running.close();
  });

  it("rejects a subscription that is not an https push subscription", async () => {
    running = await startServer();
    const response = await fetch(`${running.base}/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: "http://insecure.example",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
    });
    expect(response.status).toBe(400);
    expect(await readError(response)).toEqual({ error: "Invalid subscription" });
    const count = (
      running.db.prepare("SELECT COUNT(*) AS count FROM subscriptions").get() as { count: number }
    ).count;
    expect(count).toBe(0);
  });

  it("stores only the endpoint and keys", async () => {
    running = await startServer();
    const response = await fetch(`${running.base}/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/sub",
        expirationTime: null,
        extra: "drop-me",
        keys: { auth: "authkey", p256dh: "p256dhkey", extra: "nope" },
      }),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ message: "Subscription stored" });
    const row = running.db.prepare("SELECT * FROM subscriptions").get() as Record<string, unknown>;
    expect(row.endpoint).toBe("https://push.example/sub");
    expect(row.auth).toBe("authkey");
    expect(row.p256dh).toBe("p256dhkey");
    expect(row.extra).toBeUndefined();
    expect(Object.keys(row).sort()).toEqual(["auth", "created_at", "endpoint", "p256dh"]);
  });

  it("does not expose stored subscriptions", async () => {
    running = await startServer();
    const response = await fetch(`${running.base}/subscriptions`);
    expect(response.status).toBe(405);
    expect(await readError(response)).toEqual({ error: "Method not allowed" });
  });

  it("rejects malformed JSON without leaking a parser message", async () => {
    running = await startServer();
    const response = await fetch(`${running.base}/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(response.status).toBe(400);
    const body = await readError(response);
    expect(body).toEqual({ error: "Invalid subscription" });
    expect(JSON.stringify(body).toLowerCase()).not.toContain("json");
  });

  it("returns a generic 500 body when the database write fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    running = await startServer();
    running.db.close();
    const response = await fetch(`${running.base}/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://push.example/sub",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      }),
    });
    expect(response.status).toBe(500);
    expect(await readError(response)).toEqual({ error: "Internal Server Error" });
  });
});
