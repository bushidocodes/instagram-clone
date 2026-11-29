// @vitest-environment node

import { afterEach, describe, expect, it, vi } from "vitest";
import { notifySubscribers, PUSH_PAYLOAD } from "./push.ts";

describe("notifySubscribers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("isolates a subscription that throws while it is read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: string[] = [];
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
        return Promise.resolve();
      },
    );
    expect(sent).toEqual(["https://push.example/ok"]);
  });

  it("keeps sending after one delivery rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const sent: string[] = [];
    await notifySubscribers(
      [
        { endpoint: "https://push.example/first", keys: { auth: "authkey", p256dh: "p256dhkey" } },
        { endpoint: "https://push.example/stale", keys: { auth: "authkey", p256dh: "p256dhkey" } },
        { endpoint: "https://push.example/last", keys: { auth: "authkey", p256dh: "p256dhkey" } },
      ],
      (subscription) => {
        sent.push(subscription.endpoint);
        if (subscription.endpoint.endsWith("/stale")) {
          return Promise.reject(new Error("gone"));
        }
        return Promise.resolve();
      },
    );
    expect(sent).toEqual([
      "https://push.example/first",
      "https://push.example/stale",
      "https://push.example/last",
    ]);
  });

  it("sends the New Post payload the service worker already understands", async () => {
    let payload = "";
    await notifySubscribers(
      [{ endpoint: "https://push.example/ok", keys: { auth: "authkey", p256dh: "p256dhkey" } }],
      (_subscription, body) => {
        payload = body;
        return Promise.resolve();
      },
    );
    expect(JSON.parse(payload)).toEqual(JSON.parse(PUSH_PAYLOAD));
  });
});
