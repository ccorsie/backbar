/**
 * The purchasing data move (migration 0022): suppliers from the free-text supplier names, every item with text linked to one, and request lines for requests saved before 0021.
 *
 *   bun scripts/migrate-purchasing.ts --target test            dry run: prints the plan, writes nothing
 *   bun scripts/migrate-purchasing.ts --target test --apply    writes, in one transaction (the migrate_purchasing function), then checks
 *   bun scripts/migrate-purchasing.ts --target test --check    writes nothing (it plans in a rolled-back block, taking locks briefly): passes only when nothing is left to move, every linked item's text names its supplier, and every request has one line per item
 *   bun scripts/migrate-purchasing.ts --target live --confirm-live [--apply|--check]
 *
 * --target is required. Test reads RBAC_TEST_URL and RBAC_TEST_SECRET_KEY and refuses anything but the back-bar-test project. Live reads SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the
 * environment (Bun loads .env; values are never printed), refuses any other project, and needs the literal flag --confirm-live. Safe to re-run: a second apply adds nothing.
 * Prints suppliers by brand (with the items linked to each), items linked, items with text still unlinked, and request lines. Run the last --check before applying
 * 0026_drop_supplier_text by hand: after it the supplier text is gone and this script can't run.
 */
import { createClient } from "@supabase/supabase-js";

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
if (apply && checkOnly) fail("Use --apply or --check, not both.");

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

type Move = {
  apply: boolean;
  suppliers_added: number;
  items_linked: number;
  requests_lined: number;
  request_lines_added: number;
  suppliers: { organisation: string; supplier: string; items: number }[];
  items_with_text: number;
  items_unlinked_with_text: number;
  /** Linked items whose supplier text names another supplier (Ruling 22): each is also a mismatch. */
  items_text_differs: number;
  requests_without_lines: number;
  request_lines: number;
  mismatches: string[];
  /** Information, not mismatches: items linked to an archived supplier. */
  notes: string[];
};
type Rec = Record<string, any>;
async function all(table: string, select: string): Promise<Rec[]> {
  const rows: Rec[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from(table).select(select).order("id").range(from, from + 999);
    if (error) throw new Error(`read ${table}: ${error.message}`);
    rows.push(...(data as unknown as Rec[]));
    if (data.length < 1000) return rows;
  }
}
async function run(write: boolean): Promise<Move> {
  const { data, error } = await db.rpc("migrate_purchasing", { _apply: write });
  if (error) fail(`migrate_purchasing failed, and nothing was written (it is one transaction): ${error.message}`);
  return data as Move;
}

const print = (title: string, lines: string[], max = 40) => {
  console.log(`${title}${lines.length ? "" : ": none"}`);
  for (const l of lines.slice(0, max)) console.log(`  ${l}`);
  if (lines.length > max) console.log(`  ... and ${lines.length - max} more`);
};
/** The figures to compare by eye (on live: one Tan&Ns per brand, Six by Nico 2,240, Somewhere 280, Beat 6 140 items; one request). */
const printFigures = (m: Move, label: string) => {
  console.log(`${label}:`);
  const byBrand = new Map<string, string[]>();
  for (const s of m.suppliers) byBrand.set(s.organisation, [...(byBrand.get(s.organisation) ?? []), `${s.supplier} ${s.items}`]);
  if (!byBrand.size) console.log("  Suppliers: none.");
  for (const [brand, list] of byBrand) console.log(`  ${brand}: ${list.join(", ")}.`);
  console.log(`  Items with supplier text: ${m.items_with_text}, of which unlinked: ${m.items_unlinked_with_text}, linked to a supplier of another name: ${m.items_text_differs}.`);
  console.log(`  Request lines: ${m.request_lines}. Requests with items but no lines: ${m.requests_without_lines}.`);
};

/**
 * Independent of the function: every request with items has exactly one line per item, of the same kind, name and quantity. Also lists closed (fulfilled or cancelled) requests that still
 * have a pending or approved line: the move never makes those (its lines on closed requests are rejected), so they are notes about later activity, not failures of the move.
 */
async function checkRequests(): Promise<{ mismatches: string[]; notes: string[] }> {
  const requests = await all("venue_requests", "id,venue_name,status,items");
  const lines = await all("venue_request_lines", "id,request_id,kind,name,qty_requested,status,created_at");
  const byRequest = new Map<string, Rec[]>();
  for (const l of lines) byRequest.set(l["request_id"], [...(byRequest.get(l["request_id"]) ?? []), l]);
  const out: string[] = [];
  const notes: string[] = [];
  for (const r of requests) {
    const items: Rec[] = Array.isArray(r["items"]) ? r["items"] : [];
    if (!items.length) continue;
    const ls = byRequest.get(r["id"]) ?? [];
    const what = `Request ${r["id"]} at ${r["venue_name"]} (${r["status"]})`;
    if (ls.length !== items.length) {
      out.push(`${what}: ${items.length} item(s) but ${ls.length} line(s)`);
      continue;
    }
    // Compare as sorted lists of kind, name and quantity, so the check doesn't depend on line position.
    const key = (k: unknown, n: unknown, q: unknown) => `${k}|${String(n ?? "").trim()}|${Number(q)}`;
    const want = items.map((i) => key(i["kind"], i["name"], i["qty"])).sort();
    const got = ls.map((l) => key(l["kind"], l["name"], l["qty_requested"])).sort();
    if (want.join("\n") !== got.join("\n")) out.push(`${what}: lines don't match its items`);
    if ((r["status"] === "fulfilled" || r["status"] === "cancelled") && ls.some((l) => l["status"] === "pending" || l["status"] === "approved")) notes.push(`${what}: a closed request has a line still pending or approved`);
  }
  return { mismatches: out, notes };
}
/** Prints the notes and returns the mismatches. */
async function requestMismatches(m: Move): Promise<string[]> {
  print(`Notes (not counted as mismatches): items linked to an archived supplier (${m.notes.length})`, m.notes, 10);
  const { mismatches, notes } = await checkRequests();
  print(`Notes (not counted as mismatches): closed requests with a line still pending or approved (${notes.length})`, notes, 10);
  return mismatches;
}
const showCheck = (mismatches: string[]) => {
  if (!mismatches.length) console.log("Match check: no mismatches.");
  else print(`Match check: ${mismatches.length} MISMATCHES`, mismatches);
  return mismatches.length;
};

console.log(`Target: ${target}. Mode: ${apply ? "APPLY" : checkOnly ? "check only" : "dry run"}.`);
const plan = await run(false);

if (checkOnly) {
  printFigures(plan, "What the tables hold");
  const left = plan.suppliers_added + plan.items_linked + plan.request_lines_added;
  const problems = [
    ...(left ? [`Not fully moved: ${plan.suppliers_added} supplier(s), ${plan.items_linked} item link(s) and ${plan.request_lines_added} request line(s) still to make (run --apply)`] : []),
    ...plan.mismatches,
    ...(await requestMismatches(plan)),
  ];
  process.exit(showCheck(problems) ? 1 : 0);
}

console.log(`Plan: ${plan.suppliers_added} supplier(s) to create, ${plan.items_linked} item(s) to link, ${plan.request_lines_added} request line(s) to make on ${plan.requests_lined} request(s).`);
if (!apply) {
  printFigures(plan, "After applying, the tables would hold");
  print("Mismatches", plan.mismatches);
  print("Notes (not mismatches)", plan.notes);
  console.log("Dry run: nothing was written. Add --apply to write.");
  process.exit(0);
}
const done = await run(true);
console.log(`Written: ${done.suppliers_added} supplier(s), ${done.items_linked} item link(s), ${done.request_lines_added} request line(s) on ${done.requests_lined} request(s).`);
printFigures(done, "The tables now hold");
process.exit(showCheck([...done.mismatches, ...(await requestMismatches(done))]) ? 1 : 0);
