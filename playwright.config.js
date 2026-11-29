import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:1338",
    // The page posts through the service worker's background sync when one is
    // active, and that sync does not flush reliably in headless Chromium.
    // Blocking registration takes the online fetch path. The offline story
    // opens its own context with service workers allowed.
    serviceWorkers: "block",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm exec vite preview --host 127.0.0.1 --port 1338",
    url: "http://127.0.0.1:1338",
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
  },
});
