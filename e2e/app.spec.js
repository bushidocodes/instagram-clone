import { expect, test } from "@playwright/test";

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

test("feed shows the moments seeded by the local API", async ({ page }) => {
  const posts = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "GET",
  );
  await page.goto("/");
  expect((await posts).ok()).toBe(true);
  const feed = page.locator("#shared-moments");
  await expect(feed.getByText("Sailboats at the pier")).toBeVisible();
  await expect(feed.getByText("A walk downtown")).toBeVisible();
  await expect(feed.getByText("Evening on the waterfront")).toBeVisible();
  await expect(page.locator("#feed-status")).toBeHidden();
});

test("sharing a moment stores it through the local API", async ({ page }) => {
  page.on("dialog", (dialog) => {
    throw new Error(dialog.message());
  });
  await page.goto("/");
  // Background Sync does not flush reliably in headless Chromium. Drop the
  // service worker so this follows the online POST path.
  await page.evaluate(async () => {
    const ready = navigator.serviceWorker?.ready;
    if (ready) await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 1000))]);
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((reg) => reg.unregister()));
  });
  await expect(
    page.locator("#shared-moments").getByText("Evening on the waterfront"),
  ).toBeVisible();

  await page.locator("#share-image-button").click();
  await expect(page.locator("#title")).toBeVisible();
  await page.locator("#image-picker").setInputFiles("public/src/images/main-image-sm.jpg");
  await page.locator("#title").fill("E2E pier photo");
  await page.locator("#location").fill("Oakland, CA");
  // The picker bakes orientation through createImageBitmap before picture is set.
  await page.waitForTimeout(500);

  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
  );
  await page.locator("#post-btn").click();
  expect((await posted).status()).toBe(201);

  await expect(page.locator("#shared-moments").getByText("E2E pier photo")).toBeVisible();
  await expect(page.locator("#shared-moments").getByText("Oakland, CA")).toBeVisible();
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
