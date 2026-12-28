// Serves the SPA shell with the right status code and per-route metadata, plus sitemap.xml and robots.txt.
import { ADMIN_META, NOT_FOUND_META, PUBLIC_ROUTES, productMeta, type RouteMeta } from "../../frontend/src/data/routeMeta";
import { getResponsiveImageProps, type ResponsiveMediaPreset } from "../../frontend/src/utils/mediaUrls";
import { getProduct, type Product } from "./catalog";
import { getHomepage } from "./content";
import type { Env } from "./lib";

// Must match the <Route> list in frontend/src/App.tsx (a test checks this).
export const ADMIN_ROUTE =
  /^\/admin(?:\/(?:login|visuals|categories|appointments|media|account|products(?:\/new|\/[^/]+\/edit)?))?$/;

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob: https:",
  "connect-src 'self'",
  "frame-src https://challenges.cloudflare.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

interface Page {
  status: number;
  meta: RouteMeta;
  canonical: string | null;
  index: boolean;
  image?: string;
  ld?: unknown;
  /** The photo at the top of the page and the size preset the page shows it with. */
  lead?: [string, ResponsiveMediaPreset];
}

const site = (env: Env) => env.SITE_URL.replace(/\/$/, "");
const absolute = (env: Env, url: string) => (url.startsWith("/") ? site(env) + url : url);

function productLd(env: Env, p: Product) {
  const ld: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: p.name,
    description: p.description || undefined,
    category: p.category,
    material: p.fabric || undefined,
    color: p.color || undefined,
    image: p.images.map((u) => absolute(env, u)),
    brand: { "@type": "Brand", name: "KhilatKari" },
    url: `${site(env)}/products/${p.slug}`,
  };
  // Price-on-request pieces must not advertise an invented price.
  if (p.priceDisplayMode === "fixed_price" && p.price !== null) {
    ld.offers = {
      "@type": "Offer", price: p.price, priceCurrency: "PKR",
      availability: p.availability === "Available" ? "https://schema.org/InStock" : "https://schema.org/SoldOut",
    };
  }
  return ld;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

function preload(p: { src?: string; srcSet?: string; sizes?: string }): string {
  const set = p.srcSet ? ` imagesrcset="${esc(p.srcSet)}" imagesizes="${esc(p.sizes ?? "100vw")}"` : "";
  return `<link rel="preload" as="image" fetchpriority="high" href="${esc(p.src ?? "")}"${set} />`;
}

async function resolvePage(env: Env, path: string): Promise<Page> {
  const notFound: Page = { status: 404, meta: NOT_FOUND_META, canonical: null, index: false };
  if (PUBLIC_ROUTES[path]) {
    return {
      status: 200, meta: PUBLIC_ROUTES[path], canonical: site(env) + path, index: true,
      ld: path === "/"
        ? {
            "@context": "https://schema.org", "@type": "ClothingStore", name: "KhilatKari", url: site(env) + "/",
            logo: `${site(env)}/images/logo.jpg`, areaServed: ["Lahore", "Islamabad", "Rawalpindi", "Peshawar"],
            sameAs: ["https://www.instagram.com/khilatkari/"],
          }
        : undefined,
    };
  }
  if (ADMIN_ROUTE.test(path)) return { status: 200, meta: ADMIN_META, canonical: null, index: false };
  const m = /^\/products\/([^/]+)$/.exec(path);
  if (m) {
    let slug: string;
    try { slug = decodeURIComponent(m[1]); } catch { return notFound; }
    const p = await getProduct(env, "slug", slug);
    if (!p) return notFound;
    return {
      status: 200, meta: productMeta(p), canonical: `${site(env)}/products/${encodeURIComponent(p.slug)}`,
      index: p.available, image: p.images[0], ld: productLd(env, p), lead: p.images[0] ? [p.images[0], "detail"] : undefined,
    };
  }
  return notFound;
}

export async function servePage(env: Env, req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    // Collapse leading slashes too, so "//evil.example/" can never become an off-site redirect.
    const clean = "/" + url.pathname.replace(/^\/+|\/+$/g, "");
    return new Response(null, { status: 308, headers: { Location: clean + url.search } });
  }
  let page: Page;
  let lead: string | undefined;
  try {
    page = await resolvePage(env, url.pathname);
    if (url.pathname === "/") {
      const hero = (await getHomepage(env)).heroSlides?.find((h: { imageUrl?: string; videoUrl?: string; mediaType?: string }) => h.imageUrl?.trim() || h.videoUrl?.trim());
      if (hero?.imageUrl && hero.mediaType !== "video") page.lead = [hero.imageUrl, "hero"];
    }
    // The main photo is only known after the app has loaded its data. Naming it here lets the browser fetch it at once.
    if (page.lead) lead = preload(getResponsiveImageProps(...page.lead));
  } catch (e) {
    // Database trouble must not take the whole page down: serve the shell, the app shows its own error state.
    console.error(JSON.stringify({ level: "error", at: "servePage", message: String(e) }));
    page = { status: 503, meta: PUBLIC_ROUTES["/"], canonical: null, index: false };
  }
  const shell = await env.ASSETS.fetch(new Request(new URL("/", url), { headers: { accept: "text/html" } }));
  if (!shell.ok) return new Response("Frontend build not found. Run `npm run build:frontend` first.", { status: 500 });

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": url.pathname.startsWith("/admin") ? "no-store" : "public, max-age=0, must-revalidate",
    "Content-Security-Policy": CSP,
  });
  if (!page.index) headers.set("X-Robots-Tag", "noindex, nofollow");
  if (page.status === 503) headers.set("Retry-After", "30");

  const { title, description } = page.meta;
  const image = absolute(env, page.image || "/images/logo.jpg");
  const set = (value: string) => ({ element: (el: Element) => void el.setAttribute("content", value) });
  const rewritten = new HTMLRewriter()
    .on("title", { element: (el) => void el.setInnerContent(title) })
    .on('meta[name="description"]', set(description))
    .on('meta[property="og:title"]', set(title))
    .on('meta[property="og:description"]', set(description))
    .on('meta[property="og:image"]', set(image))
    .on("head", {
      element(el) {
        if (lead) el.append(lead, { html: true });
        if (page.canonical) {
          el.append(`<link rel="canonical" href="${esc(page.canonical)}" />`, { html: true });
          el.append(`<meta property="og:url" content="${esc(page.canonical)}" />`, { html: true });
        }
        el.append('<meta name="twitter:card" content="summary_large_image" />', { html: true });
        if (!page.index) el.append('<meta name="robots" content="noindex, nofollow" />', { html: true });
        if (page.ld) {
          // "<" is escaped so product text can never close the script element.
          const json = JSON.stringify(page.ld).replace(/</g, "\\u003c");
          el.append(`<script type="application/ld+json">${json}</script>`, { html: true });
        }
      },
    })
    .transform(new Response(shell.body, { status: page.status, headers }));
  return req.method === "HEAD" ? new Response(null, rewritten) : rewritten;
}

export async function sitemap(env: Env): Promise<Response> {
  const rows = await env.DB.prepare("SELECT slug, updated_at FROM products WHERE available = 1 ORDER BY created_at DESC LIMIT 5000")
    .all<{ slug: string; updated_at: string }>();
  const urls = [
    ...Object.keys(PUBLIC_ROUTES).map((p) => `<url><loc>${site(env)}${p}</loc></url>`),
    ...rows.results.map(
      (r) => `<url><loc>${site(env)}/products/${encodeURIComponent(r.slug)}</loc><lastmod>${r.updated_at.slice(0, 10)}</lastmod></url>`,
    ),
  ];
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("\n")}\n</urlset>\n`,
    { headers: { "Content-Type": "application/xml; charset=utf-8", "Cache-Control": "public, max-age=3600" } },
  );
}

export function robots(env: Env): Response {
  // /admin is not listed under Disallow: crawlers must be able to fetch it to see the noindex header.
  return new Response(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${site(env)}/sitemap.xml\n`, {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=3600" },
  });
}
