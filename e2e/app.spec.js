import { expect } from "@playwright/test";
import { test } from "./api-server.mjs";

test("feed page loads with PWAGram title and FAB button", async ({ page }) => {
  await page.goto("/");
  // Header title
  const title = page.locator("header span", { hasText: "PWAGram" }).first();
  await expect(title).toContainText("PWAGram");
  // FAB button is visible
  const fab = page.locator("#share-image-button");
  await expect(fab).toBeVisible();
});

test("help page loads with PWAGram header and Need Help? heading", async ({ page }) => {
  await page.goto("/help/");
  // Header title
  const title = page.locator("header span", { hasText: "PWAGram" }).first();
  await expect(title).toContainText("PWAGram");
  // h3 with "Need Help?"
  const heading = page.locator("h3", { hasText: "Need Help?" });
  await expect(heading).toBeVisible();
});

test("Feed→Help navigation via header nav link", async ({ page }) => {
  await page.goto("/");
  // On large screens the top-bar nav links are visible; click the Help link
  await page.locator('nav a[href="/help/"]').first().click();
  // Confirm help page content is visible
  const heading = page.locator("h3", { hasText: "Need Help?" });
  await expect(heading).toBeVisible();
});

test("camera preview is inline and the capture canvas is 320 by 240", async ({ page }) => {
  await page.goto("/");
  const video = page.locator("#player");
  await expect(video).toHaveJSProperty("playsInline", true);
  await expect(video).toHaveJSProperty("muted", true);
  const canvas = page.locator("#canvas");
  await expect(canvas).toHaveJSProperty("width", 320);
  await expect(canvas).toHaveJSProperty("height", 240);
});

test("offline fallback is a static page with a link home", async ({ page }) => {
  const failed = [];
  page.on("response", (response) => {
    const url = response.url();
    if (
      response.status() >= 400 &&
      url.startsWith("http://127.0.0.1:1338") &&
      !url.endsWith("/favicon.ico")
    ) {
      failed.push(`${response.status()} ${url}`);
    }
  });

  await page.goto("/fallback.html");
  await expect(page.getByRole("heading", { name: "You're offline" })).toBeVisible();
  const home = page.locator('a[href="/"]');
  await expect(home).toBeVisible();
  const viewport = await page.locator('meta[name="viewport"]').getAttribute("content");
  expect(viewport ?? "").not.toContain("user-scalable=no");
  expect(failed).toEqual([]);
});

test("no console errors on feed page", async ({ page }) => {
  const errors = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      // Fonts are optional and may be blocked in CI. Service-worker noise is
      // not a failed post load. The local API is not on this list.
      const sourceUrl = msg.location().url || "";
      const knownNoise = ["fonts.googleapis.com", "fonts.gstatic.com", "sw.js"];
      if (knownNoise.some((pattern) => sourceUrl.includes(pattern))) return;

      const text = msg.text();
      if (text.includes("ServiceWorker") || text.includes("service-worker")) return;

      errors.push(text);
    }
  });
  await page.goto("/");
  await expect(
    page.locator("#shared-moments").getByText("Evening on the waterfront"),
  ).toBeVisible();
  await page.waitForLoadState("networkidle");
  expect(errors).toHaveLength(0);
});
