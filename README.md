# Back Bar 2.0

Private cocktail and bar-management web app for a group of UK venues: one admin
manages recipes, ingredients, menus and venues; venue staff get read-only access
to their own menus and can send supply requests; customers see a no-login QR menu.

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

## Database

- Schema: `drizzle/migrations/0000`–`0006`, applied in order.
- Menu data: `supabase/seed/`. `scripts/import_sbn_menus.py` rebuilds the Six by
  Nico seed from `SBN Cocktail Master.xlsx` and prints a check report;
  `bun scripts/seed-sql.ts` prints SQL that loads an empty database (classics +
  venue menus + the Six by Nico venue). Venue menus are kept out of `src/` so
  internal specs never ship in the public website bundle.
- Unknown prices, bottle sizes, ABV and measures are stored as unknown and shown
  as "—" / "Amount TBC", never as zero.

## Hosting

See `SELF_HOSTING.md` and `deploy/` (Node 22 server build: `bun run build:selfhost`).
