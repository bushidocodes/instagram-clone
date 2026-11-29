// @vitest-environment node

/**
 * The feed page, talking to a real API. The Vitest node environment is used so
 * `node:sqlite` is not bundled for jsdom. A DOM is installed first; FormData
 * stays the Node implementation so the multipart body is a real upload.
 *
 * There is no service worker here, so submit takes the online POST path.
 */

import "fake-indexeddb/auto";
import { mkdtemp, rm } from "node:fs/promises";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { JSDOM } from "jsdom";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "./app.ts";
import { DEFAULT_PORT } from "./config.ts";

const FEED_HTML = `
  <button id="share-image-button"></button>
  <div id="create-post">
    <video id="player"></video>
    <canvas id="canvas"></canvas>
    <button id="capture-btn" type="button"></button>
    <div id="pick-image">
      <input type="file" id="image-picker">
    </div>
    <form>
      <input id="title" type="text">
      <input id="location" type="text">
      <button id="location-btn" type="button">Get Location</button>
      <div id="location-loader"></div>
      <button id="post-btn" type="submit">Post!</button>
      <button id="close-create-post-modal-btn" type="button">Close</button>
    </form>
  </div>
  <p id="feed-status" hidden></p>
  <div id="shared-moments"></div>
  <div id="confirmation-toast"><span id="toast-message"></span></div>
`;

async function waitForText(text: string): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < 5000) {
    if (document.body.textContent?.includes(text)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${text}. Body: ${document.body.textContent}`);
}

describe("feed against the local API", () => {
  let server: Server;
  let uploadsDir: string;
  let closeDb: () => void;
  const dom = new JSDOM(`<body>${FEED_HTML}</body>`, { url: "http://127.0.0.1:1338/" });

  beforeAll(async () => {
    globalThis.window = dom.window as unknown as Window & typeof globalThis;
    globalThis.document = dom.window.document;
    globalThis.alert = (message?: string) => {
      throw new Error(`unexpected alert: ${message ?? ""}`);
    };

    uploadsDir = await mkdtemp(path.join(os.tmpdir(), "pwagram-feed-"));
    const ctx = createApp({ databasePath: null, uploadsDir, pushEnabled: false });
    closeDb = () => ctx.db.close();
    server = ctx.app.listen(DEFAULT_PORT);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.once("listening", () => resolve());
    });
    const health = await fetch(`http://localhost:${DEFAULT_PORT}/healthcheck`);
    expect(health.status).toBe(200);
    await import("../src/js/feed.js");
    await waitForText("Evening on the waterfront");
  }, 20000);

  afterAll(async () => {
    server?.closeAllConnections();
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    closeDb?.();
    if (uploadsDir) await rm(uploadsDir, { recursive: true, force: true });
    dom.window.close();
  });

  it("renders the seeded moments", () => {
    const text = document.getElementById("shared-moments")?.textContent ?? "";
    expect(text).toContain("Sailboats at the pier");
    expect(text).toContain("A walk downtown");
    expect(text).toContain("Evening on the waterfront");
    expect((document.getElementById("feed-status") as HTMLElement).hidden).toBe(true);
  });

  it("posts a moment with the same multipart fields and shows it", async () => {
    const picker = document.getElementById("image-picker") as HTMLInputElement;
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "photo.png", {
      type: "image/png",
    });
    const fileList = Object.assign([file], { item: (index: number) => fileList[index] ?? null });
    Object.defineProperty(picker, "files", { get: () => fileList, configurable: true });
    picker.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    (document.getElementById("title") as HTMLInputElement).value = "Posted from the client";
    (document.getElementById("location") as HTMLInputElement).value = "Oakland, CA";
    document
      .querySelector("form")!
      .dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));

    await waitForText("Posted from the client");

    const posts = (await (await fetch(`http://localhost:${DEFAULT_PORT}/posts`)).json()) as Array<{
      title: string;
      location: string;
      image: string;
    }>;
    const saved = posts.find((post) => post.title === "Posted from the client");
    expect(saved?.location).toBe("Oakland, CA");
    expect(saved?.image).toContain("/uploads/");
    expect(document.body.textContent).toContain("Oakland, CA");
  }, 20000);
});
