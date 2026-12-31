# KhilatKari on Cloudflare (local, not deployed)

One Worker serves the built frontend (`../frontend/dist`), the API (`/api`) and
uploaded media (`/media`). Data is in D1, files are in private R2, and a Durable
Object without storage does the password hashing. Everything here runs locally.
`wrangler.jsonc` keeps the live site apart in `env.production`, with placeholders until the owner fills them in.

- [docs/PRODUCTION.md](docs/PRODUCTION.md): **launch guide**: settings, exact commands, free plan, backups, rollback
- [docs/MIGRATION.md](docs/MIGRATION.md): bringing old records over from Atlas (not the current plan)
- [docs/SECURITY.md](docs/SECURITY.md): what was reviewed, what changed, what is open

## Run it

    npm ci
    npm --prefix ../frontend ci
    copy .dev.vars.example .dev.vars
    npm run setup     # build frontend, create local D1, seed it, create a local admin
    npm run dev       # http://localhost:8787

`npm run setup` writes a random local admin password to `.local-admin.json`. Git
ignores it and `.dev.vars`. Restart `npm run dev` after rebuilding the frontend.

`.dev.vars.example` contains Cloudflare's public Turnstile test keys. Real keys are
set as Worker secrets at cutover, and the Worker refuses the test keys in production.

## Check it

    npm run typecheck
    npm test                 # Worker tests, then backup and restore (npm run test:backup)
    npm run e2e              # browser tests in Edge, on their own database (KK_BROWSER=chrome for Chrome)
    # Firefox and WebKit: once, set PLAYWRIGHT_BROWSERS_PATH to the full path of .wrangler/browsers and run
    # npx playwright install firefox webkit. Then keep that variable and set KK_BROWSER=firefox or webkit.
    # KK_PORT=8791 gives a second run its own server and database.
                             # KK_DEVICE="iPhone 17" npm run e2e -- e2e/1- runs the admin workflows at phone size
                             # e2e/devices.ts lists the 53 emulated screens; --workers=5 makes that part faster
    node scripts/smoke.mjs   # needs `npm run dev` running; writes test rows locally
    npm run check:media      # HEAD requests to the public media URLs
    npm run prod:check       # production settings, build and bundle; contacts no account
    npm run prod:verify http://localhost:8787   # health check for a running site, local or live

## Photos

The admin's browser makes smaller copies (480, 960, 1600 and at most 2400 pixels wide)
when a photo is uploaded, and the site serves the size that fits. The original stays
private. The Media library lists every upload and where it is used. An unused file can go
to the bin after 7 days and can be restored. Deleting for good is switched off
(`MEDIA_PURGE_ENABLED`). Cloudinary files are never touched.

## Know before merging

- Do not merge into `main` before cutover: this frontend expects the Worker on its
  own origin and will not work with the current Vercel and Render setup.
- `seed/public-snapshot.json` is a capture of the public API, not a database export.
- Legacy admin password hashes cannot be carried over. Set a new password at cutover.
- `media_issues` records one product video that returns 404. It is unresolved.
