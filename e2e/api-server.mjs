import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test as base } from "@playwright/test";

const repoRoot = process.cwd();

export const API_URL = "http://127.0.0.1:1340";

async function waitUntilQuiet(url) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      await fetch(url);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("port 1340 is still serving a previous API");
}

async function waitForHealthy(url, child) {
  const deadline = Date.now() + 20000;
  let detail = "the API did not answer /healthcheck";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API exited with code ${child.exitCode}. ${child.stderrText ?? ""}`.trim());
    }
    try {
      const response = await fetch(url);
      if (response.ok) return;
      detail = `healthcheck status ${response.status}`;
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(detail);
}

function signalGroup(child, signal) {
  try {
    process.kill(-child.pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // The process has already exited.
    }
  }
}

function stopProcess(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    const killTimer = setTimeout(() => signalGroup(child, "SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(killTimer);
      resolve();
    });
    signalGroup(child, "SIGTERM");
  });
}

/**
 * A fresh in-memory API and its own upload directory for every test.
 * Tests share port 1340, so the suite runs one at a time.
 */
export const test = base.extend({
  api: [
    async ({ baseURL: _baseURL }, use) => {
      const uploadsDir = await mkdtemp(path.join(os.tmpdir(), "pwagram-e2e-"));
      await waitUntilQuiet(`${API_URL}/healthcheck`);
      const env = { ...process.env, PORT: "1340", UPLOADS_PATH: uploadsDir };
      delete env.DATABASE_PATH;
      delete env.VAPID_PRIVATE_KEY;

      // pnpm spawns tsx as a child. A new process group lets the teardown
      // stop both, so the next test is not talking to a server that is exiting.
      const child = spawn("pnpm", ["exec", "tsx", "server/app.ts"], {
        cwd: repoRoot,
        env,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stderrText = "";
      child.stdout.on("data", () => {});
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk) => {
        child.stderrText += chunk;
      });

      try {
        await waitForHealthy(`${API_URL}/healthcheck`, child);
        const viaLocalhost = await fetch("http://localhost:1340/healthcheck");
        if (!viaLocalhost.ok) {
          throw new Error("API did not answer on localhost, which is what the page calls");
        }
        await use({ url: API_URL, uploadsDir });
      } finally {
        await stopProcess(child);
        await rm(uploadsDir, { recursive: true, force: true });
      }
    },
    { auto: true },
  ],
});
