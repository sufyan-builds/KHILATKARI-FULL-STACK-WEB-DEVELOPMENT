# Moving KhilatKari from Atlas to Cloudflare

**Not the current plan.** The decision of 30 December 2026 is to start with a fresh database: follow
[PRODUCTION.md](PRODUCTION.md). This guide stays for the case that old records are wanted after all, and for
section 6, going back to the old site after the switch.

Status on 28 December 2026: rehearsed locally with made-up data and with the public
snapshot. Nothing here has been run against Atlas or a Cloudflare account. Every step
marked **Owner** needs the owner's own accounts and approval.

What moves: products, categories, appointments, homepage content.
What does not move: the admin password (the old hash cannot be reused, a new one is set)
and media. Photos and videos on Cloudinary keep their addresses, so **the Cloudinary
account must stay open** after the move.

The current address, `khilatkari.vercel.app`, belongs to Vercel and cannot be pointed at
Cloudflare. The move needs either the free `workers.dev` address or a domain the business owns.
The old address can then redirect to the new one.

## 1. Export from Atlas (Owner, read only)

`mongoexport` and `mongodump` only read. They come with MongoDB Database Tools.
Use a database user that has only the read role.

1. Work in `cloudflare/`. Git ignores the folder `atlas-export/`. It will hold customer
   names and phone numbers, so keep it off shared drives.
2. Put the connection string in a file, never on the command line, where other programs
   and the shell history can see it. Create `atlas-export/connection.yaml` with one line:

       uri: "<connection string, with the database name ms_fashions in it>"

3. Take a complete copy first. This is the master backup.

       mongodump --config=atlas-export/connection.yaml --gzip --archive=atlas-export/atlas-full.archive.gz

4. Export the four collections. `canonical` keeps number and date types exact.

       mongoexport --config=atlas-export/connection.yaml --collection=products --jsonFormat=canonical --out=atlas-export/products.json
       mongoexport --config=atlas-export/connection.yaml --collection=categories --jsonFormat=canonical --out=atlas-export/categories.json
       mongoexport --config=atlas-export/connection.yaml --collection=appointments --jsonFormat=canonical --out=atlas-export/appointments.json
       mongoexport --config=atlas-export/connection.yaml --collection=homepage_content --jsonFormat=canonical --out=atlas-export/homepage_content.json

   Each command prints how many records it exported. Write the numbers down.
   `admins` is left out on purpose.
5. Delete `connection.yaml`. Store `atlas-full.archive.gz` in two safe places.

## 2. Convert (local, no connection to anything)

    npm run atlas:convert -- atlas-export

The tool prints how many rows it read and wrote.

- A **note** is something it kept but changed, for example a booking whose product was
  deleted: the piece name stays and the link is dropped.
- A **blocker** is a row it cannot store without losing or inventing something. Nothing is
  written until every blocker is corrected in the exported file.
- A note about `/uploads/...` means that a file lives on the Render server's own disk. Save
  that file before Render is switched off.

## 3. Rehearse locally

Use a fresh folder, so the local demo data is not mixed in.

    npx wrangler d1 migrations apply DB --local --persist-to .wrangler/rehearsal
    npx wrangler d1 execute DB --local --persist-to .wrangler/rehearsal --file atlas-export/import.sql
    npx wrangler dev --persist-to .wrangler/rehearsal --port 8787

Run the count query the converter printed, with `--command`, and compare the numbers.
Then open the site and compare it with the live one: products, categories, homepage,
and the bookings in the admin panel.

## 4. Cutover checklist

Before the day (Owner approves, then these can be prepared):

- [ ] Independent review of the login code has been done, or the risk accepted
- [ ] Cloudflare account of the business itself, with two-factor sign-in
- [ ] D1 database and private R2 bucket created. Real ids in `wrangler.jsonc`, and the bucket has no public access
- [ ] Turnstile widget created for the final hostname. Real site key and secret set with
      `npx wrangler secret put TURNSTILE_SITE_KEY` and `npx wrangler secret put TURNSTILE_SECRET`
- [ ] `ENVIRONMENT` is `production` and `SITE_URL` is the final https address.
      The Worker then refuses the Turnstile test keys and marks its cookie Secure
- [ ] `MEDIA_PURGE_ENABLED` stays `false`
- [ ] Migrations applied with `--remote`, on an **empty** database. Never load `seed/seed.sql` there
- [ ] Deployed to the temporary `workers.dev` address first. Sign-in tested there several
      times: this shows whether the plan's CPU limit allows password hashing (docs/SECURITY.md)

On the day, at a quiet hour:

- [ ] Nobody edits in the old admin panel from this moment
- [ ] Fresh export (section 1), convert (section 2), no blockers
- [ ] `npx wrangler d1 execute <database> --remote --file atlas-export/import.sql`
- [ ] Count query matches the export numbers
- [ ] Admin created. This writes a random password to a file that Git ignores:
      `node scripts/create-local-admin.mjs --sql atlas-export/admin.sql --username <name> --out atlas-export/admin.json`,
      then run `admin.sql` with `wrangler d1 execute ... --remote --file`, sign in, change the
      password under Account, and delete both files
- [ ] On the temporary address: homepage, a product, a test booking, sign-in, one photo upload
- [ ] Test booking cancelled, D1 backup taken (section 5), current time written down
- [ ] Own domain pointed at the Worker, or the redirect from the old Vercel address switched on. **Vercel, Render and Atlas stay running**

Afterwards:

- [ ] Late bookings: export `appointments` from Atlas again and look for any created after the
      first export. Enter them by hand
- [ ] Sitemap resubmitted in Google Search Console, old address redirected to the new one
- [ ] Worker logs checked for errors daily for the first week
- [ ] Vercel and Render switched off only after 30 days without a rollback. The Atlas archive is kept

## 5. Backups after the move

| What | How | How often |
|---|---|---|
| Database, recent mistakes | D1 Time Travel, always on: any minute of the last 7 days on the Free plan, 30 days on Paid | automatic |
| Database, own copy | `npx wrangler d1 export <database> --remote --output backups/<date>.sql` | weekly, and before every migration or import |
| Uploaded photos | `rclone copy` from the R2 bucket to another provider or disk. Use `copy`, never `sync`: `sync` also deletes | weekly |
| Cloudinary media | download once from the Cloudinary console | once, before cutover |
| Code | Git | every change |

An export blocks other database requests while it runs, so do it at a quiet hour. It contains
customer data. Git ignores `backups/`.

Restore an export into a **new, empty** database, check it, then point the Worker at it:

    npx wrangler d1 execute <new database> --remote --file backups/<date>.sql

Undo a recent mistake in place. This replaces the whole database with its earlier state, and
bookings made since then are lost, so export first:

    npx wrangler d1 time-travel info <database> --timestamp <time>
    npx wrangler d1 time-travel restore <database> --timestamp <time>

Practise one restore every few months.

## 6. Rollback

**When:** bookings or sign-in fail for visitors and cannot be fixed within 30 minutes, or data is missing.

1. Point the domain back to Vercel, or switch off the redirect on the old address. The old site, its server and Atlas were never changed, so
   they work as before. Allow for DNS caching: lower the record's TTL the day before cutover.
2. Save what arrived on Cloudflare since cutover:

       npx wrangler d1 execute <database> --remote --json --command "SELECT * FROM appointments WHERE created_at >= '<cutover time in UTC>'"

3. Contact those customers from this list and enter their bookings in the old system. Product
   and text edits made since cutover have to be repeated there by hand.
4. Leave the Worker, D1 and R2 as they are for the investigation. Delete nothing.

A bad code change on its own does not need this: `npx wrangler rollback` returns to the previous
Worker version and leaves the data alone.
