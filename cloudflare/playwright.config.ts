import { defineConfig, devices } from "@playwright/test";

// KK_DEVICE="iPhone 17" runs the same tests in the size, touch input and user agent of that phone.
const { defaultBrowserType: _, ...phone } = devices[process.env.KK_DEVICE ?? ""] ?? {};

// Uses the Edge that comes with Windows; set KK_BROWSER=chrome to use Chrome instead. No browser download needed.
export default defineConfig({
  testDir: "e2e",
  outputDir: ".wrangler/e2e-results",
  workers: 1, // the tests share one database and run in file order
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: { baseURL: "http://127.0.0.1:8788", channel: process.env.KK_BROWSER || "msedge", viewport: { width: 1366, height: 900 }, ...phone },
  webServer: { command: "node e2e/serve.mjs", url: "http://127.0.0.1:8788/api/health", timeout: 120_000, reuseExistingServer: true },
});
