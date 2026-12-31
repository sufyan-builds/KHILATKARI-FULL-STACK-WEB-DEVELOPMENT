import { defineConfig, devices } from "@playwright/test";

// KK_DEVICE="iPhone 17" runs the same tests in the size, touch input and user agent of that phone.
const { defaultBrowserType: _, ...phone } = devices[process.env.KK_DEVICE ?? ""] ?? {};

// Uses the Edge that comes with Windows. KK_BROWSER=chrome uses Chrome; firefox and webkit need "npx playwright install firefox webkit" once.
const browser = process.env.KK_BROWSER || "msedge";
const engine = browser === "firefox" || browser === "webkit" ? { browserName: browser } as const : { channel: browser };
const origin = `http://127.0.0.1:${process.env.KK_PORT ?? "8788"}`;

export default defineConfig({
  testDir: "e2e",
  outputDir: `.wrangler/e2e-results-${browser}`,
  workers: 1, // the tests share one database and run in file order
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: "list",
  use: { baseURL: origin, ...engine, viewport: { width: 1366, height: 900 }, ...phone },
  webServer: { command: "node e2e/serve.mjs", url: `${origin}/api/health`, timeout: 120_000, reuseExistingServer: true },
});
