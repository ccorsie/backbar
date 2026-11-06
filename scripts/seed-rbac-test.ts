/**
 * Seed the disposable back-bar-test project with made-up data for the role tests: venues Test One, Test Two and an inactive Test Three,
 * one account per role at each venue plus a single Super Admin and a venue-less User Admin, one request per venue, and a bar_state row with a menu and a stock list per venue.
 * Purchasing: suppliers per organisation, Test One's account details with one of them, and every seeded item linked to its supplier (by supplier_id only; the seed never writes the free-text supplier that 0026 removes).
 *
 *   RBAC_TEST_URL=... RBAC_TEST_SECRET_KEY=... RBAC_TEST_PASSWORD_SEED=... bun scripts/seed-rbac-test.ts
 *
 * Refuses to run against anything but the back-bar-test project (allowlist). Safe to re-run. Passwords are derived from RBAC_TEST_PASSWORD_SEED and are never printed.
 */
import { createClient } from "@supabase/supabase-js";

import { APP_HOLDINGS, isTestProjectUrl, orgNames, SEED_HOLDINGS, SEED_INGREDIENTS, SEED_SUPPLIERS, SEED_VENUE_SUPPLIERS, seedSupplierKey, TEST_MENU, testAccounts, testBarState, testPassword, venueNames, venueOrg, type TestOrg, type TestVenue } from "../src/test/rbac-fixtures";

const url = process.env["RBAC_TEST_URL"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
if (!url || !secret || !seed) throw new Error("Set RBAC_TEST_URL, RBAC_TEST_SECRET_KEY and RBAC_TEST_PASSWORD_SEED.");
if (!isTestProjectUrl(url)) throw new Error("Refusing to seed anything but the back-bar-test project.");

const db = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
const must = <T>(r: { data: T; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data;
};

const existing = new Map<string, string>();
for (let page = 1; ; page++) {
  const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
  if (error) throw new Error(`listUsers: ${error.message}`);
  for (const u of data.users) if (u.email) existing.set(u.email, u.id);
  if (data.users.length < 200) break;
}

// Venues
const venueIds = {} as Record<TestVenue, string>;
for (const key of Object.keys(venueNames) as TestVenue[]) {
  const name = venueNames[key];
  const active = key !== "three";
  const found = must(await db.from("venues").select("id").eq("name", name).maybeSingle(), `find venue ${name}`);
  if (found) must(await db.from("venues").update({ active, menus: [TEST_MENU] }).eq("id", found.id), `update venue ${name}`);
  venueIds[key] = found?.id ?? must(await db.from("venues").insert({ name, menus: [TEST_MENU], active }).select("id").single(), `create venue ${name}`).id;
}

// Accounts. The first account ever created becomes admin through the trigger, so the admin goes first; every role is then set explicitly.
const ids = new Map<string, string>();
for (const a of testAccounts) {
  let id = existing.get(a.email);
  if (!id) {
    const { data, error } = await db.auth.admin.createUser({ email: a.email, password: testPassword(seed, a.email), email_confirm: true, app_metadata: { created_by_admin: true } });
    if (error || !data.user) throw new Error(`create ${a.key}: ${error?.message}`);
    id = data.user.id;
  } else must(await db.auth.admin.updateUserById(id, { password: testPassword(seed, a.email) }), `reset ${a.key}`);
  ids.set(a.key, id);
  must(await db.from("user_roles").delete().eq("user_id", id), `clear roles ${a.key}`);
  must(await db.from("user_roles").insert({ user_id: id, role: a.role }), `set role ${a.key}`);
  if (a.venue) must(await db.from("venue_members").upsert({ user_id: id, venue_id: venueIds[a.venue] }), `link ${a.key}`);
  else must(await db.from("venue_members").delete().eq("user_id", id), `unlink ${a.key}`);
}

// One request per venue (including the inactive one), from that venue's manager.
for (const [n, key] of (["one", "two", "three"] as const).entries()) {
  const m = testAccounts.find((a) => a.venue === key && a.role === "venue_manager")!;
  must(
    await db.from("venue_requests").upsert(
      { venue_id: venueIds[key], venue_name: venueNames[key], user_id: ids.get(m.key)!, user_email: m.email, notes: `Seed request ${n + 1}`, items: [], client_key: `rbac-seed-${key}` },
      { onConflict: "client_key" },
    ),
    `request ${key}`,
  );
}

// bar_state (id 1): made-up items with distinctive prices and a stock list per venue, so price and cross-venue leaks are detectable.
must(await db.from("bar_state").upsert({ id: 1, data: testBarState(venueIds) }), "bar_state");

// Inventory: two organisations, shared definitions, and per-venue holdings with costs. Safe to re-run: existing rows are reset to the seed values, and each new row gets one 'migrated' movement.
const orgIds = {} as Record<TestOrg, string>;
for (const k of Object.keys(orgNames) as TestOrg[]) {
  const found = must(await db.from("organisations").select("id").eq("name", orgNames[k]).maybeSingle(), `find organisation ${k}`);
  orgIds[k] = found?.id ?? must(await db.from("organisations").insert({ name: orgNames[k] }).select("id").single(), `create organisation ${k}`).id;
}
for (const v of Object.keys(venueNames) as TestVenue[]) must(await db.from("venues").update({ organisation_id: orgIds[venueOrg[v]] }).eq("id", venueIds[v]), `link venue ${v} to its organisation`);
// Suppliers: reset to the seed values (and unarchived) when they exist.
const supplierIds = new Map<string, string>();
for (const s of SEED_SUPPLIERS) {
  const row = { organisation_id: orgIds[s.org], name: s.name, phone: s.phone, email: s.email, website: null, notes: null, archived_at: null };
  const found = must(await db.from("suppliers").select("id").eq("organisation_id", row.organisation_id).eq("name", s.name).maybeSingle(), `find supplier ${s.name}`);
  if (found) must(await db.from("suppliers").update(row).eq("id", found.id), `reset supplier ${s.name}`);
  supplierIds.set(s.key, found?.id ?? must(await db.from("suppliers").insert(row).select("id").single(), `create supplier ${s.name}`).id);
}
for (const vs of SEED_VENUE_SUPPLIERS) {
  const { venue, supplier, ...details } = vs;
  must(await db.from("venue_suppliers").upsert({ venue_id: venueIds[venue], supplier_id: supplierIds.get(supplier)!, ...details }), `venue supplier ${venue} ${supplier}`);
}
const ingredientIds = new Map<string, string>();
for (const i of SEED_INGREDIENTS) {
  const found = must(await db.from("ingredients").select("id").eq("organisation_id", orgIds[i.org]).eq("name", i.name).maybeSingle(), `find ingredient ${i.name}`);
  const id = found?.id ?? must(await db.from("ingredients").insert({ organisation_id: orgIds[i.org], name: i.name, category: i.category, abv: i.abv }).select("id").single(), `create ingredient ${i.name}`).id;
  ingredientIds.set(`${i.org}:${i.name}`, id);
  must(await db.from("ingredient_costs").upsert({ ingredient_id: id, reference_price: i.refPrice }), `reference price ${i.name}`);
}
for (const h of SEED_HOLDINGS) {
  const ingredient_id = ingredientIds.get(`${venueOrg[h.venue]}:${h.ingredient}`)!;
  const row = { venue_id: venueIds[h.venue], ingredient_id, unit: h.unit, qty: h.qty, min_qty: h.min, par_qty: null, removed_at: null, counted_at: h.qty === null ? null : "2026-01-01T00:00:00Z" };
  const found = must(await db.from("venue_ingredients").select("id").eq("venue_id", row.venue_id).eq("ingredient_id", ingredient_id).maybeSingle(), `find holding ${h.ingredient}`);
  let id = found?.id as string | undefined;
  if (id) must(await db.from("venue_ingredients").update(row).eq("id", id), `reset holding ${h.ingredient}`);
  else {
    id = must(await db.from("venue_ingredients").insert(row).select("id").single(), `create holding ${h.ingredient}`).id as string;
    must(await db.from("stock_movements").insert({ venue_id: row.venue_id, venue_ingredient_id: id, qty_before: null, qty_after: h.qty, reason: "migrated", actor_email: "seed" }), `movement ${h.ingredient}`);
  }
  must(await db.from("venue_ingredient_costs").upsert({ venue_ingredient_id: id, price: h.price, item_code: h.itemCode, supplier_id: supplierIds.get(seedSupplierKey(h.venue, h.ingredient))! }), `costs ${h.ingredient}`);
}

// The bar's own made-up items, held as inventory (the app reads ingredients and stock from these tables). Reference price = the item's price.
for (const h of APP_HOLDINGS) {
  const org = orgIds[venueOrg[h.venue]];
  const i = h.item;
  const found = must(await db.from("ingredients").select("id").eq("organisation_id", org).eq("name", i.name).maybeSingle(), `find ingredient ${i.name}`);
  const def = { organisation_id: org, name: i.name, category: i.category, abv: i.abv, bottle_ml: i.bottleMl, substitutes: [] };
  const ingredient_id = (found?.id as string | undefined) ?? must(await db.from("ingredients").insert(def).select("id").single(), `create ingredient ${i.name}`).id as string;
  if (found) must(await db.from("ingredients").update(def).eq("id", ingredient_id), `reset ingredient ${i.name}`);
  must(await db.from("ingredient_costs").upsert({ ingredient_id, reference_price: i.price }), `reference price ${i.name}`);
  const row = { venue_id: venueIds[h.venue], ingredient_id, unit: h.unit, bottle_ml: i.bottleMl, qty: h.qty, min_qty: h.min, par_qty: null, removed_at: null, counted_at: "2026-01-01T00:00:00Z" };
  const held = must(await db.from("venue_ingredients").select("id").eq("venue_id", row.venue_id).eq("ingredient_id", ingredient_id).maybeSingle(), `find holding ${i.name}`);
  let id = held?.id as string | undefined;
  if (id) must(await db.from("venue_ingredients").update(row).eq("id", id), `reset holding ${i.name}`);
  else {
    id = must(await db.from("venue_ingredients").insert(row).select("id").single(), `create holding ${i.name}`).id as string;
    must(await db.from("stock_movements").insert({ venue_id: row.venue_id, venue_ingredient_id: id, qty_before: null, qty_after: h.qty, reason: "migrated", actor_email: "seed" }), `movement ${i.name}`);
  }
  must(await db.from("venue_ingredient_costs").upsert({ venue_ingredient_id: id, price: h.price, item_code: i.itemCode, supplier_id: supplierIds.get(seedSupplierKey(h.venue, i.name))! }), `costs ${i.name}`);
}

console.log(`Seeded ${testAccounts.length} accounts, ${Object.keys(orgNames).length} organisations, ${SEED_HOLDINGS.length + APP_HOLDINGS.length} inventory holdings, ${SEED_SUPPLIERS.length} suppliers, ${Object.keys(venueIds).length} venues, ${Object.keys(venueIds).length} requests and bar_state.`);
