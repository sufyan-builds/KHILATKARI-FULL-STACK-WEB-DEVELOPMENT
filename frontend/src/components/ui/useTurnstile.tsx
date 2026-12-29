import { useCallback, useEffect, useRef, useState } from "react";
import api from "../../services/api";
import type { ApiResponse } from "../../types";

interface TurnstileApi {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  reset(id: string): void;
  remove(id: string): void;
}
declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

// The Worker says whether the check is switched on; there is no key in the frontend build.
let siteKeyPromise: Promise<string | null> | null = null;
function loadSiteKey(): Promise<string | null> {
  siteKeyPromise ??= api
    .get<ApiResponse<{ turnstileSiteKey: string | null }>>("/config")
    .then((r) => r.data.data?.turnstileSiteKey ?? null)
    .catch((e) => {
      siteKeyPromise = null; // allow a retry on the next form
      throw e;
    });
  return siteKeyPromise;
}

let scriptPromise: Promise<TurnstileApi> | null = null;
function loadScript(): Promise<TurnstileApi> {
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    s.async = true;
    s.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error("Turnstile missing")));
    s.onerror = () => reject(new Error("Turnstile blocked"));
    document.head.append(s);
  }).catch((e) => {
    scriptPromise = null;
    throw e;
  });
  return scriptPromise;
}

/**
 * Cloudflare Turnstile for one form. Put `widget` above the submit button, send `token` with the request and
 * call `reset()` after a failed request, because a token works only once.
 */
export function useTurnstile(action: "booking" | "login") {
  const box = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const [siteKey, setSiteKey] = useState<string | null | undefined>(undefined); // undefined: not known yet
  const [token, setToken] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    loadSiteKey()
      .then((k) => !gone && setSiteKey(k))
      .catch(() => !gone && setSiteKey(null)); // the server still decides; the form shows its answer
    return () => {
      gone = true;
    };
  }, []);

  useEffect(() => {
    if (!siteKey) return;
    let gone = false;
    let turnstile: TurnstileApi | undefined;
    loadScript()
      .then((t) => {
        if (gone || !box.current) return;
        turnstile = t;
        id.current = t.render(box.current, {
          sitekey: siteKey,
          action,
          theme: "light",
          size: "flexible",
          callback: (value: string) => {
            setFailed(false);
            setToken(value);
          },
          "expired-callback": () => setToken(""), // it renews itself
          "error-callback": () => {
            setToken("");
            setFailed(true);
            return true;
          },
        });
      })
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
      if (turnstile && id.current) turnstile.remove(id.current);
      id.current = null;
    };
  }, [siteKey, action]);

  const reset = useCallback(() => {
    setToken("");
    if (id.current) window.turnstile?.reset(id.current);
  }, []);

  // The space is there from the start. If it appeared later, the button would move away under a finger or mouse.
  const widget = siteKey !== null ? (
    <div>
      <div ref={box} className="min-h-[65px]" data-testid="turnstile" />
      {failed && (
        <p role="alert" className="form-error">
          The security check could not load. Turn off any ad blocker for this page and reload it
          {action === "booking" ? ", or book with us on WhatsApp." : "."}
        </p>
      )}
    </div>
  ) : null;

  return { widget, token: token || undefined, waiting: siteKey !== null && !token, reset };
}
