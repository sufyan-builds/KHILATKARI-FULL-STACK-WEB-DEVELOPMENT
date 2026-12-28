import axios, { type InternalAxiosRequestConfig } from "axios";

// Production Render backend domain
const PROD_API_ORIGIN = "https://ms-fashion-closet.onrender.com";

const computeBaseUrl = (): string => {
  const envUrl = (import.meta.env.VITE_API_URL || "").trim().replace(/\/+$/, "");
  if (envUrl) {
    return envUrl.endsWith("/api") ? envUrl : `${envUrl}/api`;
  }
  // When running in production (Vercel deployment or built SPA), default to Render backend
  if (
    import.meta.env.PROD ||
    (typeof window !== "undefined" &&
      window.location.hostname !== "localhost" &&
      window.location.hostname !== "127.0.0.1")
  ) {
    return `${PROD_API_ORIGIN}/api`;
  }
  // In local development, use Vite dev proxy (/api -> localhost:8000)
  return "/api";
};

export const baseURL = computeBaseUrl();

const api = axios.create({
  baseURL,
  timeout: 60000,
  headers: {
    "Content-Type": "application/json",
  },
});

// Attach admin JWT token to every request if present
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("ms_admin_token");
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

// Reads use a short timeout and several attempts, so one lost or stalled request
// does not hold a page for a minute. Four attempts span about 110 seconds, longer
// than the slowest backend start measured (68 seconds).
// Only GET is retried, so a submission can never be sent twice.
const GET_TIMEOUT_MS = 25000;
const MAX_GET_RETRIES = 3;
const RETRYABLE_STATUS = new Set([502, 503, 504]);

api.interceptors.request.use((config) => {
  if (config.method?.toLowerCase() === "get") config.timeout = GET_TIMEOUT_MS;
  return config;
});

type RetryConfig = InternalAxiosRequestConfig & { retryCount?: number };

api.interceptors.response.use(undefined, async (err) => {
  const config = err.config as RetryConfig | undefined;
  const retryable =
    config?.method?.toLowerCase() === "get" &&
    !axios.isCancel(err) &&
    (!err.response || RETRYABLE_STATUS.has(err.response.status));
  const attempt = config?.retryCount ?? 0;
  if (!config || !retryable || attempt >= MAX_GET_RETRIES) {
    return Promise.reject(err);
  }
  config.retryCount = attempt + 1;
  await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
  return api(config);
});

// Writes are never repeated automatically, so they must not be the request that meets
// a sleeping backend. After a quiet spell, wait for a health check (a read, retried
// above) to succeed, then send the write once.
const AWAKE_FOR_MS = 10 * 60 * 1000;
let lastReplyAt = 0;

api.interceptors.request.use(async (config) => {
  const isRead = config.method?.toLowerCase() === "get";
  if (!isRead && Date.now() - lastReplyAt > AWAKE_FOR_MS) await api.get("/health");
  return config;
});

api.interceptors.response.use((res) => {
  lastReplyAt = Date.now();
  return res;
});

// Handle 401 — redirect to login
api.interceptors.response.use(
  (res) => res,
  (err) => {
    if (err.response?.status === 401) {
      localStorage.removeItem("ms_admin_token");
      if (window.location.pathname.startsWith("/admin") && !window.location.pathname.includes("/login")) {
        window.location.href = "/admin/login";
      }
    }
    return Promise.reject(err);
  }
);

export default api;
