import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Busboy from "busboy";
import { v4 as uuidv4 } from "uuid";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const EXTENSION_BY_TYPE = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};
const MAX_TEXT_LENGTH = 200;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function setCors(response) {
  response.set("Access-Control-Allow-Origin", "*");
  response.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.set("Access-Control-Allow-Headers", "Content-Type");
}

function unlinkAll(uploads) {
  return Promise.all(
    uploads.map(
      (upload) =>
        new Promise((resolve) => {
          if (!upload?.file) {
            resolve();
            return;
          }
          fs.unlink(upload.file, () => resolve());
        }),
    ),
  );
}

function stringField(value) {
  return typeof value === "string" ? value.trim() : "";
}

function coord(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length > 32 || !/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const number = Number(trimmed);
  if (!Number.isFinite(number)) return null;
  return trimmed;
}

function parseMultipart(request) {
  return new Promise((resolve, reject) => {
    const contentType = request.headers?.["content-type"] || request.headers?.["Content-Type"];
    if (!contentType || !String(contentType).toLowerCase().includes("multipart/form-data")) {
      reject(new HttpError(400, "Invalid upload"));
      return;
    }

    let busboy;
    try {
      busboy = Busboy({
        headers: { "content-type": contentType },
        limits: {
          fileSize: MAX_UPLOAD_BYTES,
          files: 3,
          fields: 8,
          fieldSize: 1024,
          parts: 12,
        },
      });
    } catch (err) {
      console.error(err);
      reject(new HttpError(400, "Invalid upload"));
      return;
    }

    const fields = {};
    const uploads = [];
    const writePromises = [];
    let fileTooLarge = false;
    let fieldsTruncated = false;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      Promise.allSettled(writePromises).then(() => unlinkAll(uploads).then(() => reject(error)));
    };

    busboy.on("file", (_name, stream, info) => {
      const type = String(info.mimeType || "")
        .split(";")[0]
        .trim()
        .toLowerCase();
      const filepath = path.join(os.tmpdir(), `${uuidv4()}${EXTENSION_BY_TYPE[type] || ".bin"}`);
      const upload = { file: filepath, type, truncated: false };
      uploads.push(upload);
      const writeStream = fs.createWriteStream(filepath);
      writePromises.push(
        new Promise((res, rej) => {
          writeStream.on("finish", res);
          writeStream.on("error", rej);
          stream.on("error", rej);
        }),
      );
      stream.on("limit", () => {
        upload.truncated = true;
        fileTooLarge = true;
      });
      stream.pipe(writeStream);
    });

    busboy.on("field", (name, value, info) => {
      if (info?.valueTruncated) fieldsTruncated = true;
      if (fields[name] === undefined) fields[name] = value;
    });

    busboy.on("error", (err) => {
      console.error(err);
      fail(new HttpError(400, "Invalid upload"));
    });

    busboy.on("finish", () => {
      if (settled) return;
      settled = true;
      Promise.all(writePromises)
        .then(() => resolve({ fields, uploads, fileTooLarge, fieldsTruncated }))
        .catch((err) => {
          console.error(err);
          unlinkAll(uploads).then(() => reject(new HttpError(500, "Internal Server Error")));
        });
    });

    if (!request.rawBody) {
      fail(new HttpError(400, "Invalid upload"));
      return;
    }

    try {
      busboy.end(request.rawBody);
    } catch (err) {
      console.error(err);
      fail(new HttpError(400, "Invalid upload"));
    }
  });
}

const PUSH_PAYLOAD = JSON.stringify({
  title: "New Post",
  content: "New Post added!",
  openUrl: "/",
});

export async function notifySubscribers(subscriptions, sendNotification) {
  const deliveries = [];
  for (const sub of subscriptions || []) {
    try {
      const endpoint = sub?.endpoint;
      const auth = sub?.keys?.auth;
      const p256dh = sub?.keys?.p256dh;
      if (typeof endpoint !== "string" || typeof auth !== "string" || typeof p256dh !== "string") {
        continue;
      }
      deliveries.push(
        Promise.resolve(sendNotification({ endpoint, keys: { auth, p256dh } }, PUSH_PAYLOAD)).catch(
          (err) => {
            console.error("Push notification failed", err);
          },
        ),
      );
    } catch (err) {
      console.error("Skipping invalid subscription", err);
    }
  }
  await Promise.all(deliveries);
}

export async function handleStorePostData(request, response, deps) {
  setCors(response);
  if (request.method === "OPTIONS") {
    response.status(204).send("");
    return;
  }
  if (request.method !== "POST") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  let uploads = [];
  try {
    const parsed = await parseMultipart(request);
    uploads = parsed.uploads;

    if (parsed.fileTooLarge || uploads.some((upload) => upload.truncated)) {
      response.status(400).json({ error: "File is too large" });
      return;
    }
    if (uploads.length === 0) {
      response.status(400).json({ error: "No file uploaded" });
      return;
    }
    if (uploads.length !== 1) {
      response.status(400).json({ error: "Only one image can be uploaded" });
      return;
    }

    const upload = uploads[0];
    if (!ALLOWED_IMAGE_TYPES.has(upload.type)) {
      response.status(400).json({ error: "Only JPEG, PNG, and WebP images are allowed" });
      return;
    }
    if (parsed.fieldsTruncated) {
      response.status(400).json({ error: "Title or location is too long" });
      return;
    }

    const title = stringField(parsed.fields.title);
    const location = stringField(parsed.fields.location);
    if (!title || !location) {
      response.status(400).json({ error: "Title and location are required" });
      return;
    }
    if (title.length > MAX_TEXT_LENGTH || location.length > MAX_TEXT_LENGTH) {
      response.status(400).json({ error: "Title or location is too long" });
      return;
    }

    const token = uuidv4();
    const imageUrl = await deps.uploadFile(upload.file, upload.type, token);
    const id = stringField(parsed.fields.id);
    const storedId = id && id.length <= 64 ? id : null;
    await deps.savePost({
      title,
      location,
      id: storedId,
      rawLocation: {
        lat: coord(parsed.fields.rawLocationLat),
        lng: coord(parsed.fields.rawLocationLng),
      },
      image: imageUrl,
    });

    if (deps.pushEnabled) {
      try {
        const subscriptions = await deps.listSubscriptions();
        await notifySubscribers(subscriptions, deps.sendNotification);
      } catch (err) {
        console.error("Notification fan-out failed", err);
      }
    }

    response.status(201).json({ message: "Data stored", id: storedId });
  } catch (err) {
    console.error(err);
    const clientError = err instanceof HttpError && err.status >= 400 && err.status < 500;
    response.status(clientError ? err.status : 500).json({
      error: clientError ? err.message : "Internal Server Error",
    });
  } finally {
    await unlinkAll(uploads);
  }
}

function isPushKey(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 200 &&
    /^[A-Za-z0-9_-]+$/.test(value)
  );
}

function normalizeSubscription(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { endpoint } = body;
  if (typeof endpoint !== "string" || endpoint.length > 2048) return null;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const keys = body.keys;
  if (!keys || typeof keys !== "object" || Array.isArray(keys)) return null;
  if (!isPushKey(keys.auth) || !isPushKey(keys.p256dh)) return null;
  return { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } };
}

function readJsonBody(request) {
  const { body } = request;
  if (typeof body === "string") return JSON.parse(body);
  if (Buffer.isBuffer(body)) return JSON.parse(body.toString("utf8"));
  return body;
}

export async function handleSaveSubscription(request, response, deps) {
  setCors(response);
  if (request.method === "OPTIONS") {
    response.status(204).send("");
    return;
  }
  if (request.method !== "POST") {
    response.status(405).json({ error: "Method not allowed" });
    return;
  }

  try {
    const record = normalizeSubscription(readJsonBody(request));
    if (!record) {
      response.status(400).json({ error: "Invalid subscription" });
      return;
    }
    await deps.saveSubscription(record);
    response.status(201).json({ message: "Subscription stored" });
  } catch (err) {
    console.error(err);
    if (err instanceof SyntaxError) {
      response.status(400).json({ error: "Invalid subscription" });
      return;
    }
    response.status(500).json({ error: "Internal Server Error" });
  }
}
