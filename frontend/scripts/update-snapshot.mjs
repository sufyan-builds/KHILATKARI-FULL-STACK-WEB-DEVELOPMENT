// Refreshes src/data/publicSnapshot.json from the public, read-only API.
//
//   npm run snapshot        update the committed copy
//   (automatic on CI)       refresh before a hosted build; keeps the committed copy on failure
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const auto = process.argv.includes("--auto");
if (auto && !(process.env.CI || process.env.VERCEL || process.env.WORKERS_CI || process.env.CF_PAGES)) {
  process.exit(0);
}

const target = fileURLToPath(new URL("../src/data/publicSnapshot.json", import.meta.url));
const configured = (process.env.VITE_API_URL || "").trim().replace(/\/+$/, "").replace(/\/api$/, "");
const base = `${configured || "https://ms-fashion-closet.onrender.com"}/api`;

async function get(path) {
  // One long wait: the backend may be starting from sleep.
  const res = await fetch(base + path, { signal: AbortSignal.timeout(100_000) });
  const body = await res.json();
  if (!res.ok || !body.success) throw new Error(`${path} answered ${res.status}`);
  return body.data;
}

try {
  const homepage = await get("/homepage");
  const [categories, homepageCategories, list] = await Promise.all([
    get("/categories"),
    get("/categories/homepage"),
    get("/products?page=1&limit=24"),
  ]);
  if (!Array.isArray(homepage?.heroSlides) || !Array.isArray(categories) || !Array.isArray(list?.products)) {
    throw new Error("unexpected response shape");
  }
  const content = { homepage, categories, homepageCategories, products: list.products, totalProducts: list.total };
  let previous = {};
  try {
    previous = JSON.parse(readFileSync(target, "utf8"));
  } catch {
    // First run
  }
  const { generatedAt: _ignored, ...previousContent } = previous;
  if (JSON.stringify(previousContent) === JSON.stringify(content)) {
    console.log("snapshot: already current");
  } else {
    writeFileSync(target, JSON.stringify({ generatedAt: new Date().toISOString(), ...content }, null, 2) + "\n");
    console.log(`snapshot: updated (${list.products.length} of ${list.total} products)`);
  }
} catch (err) {
  console.warn(`snapshot: not refreshed (${err.message})`);
  process.exit(auto ? 0 : 1);
}
