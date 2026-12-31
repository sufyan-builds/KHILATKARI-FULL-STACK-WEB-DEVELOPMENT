import axios from "axios";
import api, { setCsrfToken } from "./api";
import type { ApiResponse, AdminStats } from "../types";

export interface LoginCredentials {
  username: string;
  password: string;
  turnstileToken?: string;
}

export interface SessionInfo {
  username: string;
  csrfToken: string;
}

let current: SessionInfo | null = null;

function remember(session: SessionInfo | null) {
  current = session;
  setCsrfToken(session?.csrfToken || "");
}

// Remove credentials left behind by the previous, localStorage-based login.
try {
  localStorage.removeItem("ms_admin_token");
  localStorage.removeItem("ms_admin_username");
} catch {
  // storage can be unavailable (private mode)
}

export const authService = {
  async login(credentials: LoginCredentials): Promise<ApiResponse<SessionInfo>> {
    const res = await api.post<ApiResponse<SessionInfo>>("/admin/auth/login", {
      username: credentials.username.trim(),
      password: credentials.password,
      turnstileToken: credentials.turnstileToken,
    });
    if (res.data.success && res.data.data) remember(res.data.data);
    return res.data;
  },

  /** Asks the server who is signed in. null means "not signed in"; other failures are thrown. */
  async restore(): Promise<SessionInfo | null> {
    if (current) return current;
    try {
      const res = await api.get<ApiResponse<SessionInfo>>("/admin/auth/me");
      remember(res.data.data || null);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 401) {
        remember(null);
        return null;
      }
      throw err;
    }
    return current;
  },

  /** Ends the session on the server, not just in this browser. Throws if the server could not be reached. */
  async logout(): Promise<void> {
    try {
      await api.post("/admin/auth/logout");
    } catch (err) {
      // 401 means the session was already gone, which is what we wanted.
      if (!(axios.isAxiosError(err) && err.response?.status === 401)) throw err;
    }
    remember(null);
  },

  /** The server ends every other session and gives this browser a new one. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const res = await api.post<ApiResponse<SessionInfo>>("/admin/auth/password", { currentPassword, newPassword });
    if (res.data.data) remember(res.data.data);
  },

  isAuthenticated(): boolean {
    return current !== null;
  },

  getUsername(): string {
    return current?.username || "Admin";
  },

  async getStats(): Promise<ApiResponse<AdminStats>> {
    const res = await api.get("/admin/stats");
    return res.data;
  },
};
