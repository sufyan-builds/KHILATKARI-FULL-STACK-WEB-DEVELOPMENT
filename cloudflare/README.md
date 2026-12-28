# KhilatKari on Cloudflare (local proof of concept)

One Worker serves the built frontend (`../frontend/dist`), the API (`/api`) and
uploaded media (`/media`). Data is in D1, files are in R2. Everything here runs
locally: `wrangler.jsonc` holds placeholder resource ids and nothing is deployed.

## Run it

    npm ci
    npm --prefix ../frontend ci
    npm run setup     # build frontend, create local D1, seed it, create a local admin
    npm run dev       # http://localhost:8787

`npm run setup` writes a random local admin password to `.local-admin.json` and a
random `AUTH_PEPPER` to `.dev.vars`. Git ignores both files.
Restart `npm run dev` after rebuilding the frontend.

## Check it

    npm run typecheck
    npm test
    node scripts/smoke.mjs   # needs `npm run dev` running; writes test rows locally
    npm run check:media      # HEAD requests to the public media URLs

## Know before merging

- Do not merge into `main` before cutover: this frontend expects the Worker on its
  own origin and will not work with the current Vercel and Render setup.
- `seed/public-snapshot.json` is a capture of the public API, not a database export.
- Legacy admin password hashes cannot be carried over. Set a new password at cutover.
- `media_issues` records one product video that returns 404. It is unresolved.
