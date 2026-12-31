import axios from "axios";

// The Cloudflare Worker serves the site and the API from one origin, so "/api" is right everywhere.
// VITE_API_URL stays available as an explicit override; there is no hard-coded backend host any more.
const envUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
export const baseURL = envUrl ? (envUrl.endsWith("/api") ? envUrl : `${envUrl}/api`) : "/api";

const api = axios.create({
  baseURL,
  timeout: 20000, // Workers have no cold-start sleep; uploads override this (see products.ts)
  headers: { "Content-Type": "application/json" },
});

// The session lives in an HttpOnly cookie that JavaScript cannot read. Only the CSRF token is held here,
// in memory, and it is sent with every state-changing request.
let csrfToken = "";
export function setCsrfToken(token: string) {
  csrfToken = token;
}

api.interceptors.request.use((config) => {
  if (csrfToken && !["get", "head"].includes((config.method || "get").toLowerCase())) {
    config.headers["X-CSRF-Token"] = csrfToken;
  }
  return config;
});

// Session expired while working in the admin area: go back to the login page.
api.interceptors.response.use(
  (res) => res,
  (err) => {
    const path = window.location.pathname;
    const isAuthCall = String(err.config?.url || "").includes("/admin/auth/");
    if (err.response?.status === 401 && !isAuthCall && path.startsWith("/admin") && !path.includes("/login")) {
      window.location.href = "/admin/login";
    }
    return Promise.reject(err);
  }
);

/** Message from the API for a 4xx answer (validation, rate limit) or a 503 (temporarily unavailable), or the fallback for anything else. */
export function apiErrorMessage(err: unknown, fallback: string): string {
  if (axios.isAxiosError(err) && err.response && (err.response.status < 500 || err.response.status === 503)) {
    return err.response.data?.message || fallback;
  }
  return fallback;
}

export default api;
