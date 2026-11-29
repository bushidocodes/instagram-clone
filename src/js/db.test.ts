import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import swSource from "../sw.js?raw";
import { dbPromise } from "./db.js";
import dbSource from "./db.ts?raw";
import { deleteItems, getItems, writeItem } from "./utils.js";
import utilsSource from "./utils.ts?raw";

describe("shared posts database", () => {
  it("opens posts-store version 1 with the posts and sync-posts stores", async () => {
    const db = await dbPromise;
    expect(db.name).toBe("posts-store");
    expect(db.version).toBe(1);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(["posts", "sync-posts"]);
  });

  it("is the database utils.ts reads and writes", async () => {
    await deleteItems("posts");
    await writeItem("posts", { id: "shared", title: "One schema" });
    const fromUtils = await getItems("posts");
    const fromDb = await (await dbPromise).getAll("posts");
    expect(fromUtils).toEqual(fromDb);
    expect(fromUtils).toContainEqual(
      expect.objectContaining({ id: "shared", title: "One schema" }),
    );
  });

  it("is the only openDB call, used by the page and the service worker", () => {
    expect(dbSource).toMatch(/openDB\s*\(/);
    expect(utilsSource).not.toMatch(/openDB\s*\(/);
    expect(swSource).not.toMatch(/openDB\s*\(/);
    expect(utilsSource).toContain('from "./db.js"');
    expect(swSource).toContain('from "./js/db.js"');
    expect(utilsSource).not.toContain("createObjectStore");
    expect(swSource).not.toContain("createObjectStore");
  });
});
