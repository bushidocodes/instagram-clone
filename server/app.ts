/**
 * PWAGram API. Start it with `tsx server/app.ts` (or `pnpm serve:api`).
 *
 *   PORT            Listen port.                         Default: 1340
 *   DATABASE_PATH   SQLite file. Unset → in-memory,      Default: unset
 *                   reseeded on every start.
 *   UPLOADS_PATH    Directory for uploaded images.       Default: server/uploads
 *   CORS_ORIGIN     Comma-separated allowed origins.     Default: any origin
 *   VAPID_*         Web Push. No private key → posts
 *                   are saved and push is skipped.
 *
 * POST /posts is limited to 30 requests a minute per IP. A client that
 * goes past that gets 429 and no file is written.
 */

import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import morgan from "morgan";
import { DEFAULT_PORT } from "./config.ts";
import { openDatabase } from "./db.ts";
import { createPushSender, type SendNotification } from "./push.ts";
import { createApiRouter, handleApiError } from "./routes.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export interface CreateAppOptions {
  /** Null uses an in-memory database. Omit to read DATABASE_PATH. */
  databasePath?: string | null;
  uploadsDir?: string;
  /**
   * Force push on or off. Omit to follow VAPID_PRIVATE_KEY: missing or invalid
   * keys save posts and skip push.
   */
  pushEnabled?: boolean;
  sendNotification?: SendNotification;
  /** Max POST /posts per IP per minute. Default 30. */
  postsPerMinute?: number;
}

export interface AppContext {
  app: Express;
  db: ReturnType<typeof openDatabase>["db"];
  uploadsDir: string;
  databasePath: string | null;
  seeded: boolean;
  pushEnabled: boolean;
}

function loadRootEnv(): void {
  const envPath = path.resolve(__dirname, "..", ".env");
  if (existsSync(envPath)) process.loadEnvFile(envPath);
}

function corsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const configured = process.env.CORS_ORIGIN || null;
  const origin = req.headers.origin;
  if (configured) {
    const allowed = configured.split(",").map((value) => value.trim());
    if (typeof origin === "string" && allowed.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
    }
  } else {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
  }
  if (req.method === "OPTIONS") {
    res.sendStatus(204);
    return;
  }
  next();
}

export function createApp(options: CreateAppOptions = {}): AppContext {
  const databasePath =
    options.databasePath === undefined ? process.env.DATABASE_PATH || null : options.databasePath;
  const uploadsDir =
    options.uploadsDir ?? process.env.UPLOADS_PATH ?? path.join(__dirname, "uploads");
  mkdirSync(uploadsDir, { recursive: true });

  const opened = openDatabase({ databasePath });

  const fromEnv = options.pushEnabled === undefined ? createPushSender() : null;
  const pushEnabled = options.pushEnabled ?? fromEnv?.enabled ?? false;
  const sendNotification =
    options.sendNotification ?? fromEnv?.sendNotification ?? (async () => {});

  const app = express();
  if (!process.env.VITEST) app.use(morgan("dev"));
  app.use(express.json({ limit: "8kb" }));
  app.use(corsMiddleware);
  app.get("/healthcheck", (_req, res) => {
    res.sendStatus(200);
  });
  app.use(
    "/uploads",
    express.static(uploadsDir, { index: false, dotfiles: "deny", redirect: false }),
  );
  app.use(
    createApiRouter({
      db: opened.db,
      uploadsDir,
      pushEnabled,
      sendNotification,
      postsPerMinute: options.postsPerMinute,
    }),
  );
  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });
  app.use(handleApiError);

  return {
    app,
    db: opened.db,
    uploadsDir,
    databasePath: opened.databasePath,
    seeded: opened.seeded,
    pushEnabled,
  };
}

function main(): void {
  loadRootEnv();
  const port = Number(process.env.PORT) || DEFAULT_PORT;
  const ctx = createApp();
  const server = ctx.app.listen(port, () => {
    if (ctx.databasePath) {
      console.log(
        `[api] Using SQLite database at ${ctx.databasePath}` +
          (ctx.seeded ? " (seeded with bundled data)" : " (existing data preserved)"),
      );
    } else {
      console.log(
        "[api] Using an in-memory database (data resets on restart). Set DATABASE_PATH to persist.",
      );
    }
    console.log(`[api] PWAGram API listening on http://localhost:${port}`);
  });
  server.on("error", (err) => {
    console.error("[api] Failed to start", err);
    process.exit(1);
  });
}

const invokedDirectly = process.argv[1]
  ? import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
  : false;

if (invokedDirectly) main();
