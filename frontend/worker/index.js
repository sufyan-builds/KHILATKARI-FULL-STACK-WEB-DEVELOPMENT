/**
 * Serves the KhilatKari site on Cloudflare.
 *
 * Static files are answered by Workers Static Assets without running this code.
 * It runs only for requests that match no file:
 *   /api/*              forwarded to the FastAPI backend (same origin, so no CORS)
 *   /assets/, /images/  a real 404, never index.html
 *   anything else       index.html, so React Router can show the page
 */
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      const target = new URL(url.pathname + url.search, env.BACKEND_ORIGIN);
      try {
        return await fetch(new Request(target, request), { redirect: "manual" });
      } catch {
        return Response.json(
          { success: false, message: "The service is temporarily unavailable. Please try again.", data: null },
          { status: 503, headers: { "Retry-After": "5", "Cache-Control": "no-store" } }
        );
      }
    }

    if (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/images/")) {
      return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405 });
    }
    return env.ASSETS.fetch(new Request(new URL("/", url), { method: request.method, headers: request.headers }));
  },
};
