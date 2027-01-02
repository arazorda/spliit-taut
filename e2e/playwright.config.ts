import { defineConfig } from "@playwright/test";

// The tests of this port, next to those of the original (see README). They need a running app and its database.
export default defineConfig({
  testDir: ".",
  fullyParallel: true,
  timeout: 15_000,
  reporter: "line",
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3300", channel: "chrome", locale: "en-US" },
});
