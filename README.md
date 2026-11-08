# Back Bar 2.0

Private cocktail and bar-management web app for a group of UK venues: one admin
manages recipes, ingredients, menus and venues; venue staff see their own menus,
keep their own venue's ingredients and stock (what each role may do is in
`src/lib/permissions.ts`), request new items and send supply requests; Supervisors
and above order stock from suppliers and receive deliveries; every venue keeps its
compliance checks (fridge temperatures, cleaning and the like) on a daily sheet;
customers see a no-login QR menu.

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

Purchasing adds three more, run the same way: `purchasing.integration.test.ts`
(tables, access rules and the order, delivery and request functions),
`purchasing.server.integration.test.ts` (the server layer per role) and
`purchasing-migrate.integration.test.ts` (the supplier and request data move and
its checks).

Compliance adds `compliance.integration.test.ts` (every role at its own venue, another
venue of the brand and another brand: reading, adding, editing, archiving and
completing checks, templates, photo upload and read, append-only entries, corrections
and the database's own result), run the same way. Checks it makes are named `cmp …`
and stay, because entries can't be deleted.

Checklists add `checklist.integration.test.ts` (turning a brand checklist on, other venues
seeing and recording nothing, initials on temperatures, weekly tasks kept off the day, the
database's own completion at manager sign-off, never your own sign-off, and nothing
changing once signed off), run the same way. Templates it makes are named `cmp …`.

### Smoke test of a real build

`src/test/served.smoke.test.ts` sends real HTTP requests to a production build
running locally against `back-bar-test`, so it covers the auth middleware,
validators and server imports, and per role the inventory: catalogue, overview,
a request and its approval, stock and minimum updates, and the refusals for other
venues and for Bartender or Viewer edits and approvals; and purchasing: a supply request
reviewed, an order created, filled, sent, received with a new price and closed, and the
refusals and absence of prices, spend and account details for Bartender, Viewer and the
other venue. Notifications: each role's bell answer (a Viewer's is empty), and that no alert carries a
price, cost or supplier. It is skipped unless `scripts/smoke-served.ts` runs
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

- Schema: `drizzle/migrations/0000`–`0017`, `0019`–`0025`, `0027`–`0029` (the User Admin role), `0030`–`0032` (compliance), `0033` (head office), `0034`–`0035` (notifications), `0036` (checklists), applied in order
  (`deploy/schema.sql` holds the same for a fresh project). Two files aren't in the
  journal and are applied by hand (read each header first):
  `0018_inventory_switch.sql` was the last step of the inventory switch, applied to
  live on 3 Nov 2026; on a fresh project run it after the rest. It makes venues need
  an organisation, leaves `save_bar_state` as the only way to write `bar_state`, and
  removes the old ingredients and stock from it, so the inventory migrate script
  can't run after it. `0026_drop_supplier_text.sql` is the last step of purchasing,
  run last of all (see below).
- Compliance (0030, 0031): checks per venue (tick or reading with a range; daily, weekly,
  monthly or every N days), an append-only log of entries whose ok/failed result the
  database works out from the range, brand templates copied onto a brand's venues, and
  the private `compliance-photos` bucket (images up to 2 MiB under the venue's id).
  Head office (Super Admin, User Admin) works at every venue; Venue Managers and
  Supervisors set up their own venue's checks; every role completes them. "Today" is
  the Europe/London date, and the status rules live in `src/lib/compliance.ts`.
  Additive: apply 0030, 0031 and 0032 in order and deploy; nothing to move.
- Notifications (0034, 0035): a bell in the top bar and a `/notifications` page. Alerts
  (overdue or failed checks, late orders, low stock, requests waiting) are worked out
  when read, so there are no alert tables and no prices in them; the database only
  keeps an order's expected delivery date (set when sending) and which alerts each
  person has seen. Bartenders see overdue checks, Venue Managers and Supervisors their
  venue's alerts, head office a summary per venue, Viewers nothing. Additive: apply
  0034 and 0035 in order and deploy; nothing to move.
- Purchasing: brand suppliers, each venue's supplier account details, par levels,
  supplier orders with their lines, deliveries (`goods_receipts`) and one line per
  supply-request item (`venue_request_lines`). As with the inventory, every change
  goes through a database function that checks the role and venue from the session.
- `scripts/migrate-purchasing.ts` moves the free-text item suppliers into supplier
  records and links every item, and gives old supply requests their lines.
  `--target test` or `--target live --confirm-live` is required; it is a dry run
  unless `--apply` is given, `--check` writes nothing, and it is safe to re-run.
  It fails the check on anything not moved, on old request quantities that aren't
  whole numbers from 1 to 999, and on items whose supplier text names a different
  supplier from the one they are linked to; items linked to an archived supplier
  are listed as notes. Publishing order: at a quiet time, apply 0019 to 0025 and
  deploy the new code straight after (from 0021 until the deploy, the old app's
  basket submits and Requests status buttons are refused); run the move on live
  (dry run, read its mismatches and decide any by hand, `--apply`, `--check`);
  check the app signed in and hard-refresh every open tab; take a backup and run
  `--check` once more; then apply `0026_drop_supplier_text.sql` by hand. 0026
  refuses while any item's supplier text is unlinked or differs from its linked
  supplier (it doesn't check requests), and afterwards the script can't run.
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
