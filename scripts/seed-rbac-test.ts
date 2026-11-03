/**
 * Seed the disposable back-bar-test project with made-up data for the role tests: venues Test One, Test Two and an inactive Test Three,
 * one account per role at each venue plus a single Super Admin, one request per venue, and a bar_state row with a menu and a stock list per venue.
 *
 *   RBAC_TEST_URL=... RBAC_TEST_SECRET_KEY=... RBAC_TEST_PASSWORD_SEED=... bun scripts/seed-rbac-test.ts
 *
 * Refuses to run against anything but the back-bar-test project (allowlist). Safe to re-run. Passwords are derived from RBAC_TEST_PASSWORD_SEED and are never printed.
 */
import { createClient } from "@supabase/supabase-js";

import { isTestProjectUrl, TEST_MENU, testAccounts, testBarState, testPassword, venueNames, type TestVenue } from "../src/test/rbac-fixtures";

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

console.log(`Seeded ${testAccounts.length} accounts, ${Object.keys(venueIds).length} venues, ${Object.keys(venueIds).length} requests and bar_state.`);
