import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig(async () => {
  const migrations = await readD1Migrations("./migrations");
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: { bindings: { TEST_MIGRATIONS: migrations, TURNSTILE_SECRET: "", TURNSTILE_SITE_KEY: "" } },
      }),
    ],
    test: {
    include: ["test/**/*.test.ts"], setupFiles: ["./test/apply-migrations.ts"],
      testTimeout: 20_000, // password hashing is slow on purpose, and slower on a busy laptop
    },
  };
});
