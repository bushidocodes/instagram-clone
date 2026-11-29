/**
 * JSON API used by the PWAGram client:
 *
 *   GET  /posts           seeded posts, then anything shared locally
 *   POST /posts           multipart fields the client already sends
 *   POST /subscriptions   an https push subscription (endpoint + keys only)
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import express, { type NextFunction, type Request, type Response, type Router } from "express";
import { rateLimit } from "express-rate-limit";
import { notifySubscribers, type SendNotification } from "./push.ts";
import { normalizeSubscription } from "./subscriptions.ts";
import {
  coord,
  extensionFor,
  HttpError,
  isAllowedImage,
  MAX_TEXT_LENGTH,
  parseMultipart,
  postId,
  stringField,
  type TempUpload,
  unlinkAll,
} from "./upload.ts";

export interface PostDto {
  id: string;
  title: string;
  location: string;
  image: string;
  rawLocation: { lat: string | null; lng: string | null };
}

interface PostRow {
  id: string;
  title: string;
  location: string;
  image: string;
  raw_lat: string | null;
  raw_lng: string | null;
}

interface SubscriptionRow {
  endpoint: string;
  auth: string;
  p256dh: string;
}

/** How many new posts one IP may create per minute. */
export const DEFAULT_POSTS_PER_MINUTE = 30;

const POST_RATE_LIMIT_ERROR = "Too many posts. Try again in a minute.";

export interface ApiRouterOptions {
  db: DatabaseSync;
  uploadsDir: string;
  pushEnabled: boolean;
  sendNotification: SendNotification;
  /** Overrides {@link DEFAULT_POSTS_PER_MINUTE}. Values below 1 are ignored. */
  postsPerMinute?: number;
}

function postsPerMinuteLimit(value: number | undefined): number {
  if (value === undefined || !Number.isInteger(value) || value < 1) return DEFAULT_POSTS_PER_MINUTE;
  return value;
}

function toPost(row: PostRow): PostDto {
  return {
    id: row.id,
    title: row.title,
    location: row.location,
    image: row.image,
    rawLocation: { lat: row.raw_lat, lng: row.raw_lng },
  };
}

function publicBase(req: Request): string {
  return `${req.protocol}://${req.get("host")}`;
}

function listSubscriptions(db: DatabaseSync): SubscriptionRow[] {
  const rows = db
    .prepare("SELECT endpoint, auth, p256dh FROM subscriptions")
    .all() as unknown as SubscriptionRow[];
  const out: SubscriptionRow[] = [];
  for (const row of rows) {
    try {
      if (
        typeof row?.endpoint !== "string" ||
        typeof row.auth !== "string" ||
        typeof row.p256dh !== "string"
      ) {
        continue;
      }
      out.push({ endpoint: row.endpoint, auth: row.auth, p256dh: row.p256dh });
    } catch (err) {
      console.error("Skipping unreadable subscription", err);
    }
  }
  return out;
}

function clientErrorStatus(err: unknown): number | undefined {
  if (typeof err !== "object" || err === null) return undefined;
  const status = (err as { status?: unknown; statusCode?: unknown }).status;
  const statusCode = (err as { statusCode?: unknown }).statusCode;
  const value = typeof status === "number" ? status : statusCode;
  if (typeof value !== "number" || value < 400 || value >= 500) return undefined;
  return value;
}

/** JSON error handler. Client errors keep their status; everything else is a generic 500. */
export function handleApiError(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) return;
  const status = clientErrorStatus(err);
  if (err instanceof SyntaxError || (status === 400 && !(err instanceof HttpError))) {
    const message = req.path === "/subscriptions" ? "Invalid subscription" : "Bad request";
    res.status(status ?? 400).json({ error: message });
    return;
  }
  if (err instanceof HttpError && status !== undefined) {
    res.status(status).json({ error: err.message });
    return;
  }
  if (status !== undefined) {
    res.status(status).json({ error: "Bad request" });
    return;
  }
  console.error("[api] Unhandled error:", err);
  res.status(500).json({ error: "Internal Server Error" });
}

export function createApiRouter({
  db,
  uploadsDir,
  pushEnabled,
  sendNotification,
  postsPerMinute,
}: ApiRouterOptions): Router {
  const router = express.Router();
  // Mounted ahead of the upload handler so a client over the limit never writes a file.
  const postLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: postsPerMinuteLimit(postsPerMinute),
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (_req, res) => {
      res.status(429).json({ error: POST_RATE_LIMIT_ERROR });
    },
  });
  router.post("/posts", postLimiter);

  router.get("/posts", (_req, res) => {
    const rows = db
      .prepare(
        "SELECT id, title, location, image, raw_lat, raw_lng FROM posts ORDER BY created_at ASC, id ASC",
      )
      .all() as unknown as PostRow[];
    res.json(rows.map(toPost));
  });

  router.post("/posts", async (req, res) => {
    let uploads: TempUpload[] = [];
    let reply:
      | { status: number; body: { error: string } | { message: string; id: string } }
      | undefined;
    try {
      const parsed = await parseMultipart(req);
      uploads = parsed.uploads;

      if (parsed.fileTooLarge || uploads.some((upload) => upload.truncated)) {
        reply = { status: 400, body: { error: "File is too large" } };
        return;
      }
      if (uploads.length === 0) {
        reply = { status: 400, body: { error: "No file uploaded" } };
        return;
      }
      if (uploads.length !== 1) {
        reply = { status: 400, body: { error: "Only one image can be uploaded" } };
        return;
      }

      const upload = uploads[0];
      if (!upload || !isAllowedImage(upload.type)) {
        reply = { status: 400, body: { error: "Only JPEG, PNG, and WebP images are allowed" } };
        return;
      }
      if (parsed.fieldsTruncated) {
        reply = { status: 400, body: { error: "Title or location is too long" } };
        return;
      }

      const title = stringField(parsed.fields.title);
      const location = stringField(parsed.fields.location);
      if (!title || !location) {
        reply = { status: 400, body: { error: "Title and location are required" } };
        return;
      }
      if (title.length > MAX_TEXT_LENGTH || location.length > MAX_TEXT_LENGTH) {
        reply = { status: 400, body: { error: "Title or location is too long" } };
        return;
      }

      const id = postId(parsed.fields.id);
      const filename = `${randomUUID()}${extensionFor(upload.type)}`;
      const savedPath = path.join(uploadsDir, filename);
      await fs.promises.copyFile(upload.file, savedPath);

      try {
        db.prepare(
          `INSERT INTO posts (id, title, location, image, raw_lat, raw_lng, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          title,
          location,
          `${publicBase(req)}/uploads/${filename}`,
          coord(parsed.fields.rawLocationLat),
          coord(parsed.fields.rawLocationLng),
          new Date().toISOString(),
        );
      } catch (err) {
        await fs.promises.unlink(savedPath).catch(() => {});
        throw err;
      }

      if (pushEnabled) {
        try {
          const subscriptions = listSubscriptions(db).map((row) => ({
            endpoint: row.endpoint,
            keys: { auth: row.auth, p256dh: row.p256dh },
          }));
          await notifySubscribers(subscriptions, sendNotification);
        } catch (err) {
          console.error("Notification fan-out failed", err);
        }
      }

      reply = { status: 201, body: { message: "Data stored", id } };
    } catch (err) {
      const clientError = err instanceof HttpError && err.status >= 400 && err.status < 500;
      if (!clientError) console.error("[api]", err);
      reply = {
        status: clientError ? err.status : 500,
        body: { error: clientError ? err.message : "Internal Server Error" },
      };
    } finally {
      // Delete temp files before the response, so a client that just heard
      // "saved" is not racing the cleanup.
      await unlinkAll(uploads);
      if (reply && !res.headersSent) res.status(reply.status).json(reply.body);
    }
  });

  router.all("/posts", (_req, res) => {
    res.set("Allow", "GET, POST");
    res.status(405).json({ error: "Method not allowed" });
  });

  router.post("/subscriptions", (req, res) => {
    try {
      const record = normalizeSubscription(req.body);
      if (!record) {
        res.status(400).json({ error: "Invalid subscription" });
        return;
      }
      db.prepare(
        `INSERT INTO subscriptions (endpoint, auth, p256dh, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(endpoint) DO UPDATE SET
           auth = excluded.auth,
           p256dh = excluded.p256dh`,
      ).run(record.endpoint, record.keys.auth, record.keys.p256dh, new Date().toISOString());
      res.status(201).json({ message: "Subscription stored" });
    } catch (err) {
      console.error("[api]", err);
      if (err instanceof SyntaxError) {
        res.status(400).json({ error: "Invalid subscription" });
        return;
      }
      res.status(500).json({ error: "Internal Server Error" });
    }
  });

  router.all("/subscriptions", (_req, res) => {
    res.set("Allow", "POST");
    res.status(405).json({ error: "Method not allowed" });
  });

  return router;
}
