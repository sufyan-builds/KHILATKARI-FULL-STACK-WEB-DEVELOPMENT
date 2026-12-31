import { useCallback, useEffect, useRef, useState } from "react";
import { RotateCcw } from "lucide-react";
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

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const SCRIPT_TIMEOUT = 10_000;
const RETRY_AFTER = [1500, 4000]; // two automatic retries, then the visitor gets a button
const RETRY_WITHIN = 15_000; // but nobody waits for a third slow attempt
const SLOW_AFTER = 20_000;

/**
 * The Worker says whether the check is switched on; there is no key in the frontend build. Returns null only when the
 * server says clearly that no check is needed. Everything else that is not a key is an error, never "no check".
 */
let siteKeyPromise: Promise<string | null> | null = null;
function loadSiteKey(): Promise<string | null> {
  siteKeyPromise ??= api
    .get<ApiResponse<{ turnstileSiteKey: string | null; turnstileRequired: boolean }>>("/config", { timeout: 8000 })
    .then((r) => {
      const config = r.data.data;
      if (config?.turnstileSiteKey) return config.turnstileSiteKey;
      if (config?.turnstileRequired === false) return null;
      throw new Error("The security check is not set up");
    })
    .catch((e) => {
      siteKeyPromise = null; // the next attempt asks again
      throw e;
    });
  return siteKeyPromise;
}

let scriptPromise: Promise<TurnstileApi> | null = null;
function loadScript(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  scriptPromise ??= new Promise<TurnstileApi>((resolve, reject) => {
    const s = document.createElement("script");
    const fail = (reason: string) => {
      clearTimeout(timer);
      s.remove(); // a new attempt needs a new element
      scriptPromise = null;
      reject(new Error(reason));
    };
    const timer = setTimeout(() => fail("Turnstile did not answer"), SCRIPT_TIMEOUT);
    s.src = SCRIPT;
    s.async = true;
    s.onload = () => {
      if (!window.turnstile) return fail("Turnstile missing");
      clearTimeout(timer);
      resolve(window.turnstile);
    };
    s.onerror = () => fail("Turnstile blocked");
    document.head.append(s);
  });
  return scriptPromise;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * off: the server needs no check (local development without keys). loading: settings or script on their way.
 * waiting: the widget is on the page and has given no valid token yet. ready: there is a token. failed: needs "Try again".
 */
type State = "off" | "loading" | "waiting" | "ready" | "failed";

/**
 * Cloudflare Turnstile for one form. Put `widget` above the submit button, send `token` with the request, keep the
 * button disabled while `waiting` is true, and call `reset()` after a failed request, because a token works only once.
 * The server checks every token itself; nothing here can replace that.
 */
export function useTurnstile(action: "booking" | "login") {
  const [box, setBox] = useState<HTMLDivElement | null>(null); // state, not a ref: a form shown again gets a new widget
  const id = useRef<string | null>(null);
  const [state, setState] = useState<State>("loading");
  const [token, setToken] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [slow, setSlow] = useState(false);

  useEffect(() => {
    if (!box) return;
    let gone = false;
    let turnstile: TurnstileApi | undefined;
    const lose = (next: State) => {
      if (gone) return;
      setToken("");
      setState(next);
    };

    const start = async () => {
      const began = Date.now();
      for (let i = 0; ; i++) {
        try {
          const sitekey = await loadSiteKey();
          if (gone) return;
          if (sitekey === null) return setState("off");
          turnstile = await loadScript();
          if (gone) return;
          id.current = turnstile.render(box, {
            sitekey,
            action,
            theme: "light",
            size: "flexible",
            callback: (value: string) => {
              if (gone || !value) return;
              setToken(value);
              setState("ready");
            },
            "expired-callback": () => lose("waiting"), // it fetches a new token itself
            "timeout-callback": () => lose("waiting"), // the visitor did not finish in time; the widget starts again itself
            "unsupported-callback": () => lose("failed"),
            "error-callback": () => {
              lose("failed"); // Turnstile keeps trying; if it succeeds, callback() above ends this state
              return true;
            },
          });
          return setState((s) => (s === "loading" ? "waiting" : s));
        } catch {
          if (gone) return;
          if (i >= RETRY_AFTER.length || Date.now() - began > RETRY_WITHIN) return lose("failed");
          await wait(RETRY_AFTER[i]);
          if (gone) return;
        }
      }
    };
    void start();

    return () => {
      gone = true;
      if (turnstile && id.current) turnstile.remove(id.current);
      id.current = null;
      setToken("");
      setState((s) => (s === "off" ? s : "loading"));
    };
  }, [box, action, attempt]);

  // Neither an answer nor an error, for example when only the inner frame is blocked.
  useEffect(() => {
    if (state !== "waiting") return;
    const timer = setTimeout(() => setSlow(true), SLOW_AFTER);
    return () => {
      clearTimeout(timer);
      setSlow(false);
    };
  }, [state]);

  const reset = useCallback(() => {
    setToken("");
    setState((s) => (s === "ready" ? "waiting" : s));
    if (id.current) window.turnstile?.reset(id.current);
  }, []);

  const retry = () => {
    setToken("");
    setState("loading");
    setAttempt((n) => n + 1);
  };
  const retryButton = (
    <button type="button" className="btn-quiet mt-2" onClick={retry}>
      <RotateCcw size={14} aria-hidden /> Try again
    </button>
  );

  // The space is there from the start. If it appeared later, the button would move away under a finger or mouse.
  const widget = state !== "off" ? (
    <div data-turnstile-state={state}>
      <div className="relative">
        {state === "loading" && (
          <p role="status" className="absolute inset-0 flex items-center justify-center text-xs text-text-secondary">
            Loading the security check…
          </p>
        )}
        <div ref={setBox} className="min-h-[65px]" data-testid="turnstile" />
      </div>
      {state === "failed" && (
        <div role="alert">
          <p className="form-error">
            The security check could not load. Check your connection or turn off any ad blocker for this page, then try again
            {action === "booking" ? ", or book with us on WhatsApp." : "."}
          </p>
          {retryButton}
        </div>
      )}
      {state === "waiting" && slow && (
        <div role="status">
          <p className="text-xs text-text-secondary mt-1">The security check is not finished yet. If nothing happens above, start it again.</p>
          {retryButton}
        </div>
      )}
    </div>
  ) : null;

  return { widget, token: token || undefined, waiting: state !== "off" && !token, reset };
}
