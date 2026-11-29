/**
 * Opens a SQLite database with Node's built-in `node:sqlite` (nothing to compile).
 * Creates the schema and seeds posts from `seed-data.json` when the store is empty.
 *
 *   - no path → in-memory database, reseeded on every start
 *   - a path  → a file that keeps its rows across restarts
 */

import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface SeedPost {
  id: string;
  title: string;
  location: string;
  image: string;
  rawLocation?: { lat?: string | null; lng?: string | null } | null;
  createdAt?: string;
}

export interface OpenDatabaseOptions {
  /** Absolute or relative path to a SQLite file. Null/omitted → in-memory. */
  databasePath?: string | null;
}

export interface OpenDatabaseResult {
  db: DatabaseSync;
  /** Resolved file path, or null when the database is in-memory. */
  databasePath: string | null;
  seeded: boolean;
}

export function openDatabase({
  databasePath = null,
}: OpenDatabaseOptions = {}): OpenDatabaseResult {
  let location = ":memory:";
  let resolved: string | null = null;
  if (databasePath) {
    resolved = path.resolve(databasePath);
    mkdirSync(path.dirname(resolved), { recursive: true });
    location = resolved;
  }

  const db = new DatabaseSync(location);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  createSchema(db);
  const seeded = seedIfEmpty(db);

  return { db, databasePath: resolved, seeded };
}

function createSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS posts (
      id         TEXT PRIMARY KEY,
      title      TEXT NOT NULL,
      location   TEXT NOT NULL,
      image      TEXT NOT NULL,
      raw_lat    TEXT,
      raw_lng    TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      endpoint   TEXT PRIMARY KEY,
      auth       TEXT NOT NULL,
      p256dh     TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

/**
 * Insert the bundled posts when the table is empty. A persistent file is left
 * alone on later starts; an in-memory database is empty every time, so it
 * reseeds.
 */
function seedIfEmpty(db: DatabaseSync): boolean {
  const row = db.prepare("SELECT COUNT(*) AS count FROM posts").get() as { count: number };
  if (Number(row.count) > 0) return false;

  const seed = JSON.parse(
    readFileSync(path.join(__dirname, "seed-data.json"), "utf8"),
  ) as SeedPost[];
  const insert = db.prepare(`
    INSERT INTO posts (id, title, location, image, raw_lat, raw_lng, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  db.exec("BEGIN");
  try {
    seed.forEach((post, index) => {
      insert.run(
        post.id,
        post.title,
        post.location,
        post.image,
        post.rawLocation?.lat ?? null,
        post.rawLocation?.lng ?? null,
        post.createdAt ?? new Date(Date.UTC(2024, 0, index + 1)).toISOString(),
      );
    });
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }

  return true;
}
