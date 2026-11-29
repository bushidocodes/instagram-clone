import { defineConfig, devices } from "@playwright/test";
export default defineConfig({
  testDir: "./e2e",
  use: {
    baseURL: "http://127.0.0.1:1338",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: [
    {
      command: "pnpm serve:api",
      url: "http://127.0.0.1:1340/healthcheck",
      reuseExistingServer: true,
      timeout: 120000,
    },
    {
      command: "pnpm exec vite preview --host 0.0.0.0 --port 1338",
      url: "http://127.0.0.1:1338",
      reuseExistingServer: true,
      timeout: 120000,
    },
  ],
});
