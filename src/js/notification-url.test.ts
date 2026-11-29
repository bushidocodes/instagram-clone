import { describe, expect, it } from "vitest";
import swSource from "../sw.js?raw";
import { notificationOpenPath } from "./notification-url.js";

const origin = "https://app.example";

describe("notificationOpenPath", () => {
  it("allows a same-origin path, including search and hash", () => {
    expect(notificationOpenPath("/", origin)).toBe("/");
    expect(notificationOpenPath("/help/", origin)).toBe("/help/");
    expect(notificationOpenPath("/help/?x=1#top", origin)).toBe("/help/?x=1#top");
  });

  it("normalizes dot segments and stays on the same origin", () => {
    expect(notificationOpenPath("/help/../../secrets", origin)).toBe("/secrets");
  });

  it("rejects anything that is not a same-origin path", () => {
    const rejected = [
      "https://evil.example/phish",
      "https://app.example/help",
      "http://localhost:1338/help",
      "//evil.example/phish",
      "javascript:alert(1)",
      "/\\evil.com",
      "\\evil.com",
      "",
      null,
      undefined,
      "help",
    ];
    for (const openUrl of rejected) {
      expect(notificationOpenPath(openUrl, origin)).toBe("/");
    }
  });
});

describe("service worker notification click", () => {
  it("checks the target, returns the navigation promises, and has no empty close handler", () => {
    expect(swSource).toContain("notificationOpenPath");
    expect(swSource).toMatch(/return client\.navigate\(target\)/);
    expect(swSource).toMatch(/return clients\.openWindow\(target\)/);
    expect(swSource).not.toMatch(/notificationclose/);
    expect(swSource).not.toContain("notification.data.openUrl");
  });
});
