# Back Bar
## Existing codebase architectural audit

**Prepared for:** Cam Corsie  
**Date:** 2 November 2026  
**Status:** Assessment only — implementation requires approval

---

## Executive conclusion

Back Bar can evolve into a commercial, multi-tenant hospitality platform **without rebuilding the application**. Retain React 19, TypeScript, TanStack Start/Router, the existing authentication provider, PostgreSQL, SQL migrations managed through Drizzle, server functions, Docker/self-hosting support and the dark speakeasy design.

The principal change is not a new interface: it is replacing the assumption of **one globally shared business** with explicit organisation ownership and scoped venue memberships.

The current application has genuine venue functionality, but it is not yet an independent-customer tenancy model:

- One enforced `bar_state` row contains all recipes, ingredients and shared bar settings.
- Administrators have a global role, not an organisation-scoped role.
- A staff account can belong to only one venue.
- Venue inventory is a filtered shared shelf, not a quantity ledger.
- Requests are already relational and preserve useful historical snapshots.
- The JSON export is not a complete platform backup.

**Recommended direction:** add the organisation and permission foundation first; retain an organisation-scoped JSON compatibility document while existing screens continue working; introduce relational catalogues and transactional operational records in separate, controlled phases. Do not implement inventory, procurement, scheduling, integrations or subscriptions as part of this audit.

### Audit boundary and evidence

This assessment reviewed application routes, shared components, domain helpers, authentication/server boundaries, all five migration SQL files and their journal, database types, tests, and deployment/recovery materials. Read-only database queries also checked the current schema, constraints, policies, functions, indexes, migration ledger, storage-bucket configuration and aggregate record counts. No account identities, credentials or request content are reproduced here.

**No existing files, authentication settings, database policies, migrations, dependencies or interface were changed.** Only this standalone report was created. No build, deployment, production write test, invitation email or restore drill was performed.

The Code review skill shaped the assessment. Existing security-scan results were retrieved separately; this report does not substitute for a deep security review. Proposed security controls below are a future design, not claims of independently discovered vulnerabilities.

### Verification snapshot

| Check | Result |
|---|---|
| Existing test suite | 3 files passed; 15 tests passed |
| Application tables | Five public tables confirmed |
| Current catalogue | 24 recipes; 36 ingredients; one section/menu |
| Current relational records | One venue; one membership; one request; two role rows |
| Singleton state | One record, with database `CHECK (id = 1)` |
| Migration history | Five recorded entries; timestamps align with journal entries 0000–0004 |
| Image storage | `cocktail-images` exists, private, 2 MiB object limit |
| Public-table RLS | Enabled on all five tables |
| Dependency/supply-chain scan | 28 October 2026; marked up to date; no findings returned |
| Deep security scan | No deep-scan results returned; security posture is not established |
| Hosted signup/email/session settings | Not verified in this audit |
| User-domain hosting / Docker / restore | Not verified in this audit |

Run a deep scan from the **Security tab** before treating this assessment as security readiness evidence. An empty supply-chain scan does not establish application security.

---

## 1. Existing architecture assessment

### 1.1 Application architecture

The application has a sound framework foundation:

- React 19.2 and TypeScript.
- TanStack Start and TanStack Router; existing route structure remains authoritative.
- TanStack Query for venue/account/request screens and a React external store for shared bar state.
- PostgreSQL accessed through the existing backend client; Drizzle manages plain SQL migration history, not application ORM models.
- Vite build configuration preserves the hosted default and an explicit Node self-hosting build path.
- Fraunces/Manrope typography and semantic dark speakeasy styling.

The actual package manifest declares **Vite 8.1.5**, rather than assuming the template's original Vite version. Preserve the working project's versions unless a separately approved dependency change is required.

**Evidence:** `package.json:20–100`; `vite.config.ts:1–14`; `src/router.tsx`; `src/styles.css:21–100`.

### 1.2 Existing functionality to preserve

| Area | Existing implementation |
|---|---|
| Recipes | Search/filter/sort; menu sections; add/edit/delete; photos; glassware; ingredients; preparation; favourites, notes and ratings |
| Recipe calculations | Makeability, substitutions, bottle-based cost, estimated ABV, servings and 1/5/10 L batch scaling |
| Ingredients | Categories, bottle price/size/strength, substitutes, shared shelf and shopping selections |
| Collections | Shared collections and cocktail membership |
| Price list | Shared priced cocktail list, cost comparison, preview and export; distinct from venue-assigned recipe sections |
| Tools | Shopping list, event planner, syrup/dilution/batching calculators |
| Data portability | JSON state export/restore, recipe Markdown, ingredient CSV, pasted recipe import into existing/new menu |
| Accounts | Email/password sign-in, admin-created read-only accounts, invitation/password-selection flow |
| Venues | Names, activation, assigned sections, staff assignment, customer QR code, deletion/archive |
| Supply requests | User-local draft basket, cocktails and bottles/mixers, saved snapshots, retry key, four statuses |
| Customer menu | Public token-based venue menu, photos and safe customer fields; no prices or staff tools |

Current read-only staff can submit supply requests but cannot edit recipes or shared bar data. Favourites, ratings and notes are currently shared admin-managed data, not personal staff records. Preserve that distinction until an explicit product decision changes it.

Content routes were inspected, including `/`; existing pages supply route-specific metadata through `meta()` or a dedicated `head()` implementation. No metadata or presentation changes are proposed as part of tenancy work.

### 1.3 Current database tables and relationships

| Table | Structure | Purpose / relationship |
|---|---|---|
| `bar_state` | `id integer PK`, `data jsonb`, `updated_at`; `CHECK(id=1)` | One globally shared bar document |
| `user_roles` | UUID PK; `user_id`; enum role; unique `(user_id, role)` | Global admin/viewer roles; FK to authentication users with delete cascade |
| `venues` | UUID PK; name; active; `menus text[]`; creation time; unique public token; optional deletion time | Venue configuration; menu assignment by section name |
| `venue_members` | **`user_id` is the PK**; venue FK; creation time | At most one venue per user; venue deletion cascades membership deletion |
| `venue_requests` | UUID PK; venue FK; submitter ID; venue/email snapshots; status; notes; `items jsonb`; globally unique client key; timestamps | Request history; venue FK currently cascades on hard deletion |

Only `user_roles` references the authentication user table. Membership and request user IDs are plain UUIDs. Do not infer missing relationships from generated types alone: cross-schema authentication relationships are not fully represented there.

Database functions: `has_role`, `admin_exists`, `handle_new_user`, `my_venue_id`. The role/membership lookup functions are security-definer functions with a fixed public search path. `my_venue_id()` returns one active, non-deleted venue.

**Evidence:** `drizzle/migrations/0000_migration.sql:1–53`; `0002_venues_and_requests.sql:1–60`; `0003_venue_qr_and_delete.sql:1–7`; read-only database catalogue queries.

### 1.4 The global JSON document

`State` includes:

```text
cocktails, ingredients, shelf, shopping, favs, ratings, notes,
collections, menu, menuName, currency, sections
```

Recipes contain their preparation, tags, section string, ingredient lines and image path. Ingredient lines identify ingredients **by name**, not by relational IDs. Shelf and shopping values are name arrays, not stock quantities. Collections and price-list entries reference cocktail IDs within JSON.

A recipe currently has one `section`. The priced `menu` array is a separate construct. A future menu model must preserve both rather than accidentally merging unrelated functionality.

**Evidence:** `src/lib/store.ts:6–37`; `src/lib/cocktails.ts:1–28`; `src/lib/venue.ts:10–20`.

### 1.5 Authentication and authorisation

- Protected pages live under the client-only `_authenticated` layout. It checks the signed-in user and global admin role before rendering pages.
- `src/start.ts` registers bearer attachment and CSRF middleware for server functions.
- Protected server functions validate bearer claims through authentication middleware; account-management functions additionally check the admin role.
- The current signup trigger makes the first inserted account admin and subsequent accounts viewer. **It no longer enforces the old metadata-based signup rejection.** Signup closure depends on hosted authentication settings, which were not verified here.
- Account invitations use an email link to `/set-password`; manually created password accounts are already confirmed and do not send an invite.
- Root auth handling clears bar/query state on sign-out and invalidates routing on identity changes.

The source has no organisation ownership or organisation-switching concept.

**Evidence:** `src/routes/_authenticated/route.tsx:7–34`; `src/start.ts:20–30`; `src/lib/users.functions.ts:4–65`; `src/routes/auth.tsx:21–37`; `src/routes/set-password.tsx:19–29`; migration `0001`.

### 1.6 Existing database policy design

The currently observed policies provide:

- Admin-only bar-state reads/inserts/updates; no application delete policy.
- Users read their own role rows; no application role mutation policy.
- Global admins manage venues/memberships; members read their own active venue.
- Admins read/update requests; staff read requests for their assigned active venue and insert their own submitted requests.
- Image reads/writes limited by the global admin role; venue/customer images are signed by server functions.

Live effective table privileges are broader than the explicitly named grants in migration SQL: the inspected roles have broad table privileges. **That is not the same as public row visibility**; RLS policies still determine accessible rows. Before expansion, record actual privileges and policies together rather than assuming migration grant statements alone describe the deployed state.

This is an inventory of the existing policy architecture, not an independent vulnerability finding or assurance that the full app is secure.

### 1.7 Server-side access

Admin screens directly access bar state and venue/request records with the browser client under RLS. Account administration uses server functions.

Venue menu functions resolve membership with the caller-scoped client, load the global document through the privileged server client, then apply `venueView()`. Customer QR menus look up the public token and return `customerMenu()` fields. Private image paths are replaced with signed links.

This central projection is purposeful in the current design. It is not sufficient as the only tenancy boundary when independent businesses gain administrators. Future ordinary reads should use caller-scoped database permissions; privileged reads should remain narrow, exceptional operations.

**Evidence:** `src/lib/venues.functions.ts:6–49`; `src/lib/users.functions.ts:9–65`; `src/integrations/supabase/client.server.ts`; `src/lib/venue.ts:40–50`.

---

## 2. Confirmed technical limitations

These are confirmed source patterns and their likely costs, not claims that production incidents were reproduced.

| Priority | Limitation | Cost to the business | Evidence |
|---|---|---|---|
| Before tenancy | Global document and admin role | Independent businesses cannot own isolated libraries or administer only their own staff | `store.ts:6–21`; migration `0000` |
| Before multi-venue staffing | Membership PK is user ID | Adding another venue moves the person instead of granting access to both | migration `0002:12–16`; `venues.tsx:88–94` |
| Before multiple editors | Whole-document last-writer-wins save | Two tabs/editors can overwrite unrelated edits; each small edit rewrites the catalogue | `store.ts:84–92` |
| Before reliable migration | Read errors treated as empty/default state | Failed reads can enter initialization; failed venue refresh can leave prior/default state ready for display | `store.ts:59–76`; `venues.functions.ts:12–15` |
| Before reliable save reporting | Optimistic save and reset timer | UI updates precede persistence; no durable retry/flush; reset does not cancel pending save timer | `store.ts:44,82–92` |
| Before commercial history guarantees | Nontransactional venue removal | Unlinking can succeed while archive/delete fails; concurrent requests can race a zero-request hard delete | `venues.tsx:22–27`; request FK cascade |
| Before staff scale | Single 200-user page | Some staff may disappear from account/assignment screens as customer numbers grow | `users.functions.ts:14–20` |
| Before history scale | Unpaged request list; browser filters | Growing payloads and possible incomplete results if deployed API caps apply; exact API cap not verified | `requests.tsx:26–46` |
| Before data interchange expansion | Name-based references and shallow JSON checks | Renames/imports cannot rely on relational integrity; malformed backups can break loading | `cocktails.ts:2`; `store.ts:47–51`; `data.tsx:36–45` |
| Before operational trust | Inconsistent read-error handling | Failed queries may look like empty accounts, memberships or requests | `venues.tsx:45–48`; `requests.tsx:43–58` |
| Before robust retries | Duplicate lookup assumes a row | Retry lookup can dereference missing data; revalidation happens before duplicate lookup | `venues.functions.ts:60–74` |
| Before account lifecycle expansion | Account deletion has no membership cleanup here | Role deletion cascades, but venue membership UUIDs can remain orphaned | `users.functions.ts:56–65`; migration `0002` |
| Before recovery reliance | “Full backup” exports only State | Restoring it does not recover accounts, venues, memberships, request history or image objects | `data.tsx:73`; `store.ts:6–21` |
| Before prolonged sessions | Signed-image cache has no expiry refresh | Long-open admin pages can retain expired links; image deletion errors are ignored | `images.ts:26–45` |

### Maintainability assessment

The app is compact; its largest feature files are not, by themselves, justification for a rewrite. The main separation issue is that `store.ts` combines persistence, React subscriptions, normalization and recipe maths, and server-side loading imports normalization from that module. Split responsibilities only when necessary to preserve testable pure helpers and clear server boundaries.

Two data-access styles coexist: a mutable global store for the catalogue and query/mutation functions for relational venue data. Keep a compatibility adapter during transition, then consolidate scoped loading and mutations module by module. Do not replace all screens at once.

Generated JSON contracts are silenced in places using `as never`, double casts, `any` and non-null assertions. Introduce typed DTOs and runtime validation at import/save boundaries instead of suppressing generated types. No substantial application `v2`/backup implementation was identified; do not delete files merely because framework/UI utilities are currently lightly used.

### Sync is not a live subscription

`bar_state` is registered in the realtime publication, but the reviewed app does not subscribe to it. Admin state is loaded on layout entry; venue slices refresh on tab visibility. Cross-device persistence exists, but instant collaborative updates and conflict handling do not.

### Migration and deployment parity

- The live database contains all five migration-ledger entries matching the repository journal.
- `deploy/schema.sql` lacks the migration's `CHECK(id=1)` and initial empty state INSERT. The app currently initializes a fresh deployment on admin load.
- The private image bucket is configured separately; migration SQL does not provision it.
- Early `AGENTS.md` statements about broad bar reads and metadata-gated signup are stale relative to later migrations and live policies. Leave existing files unchanged during this audit; reconcile documentation in an approved phase.
- `bun.lock` and a root `.env.example` **are present in this checkout**. Nevertheless, self-host scripts use `npm install` and there is no npm lockfile, so that path does not use the Bun lock for frozen dependency resolution.

---

## 3. Proposed database schema

### 3.1 Design principles

1. An organisation is an independent customer business. A single-site pub has one organisation and one venue; a hospitality group has one organisation and multiple venues.
2. Each venue has one owning organisation. Moving a venue between organisations is an exceptional, audited ownership workflow, not editing a normal form field.
3. Every organisation-owned row carries `organisation_id`; venue-owned records also carry `venue_id`.
4. Cross-table references must prove matching ownership, using composite foreign keys where appropriate.
5. Identity remains with the existing authentication provider. New application user IDs remain plain UUIDs or reference an application membership entity; do not add authentication-schema FKs to ordinary application tables.
6. Roles remain protected membership/grant records, never user-editable profile metadata.
7. Financial/stock writes are transactional; JSON remains useful for flexible documents and historical snapshots.
8. No new profile table is required for this proposal. Ask about user-facing profile fields before adding one.

### 3.2 Tenancy, memberships and permissions — first approved foundation

This is a logical design, not executable migration SQL.

| Entity | Proposed key fields and constraints |
|---|---|
| `organisations` | UUID PK, name, status, timezone/default currency, settings JSONB, created/deleted timestamps |
| `organisation_memberships` | UUID PK, organisation ID, user UUID, status, joined/revoked timestamps; unique `(organisation_id,user_id)` |
| `venue_access_memberships` | UUID PK, organisation ID, venue ID, user UUID, status; unique `(venue_id,user_id)`; FK to the organisation membership and composite venue ownership |
| `roles` | Stable code, scope type (`platform`, `organisation`, `venue`), optional owning organisation for future approved custom roles |
| `permissions` / `role_permissions` | Stable action codes; explicit role-to-action mappings |
| `organisation_role_grants` | Organisation membership ID and organisation role; protected assignment path |
| `venue_role_grants` | Venue access membership ID and venue role; protected assignment path |
| `platform_role_grants` | User UUID and platform role; independent of ordinary organisation membership |
| `organisation_bar_documents` | Organisation ID PK, data JSONB, schema version, revision, updated timestamp/by; compatibility state, not a stock ledger |
| `invitations` | Organisation, invited email, scoped target memberships/roles, hashed one-time token, inviter, expiry, acceptance/revocation state |
| `audit_events` | Organisation, optional venue, actor UUID, action, entity reference, timestamp, correlation ID, redacted change JSONB |

Extend the existing `venues` and `venue_requests` **additively** with organisation ownership rather than replacing their UUIDs. Keep the old `venue_members` table while new many-to-many membership paths are introduced; switch readers/writers before marking the old table deprecated.

Create parent unique keys such as `(organisation_id,id)` and scoped FK pairs so a request, menu assignment or stock row cannot reference a venue from another organisation.

### 3.3 Catalogue and menus — a later controlled phase

| Entity | Proposed structure | Why relational? |
|---|---|---|
| `recipes` | UUID, organisation ID, legacy cocktail ID, name, glass, method, tags, preparation, photo path, archived/version fields; unique legacy mapping within organisation | Stable identity, scoped access, pagination and independent edits |
| `ingredients` | UUID, organisation ID, legacy name/key, display name, category, ABV, base unit, default bottle size/reference cost | Names can change without breaking stock/recipe references |
| `recipe_ingredients` | Scoped recipe/ingredient references, amount, unit, optional flag, display order, legacy display-name snapshot where unresolved | Reliable costing, depletion and reporting joins |
| `ingredient_substitutes` | Scoped ingredient/substitute references | Preserve existing substitution rules with stable IDs |
| `menus` | UUID, organisation ID, name, type (`recipe_section` or `price_list`), metadata | Preserve the distinction between recipe sections and the existing price list |
| `menu_items` | Scoped menu/recipe references, ordering, optional selling price/currency | Recipe can participate in several future menus; migrated original section remains preserved |
| `venue_menu_assignments` | Organisation, venue and menu IDs; unique venue/menu pair | Referentially sound many-to-many assignment |
| `collections` / `collection_items` | Organisation ID, stable IDs, name, recipe membership | Preserve grouping; relationalize when collaboration/search requires it |

Do not turn a recipe's `top`, `leaf` or `pc` amount into a precise stock-volume claim. Preserve original units and introduce explicit yield/conversion rules before using recipes for automatic stock depletion.

### 3.4 Operations — future modules, not audit implementation

| Module | Recommended records |
|---|---|
| Inventory | `inventory_locations`, `inventory_items` (organisation/venue/location/ingredient, base unit, cached balance/version) |
| Stock movement ledger | `stock_movements` with signed quantity, movement type, actor, occurred time, source reference and scoped idempotency key; corrections are reversal entries |
| Stocktaking | `stocktakes`, `stocktake_lines`; expected/count snapshots; approved variances post movements transactionally |
| Transfers | `stock_transfers`, `stock_transfer_lines`; source/destination venues in the same organisation; dispatch/receipt lifecycle |
| Suppliers | `suppliers`, organisation ownership, contacts/terms JSONB; `supplier_items` for catalogue mapping and pack costs |
| Purchase orders | `purchase_orders`, `purchase_order_lines`; venue, supplier, status, currency, exact decimal amounts, approval timestamps and supplier/item snapshots |
| Goods received | `goods_receipts`, `goods_receipt_lines`; PO linkage, partial receipt/rejection support; movements committed in the same transaction |
| Venue requests | Preserve existing table/snapshots/statuses; add organisation ownership; optional request-line projection only when operational queries need it |
| Audit | Append-only `audit_events`; redacted structured payload; independent retention/export policy |

Use PostgreSQL `numeric`/exact decimal values for quantities and money with explicit currency/units. Define uniqueness for retry keys within the intended ownership scope. Add indexes matching real queries, particularly memberships, `(organisation_id, venue_id, created_at, id)`, status/date filters and stock item/time lookups. Do not add indexes speculatively to every JSON field.

### 3.5 What should remain JSONB?

**Retain JSONB deliberately:**

- Existing bar document as a versioned, organisation-scoped compatibility record during migration.
- Historical request item snapshots; keep original names/details even after catalogue changes.
- Organisation/venue flexible settings, with validation and no role/permission data embedded in editable settings.
- Audit before/after payloads, with redaction and size limits.
- Supplier/POS provider payload snapshots and connector-specific metadata when integrations arrive.
- Rich preparation content or infrequently queried recipe attributes where relational joins provide no benefit.

**Make relational:** ownership, memberships, permission grants, menu assignments, stable recipe/ingredient identities, stock movements, order/receipt lines and anything requiring cross-record integrity, transactional quantity changes or reporting joins.

**Do not force immediate conversion:** collections, notes, favourites, tags and preparation documents can remain compatible JSON until a specific collaboration or reporting requirement justifies a change. Existing shared preferences must not silently become personal preferences.

---

## 4. Organisation and venue relationship diagram

```text
Authentication user (same existing UUID)
    |
    +---- platform_role_grants ---- Platform Owner
    |
    +---- organisation_memberships ---- organisation_role_grants
              |                                  |
              |                                  +-- Owner / Administrator
              |
              +---- venue_access_memberships ---- venue_role_grants
              |            |                           |
              |            +---- Venue                 +-- Manager / Supervisor /
              |                  |                         Bartender / Viewer
              |                  +-- inventory / movements
              |                  +-- requests / purchase orders / receipts
              |                  +-- venue_menu_assignments
              |
              +---- Organisation
                        |
                        +-- many Venues
                        +-- shared recipes / ingredients / menus / collections
                        +-- compatibility bar document
                        +-- suppliers / audit events / future subscription

A user may hold memberships in several venues and, where invited,
several organisations. Each access check evaluates the requested scope.
Each venue belongs to exactly one organisation.
```

---

## 5. Authentication and permissions design

Keep existing sign-in and identity UUIDs. Organisation/venue selection is context, **not authority**: a selected ID from the browser must be rechecked against database membership on every protected operation.

### Proposed baseline roles

Final action assignments need approval; these are a starting policy design, not changes to existing users.

| Role | Scope | Proposed authority |
|---|---|---|
| Platform Owner | Platform | Customer provisioning, platform operations, subscription/support management; exceptional customer-data access should be explicit and audited, not automatic routine bypass |
| Organisation Owner | Organisation | Ownership transfer, organisation administrators, business settings and all organisation venues |
| Organisation Administrator | Organisation | Staff/venue management, shared catalogue, approved procurement/reporting; cannot transfer ownership by ordinary edits |
| Venue Manager | Assigned venues | Venue operations, stock/procurement approvals and delegated staff management within those venues |
| Supervisor | Assigned venues | Operational stock counts, requests and approvals specifically delegated by policy |
| Bartender | Assigned venues | Read assigned menus/tools, submit requests and permitted operational entries; no shared recipe/role/ownership edits |
| Viewer | Assigned scope | Read-only access to specifically granted resources; no operational writes by default |

**Legacy compatibility:** current viewer accounts already submit supply requests. Preserve that through an explicit `requests.submit` grant/legacy permission set; do not strip it by applying a stricter new role label. Preserve current shared recipe-edit restrictions until approval explicitly delegates them.

Organisation-wide role authority does not require duplicating every venue membership, but it must be an explicit permission rule. Ordinary venue roles require active membership in each venue.

Use action permissions such as `recipes.read`, `recipes.write`, `requests.submit`, `requests.manage`, `inventory.count`, `stock.adjust`, `purchase_orders.approve`, `staff.invite`, `roles.assign` and `ownership.transfer`. Scope and action are checked together. Being able to invite a bartender must not imply being able to appoint an owner or grant platform authority.

### Invitations and lifecycle

- Keep existing provider invitation emails and password setup; add a pending application invitation for organisation/venue/role targets.
- Existing users accept another membership without creating a duplicate identity.
- Accept once, for the verified intended identity; check expiry, revocation, inviter authority and role ceiling again at acceptance.
- Store only a token hash when application invitation tokens are used; never store plaintext invitation secrets in audit payloads.
- Accept membership/grants atomically; delivery acceptance is not proof of inbox receipt.
- Use approved same-origin callback addresses, not unrestricted user-supplied redirects.
- Revoke organisation/venue memberships immediately through database status. Provider session revocation is separate: revoke refresh sessions and define how outstanding access tokens are handled.
- Do not assume JWT expiry provides instant lockout. For sensitive writes, combine provider validation with current database membership/account status; introduce an application session/version registry if immediate per-session invalidation is required.
- Ownership transfer requires an authenticated, authorised operation, accepted target membership, last-owner protection, transactional grants and an audit event. Consider reauthentication/MFA for ownership and platform privilege changes.

No new public signup or social-login scheme is proposed by this audit. Verify current signup and session settings before implementation; do not infer them from old documentation.

---

## 6. RLS and secure server-operation strategy

This is a proposed security design. Existing policies remain untouched until an approved migration and acceptance tests replace their assumptions safely.

### Database-enforced isolation

1. Enable RLS and explicit table privileges for every new application table in the same migration.
2. Use current database memberships/grants to evaluate `can_access_organisation(...)`, `can_access_venue(...)` and `has_permission(...)` equivalents.
3. SELECT policies require active scope access. INSERT uses `WITH CHECK` for ownership, venue and permitted actor/action. UPDATE must check both old-row access and new-row ownership. DELETE is limited to explicit lifecycle permission and is normally replaced by archival for history-bearing records.
4. Prevent reassignment of `organisation_id`, `venue_id` or owner through normal UPDATE paths. Use narrow, transactional workflows and composite FKs.
5. New policies must not coexist with old global-admin policies that accidentally preserve broad access: PostgreSQL permissive policies are combined with OR. Record the old policies, scope compatibility to the legacy organisation, then cut over atomically.
6. Index the membership and ownership predicates. Security-definer permission helpers need fixed search paths, narrowly granted execution and a reviewed design that avoids recursive membership policies.
7. Hidden/archived records need a deliberate owner/admin read path for authorized history screens; public/read-only views must not be widened merely to make an admin list work.

### Server operations

- Keep TanStack server functions for app-internal actions with existing authenticated middleware.
- Use the caller-scoped client for ordinary tenant reads/writes. The database remains the final isolation boundary.
- Privileged account provisioning, ownership transfer and selected support operations must validate scope/action **before** loading a privileged server client.
- Keep private credentials server-only and out of DTOs, logs, exports and browser variables. Existing generated integration files should not be manually rewritten.
- Transactional PostgreSQL functions should own multi-row operations such as archive/delete, transfers, receipts, role grants and audit writes.
- Preserve hosted runtime compatibility; avoid introducing Node-only dependencies to hosted server functions. Self-host builds remain a separate supported deployment target.
- Future external webhooks use verified public server routes; provider signature validation and idempotency are required before writes.

### Public QR menus and images

Preserve existing QR tokens and the no-price customer projection. Prefer a narrow public-menu publication/read interface that returns only customer fields and checks active/non-deleted venue status in the database. Do not grant anonymous access to the raw catalogue merely to support public menus; RLS is row-level, not automatic column redaction.

Scope image metadata/object ownership to the organisation and verify recipe/menu/venue access before signing. Keep storage private. Signed links are bearer capabilities valid until expiry: rotating a menu token does not revoke image URLs already issued. Define expiry and cache behavior accordingly and test that no other tenant's image can be signed.

### Audit and revocation

Audit consequential changes with actor, scope, action, entity and correlation ID. Prevent browser clients rewriting audit history. Prefer same-transaction events for database mutations; use an outbox for external side effects when needed. Exclude credentials and redact personal data. Define retention with UK privacy obligations and business recovery needs.

---

## 7. Backward-compatible data migration and recovery

### 7.1 Establish recoverability first

Before any schema or policy cutover:

- Capture the known-good source/build and protected configuration references.
- Obtain a consistent database backup covering application data and the permitted authentication export path, plus a separate image-object backup and relevant storage metadata.
- Record role/policy definitions, deployment/auth settings, schema version and migration ledger.
- Restore into an isolated environment and prove login/identity mapping, catalogue, venues, request history and image access.
- Agree recovery point/time targets; do not claim an untested JSON export meets them.

The existing guide's backend-copy outline imports only the bar row and re-invites accounts. That is not an acceptable identity-preserving plan for this architectural migration. Keeping the existing backend avoids unnecessary authentication migration; a future backend relocation is a separate project with confirmed export/import capabilities and explicit contingencies.

### 7.2 Create one legacy organisation

Create one organisation representing the existing business. Preserve all existing UUIDs and authentication accounts.

- Attach every existing venue and request to this organisation.
- Copy the global bar document to its compatibility document, byte-preserving original content where possible; retain the original singleton as an untouched recovery source.
- Give current admin accounts an approved equivalent organisation-owner/admin grant. Mapping an account to Platform Owner is an explicit approval decision, not an automatic privilege assignment to every legacy admin.
- Map each existing venue membership to the new many-to-many membership structure.
- Preserve viewer restrictions and supply-request capability through explicit compatibility grants.
- Retain unassigned accounts as unassigned; do not invent venue access.

### 7.3 Backfill and prove ownership

Use additive nullable/defaulted ownership columns first. Backfill existing rows before validating ownership constraints. New creation paths must write ownership explicitly; do not leave a default that silently routes every future customer to the legacy organisation.

Preserve request IDs, timestamps, statuses, client keys, venue/email snapshots and `items` JSON. Preserve venue public tokens so printed QR codes continue working on the same hostname. Preserve private image paths and their actual objects.

Migrate section names, priced menus and collections as distinct concepts. Introduce deterministic legacy-to-new ID mappings for recipes and ingredients. A missing ingredient reference must be flagged for review or preserved as unresolved legacy data, not silently discarded. No existing shelf flag may be interpreted as an invented opening stock quantity.

### 7.4 Controlled application cutover

- Introduce scoped adapters behind existing store contracts and keep current screens/navigation/design.
- Make cache keys organisation/venue/identity scoped; cancel pending writes and clear context state when switching scope.
- Add revision checks and visible conflict/retry behavior before allowing several editors.
- Validate backfilled data and old/new read equivalence on the legacy organisation.
- Switch authoritative reads/writes module by module. Avoid casual dual writes; if briefly unavoidable, use a transactional, reconcilable path and documented authoritative side.
- Replace broad legacy policy assumptions in the same release as scoped application access. New customer administrators must never inherit legacy global admin access.
- Retain old structures until the rollback window and restoration checks pass; mark unused structures deprecated rather than deleting them.

### 7.5 Rollback and recovery boundaries

| Stage | Safe reversal |
|---|---|
| Additive schema/backfill only | Continue legacy code; leave unused new structures in place; investigate without deleting data |
| Scoped legacy pilot, no new writes outside legacy | Revert the approved build/feature gate while preserving scoped policy safety |
| Multiple customers created | Do not reopen global legacy access or point all users at the singleton; isolate new tenants and repair forward |
| Relational writes have begun | Reverse-sync/reconcile relevant new data to the compatibility model before reverting; an old build alone is not data rollback |
| Schema/data corruption | Restore verified backup in isolation first; reconcile post-backup writes; controlled traffic/write cutover |
| Backend relocation | Keep old backend authoritative until final sync; after new writes, reconcile before switching back |

Rollback must not use a destructive down-migration or restore stale broad policies across new tenants. Save policy definitions for controlled legacy restoration, not blanket reapplication. A build rollback does not undo database writes, role changes, mail delivery or storage changes.

---

## 8. Recommended implementation phases

Each phase requires approval, leaves the application usable, and has a specific acceptance gate. This is not a rewrite plan.

| Phase | Scope | Completion gate |
|---|---|---|
| 0. Baseline and recovery | Deep security scan, authentication-setting verification, complete backups, isolated restore, existing flow regression checks | Recover known-good data and all critical existing features; document operational limits |
| 1. Reliability prerequisites | Separate pure maths/normalization from persistence where needed; error-aware loads, durable save reporting, revision checks, atomic venue lifecycle, paging, runtime validation, deploy-doc parity | Concurrent saves cannot silently overwrite; archive/request race preserves history; failed operations are not shown as success |
| 2. Organisation foundation | Add organisations, scoped memberships/role grants, compatibility documents, legacy backfill and ownership constraints | Existing accounts/data unchanged in behavior; two independent test organisations are isolated at database level |
| 3. Multi-venue access | Many-to-many venue access, explicit organisation/venue selection, scoped cache/drafts, invite acceptance/revocation and permissions | One user can access two authorised venues and cannot access an unassigned third; switching scope cannot leak stale state |
| 4. Catalogue/menu migration | Stable recipe/ingredient/menu identity, compatibility adapters, staged relational extraction, preserved collections/photos/QR | Old/new legacy views agree; recipe maths and imports/exports remain intact |
| 5. Inventory | Quantity ledger, stocktakes, adjustments and same-organisation transfers | Exact units, transaction/concurrency tests and audited reversals pass |
| 6. Procurement | Suppliers, PO approvals, partial goods receipts and links from supply requests | Receipt retry cannot duplicate stock; order/receipt/movement history reconciles |
| 7. Commercial modules | Reporting, scheduling, POS, AI intelligence and subscriptions in separately approved modules | Tenant-scoped reporting/integration contracts, privacy controls and entitlement tests pass |

Keep Docker/Node and hosted deployment compatibility through every phase. Run relevant tests and preview regressions before proceeding to the next approved step. No phase has been implemented by this audit.

### Future expansion boundaries

- **Analytics:** organisation/venue-scoped queries and summarized reporting; avoid downloading entire ledgers to browsers. Define metric semantics before creating dashboards.
- **Scheduling:** separate shifts/assignments and employment settings; scope sensitive staff data more tightly than public recipes.
- **POS:** organisation/venue connector records, verified webhooks, external-ID mappings, idempotent sales events and reviewed recipe-depletion conversions.
- **AI business intelligence:** permission-scoped reporting tools; the AI cannot gain broader data access than the user. Do not add MCP/agent integrations as part of this work.
- **Subscriptions:** organisation-level billing account/entitlements and verified provider events. A paid plan is not an authorisation grant, and staff/venue limits need database-backed enforcement if introduced.

---

## 9. Risks and dependencies

| Risk / dependency | Required mitigation |
|---|---|
| Legacy role means global admin | Explicit mapping and removal/scoping of global-policy fallthrough before onboarding another business |
| Unknown hosted auth settings | Read/verify signup, invitations, redirect addresses and session controls; source comments are not proof |
| Incomplete security evidence | Deep scan and scoped authorization test matrix before commercial rollout |
| Partial/inconsistent backup | Full database plus object recovery, identity preservation and repeatable restore drill |
| Name-based catalogue references | Stable mapping, reconciliation and unresolved-reference report; no automatic deletion |
| Shared state becomes multi-editor | Revision control and transaction-safe writes before delegated editing |
| Stock semantics not defined | Agree base units, pack sizes, yields, wastage, counts and approvals before modelling live stock |
| Cascading venue request FK | Approved additive relationship/lifecycle change and atomic archival; retain history |
| Hosting single point of failure | Always-on machine, routing/TLS, off-site backup, monitoring and a tested failover/recovery procedure |
| Self-host server credentials | Full venue/account/QR operations require privileged runtime capability; Lovable Cloud private service credentials are not available for export; verify a supported arrangement rather than relying on the existing guide's assumption |
| Deployment reproducibility | Pick one frozen-lock installation path in an approved phase; retain current runtime compatibility |
| Email delivery | Verified sending domain/SMTP as appropriate, redirect settings and monitored bounces; acceptance does not prove delivery |
| UK privacy/commercial obligations | Retention, lawful personal-data handling, audit redaction, contractual backup/availability commitments |
| Role/product choices | Approve initial owner mapping, delegation boundaries and legacy viewer request permissions |

### Existing deployment/recovery limitations

The self-host build script selects Node output and the service/proxy/container templates exist. Docker Compose packages the **application only**, not a complete database/auth/storage stack. The guide describes past successful Node page checks; they were not rerun during this audit and do not prove authenticated server operations work on the user's computer.

`deploy/update.sh` retains one prior build and tests process activity, not application readiness. It does not roll back database/data/settings. `set -e` can exit on a failed restart before reaching its rollback branch. Live-output replacement is not an atomic release, and a first deployment may have no previous artifact. These are operational gaps to address in an approved phase, not reasons to discard self-hosting.

The guide's suggestion about a database volume backup and `pg_dump` mixes two different backup approaches. Neither an automated full backup nor a demonstrated restore is provided. Back up image objects separately from database metadata. The user-domain rollout remains unchecked in `roadmap.md`.

---

## 10. Testing and acceptance criteria

### 10.1 Existing tests actually run

Command executed:

```text
bunx vitest run src/test/store.test.tsx src/test/venue.test.ts src/test/app-routing.test.tsx
```

**Result: 3 files passed, 15 tests passed, exit code 0.**

- Five store tests: makeability, optional ingredients, substitutes, bottle-based cost and Classics normalization.
- Nine venue tests: menu filtering, off-menu rejection, empty basket, snapshot preservation, no-price customer menu and batch/serving maths.
- One route-matching test for `/`; it deliberately does not run loaders or render pages.

These tests are useful but do not verify hosted settings, actual RLS requests, invitations, concurrency, archive races, image lifecycle, full backups or authenticated end-to-end workflows. No new tests were added because this is assessment-only.

### 10.2 Future acceptance matrix

| Area | Required concrete acceptance |
|---|---|
| Existing feature parity | Admin can create/edit a recipe, upload a photo, import into Classics/new menu, use calculations/collections/price list, export and read changes back after reload |
| Legacy staff parity | Existing staff see only assigned menus and can submit requests; cannot edit shared recipes, prices, roles or venue settings |
| Authentication preservation | Same authentication UUIDs and accounts remain usable; no forced account recreation for an in-place tenancy migration |
| Organisation isolation | User from organisation A cannot SELECT/INSERT/UPDATE/DELETE organisation B records through direct database calls or server functions, even with guessed valid IDs |
| Venue restrictions | User assigned venues A1/A2 can use both but is denied A3; active organisation administrators get only their approved organisation scope |
| Ownership integrity | Inserting a request/menu/stock record with mismatched organisation and venue/recipe is rejected by database constraints/policies |
| Permission escalation | Staff cannot grant themselves roles, change ownership, promote an invite or forge another submitter; organisation admin cannot appoint a platform owner |
| Lifecycle/revocation | Removing membership denies the next protected operation within the agreed revocation target; last-owner removal and invalid ownership transfer are rejected |
| Invitations | Correct new/existing identity accepts once; wrong identity, expired/revoked/replayed invite and unauthorized grant targets fail |
| Public menu | Same retained QR token works for active venue; inactive/deleted/invalid tokens fail; response contains no prices, private staff data or other organisation recipes |
| Private images | Authorized signing works; another tenant's path cannot be signed; expiry/reload behavior works; migrations retain object bytes and paths |
| Concurrency | Two tabs updating different recipes do not silently lose edits; conflicts are visible or merged under a documented rule |
| Failure handling | Failed read does not seed/overwrite defaults; failed save is not reported as durable success; scope switches cancel stale writes |
| Request retry | Repeated client key creates one request; changed retry payload is handled by a documented rule; unrelated organisation key cannot return another tenant's data |
| History | Concurrent request submission and venue deletion preserve the accepted request; archived venue history remains readable to authorized admins |
| Paging | More than 200 users and more requests than one API page remain discoverable with correct database-side filters and totals |
| Migration parity | Record counts, legacy IDs, menu/collection membership, snapshots, timestamps, public tokens and photo checksums reconcile before/after |
| Rollback | Known-good recovery exercised on a copy; new writes reconciled; rollback never reopens global cross-tenant access |
| Inventory (future) | Boundary quantities/units, concurrent adjustment, reversal, transfer and stocktake variances reconcile exactly |
| Procurement (future) | Partial/replayed receipts, approvals and stock postings are atomic and idempotent |
| Deployment | Hosted and Node targets pass critical authenticated flows; external domain/TLS, monitoring, backup restore and email delivery tested where configured |

### Performance acceptance

Do not invent customer/venue capacity claims from the small current dataset. Agree representative organisation/venue/user/catalogue/history volumes and service-level targets before load testing. Measure catalogue payloads, paginated requests, membership-policy query plans, concurrent writes, public-menu latency and signed-image behavior. Use data-backed indexes and measured thresholds as release gates.

---

## Approval boundary

**Recommended next approval:** Phase 0 only — establish recovery and verify configuration/security evidence, followed by a scoped reliability plan. Organisation-schema and policy implementation should be approved separately after reviewing this design.

Nothing in this report authorises migration execution, role changes, dependency updates, interface redesign or commercial-module implementation. Existing functionality and the application architecture remain unchanged.
