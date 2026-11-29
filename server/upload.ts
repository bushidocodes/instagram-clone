/**
 * Multipart parsing for POST /posts. Uploads land in a temp file first and are
 * always deleted, including when the request is rejected or more than one file
 * arrives. Only a validated image is copied into the uploads directory.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Busboy from "busboy";
import type { Request } from "express";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_TEXT_LENGTH = 200;

const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

export class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface TempUpload {
  file: string;
  type: string;
  truncated: boolean;
}

export interface ParsedUpload {
  fields: Record<string, string>;
  uploads: TempUpload[];
  fileTooLarge: boolean;
  fieldsTruncated: boolean;
}

export function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Keep a client id only when it is a short single-line token. */
export function postId(value: unknown): string {
  const id = stringField(value);
  if (id.length > 0 && id.length <= 64 && !/[\r\n]/.test(id)) return id;
  return randomUUID();
}

/** Latitude/longitude as sent by the client (`String(number)`). Anything else is dropped. */
export function coord(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 32 || !/^-?\d+(\.\d+)?$/.test(trimmed)) return null;
  const number = Number(trimmed);
  if (!Number.isFinite(number)) return null;
  return trimmed;
}

export async function unlinkAll(uploads: TempUpload[]): Promise<void> {
  await Promise.all(
    uploads.map(async (upload) => {
      if (!upload?.file) return;
      await fs.promises.unlink(upload.file).catch(() => {});
    }),
  );
}

function mimeType(value: string | undefined): string {
  return String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
}

export function isAllowedImage(type: string): boolean {
  return ALLOWED_IMAGE_TYPES.has(type);
}

export function extensionFor(type: string): string {
  return EXTENSION_BY_TYPE[type] || ".bin";
}

/**
 * Read one multipart body off an Express request. Temp files are the caller's
 * responsibility on success; on a parse failure they are removed here.
 */
export function parseMultipart(req: Request): Promise<ParsedUpload> {
  return new Promise((resolve, reject) => {
    const header = req.headers["content-type"];
    const contentType = Array.isArray(header) ? header[0] : header;
    if (!contentType || !contentType.toLowerCase().includes("multipart/form-data")) {
      reject(new HttpError(400, "Invalid upload"));
      return;
    }

    let busboy: ReturnType<typeof Busboy>;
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

    const fields: Record<string, string> = {};
    const uploads: TempUpload[] = [];
    const writePromises: Promise<void>[] = [];
    let fileTooLarge = false;
    let fieldsTruncated = false;
    let settled = false;

    const fail = (error: HttpError) => {
      if (settled) return;
      settled = true;
      Promise.allSettled(writePromises).then(() => {
        unlinkAll(uploads).then(() => reject(error));
      });
    };

    busboy.on("file", (_name, stream, info) => {
      const type = mimeType(info.mimeType);
      const filepath = path.join(os.tmpdir(), `${randomUUID()}${extensionFor(type)}`);
      const upload: TempUpload = { file: filepath, type, truncated: false };
      uploads.push(upload);
      const writeStream = fs.createWriteStream(filepath);
      writePromises.push(
        new Promise((res, rej) => {
          writeStream.on("finish", () => res());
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

    req.on("error", (err) => {
      console.error(err);
      fail(new HttpError(400, "Invalid upload"));
    });

    req.pipe(busboy);
  });
}
