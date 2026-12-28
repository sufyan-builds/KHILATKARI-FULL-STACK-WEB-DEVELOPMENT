# Security review, phase 2

Reviewed: sign-in, password storage, sessions, CSRF, rate limits, admin authorization, uploads,
Turnstile. The review was made by the same assistant that wrote the code. It is **not** a
third-party audit, and one is still advisable before real customer data is stored.

## Changed

| Finding | Severity | Fix |
|---|---|---|
| Phase 1 used a home-made password scheme (a proof computed in the browser plus a server key). It had no known break, but nobody had reviewed the design | High, design | Removed. Standard salted scrypt from `node:crypto` (N=32768, r=8, p=3), see `src/password.ts` |
| The public API sent the stored price of "price on request" products. The old backend does this too | Medium, information leak | Price is removed from public answers |
| Signing in again left the browser's previous session valid | Low | The old session is ended |
| There was no way to change the password or end other sessions | Medium | Account page. A change ends every session |
| Rate limits counted each IPv6 address on its own, so one visitor had countless addresses | Medium | Counted per /64 network |
| Blocked requests still wrote to the database, which could use up the daily quota | Low | No write once blocked |
| Request bodies were buffered before their size was checked | Low | `Content-Length` is checked first |
| Turnstile answers were accepted for any form or hostname | Medium | Action and hostname must match, 8 second timeout, no answer means no |
| Test keys could have reached production unnoticed | Medium | Refused when `ENVIRONMENT` is `production` |
| Session cookie had no prefix | Low | `__Host-` prefix on https |

## Checked and kept

- Every `/api/admin/*` route passes one `requireAdmin` check before routing.
- Session tokens are random, stored only as SHA-256, HttpOnly, SameSite=Strict, and expire after 12 hours.
- Every change needs the session's CSRF token, and the Origin header must match. No CORS.
- An unknown username takes as long as a wrong password.
- All SQL uses bound parameters. HTML pages carry a Content Security Policy.
- Uploads are recognised by their content, not their name. SVG and HTML are refused.

## Open

- Password hashing needs far more CPU than the 10 ms the Workers Free plan gives a request. It runs
  in a Durable Object, whose limits page says 30 seconds while its FAQ says "the same as Workers".
  **Only a real deployment can settle this.** If sign-in fails there, the Paid plan is needed. Do
  not lower the scrypt cost to fit.
- There is one admin role and no second factor. Cloudflare Access in front of `/admin` would add one.
- A hidden product or category can still be opened by someone who knows its exact link, as on the
  old site. The page is marked noindex.
- The page policy allows images and videos from any https address, because the admin panel accepts pasted links.
