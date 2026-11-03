# Back Bar 2.0

Private cocktail and bar-management web app for a group of UK venues: one admin
manages recipes, ingredients, menus and venues; venue staff see their own menus,
keep their own venue's ingredients and stock (what each role may do is in
`src/lib/permissions.ts`), request new items and send supply requests; customers
see a no-login QR menu.

Back Bar 2.0 continues the original Lovable-built Back Bar independently. Nothing
is synced to Lovable. Project documentation and work logs live in Notion
("Ai bar app" → "Back Bar 2.0 — Work log").

## Stack

React 19 + TypeScript, TanStack Start/Router/Query, Tailwind v4. Backend is
Supabase (Postgres with row-level security, Auth, private Storage), project
`back-bar-2` in London (eu-west-2).

## Setup

1. Copy `.env.example` to `.env` and fill in the Supabase URL, publishable key and
   the server-only secret key (Supabase dashboard → Project Settings → API Keys).
2. `bun install --frozen-lockfile` (Bun 1.4.4), then `bun run dev`.
3. `bun run test` runs the test suite.

## Role tests

`src/test/roles.integration.test.ts` proves that nobody can reach another venue,
or a cost they shouldn't see, through the database or the server logic. It signs
in as every role against the disposable `back-bar-test` project (ref
`xyujoujlldsmnoavutep`), and refuses to run against any other project, including
live. It is skipped unless all four variables below are set.

1. Set these for the one shell that runs the tests, keeping the values outside the
   repo: `RBAC_TEST_URL`, `RBAC_TEST_PUBLISHABLE_KEY`, `RBAC_TEST_SECRET_KEY` and
   `RBAC_TEST_PASSWORD_SEED` (any long random string; test passwords are derived
   from it and never stored).
2. `bun scripts/seed-rbac-test.ts` creates the made-up venues, accounts, menu and
   stock lists. It sends no email and is safe to re-run. Re-run it if you change
   the seed.
3. `bun run test` runs everything, or `bun run test src/test/roles.integration.test.ts`
   for only these. Accounts the tests create are named `rbac-tmp-…` and removed
   afterwards.

The inventory has its own integration files, which need the same variables and run
the same way: `inventory.integration.test.ts` (tables, access rules and database
functions), `inventory.server.integration.test.ts` (the server layer per role),
`app-inventory.integration.test.ts` (the app on the inventory records) and
`acceptance.integration.test.ts` (spec checks 1 to 8, across two organisations).
Run them one file at a time, because each signs in every account and together they
can hit the auth rate limit. Items they create are named `req …` and stay on the
test project, because stock history can't be deleted.

### Smoke test of a real build

`src/test/served.smoke.test.ts` sends real HTTP requests to a production build
running locally against `back-bar-test`, so it covers the auth middleware,
validators and server imports, and per role the inventory: catalogue, overview,
a request and its approval, stock and minimum updates, and the refusals for other
venues and for Bartender or Viewer edits and approvals. It is skipped unless `scripts/smoke-served.ts` runs
it. Build it away from the live `.env`, in a throwaway worktree outside the repo:

1. `git worktree add --detach <folder> HEAD`
2. Link dependencies with a junction, from cmd:
   `mklink /J <folder>\node_modules <repo>\node_modules`
3. In `<folder>`, create a `.env` with only test-project values, using the names in
   `.env.example`. Leave `SUPABASE_SERVICE_ROLE_KEY` out.
4. In `<folder>`: `NITRO_PRESET=node-server bun run build:selfhost`
5. In `<folder>`, with the four `RBAC_TEST_*` variables set for that shell:
   `bun scripts/smoke-served.ts`. It refuses to start if the URL, `.env` or build
   aren't test-project only, and gives the secret key to the server process alone.
6. Remove the junction first, from cmd: `rmdir <folder>\node_modules`. Never delete
   it with a recursive delete, which could empty the real `node_modules`.
7. `git worktree remove --force <folder>`, then check `git worktree list` shows only
   the main checkout.

## Database

- Schema: `drizzle/migrations/0000`–`0017`, applied in order (`deploy/schema.sql`
  holds the same for a fresh project). `0018_inventory_switch.sql` was the last
  step of the switch, applied by hand to live on 3 Nov 2026, and isn't in the
  journal: on a fresh project run it after the rest (read its header first). It
  makes venues need an organisation, leaves `save_bar_state` as the only way to
  write `bar_state`, and removes the old ingredients and stock from it, so the
  migrate script can't run after it.
- Inventory: organisations, shared ingredient definitions, each venue's own
  catalogue and stock (`venue_ingredients`), costs in two separate tables, an
  append-only `stock_movements` history and `stock_item_requests`. Signed-in users
  can't write these tables directly; every change goes through a database function
  that checks the role and venue from the session.
- `scripts/migrate-inventory.ts` moves ingredients and stock lists out of
  `bar_state` into those tables and checks every value. `--target test` or
  `--target live --confirm-live` is required; it is a dry run unless `--apply` is
  given, `--check` only compares, and it is safe to re-run. After `--apply` or
  `--check` it prints the figures to compare with the expected ones:
  organisations, venues linked, definitions per organisation, rows by status,
  migrated movements, and each counted venue's value rounded per line and
  unrounded.
- Menu data: `supabase/seed/`. `scripts/import_sbn_menus.py` rebuilds the Six by
  Nico seed from `SBN Cocktail Master.xlsx` and prints a check report;
  `bun scripts/seed-sql.ts` prints SQL that loads an empty database (classics +
  venue menus + the Six by Nico venue). Venue menus are kept out of `src/` so
  internal specs never ship in the public website bundle.
- Unknown prices, bottle sizes, ABV and measures are stored as unknown and shown
  as "—" / "Amount TBC", never as zero.

## Hosting

See `SELF_HOSTING.md` and `deploy/` (Node 22 server build: `bun run build:selfhost`).
