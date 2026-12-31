import { applyD1Migrations, env } from "cloudflare:test";

// Runs the real migration files against the isolated test database.
await applyD1Migrations((env as any).DB, (env as any).TEST_MIGRATIONS);
