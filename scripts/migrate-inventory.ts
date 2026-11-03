/**
 * Moves ingredients and stock lists from the bar_state document into the inventory tables (migrations 0010 to 0014), then checks every value against the document.
 *
 *   bun scripts/migrate-inventory.ts --target test            dry run: prints the plan, writes nothing
 *   bun scripts/migrate-inventory.ts --target test --apply    writes, in one transaction (the migrate_inventory function), then prints the match result
 *   bun scripts/migrate-inventory.ts --target test --check    read-only: compares the tables with the document
 *   bun scripts/migrate-inventory.ts --target live --confirm-live [--apply|--check]
 *   --input <file>   (test only) take the document and venues from a JSON file shaped like { bar_state: [{ data }], venues: [...] } instead of the database
 *
 * --target is required. Test reads RBAC_TEST_URL and RBAC_TEST_SECRET_KEY and refuses anything but the back-bar-test project. Live reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment
 * (Bun loads .env; values are never printed), refuses any other project, and needs the literal flag --confirm-live. Safe to re-run: unchanged data adds nothing, and later changes to the document are picked up for rows nobody has edited in the new tables.
 * After migration 0018_inventory_switch removes ingredients and stock from bar_state there is nothing left to move or check against, so run the last --check before applying it. After --apply or --check it prints summary figures (organisations, links, definitions, rows by status, movements, values per counted venue) to compare by eye.
 */
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

import { checkMigration, migrationSummary, planMigration, type DbRows, type MigState, type MigVenue } from "../src/lib/inventory-migrate";
import { isTestProjectUrl } from "../src/test/rbac-fixtures";

const LIVE_REF = "vekoiyiobozidxflbndl";
const args = process.argv.slice(2);
const flag = (n: string) => args.includes(n);
const value = (n: string) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};

const target = value("--target");
if (target !== "test" && target !== "live") fail("Give --target test or --target live.");
const apply = flag("--apply");
const checkOnly = flag("--check");
const input = value("--input");
if (apply && checkOnly) fail("Use --apply or --check, not both.");
if (input && target !== "test") fail("--input is only allowed with --target test.");

let url: string | undefined;
let key: string | undefined;
if (target === "test") {
  url = process.env["RBAC_TEST_URL"];
  key = process.env["RBAC_TEST_SECRET_KEY"];
  if (!url || !key) fail("Set RBAC_TEST_URL and RBAC_TEST_SECRET_KEY.");
  if (!isTestProjectUrl(url!)) fail("Refusing: --target test only runs against the back-bar-test project.");
} else {
  if (!flag("--confirm-live")) fail("--target live needs the literal flag --confirm-live.");
  url = process.env["SUPABASE_URL"];
  key = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!url || !key) fail("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set (they are read from the environment or .env).");
  if (new URL(url!).hostname.toLowerCase() !== `${LIVE_REF}.supabase.co`) fail("Refusing: SUPABASE_URL is not the live project.");
}
const db = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });

type Rec = Record<string, any>;
async function all(table: string, select: string, filter?: (q: any) => any): Promise<Rec[]> {
  const rows: Rec[] = [];
  for (let from = 0; ; from += 1000) {
    let q: any = db.from(table).select(select);
    if (filter) q = filter(q);
    const { data, error } = await q.order("id").range(from, from + 999);
    if (error) throw new Error(`read ${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
const one = (v: any) => (Array.isArray(v) ? v[0] : v) ?? null;

async function readDocument(): Promise<{ state: MigState; venues: MigVenue[] }> {
  if (input) {
    const d = JSON.parse(readFileSync(input, "utf8"));
    return { state: pick(d.bar_state[0].data), venues: d.venues };
  }
  const docs = await all("bar_state", "id,data");
  if (docs.length !== 1) fail(`Expected exactly one bar_state row, found ${docs.length}.`);
  const venues = await all("venues", "id,name,deleted_at");
  return { state: pick(docs[0]!["data"]), venues: venues as MigVenue[] };
}
function pick(data: Rec): MigState {
  if (!Array.isArray(data?.["ingredients"]) || !Array.isArray(data?.["stock"])) fail("The document has no ingredients or stock list to move (already removed from bar_state?). Nothing to do.");
  return { ingredients: data["ingredients"], stock: data["stock"] };
}

/** Reads what the tables hold now for the organisations and venues in play. */
async function readRows(venues: MigVenue[], orgNames: string[]): Promise<DbRows> {
  const ids = venues.map((v) => v.id);
  const organisations = (await all("organisations", "id,name")).filter((o) => orgNames.includes(o["name"])) as DbRows["organisations"];
  const dbVenues = (await all("venues", "id,name,deleted_at,organisation_id")).filter((v) => ids.includes(v["id"])) as DbRows["venues"];
  const orgIds = new Set(organisations.map((o) => o.id));
  const ingredients = (await all("ingredients", "id,organisation_id,name,category,abv,substitutes,bottle_ml,created_at,updated_at,ingredient_costs(reference_price)")).filter((i) => orgIds.has(i["organisation_id"]));
  const vis = (await all("venue_ingredients", "id,venue_id,ingredient_id,product,bottle_ml,unit,qty,min_qty,counted_at,removed_at,created_at,updated_at,venue_ingredient_costs(price,supplier,item_code)")).filter((r) => ids.includes(r["venue_id"]));
  const viIds = new Set(vis.map((r) => r["id"]));
  const migrated = new Map<string, number>();
  const history = new Set<string>();
  for (const m of await all("stock_movements", "id,venue_ingredient_id,reason")) {
    if (!viIds.has(m["venue_ingredient_id"])) continue;
    if (m["reason"] === "migrated") migrated.set(m["venue_ingredient_id"], (migrated.get(m["venue_ingredient_id"]) ?? 0) + 1);
    else history.add(m["venue_ingredient_id"]);
  }
  const n = (v: any) => (v === null || v === undefined ? null : Number(v));
  return {
    organisations,
    venues: dbVenues,
    ingredients: ingredients.map((i) => ({ id: i["id"], organisation_id: i["organisation_id"], name: i["name"], category: i["category"], abv: n(i["abv"]), substitutes: i["substitutes"] ?? [], bottle_ml: n(i["bottle_ml"]), reference_price: n(one(i["ingredient_costs"])?.reference_price), edited: i["updated_at"] !== i["created_at"] })),
    venue_ingredients: vis.map((r) => {
      const c = one(r["venue_ingredient_costs"]);
      return { id: r["id"], venue_id: r["venue_id"], ingredient_id: r["ingredient_id"], product: r["product"], bottle_ml: n(r["bottle_ml"]), unit: r["unit"], qty: n(r["qty"]), min_qty: n(r["min_qty"]), counted_at: r["counted_at"], price: n(c?.price), supplier: c?.supplier ?? null, item_code: c?.item_code ?? null, edited: r["updated_at"] !== r["created_at"] || r["removed_at"] !== null || history.has(r["id"]), migrated_movements: migrated.get(r["id"]) ?? 0 };
    }),
  };
}

const print = (title: string, lines: string[], max = 40) => {
  console.log(`${title}${lines.length ? "" : ": none"}`);
  for (const l of lines.slice(0, max)) console.log(`  ${l}`);
  if (lines.length > max) console.log(`  ... and ${lines.length - max} more`);
};
const showCheck = (mismatches: string[]) => {
  if (!mismatches.length) console.log("Match check: no mismatches.");
  else print(`Match check: ${mismatches.length} MISMATCHES`, mismatches);
  return mismatches.length;
};
/** The figures to compare with the expected ones by eye (on live: 3 organisations, 19 venues, 209/140/140 definitions, 19 x 140 rows, Aberdeen 114 in, 26 out, £9,959.74). */
const printSummary = (rows: DbRows) => {
  const s = migrationSummary(rows);
  const gbp = (n: number, dp = 2) => `£${n.toLocaleString("en-GB", { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  console.log("Summary of what the tables hold for these venues:");
  console.log(`  Organisations: ${s.organisations.length} (${s.organisations.join(", ")}). Venues linked: ${s.venuesLinked} of ${s.venues}.`);
  console.log(`  Definitions: ${Object.entries(s.definitions).map(([o, n]) => `${o} ${n}`).join(", ")}.`);
  console.log(`  Stock rows: ${s.rows} (${s.byStatus.inStock} in stock, ${s.byStatus.out} out, ${s.byStatus.notCounted} not counted). Migrated movements: ${s.migratedMovements}.`);
  if (!s.countedVenues.length) console.log("  Counted venues: none.");
  for (const v of s.countedVenues) console.log(`  ${v.venue}: ${v.rows} rows, ${v.inStock} in stock, ${v.out} out, ${v.notCounted} not counted; value ${gbp(v.valueRounded)} rounded per line, ${gbp(v.valueExact, 4)} unrounded.`);
};

console.log(`Target: ${target}${input ? ` (document from ${input})` : ""}. Mode: ${apply ? "APPLY" : checkOnly ? "check only" : "dry run"}.`);
const { state, venues } = await readDocument();
const first = planMigration(state, venues);
if (first.errors.length) {
  print("Cannot continue. Nothing was written", first.errors);
  process.exit(1);
}
const existing = await readRows(venues, first.organisations);
const missing = venues.filter((v) => !existing.venues.some((x) => x.id === v.id));
if (missing.length) fail(`These venues are not in the database: ${missing.map((v) => v.name).join(", ")}. Nothing was written.`);
const plan = planMigration(state, existing.venues.map((v) => ({ id: v.id, name: v.name, deleted_at: v.deleted_at })), existing);

if (checkOnly) {
  printSummary(existing);
  process.exit(showCheck(checkMigration(state, existing)) ? 1 : 0);
}

if (plan.errors.length) {
  print("Cannot continue. Nothing was written", plan.errors);
  process.exit(1);
}
const s = plan.summary;
console.log(`Organisations: ${plan.organisations.join(", ")} (${s.organisations.add} to create).`);
console.log(`Venues: ${plan.venue_orgs.length} (${s.venues.link} to link, ${s.venues.same} already linked).`);
console.log(`Definitions: ${plan.ingredients.length} (${s.ingredients.add} new, ${s.ingredients.update} changed, ${s.ingredients.same} same, ${s.ingredients.skipped} edited in the app and left alone).`);
console.log(`Stock rows: ${plan.venue_ingredients.length} (${s.rows.add} new, ${s.rows.update} changed, ${s.rows.same} same, ${s.rows.skipped} edited in the app and left alone). Movements to write: ${s.movements}.`);
print("Archived venues (linked and moved like the rest; check they are meant to be there)", plan.archived);
print("Venues with an organisation but no stock list", plan.without_list);
print(`Substitutes dropped for not being in the organisation (${plan.dropped_substitutes.length})`, plan.dropped_substitutes.map((d) => `${d.organisation}: ${d.ingredient} -> ${d.substitute}`));

if (!apply) {
  console.log("Dry run: nothing was written. Add --apply to write.");
  process.exit(0);
}
const { data, error } = await db.rpc("migrate_inventory", { _plan: { organisations: plan.organisations, venue_orgs: plan.venue_orgs, ingredients: plan.ingredients, venue_ingredients: plan.venue_ingredients } });
if (error) fail(`migrate_inventory failed, and nothing was written (it is one transaction): ${error.message}`);
console.log("Written:", JSON.stringify(data));
const after = await readRows(venues, plan.organisations);
printSummary(after);
process.exit(showCheck(checkMigration(state, after)) ? 1 : 0);
