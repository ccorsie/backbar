# Back Bar 2.0

Independent continuation of the Lovable project: never push or sync to Lovable.
Code changes happen in this folder; documentation and work logs go in Notion
("Ai bar app" → "Back Bar 2.0 — Work log"). Backend: Supabase project back-bar-2 (eu-west-2).

## Architecture
- The whole bar is one shared JSON document in bar_state, loaded/saved by src/lib/store.ts; admin-only RLS protects it and venue users receive scoped server projections.
- Venue menu specs (e.g. Six by Nico) are seeded into bar_state from supabase/seed, never imported into src/, because src/ ships to every browser including the public QR menu.
- Ingredient abv/price/bottleMl and recipe measures may be unknown (null / unit "tbc"); costKnown/abvOf return unknown rather than inventing zeros. Never invent menu items, measures or prices.
- The auth.users trigger assigns the first account admin and subsequent accounts viewer; hosted auth settings close public signup because admin metadata arrives after insertion.
- App pages live under src/routes/_authenticated (client-only gate redirecting to /auth).
- Recipe maths (missing ingredients, substitutes, cost, ABV) live as pure helpers in the store module so they can be unit tested.
- Self-hosting is supported through `NITRO_PRESET=node-server` builds (see SELF_HOSTING.md and deploy/); vite.config.ts still uses the Lovable Vite preset package (pending replacement with an explicit config once the npm registry is reachable).
- Roles: the stored role `admin` is the Super Admin; the others are venue_manager, supervisor, bartender and viewer, and src/lib/permissions.ts is the one table of what each may do. An account has exactly one role row and one venue.
- Venue and role always come from the verified session (my_role, my_venue_id), never from anything the browser sends. A deactivated venue counts as no venue. Costs and ingredient suppliers and item codes go to Super Admin, and to a Venue Manager or Supervisor for their own venue, nobody else. Supervisors still cannot write prices. Supplier names on recipe lines are visible to every role.
- Staff changes happen only through the server functions in src/lib/users.functions.ts, checked by checkStaffChange. user_roles and venue_members have no write policies for venue users, so nothing else may change them; replaceRole swaps a role and never adds a second row. Venue Managers can only invite by email; password accounts are Super Admin only. Invite links are built from a server allowlist (SITE_URL, default https://backbar.uk, plus camserver), never the browser's origin.
- Server function logic lives in src/lib/*.server.ts and takes the auth context, with createServerFn a thin wrapper in *.functions.ts, so src/test/roles.integration.test.ts can call the real logic with each role's real session.
- Inventory server layer: src/lib/inventory.ts (pure: parseScope, summarise, byIngredient, error messages), inventory.server.ts (reads through the caller's own client so RLS decides, costs only from the cost tables; everyone but Super Admin is limited to their own venue whatever scope is sent; writes map 42501/22023/BB409 to clear messages) and inventory.functions.ts (thin wrappers). Migration 0015 adds add_venue_ingredient_direct (allows Not counted) and add_ingredient_definition (Super Admin only); 0016 rewrites the inventory read policies so session helpers run once per query; 0017 is the NOT NULL on venues.organisation_id, kept out of the journal until Plan B1 Task 9 Step 7.
- Venue accounts never read bar_state directly (RLS is admin-only); getVenueBar in src/lib/venues.functions.ts returns venueView() of their assigned menus, so venue isolation is enforced server-side.
- Venue supply requests store a snapshot of item names/details (snapshotBasket) plus a unique client_key, so menu edits don't rewrite history and retries can't create duplicates.
- Customer QR menus are served by the public getPublicMenu server fn keyed on venues.public_token (unguessable uuid); it returns only customerMenu() fields (no prices) for active, non-deleted venues.
- Venue delete archives (deleted_at + new public_token) when requests exist, else hard-deletes, so request history is never lost.
- Wines are a separate state.wines list (src/lib/wines.ts), gated to venues by menu exactly like cocktails. They share favs/ratings/notes/collections by id, but are not on the customer QR menu; the seed is built by scripts/import_sbn_wines.py.
- Each venue's stock list is one StockCount in state.stock keyed by venue id (src/lib/stock.ts). A null qty means on the list but not counted, which is different from 0 (out of stock). Venues only ever receive venueStock, their own list; Venue Managers and Supervisors get costs for their own venue and other staff don't, and venueView applies this server-side. Stock rows never carry suppliers or item codes. Stock wines (section STOCK_WINES) aren't a menu: a venue sees one only when it is on its own list. Course wines are matched to a site by venue name ("Six by Nico Leeds" -> "Leeds"), so renaming a venue changes which wines it sees.
- Cocktail photos live in the private cocktail-images bucket (workspace blocks public buckets); cocktails store the path, admin signs links client-side, server fns sign links for venues/customers.
- Use Bun 1.4.4 with bun.lock and frozen installs for every deployment; Node 22 runs the standalone server so dependency resolution cannot diverge between installation workflows.
- QR print pages use DOM textContent and validated PNG sources, never document.write, because venue names are untrusted.
- /api/public/health is database-free liveness only; restore tools operate on isolated local Docker targets and self-hosted backups, never the managed live database.
