# Roadmap
- [x] Cocktail browser, shelf, favorites
- [x] Full Bar Assistant clone: recipe editor, ratings/notes, scaling, price & ABV, ingredient inventory with prices/categories/substitutes, recommendations, collections, filters, shopping list, quantity planner, menu + preview/print/CSV, calculators, import/export, print
- [x] Accounts & cloud sync: central admin, read-only accounts, cocktail menus (Classics), import into existing/new menu
- [x] Venues: venue menus, staff baskets, admin Venue requests
- [x] Customer QR menus, cocktail photos, glassware, 1/5/10 L batches, venue delete
- [ ] Host on user's domain for UK venues (read-only logins) — guidance + publish when user has domain
- [x] Phase 1A: safe QR printing, narrowly scoped function grants, compatible dependency patches, liveness endpoint, frozen Bun deployment strategy, self-hosted backup/restore utilities and regression tests.
- [ ] Phase 1A verification: full isolated database + storage/auth recovery, account creation/invitation and viewer write-policy checks, Node self-hosted build — blocked by missing Docker/isolated backend and external hosting environment; no production test writes or deployment.
- [ ] Resolve two remaining dev-tool advisories — compatible upstream changes needed for legacy esbuild and minimatch; no forced incompatible major overrides.
