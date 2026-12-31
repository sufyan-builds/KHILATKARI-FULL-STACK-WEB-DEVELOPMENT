# Security review

## Phase 3 independent review, 31 December 2026

Three reported findings were checked against the code and reproduced with tests. All three were real.

| Finding | Severity | Fix |
|---|---|---|
| Smaller copies were not counted, and uploads at the same moment could pass the storage limit together | High, cost | `media_objects` counts every object; space is reserved in one statement before writing (`src/storage.ts`) |
| An upload cut off between storage and database left a file nobody counted | Medium, cost | The row exists before the file; clean-up, daily comparison and a repair button |
| The media backup saved the resized public copy, not the original, and could not be restored | High, data | `backup:media` and `restore:media` copy the objects themselves and compare SHA-256 |
| If the settings request failed, the page sent the form without a security check and offered no way to load it again. The server refused, so nothing got through | Medium | Clear loading, unavailable and retry states; the button stays off without a valid token |

Found in addition:

| Finding | Severity | Fix |
|---|---|---|
| A production site with a missing Turnstile key told the page "no check needed" | Low | `/api/config` also says whether a check is required |
| Trouble at Cloudflare or a wrong secret looked like the visitor's failed check | Low | 503 and a log entry; expired tokens get their own message. All are refused |
| A request body without a declared size was read completely before its size was checked | Low | Reading stops at the limit |
| A second upload of an existing copy replaced a file that browsers cache for a year | Low | An existing copy is never replaced |
| Deleting for good with R2 switched off gave a general error | Low | Clear answer |
| `ws` 8.23.1, used only by the local test tools, has known denial of service faults | Low, not deployed | Pinned to 8.23.4 |

Checked again without a finding: password hashing and its Durable Object, session creation, expiry, sign-out and
cookies, rate limits, CSRF and Origin checks, the single `requireAdmin` gate, bound SQL, migration order, upload
signatures, sizes and types, access to originals, hostname and form checks of Turnstile, secrets, error answers.

## Phase 3, 30 December 2026

Second pass over the complete server code, this time looking for what goes wrong when production is set up
badly or attacked. Same limits as below: **not** a third-party audit, and nothing was tested on Cloudflare.

| Finding | Severity | Fix |
|---|---|---|
| If a Turnstile key was missing in production, booking and sign-in silently ran without the bot check | High | They answer 503 until both keys are set |
| A missing or misspelt `ENVIRONMENT` gave the relaxed development behaviour | Medium | Anything except "development" counts as production |
| The site answered on every hostname and on plain http, where the session cookie has no Secure flag | Medium | In production only `SITE_URL` answers; GET is forwarded, everything else refused |
| Sign-in was limited per address only, so many addresses could guess together and keep the hashing object busy | Medium | Also 30 a minute in total, counted after the bot check so bots cannot lock the owner out |
| Preview addresses would have been extra public doors to the live database | Medium | Switched off |
| Uploads had no total limit, and R2 bills above its free amount | Medium, cost | Uploads stop at 7 GB |
| Nothing showed files left in storage without an entry, or entries without a file | Low | "Check storage" in the media library |
| Running the starting data again could bring back deleted products | Low, data | The seed remembers that it ran |
| Visitor addresses in the rate limit table were removed only when an admin signed in | Low, privacy | Also with every booking |
| A new password could equal the old one or contain the username | Low | Refused |
| A failure of the hashing object gave a general error | Low | Clear 503, logged, never counted as right or wrong password |

Also checked: no secrets in the files or the Git history (pattern search), every SQL value is bound and column
names come from fixed lists, no `dangerouslySetInnerHTML`, sessions and customer data are never in browser
storage, errors sent to visitors contain no internals.

Accepted for now: a photo without a resized copy (HEIC, or while the copies are still uploading) is served as the
original, with its camera data. Convert HEIC photos to JPEG before uploading.

## Phase 2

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

- Password hashing needs about 0.6 s of CPU and runs in a Durable Object. The evidence that the Free plan
  allows this is good, but only a real sign-in on the owner's account proves it (docs/PRODUCTION.md, section 5).
- There is one admin role and no second factor. Cloudflare Access in front of `/admin` would add one.
- A hidden product or category can still be opened by someone who knows its exact link, as on the
  old site. The page is marked noindex.
- The page policy allows images and videos from any https address, because the admin panel accepts pasted links.
