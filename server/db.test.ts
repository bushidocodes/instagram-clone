// @vitest-environment node

import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "./db.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("openDatabase", () => {
  const files: string[] = [];

  afterEach(async () => {
    await Promise.all(files.splice(0).map((file) => rm(file, { recursive: true, force: true })));
  });

  it("seeds an in-memory database from the bundled posts on every open", () => {
    const first = openDatabase();
    const second = openDatabase();
    const count = (db: ReturnType<typeof openDatabase>["db"]) =>
      (db.prepare("SELECT COUNT(*) AS count FROM posts").get() as { count: number }).count;

    expect(first.seeded).toBe(true);
    expect(first.databasePath).toBeNull();
    expect(count(first.db)).toBe(3);
    expect(second.seeded).toBe(true);
    expect(count(second.db)).toBe(3);

    const titles = (
      first.db.prepare("SELECT title FROM posts ORDER BY created_at").all() as Array<{
        title: string;
      }>
    ).map((row) => row.title);
    expect(titles).toEqual([
      "Sailboats at the pier",
      "A walk downtown",
      "Evening on the waterfront",
    ]);

    first.db
      .prepare(
        `INSERT INTO posts (id, title, location, image, raw_lat, raw_lng, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "only-this-process",
        "Gone after a restart",
        "Nowhere",
        "/src/images/sf-boat.jpg",
        null,
        null,
        "2024-06-01T00:00:00.000Z",
      );

    first.db.close();
    second.db.close();

    const restarted = openDatabase();
    const restartedTitles = (
      restarted.db.prepare("SELECT title FROM posts ORDER BY created_at").all() as Array<{
        title: string;
      }>
    ).map((row) => row.title);
    expect(restarted.seeded).toBe(true);
    expect(restartedTitles).toEqual([
      "Sailboats at the pier",
      "A walk downtown",
      "Evening on the waterfront",
    ]);
    restarted.db.close();
  });

  it("points each seed image at a file already in the repo", () => {
    const { db } = openDatabase();
    const images = (db.prepare("SELECT image FROM posts").all() as Array<{ image: string }>).map(
      (row) => row.image,
    );
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image.startsWith("/src/images/")).toBe(true);
      expect(existsSync(path.join(repoRoot, "public", image))).toBe(true);
    }
    db.close();
  });

  it("keeps rows in a DATABASE_PATH file and does not reseed them", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "pwagram-db-"));
    files.push(dir);
    const databasePath = path.join(dir, "posts.db");

    const created = openDatabase({ databasePath });
    expect(created.seeded).toBe(true);
    created.db
      .prepare(
        `INSERT INTO posts (id, title, location, image, raw_lat, raw_lng, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        "extra",
        "Kept",
        "Here",
        "/src/images/sf-boat.jpg",
        null,
        null,
        "2024-06-01T00:00:00.000Z",
      );
    created.db.close();

    const reopened = openDatabase({ databasePath });
    expect(reopened.seeded).toBe(false);
    const titles = (
      reopened.db.prepare("SELECT title FROM posts ORDER BY created_at").all() as Array<{
        title: string;
      }>
    ).map((row) => row.title);
    expect(titles).toEqual([
      "Sailboats at the pier",
      "A walk downtown",
      "Evening on the waterfront",
      "Kept",
    ]);
    reopened.db.close();
  });
});
