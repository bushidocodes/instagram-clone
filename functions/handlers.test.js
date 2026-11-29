import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, describe, it, mock } from "node:test";

mock.method(console, "error", () => {});

import {
  handleSaveSubscription,
  handleStorePostData,
  MAX_UPLOAD_BYTES,
  notifySubscribers,
} from "./handlers.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function mockRes() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    set(name, value) {
      this.headers[name.toLowerCase()] = value;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    send(payload) {
      this.body = payload;
      return this;
    },
  };
}

function multipart({ fields = {}, files = [], boundary = "----pwagram" } = {}) {
  const chunks = [];
  const push = (value) => chunks.push(Buffer.from(value));
  for (const [name, value] of Object.entries(fields)) {
    push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  }
  for (const file of files) {
    push(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field || "file"}"; filename="${file.filename}"\r\nContent-Type: ${file.type}\r\n\r\n`,
    );
    chunks.push(Buffer.isBuffer(file.body) ? file.body : Buffer.from(file.body));
    push("\r\n");
  }
  push(`--${boundary}--\r\n`);
  return {
    method: "POST",
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    rawBody: Buffer.concat(chunks),
  };
}

function trackTempFiles() {
  const created = [];
  const original = fs.createWriteStream;
  fs.createWriteStream = function patchedCreateWriteStream(file, options) {
    created.push(file);
    return original.call(fs, file, options);
  };
  return {
    created,
    restore() {
      fs.createWriteStream = original;
    },
  };
}

function deps(overrides = {}) {
  return {
    uploadFile: () => {
      throw new Error("uploadFile should not be called");
    },
    savePost: () => {
      throw new Error("savePost should not be called");
    },
    listSubscriptions: () => {
      throw new Error("listSubscriptions should not be called");
    },
    sendNotification: () => {
      throw new Error("sendNotification should not be called");
    },
    pushEnabled: false,
    ...overrides,
  };
}

describe("storePostData", { concurrency: 1 }, () => {
  let tracker;

  afterEach(() => {
    tracker?.restore();
    tracker = undefined;
  });

  it("rejects every method except POST", async () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      const response = mockRes();
      await handleStorePostData({ method, headers: {} }, response, deps());
      assert.equal(response.statusCode, 405);
      assert.deepEqual(response.body, { error: "Method not allowed" });
      assert.equal(response.headers["access-control-allow-methods"], "POST, OPTIONS");
    }
  });

  it("answers a CORS preflight without storing anything", async () => {
    const response = mockRes();
    await handleStorePostData({ method: "OPTIONS", headers: {} }, response, deps());
    assert.equal(response.statusCode, 204);
  });

  it("rejects a non-image and deletes the temp file", async () => {
    tracker = trackTempFiles();
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: { title: "Pier", location: "San Francisco" },
        files: [{ filename: "notes.txt", type: "text/plain", body: "not an image" }],
      }),
      response,
      deps(),
    );
    assert.equal(response.statusCode, 400);
    assert.equal(response.body.error, "Only JPEG, PNG, and WebP images are allowed");
    assert.equal(tracker.created.length, 1);
    assert.equal(fs.existsSync(tracker.created[0]), false);
  });

  it("accepts jpeg and webp uploads", async () => {
    for (const type of ["image/jpeg", "image/webp"]) {
      tracker = trackTempFiles();
      const response = mockRes();
      let seen;
      await handleStorePostData(
        multipart({
          fields: { title: "Pier", location: "San Francisco" },
          files: [{ filename: "pic", type, body: PNG }],
        }),
        response,
        deps({
          uploadFile(_path, contentType) {
            seen = contentType;
            return "https://example.test/image";
          },
          savePost() {},
        }),
      );
      assert.equal(response.statusCode, 201, type);
      assert.equal(seen, type);
      tracker.restore();
      tracker = undefined;
    }
  });

  it("rejects a missing title or location and deletes the temp file", async () => {
    tracker = trackTempFiles();
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: { title: "   ", location: "San Francisco" },
        files: [{ filename: "pic.png", type: "image/png", body: PNG }],
      }),
      response,
      deps(),
    );
    assert.equal(response.statusCode, 400);
    assert.equal(response.body.error, "Title and location are required");
    assert.equal(fs.existsSync(tracker.created[0]), false);
  });

  it("rejects an oversized image and deletes every temp file", async () => {
    tracker = trackTempFiles();
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: { title: "Pier", location: "San Francisco" },
        files: [
          {
            filename: "huge.png",
            type: "image/png",
            body: Buffer.alloc(MAX_UPLOAD_BYTES + 32, 7),
          },
        ],
      }),
      response,
      deps(),
    );
    assert.equal(response.statusCode, 400);
    assert.equal(response.body.error, "File is too large");
    assert.ok(tracker.created.length >= 1);
    for (const file of tracker.created) {
      assert.equal(fs.existsSync(file), false);
    }
  });

  it("deletes every temp file when more than one file is uploaded", async () => {
    tracker = trackTempFiles();
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: { title: "Pier", location: "San Francisco" },
        files: [
          { filename: "a.png", type: "image/png", body: PNG },
          { filename: "b.webp", type: "image/webp", body: PNG },
        ],
      }),
      response,
      deps(),
    );
    assert.equal(response.statusCode, 400);
    assert.equal(tracker.created.length, 2);
    for (const file of tracker.created) {
      assert.equal(fs.existsSync(file), false);
    }
  });

  it("returns a generic 500 body when storage fails", async () => {
    tracker = trackTempFiles();
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: { title: "Pier", location: "San Francisco", id: "post-1" },
        files: [{ filename: "pic.png", type: "image/png", body: PNG }],
      }),
      response,
      deps({
        uploadFile() {
          throw new Error("SUPER_SECRET_INTERNAL_DETAIL: pwagram-fb-key.json");
        },
      }),
    );
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.body, { error: "Internal Server Error" });
    assert.equal(JSON.stringify(response.body).includes("SUPER_SECRET_INTERNAL_DETAIL"), false);
    assert.equal(fs.existsSync(tracker.created[0]), false);
  });

  it("stores one allowed image and still finishes when a subscription record is malformed", async () => {
    tracker = trackTempFiles();
    const saved = [];
    const notified = [];
    const response = mockRes();
    await handleStorePostData(
      multipart({
        fields: {
          title: " Pier ",
          location: " San Francisco ",
          id: "post-1",
          rawLocationLat: "37.8",
          rawLocationLng: "-122.4",
        },
        files: [{ filename: "pic.png", type: "image/png", body: PNG }],
      }),
      response,
      deps({
        pushEnabled: true,
        uploadFile(_path, contentType, token) {
          assert.equal(contentType, "image/png");
          assert.equal(typeof token, "string");
          return `https://example.test/image?token=${token}`;
        },
        savePost(post) {
          saved.push(post);
        },
        listSubscriptions() {
          return [
            { endpoint: "https://push.example/ok", keys: { auth: "authkey", p256dh: "p256dhkey" } },
            { endpoint: "https://push.example/broken" },
            {
              endpoint: "https://push.example/throws",
              get keys() {
                throw new Error("missing keys");
              },
            },
          ];
        },
        sendNotification(subscription, payload) {
          notified.push({ subscription, payload });
          if (subscription.endpoint.endsWith("/ok")) {
            return Promise.reject(new Error("stale endpoint"));
          }
          return Promise.resolve();
        },
      }),
    );

    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.body, { message: "Data stored", id: "post-1" });
    assert.equal(saved.length, 1);
    assert.equal(saved[0].title, "Pier");
    assert.equal(saved[0].location, "San Francisco");
    assert.equal(saved[0].id, "post-1");
    assert.equal(saved[0].rawLocation.lat, "37.8");
    assert.equal(saved[0].rawLocation.lng, "-122.4");
    assert.match(saved[0].image, /^https:\/\/example\.test\/image\?token=/);
    assert.equal(notified.length, 1);
    assert.equal(notified[0].subscription.endpoint, "https://push.example/ok");
    assert.equal(fs.existsSync(tracker.created[0]), false);
  });
});

describe("notifySubscribers", () => {
  it("isolates a subscription that throws while the payload is built", async () => {
    const sent = [];
    await notifySubscribers(
      [
        { endpoint: "https://push.example/ok", keys: { auth: "authkey", p256dh: "p256dhkey" } },
        {
          endpoint: "https://push.example/bad",
          get keys() {
            throw new Error("missing keys");
          },
        },
      ],
      (subscription) => {
        sent.push(subscription.endpoint);
      },
    );
    assert.deepEqual(sent, ["https://push.example/ok"]);
  });
});

describe("saveSubscription", () => {
  it("rejects a subscription that is not a push subscription", async () => {
    const response = mockRes();
    await handleSaveSubscription(
      {
        method: "POST",
        body: { endpoint: "http://insecure.example", keys: { auth: "a", p256dh: "b" } },
      },
      response,
      {
        saveSubscription() {
          throw new Error("should not store");
        },
      },
    );
    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.body, { error: "Invalid subscription" });
  });

  it("stores only the endpoint and keys", async () => {
    const stored = [];
    const response = mockRes();
    await handleSaveSubscription(
      {
        method: "POST",
        body: {
          endpoint: "https://push.example/sub",
          expirationTime: null,
          extra: "drop-me",
          keys: { auth: "authkey", p256dh: "p256dhkey", extra: "nope" },
        },
      },
      response,
      {
        saveSubscription(record) {
          stored.push(record);
        },
      },
    );
    assert.equal(response.statusCode, 201);
    assert.deepEqual(stored, [
      {
        endpoint: "https://push.example/sub",
        keys: { auth: "authkey", p256dh: "p256dhkey" },
      },
    ]);
  });

  it("returns a generic 500 body when the database write fails", async () => {
    const response = mockRes();
    await handleSaveSubscription(
      {
        method: "POST",
        body: {
          endpoint: "https://push.example/sub",
          keys: { auth: "authkey", p256dh: "p256dhkey" },
        },
      },
      response,
      {
        saveSubscription() {
          throw new Error("SUPER_SECRET_INTERNAL_DETAIL");
        },
      },
    );
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.body, { error: "Internal Server Error" });
  });
});

describe("realtime database rules", () => {
  it("allows public reads of posts and denies client writes and subscription access", () => {
    const firebaseJson = JSON.parse(
      fs.readFileSync(new URL("../firebase.json", import.meta.url), "utf8"),
    );
    assert.equal(firebaseJson.database.rules, "database.rules.json");
    const rules = JSON.parse(
      fs.readFileSync(new URL("../database.rules.json", import.meta.url), "utf8"),
    );
    assert.equal(rules.rules.posts[".read"], true);
    assert.equal(rules.rules.posts[".write"], false);
    assert.equal(rules.rules.subscriptions[".read"], false);
    assert.equal(rules.rules.subscriptions[".write"], false);
  });
});
