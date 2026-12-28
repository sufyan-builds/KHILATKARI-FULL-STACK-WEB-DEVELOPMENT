import { lazy, type ComponentType } from "react";

const RELOAD_KEY = "khilatkari_chunk_reload_at";
const RELOAD_COOLDOWN_MS = 60_000;

/**
 * React.lazy for route pages that survives a new deployment.
 *
 * A tab opened before a deploy asks for script files that no longer exist.
 * Reloading once picks up the new index.html and its current file names. The
 * cooldown prevents a reload loop when the failure has another cause, in which
 * case the error reaches the ErrorBoundary.
 */
export function lazyPage<T extends ComponentType>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await load();
    } catch (err) {
      let last = 0;
      try {
        last = Number(sessionStorage.getItem(RELOAD_KEY)) || 0;
        if (Date.now() - last > RELOAD_COOLDOWN_MS) {
          sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
          window.location.reload();
          return await new Promise<never>(() => {});
        }
      } catch {
        // Without session storage a loop cannot be ruled out, so do not reload
      }
      throw err;
    }
  });
}
