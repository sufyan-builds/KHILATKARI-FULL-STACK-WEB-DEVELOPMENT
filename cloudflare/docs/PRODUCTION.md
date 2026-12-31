# Putting KhilatKari on Cloudflare

Written 30 December 2026. Everything here was prepared and rehearsed on a local computer.
**Nothing has been tested on Cloudflare itself yet.** The steps marked "you" need the owner's own
Cloudflare account and are never run by an assistant.

The old site (Vercel, Render, Atlas, Cloudinary) is not touched by any step and stays on as the fallback.
Cloudinary must stay open afterwards too: the catalogue photos are still served from there.

## 1. What goes where

| Part | Cloudflare service | Name |
|---|---|---|
| Website, API, admin panel | Worker with Static Assets | `khilatkari` |
| Products, categories, bookings, page texts, sign-in | D1 database | `khilatkari` |
| New photo and video uploads | R2 bucket, private | `khilatkari-media` |
| Password hashing | Durable Object `PasswordHasher`, stores nothing | created by the deployment |
| Bot check on booking and sign-in | Turnstile | widget `KhilatKari` |

`wrangler.jsonc` has two environments. The top level is your computer (`npm run dev`), with a dummy
database id, so it cannot be deployed. `env.production` is the live site, used only by `npm run prod:*`.

## 2. Settings and secrets

| Value | Kind | Who makes it | Where it goes |
|---|---|---|---|
| D1 database id | public | you, step 3 | `env.production` in `wrangler.jsonc` |
| `SITE_URL` | public | you, step 4 | same |
| `TURNSTILE_SITE_KEY` (starts with `0x`) | public, every visitor's browser sees it | you, step 5 | same |
| `TURNSTILE_SECRET` | **secret** | you, step 5 | `npx.cmd wrangler secret put`, nowhere else |
| Admin password | **secret** | made on your computer, step 8 | your password manager |
| `ENVIRONMENT`, `SESSION_TTL_HOURS`, `ALLOWED_ORIGINS`, `MEDIA_PURGE_ENABLED`, `MEDIA_MAX_GB` | public | already prepared | same file |

Never paste a secret into a chat, an email or a file in this project. The site needs no Cloudflare API
token, no R2 access key and no Cloudinary key.

## 3. First launch

Open PowerShell in the `cloudflare` folder. Run one command at a time and stop if one fails. The commands
say `npm.cmd` and `npx.cmd` because Windows blocks the plain `npm` and `npx` scripts on this laptop.

1. **Sign in (you).** A browser opens. Check that it shows your own account before you allow it.

       npx.cmd wrangler login
       npx.cmd wrangler whoami

   If `whoami` shows somebody else's account, run `npx.cmd wrangler logout` and start again.

2. **Switch on R2 (you decide).** Dashboard, *Storage & databases*, *R2*, *Overview*. Cloudflare shows a
   checkout for the R2 subscription and is widely reported to ask for a payment method, although the free
   amount costs nothing. If you do not want that, stop here for R2 and use "Without R2" below.

3. **Create the storage (you).** Copy the `database_id` that the first command prints into
   `REPLACE_WITH_D1_DATABASE_ID`. If wrangler offers to edit the settings file, answer no.

       npx.cmd wrangler d1 create khilatkari --location apac
       npx.cmd wrangler r2 bucket create khilatkari-media

   Leave the bucket private: no public access, no r2.dev address, no CORS rule. The Worker is its only door.

4. **The address (done).** Worker name `khilatkari` plus the account subdomain `sufyanbuilds.workers.dev` gives
   `https://khilatkari.sufyanbuilds.workers.dev`, already set as `SITE_URL`. If the Worker name or the
   subdomain ever changes, change `SITE_URL` too.

5. **Create the bot check (you).** Dashboard, *Turnstile*, *Add widget*. Name `KhilatKari`, mode
   *Managed*, hostname `khilatkari.sufyanbuilds.workers.dev`. The shorter `sufyanbuilds.workers.dev` also works,
   because Turnstile includes subdomains, but it covers every other Worker in the account too. The server accepts
   only tokens made on the exact address in `SITE_URL`. Put the **site key** into
   `REPLACE_WITH_TURNSTILE_SITE_KEY`. Keep the page open for the secret key in step 7.

6. **Check, then fill the database.** The first command only looks. The seed may be repeated safely.

       npm.cmd run prod:check
       npm.cmd run prod:migrate
       npm.cmd run prod:seed

7. **Deploy, then store the secret (you).** Until the secret is stored, booking and sign-in answer
   "unavailable" on purpose. The second command asks for the secret key; paste it there.

       npm.cmd run prod:deploy
       npx.cmd wrangler secret put TURNSTILE_SECRET --env production

8. **Create the admin login (you).** Choose the username. A random password is made on your computer;
   only its hash is sent. Do not use the password of the local test site.

       mkdir backups
       node scripts/create-local-admin.mjs --sql backups/admin.sql --out backups/admin-login.json --username <name>
       npx.cmd wrangler d1 execute DB --env production --remote --file backups/admin.sql

   Open `backups/admin-login.json`, save the login in your password manager, then delete both files.
   If `mkdir` says the folder already exists, that is fine.

9. **Verify.**

       npm.cmd run prod:verify https://khilatkari.sufyanbuilds.workers.dev

   Then by hand, in this order:
   - sign in at `/admin/login`, sign out, sign in again, ten times in ten minutes. This is the free plan
     test, see section 5;
   - change the password on the Account page;
   - upload a photo and a short video, attach them to a test product, look at it on a phone, delete it;
   - send one test booking, find it under Appointments, set it to cancelled;
   - Dashboard, *Workers & Pages*, *khilatkari*, *Logs*: no errors, and CPU time under 10 ms for
     everything except the password object.

Nobody knows the new address yet, so there is time to fix things. The old site is still the public one.

### Without R2

Put `//` in front of the `r2_buckets` line in `env.production`. The site, catalogue, bookings and admin
panel work and all present photos show. Uploading answers "storage is not switched on". Pasted https
links still work. To add R2 later, remove the `//`, create the bucket and deploy again.

### Your own domain, later

Add the domain to the same Cloudflare account, then in `env.production` switch on `routes` with the
domain, set `SITE_URL` to it, add the domain to the Turnstile widget's hostnames, and run
`npm.cmd run prod:deploy`. The workers.dev address then forwards to the domain. `khilatkari.vercel.app`
belongs to Vercel and cannot move; it can only forward.

Cloudflare recommends an own domain over workers.dev for production.

## 4. Every later update

    npm.cmd run prod:backup
    npm.cmd run prod:migrate
    npm.cmd run prod:deploy
    npm.cmd run prod:verify <site address>

`prod:deploy` refuses to run when a setting is missing, the build is absent or it still calls the old server.

## 5. Free plan

Limits from Cloudflare's documentation, read on 30 December 2026.

| Service | Free allowance | What the site needs |
|---|---|---|
| Worker requests | 100,000 a day, then errors until 00:00 UTC | 4 to 6 per page view (measured), plus one per uploaded photo or video shown |
| Worker CPU | 10 ms per request | our own code: 0.2 to 2 ms on a slow laptop |
| Static files | unlimited, free | app files and built-in photos |
| D1 | 5 million rows read and 100,000 written a day, 500 MB per database | estimated dozens of rows per page view with today's 2 products; grows with the catalogue |
| Durable Objects | 100,000 requests and 13,000 GB-s a day | one request per sign-in |
| R2 | 10 GB, 1 million writes and 10 million reads a month | uploads stop at 7 GB, originals and smaller copies together |
| Turnstile | free, 20 widgets | 1 widget |

**Workers, D1 and Durable Objects stop at their free limit; they do not bill.** R2 is the one service that
can bill once it is switched on. Two things hold it inside the free amount: uploads stop at `MEDIA_MAX_GB`,
and every read passes through the Worker, whose 100,000 requests a day at up to 3 reads each stay under
10 million a month. This protection ends if the bucket is made public or the account moves to Workers Paid.

### Storage limit

Every object in the bucket has a row in the table `media_objects`: originals, smaller copies and uploads still
running. Space is set aside in one database statement before anything is written, so uploads at the same moment
cannot pass the limit together. An upload that breaks off stays counted until it is cleaned up (after 6 hours, at
the next upload). Once a day, before an upload, the table is compared with the bucket and corrected.

**This is a limit of this application, not a billing cap.** Cloudflare has no switch that stops R2 at 10 GB. The
limit does not see:

- other buckets in the same account. The free 10 GB count for the whole account;
- files put into the bucket by hand, until the next comparison;
- the number of reads and writes. They are only bounded by the Worker's daily request limit.

How to see the real numbers: *Check storage* in the admin panel (reads the bucket itself); dashboard, *R2*,
*Overview*, the bucket, *Metrics*; and for money the *Billable usage* page under *Billing*, where Cloudflare
also describes budget alerts. Look once a month, and after adding many videos.
Sources: developers.cloudflare.com/r2/pricing, /r2/platform/metrics-analytics and /billing/understand/usage-based-billing.

### Password hashing

Passwords use salted scrypt with N=2^15, r=8, p=3, one of the settings OWASP lists as minimum. That is
about 0.6 s of CPU on the test laptop, sixty times what a Worker request may use.

| Option | Result |
|---|---|
| scrypt in the Worker | not possible, over 10 ms |
| Web Crypto PBKDF2 in the Worker | not possible: OWASP asks for 600,000 rounds, Cloudflare's runtime stops at 100,000, and even those took 106 ms |
| fewer rounds to fit 10 ms | rejected, it weakens the protection |
| **scrypt in a Durable Object** | **chosen.** The rest of a sign-in, session creation and password change stays in the Worker and is light |
| hashing in the visitor's browser | possible, but a design of our own that would need an outside review |
| Cloudflare Access in front of `/admin` | good second lock, but its free plan asks for payment details |
| passkeys instead of passwords | fits 10 ms, but changes how the owner signs in |

Evidence that the object may use enough CPU on the Free plan:

- the Durable Objects limits page lists 30 seconds of CPU per request, without a different figure for Free;
- the Workers limits page tells people who hit the CPU limit to move the work to Durable Objects;
- an independent test on a Free account, 19 November 2026, completed about 25 s of CPU in one request and
  was stopped at about 35 s
  (https://github.com/C0ntr0lledCha0s/logseq-cloudflare-selfhost/pull/55).

Against it: the FAQ says objects have "the same per invocation CPU limits as any Workers do". So it is
very likely, not proven for this account. Step 9 proves it. **If sign-in keeps failing with "exceeded CPU"
in the logs, do not launch and do not lower the scrypt settings.** Visitors are not affected by such a
failure, only the admin panel.

## 6. Backup and recovery

| What | How | When |
|---|---|---|
| Database, any minute of the last 7 days | D1 Time Travel, automatic | always on |
| Database, own copy | `npm.cmd run prod:backup` | weekly, and before every update |
| Photos and videos | `npm.cmd run backup:media` | once before launch, then monthly, and always together with the database copy |

Undo a mistake in the live database. Everything written since that time is lost, so back up first:

    npm.cmd run prod:backup
    npx.cmd wrangler d1 time-travel info DB --env production --timestamp 2027-01-15T10:00:00Z
    npx.cmd wrangler d1 time-travel restore DB --env production --timestamp 2027-01-15T10:00:00Z

Rebuild from an own copy: always into a new, empty database, without running the migrations first.

    npx.cmd wrangler d1 create khilatkari-restored
    npx.cmd wrangler d1 execute khilatkari-restored --remote --file backups/<file>.sql

Then put the new id and name into `env.production` and run `npm.cmd run prod:deploy`. This export and restore was rehearsed
locally: all tables, rows and indexes came back.

### Photos and videos

`backup:media` reads with your own wrangler login, never through a public address, and saves to `backups/media/`:

- `r2/`: every original and every smaller copy, byte for byte, under its own key;
- `external/`: files the pages still show from Cloudinary;
- `manifest.json`: size, SHA-256 and content type of each file, and the library entries.

Repeat it as often as you like. Good files are checked and kept, broken or unfinished ones are fetched again, and
files later deleted from the site stay in the folder. It ends with "Backup complete", and `manifest.json` says
`"complete": true`, only if every original and every copy is there. The one accepted gap is a file at another
address whose loss is recorded in `media_issues` (today the saree video); `externalMissing` lists it by name.
A file that is gone from storage is named, and an earlier good copy of it is never thrown away. The list of files
comes from the database, so press *Check storage* in the media library first and repair the list if it asks.
The built-in pictures (`/images`) are in Git. Keep a second copy of `backups/` on another disk.

To bring files back, restore the database first (above), then:

    npm.cmd run restore:media -- --live

It uploads what is missing, reads every file back and compares it, puts back missing library entries, and checks
that the pages use no file outside the library. It never overwrites or deletes: a different file under the same
name is reported and left alone. It does not look at the 7 GB limit; it needs as much room as the backup has.
Rehearse with `--local` instead of `--live` (after `backup:media -- --local`). Both commands were tested with
real local storage, not yet against Cloudflare.

## 7. Media

- The bucket is private. The Worker checks file content, sets the type itself and hides the originals of
  resized photos, which can contain GPS positions.
- **Unused files:** Admin, *Media library*, *Not used*, *Move to bin* (7 days after upload). Restoring always
  works. Permanent deletion is off; `MEDIA_PURGE_ENABLED` switches it on for files 30 days in the bin.
- **Orphans:** *Check storage* on the same page compares the list with the bucket and changes nothing. If something
  does not agree, *Repair the list* appears. It counts every file, puts an original without an entry back into the
  library, where it can go to the bin like any other, and clears entries of copies that no longer exist. It
  deletes no original. Copies whose original is gone are deleted only if `MEDIA_PURGE_ENABLED` is on and no page
  uses them. A library entry whose file is lost is kept and named, because only a backup can bring it back.
  The same repair runs by itself before the first upload of a day.
- **The missing saree video** belongs to "Original Pure Chiffon Saree Adorned with Gold Mukesh". Cloudinary
  answers 404; no copy exists in this project or its history. The reference is kept, and the table
  `media_issues` records it. To solve it: look for the original on the phone that filmed it, in WhatsApp
  chats, on Instagram (own posts can be downloaded) and in Cloudinary's backups. Then edit the product,
  upload the video and remove the old line. After that:
  `npx.cmd wrangler d1 execute DB --env production --remote --command "UPDATE media_issues SET status = 'resolved'"`

## 8. Rollback

A bad update, data untouched. The second command restores the version before the last one:

    npx.cmd wrangler deployments list --env production
    npx.cmd wrangler rollback --env production

A version from before a database migration still works here, because migrations so far only add things.
The very first deployment has nothing to go back to. Before the old address forwards to the new one, going back means doing nothing:
the old site is still the public one. Afterwards, switch the forwarding off, and enter bookings made in the
meantime by hand (`docs/MIGRATION.md`, section 6).
