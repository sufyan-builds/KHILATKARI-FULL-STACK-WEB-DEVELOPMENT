// Starts a local Worker for the browser tests with its own database and storage in .wrangler/e2e,
// rebuilt on every run, so the tests never touch the data used by `npm run dev`.
// KK_PORT gives a second run its own port and database, so two browsers can be tested side by side.
import { execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const port = process.env.KK_PORT ?? "8788";
const state = port === "8788" ? ".wrangler/e2e" : `.wrangler/e2e-${port}`;
const wrangler = "node_modules/wrangler/bin/wrangler.js";
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };
const run = (...args) => execFileSync(process.execPath, args, { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] });

rmSync(new URL(`../${state}`, import.meta.url), { recursive: true, force: true });
run(wrangler, "d1", "migrations", "apply", "DB", "--local", "--persist-to", state);
run(wrangler, "d1", "execute", "DB", "--local", "--yes", "--persist-to", state, "--file", "seed/seed.sql");
run("scripts/create-local-admin.mjs", "--persist-to", state, "--out", `${state}/admin.json`);
const dev = spawn(process.execPath, [wrangler, "dev", "--port", port, "--inspector-port", String(Number(port) + 1000), "--ip", "127.0.0.1", "--persist-to", state, "--env-file", "e2e/test.env"], { cwd: root, env, stdio: ["ignore", "inherit", "inherit"] });
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => dev.kill());
dev.on("exit", (code) => process.exit(code ?? 1));
