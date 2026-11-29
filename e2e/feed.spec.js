import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect } from "@playwright/test";
import { API_URL, test } from "./api-server.mjs";

const PHOTO = "public/src/images/main-image-sm.jpg";

const SEEDED = [
  {
    title: "Sailboats at the pier",
    location: "San Francisco, CA",
    image: "/src/images/sf-boat.jpg",
  },
  {
    title: "A walk downtown",
    location: "San Francisco, CA",
    image: "/src/images/main-image.jpg",
  },
  {
    title: "Evening on the waterfront",
    location: "San Francisco, CA",
    image: "/src/images/main-image-lg.jpg",
  },
];

async function postsFromApi(request) {
  const response = await request.get(`${API_URL}/posts`);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function openShareForm(page) {
  await page.locator("#share-image-button").click();
  await expect(page.locator("#title")).toBeVisible();
}

async function chooseImage(page, file) {
  const picker = page.locator("#image-picker");
  await picker.setInputFiles(file);
  await expect(picker).toHaveAttribute("data-image-ready", "true");
}

test("open the app and see the three seeded moments", async ({ page }) => {
  const listed = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "GET",
  );
  await page.goto("/");
  expect((await listed).ok()).toBeTruthy();

  const cards = page.locator("#shared-moments .shared-moment-card");
  await expect(cards).toHaveCount(3);
  await expect(page.locator("#feed-status")).toBeHidden();

  for (const [index, moment] of SEEDED.entries()) {
    const card = cards.nth(index);
    await expect(card).toContainText(moment.title);
    await expect(card).toContainText(moment.location);
    await expect(card.locator(".card-image-area")).toHaveCSS(
      "background-image",
      new RegExp(moment.image.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    const image = await page.request.get(moment.image);
    expect(image.ok()).toBeTruthy();
    expect(image.headers()["content-type"] ?? "").toMatch(/^image\//);
    expect((await image.body()).byteLength).toBeGreaterThan(0);
  }
});

test("sharing a moment stores it on the API and shows it in the feed", async ({ page, api }) => {
  await page.goto("/");
  await expect(
    page.locator("#shared-moments").getByText("Evening on the waterfront"),
  ).toBeVisible();

  await openShareForm(page);
  await chooseImage(page, PHOTO);
  await page.locator("#title").fill("E2E pier photo");
  await page.locator("#location").fill("Oakland, CA");

  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
  );
  await page.locator("#post-btn").click();
  expect((await posted).status()).toBe(201);

  const feed = page.locator("#shared-moments");
  await expect(feed.getByText("E2E pier photo")).toBeVisible();
  await expect(feed.getByText("Oakland, CA")).toBeVisible();

  const posts = await postsFromApi(page.request);
  const saved = posts.find((post) => post.title === "E2E pier photo");
  expect(saved?.location).toBe("Oakland, CA");
  expect(saved?.image).toContain("/uploads/");
  const stored = await readdir(api.uploadsDir);
  expect(stored).toHaveLength(1);
  expect(saved.image.endsWith(`/${stored[0]}`)).toBe(true);

  const image = await page.request.get(saved.image);
  expect(image.ok()).toBeTruthy();
  expect(image.headers()["content-type"] ?? "").toMatch(/^image\//);
  expect((await image.body()).byteLength).toBeGreaterThan(0);

  const cardImage = await feed
    .locator(".shared-moment-card", { hasText: "E2E pier photo" })
    .locator(".card-image-area")
    .evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(cardImage).toContain(saved.image);
});

test("a shared moment is still in the feed after a reload", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#shared-moments").getByText("Sailboats at the pier")).toBeVisible();

  await openShareForm(page);
  await chooseImage(page, PHOTO);
  await page.locator("#title").fill("Still here");
  await page.locator("#location").fill("Berkeley, CA");
  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
  );
  await page.locator("#post-btn").click();
  expect((await posted).status()).toBe(201);
  await expect(page.locator("#shared-moments").getByText("Still here")).toBeVisible();

  await page.reload();
  await expect(page.locator("#shared-moments").getByText("Still here")).toBeVisible();
  await expect(page.locator("#shared-moments").getByText("Berkeley, CA")).toBeVisible();
  await expect(page.locator("#shared-moments").getByText("Sailboats at the pier")).toBeVisible();

  const posts = await postsFromApi(page.request);
  expect(posts.map((post) => post.title)).toEqual([
    "Sailboats at the pier",
    "A walk downtown",
    "Evening on the waterfront",
    "Still here",
  ]);
});

test("a missing title or location is rejected and no post is created", async ({ page, api }) => {
  await page.goto("/");
  await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(3);

  for (const fields of [
    { title: "", location: "Oakland, CA" },
    { title: "No place", location: "   " },
  ]) {
    await openShareForm(page);
    await chooseImage(page, PHOTO);
    await page.locator("#title").fill(fields.title);
    await page.locator("#location").fill(fields.location);

    const message = new Promise((resolve) => {
      page.once("dialog", async (dialog) => {
        resolve(dialog.message());
        await dialog.accept();
      });
    });
    await page.locator("#post-btn").click();
    expect(await message).toBe("Please enter valid data!");

    await page.locator("#close-create-post-modal-btn").click();
    await expect(page.locator("#create-post")).toBeHidden();
  }

  await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(3);
  const posts = await postsFromApi(page.request);
  expect(posts).toHaveLength(3);
  expect(await readdir(api.uploadsDir)).toEqual([]);
});

test("a non-image file is rejected with the API error and no post is created", async ({
  page,
  api,
}) => {
  await page.goto("/");
  await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(3);

  await openShareForm(page);
  await chooseImage(page, {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("not a picture"),
  });
  await page.locator("#title").fill("Not a photo");
  await page.locator("#location").fill("Oakland, CA");

  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
  );
  await page.locator("#post-btn").click();
  expect((await posted).status()).toBe(400);

  const toast = page.locator("#confirmation-toast");
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("Only JPEG, PNG, and WebP images are allowed");
  await expect(page.locator("#create-post")).toBeVisible();
  await expect(page.locator("#title")).toHaveValue("Not a photo");
  await expect(page.locator("#location")).toHaveValue("Oakland, CA");
  await expect(page.locator("#shared-moments").getByText("Not a photo")).toHaveCount(0);

  const posts = await postsFromApi(page.request);
  expect(posts).toHaveLength(3);
  expect(await readdir(api.uploadsDir)).toEqual([]);
});

test("an oversized file is rejected with the API error and no post is created", async ({
  page,
  api,
}) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "pwagram-e2e-file-"));
  const oversized = path.join(dir, "huge.png");
  try {
    await writeFile(oversized, Buffer.alloc(5 * 1024 * 1024 + 1));
    await page.goto("/");
    await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(3);

    await openShareForm(page);
    await chooseImage(page, oversized);
    await page.locator("#title").fill("Too big");
    await page.locator("#location").fill("Oakland, CA");

    const posted = page.waitForResponse(
      (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
    );
    await page.locator("#post-btn").click();
    expect((await posted).status()).toBe(400);

    const toast = page.locator("#confirmation-toast");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("File is too large");
    await expect(page.locator("#create-post")).toBeVisible();
    await expect(page.locator("#title")).toHaveValue("Too big");
    await expect(page.locator("#location")).toHaveValue("Oakland, CA");
    await expect(page.locator("#shared-moments").getByText("Too big")).toHaveCount(0);

    const posts = await postsFromApi(page.request);
    expect(posts).toHaveLength(3);
    expect(await readdir(api.uploadsDir)).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a 400 from the API keeps the form and shows an error", async ({ page }) => {
  await page.route("**/posts", (route) => {
    if (route.request().method() !== "POST") return route.continue();
    return route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "Title and location are required" }),
    });
  });

  await page.goto("/");
  await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(3);

  await openShareForm(page);
  await chooseImage(page, PHOTO);
  await page.locator("#title").fill("Kept title");
  await page.locator("#location").fill("Kept place");

  const posted = page.waitForResponse(
    (response) => response.url().endsWith("/posts") && response.request().method() === "POST",
  );
  await page.locator("#post-btn").click();
  expect((await posted).status()).toBe(400);

  const toast = page.locator("#confirmation-toast");
  await expect(toast).toBeVisible();
  await expect(toast).toContainText("Title and location are required");
  await expect(page.locator("#create-post")).toBeVisible();
  await expect(page.locator("#title")).toHaveValue("Kept title");
  await expect(page.locator("#location")).toHaveValue("Kept place");
  await expect(page.locator("#image-picker")).toHaveAttribute("data-image-ready", "true");

  const posts = await postsFromApi(page.request);
  expect(posts).toHaveLength(3);
});

test("an empty feed shows that there are no moments yet", async ({ page }) => {
  await page.route("**/posts", (route) => {
    if (route.request().method() !== "GET") return route.continue();
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: "[]",
    });
  });

  await page.goto("/");

  const status = page.locator("#feed-status");
  await expect(status).toBeVisible();
  await expect(status).toContainText("No moments yet");
  await expect(status).toHaveAttribute("data-kind", "empty");
  await expect(page.locator("#shared-moments .shared-moment-card")).toHaveCount(0);
});

test("the first visit stores the feed before the service worker controls the page", async ({
  browser,
}) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:1338",
    serviceWorkers: "allow",
  });
  const page = await context.newPage();
  try {
    await page.goto("/");
    await expect(
      page.locator("#shared-moments").getByText("Evening on the waterfront"),
    ).toBeVisible();
    await expect.poll(() => cachedPostCount(page)).toBe(3);
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
  } finally {
    await context.close();
  }
});

test("after the feed has loaded, going offline still shows those moments", async ({ browser }) => {
  const context = await browser.newContext({
    baseURL: "http://127.0.0.1:1338",
    serviceWorkers: "allow",
  });
  const page = await context.newPage();
  try {
    await page.goto("/");
    const feed = page.locator("#shared-moments");
    await expect(feed.getByText("Sailboats at the pier")).toBeVisible();
    // The worker does not control the page that registered it. One online
    // reload lets it take control, which is what a later offline visit needs
    // in order to serve the app shell. The posts themselves are cached by the page.
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await expect(feed.getByText("Evening on the waterfront")).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null))
      .toBe(true);
    await expect.poll(() => cachedPostCount(page)).toBe(3);

    await context.setOffline(true);
    await page.reload();
    await expect(feed.getByText("Sailboats at the pier")).toBeVisible();
    await expect(feed.getByText("A walk downtown")).toBeVisible();
    await expect(feed.getByText("Evening on the waterfront")).toBeVisible();
    await expect(page.locator("#feed-status")).toBeHidden();
  } finally {
    await context.close();
  }
});

async function cachedPostCount(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.open("posts-store");
        request.onerror = () => resolve(0);
        request.onsuccess = () => {
          const db = request.result;
          if (!db.objectStoreNames.contains("posts")) {
            resolve(0);
            return;
          }
          const tx = db.transaction("posts", "readonly");
          const count = tx.objectStore("posts").count();
          count.onsuccess = () => resolve(count.result);
          count.onerror = () => resolve(0);
        };
      }),
  );
}
