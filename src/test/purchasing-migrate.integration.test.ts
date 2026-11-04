// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { isTestProjectUrl, testPassword, venueNames, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// The purchasing data move (migration 0022): migrate_purchasing makes suppliers from free-text supplier names, links items, and builds request lines for requests made before 0021.
// It works on the whole project, so counts are checked against the rows this file adds ("mig <run>") and the dry run's own plan, never against fixed totals.
// Items and requests made here stay (like inventory's "req" items), apart from the one unmovable request, which is deleted at the end so later checks stay clean.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run purchasing migration tests against anything but the back-bar-test project.");

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
const code = (r: Result, c: string) => expect(r.error?.code, r.error?.message).toBe(c);

type Move = {
  apply: boolean;
  suppliers_added: number;
  items_linked: number;
  requests_lined: number;
  request_lines_added: number;
  suppliers: { organisation: string; supplier: string; items: number }[];
  items_with_text: number;
  items_unlinked_with_text: number;
  items_text_differs: number;
  requests_without_lines: number;
  request_lines: number;
  mismatches: string[];
  notes: string[];
};
const runId = Date.now().toString(36);
const supText = `Mig Sup ${runId}`;
const CLOSED = "Closed before purchasing";

describe.skipIf(!url || !key || !seed || !secret)("purchasing data move on the test project", () => {
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  let svc: SupabaseClient; // made in beforeAll, so a skipped run never builds a client
  const must = <T,>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    if (r.data == null) throw new Error(`${what}: no row`);
    return r.data;
  };
  const move = async (apply: boolean) => must(await svc.rpc("migrate_purchasing", { _apply: apply }), `migrate_purchasing(${apply})`) as Move;
  // "mig" is a throwaway organisation and venue made for this run (nothing is ever added at Test Two, the only other organisation) and removed afterwards.
  type V = TestVenue | "mig";
  const venueId = {} as Record<V, string>;
  const orgOf = {} as Record<V, string>;
  const item = {} as Record<string, string>; // label -> venue_ingredients.id
  const req = {} as Record<string, string>; // label -> venue_requests.id
  const reqBefore = new Map<string, Record<string, unknown>>();
  let purA = "";

  // An item at the venue, with the given supplier text (undefined: no cost row at all), for the organisation's definition of that name (made if missing).
  const addItem = async (label: string, v: V, name: string, supplier: string | null | undefined, removed = false) => {
    const found = must(await svc.from("ingredients").select("id").eq("organisation_id", orgOf[v]).eq("name", name), `find ${name}`)[0];
    const ing = found ?? must(await svc.from("ingredients").insert({ organisation_id: orgOf[v], name, category: "Spirit" }).select("id").single(), `definition ${name}`);
    const vi = must(await svc.from("venue_ingredients").insert({ venue_id: venueId[v], ingredient_id: ing.id, unit: "700ml", qty: 1, removed_at: removed ? new Date().toISOString() : null }).select("id").single(), `item ${name}`);
    if (supplier !== undefined) must(await svc.from("venue_ingredient_costs").insert({ venue_ingredient_id: vi.id, supplier }).select("venue_ingredient_id").single(), `costs ${name}`);
    item[label] = vi.id;
  };
  // A request as the old basket stored it: items without item_name, no request lines.
  const addRequest = async (label: string, v: TestVenue, status: string, items: unknown[], createdAt: string) => {
    const owner = must(await svc.from("venue_requests").select("user_id, user_email").eq("client_key", `rbac-seed-${v}`).single(), "seed request");
    const row = must(
      await svc.from("venue_requests").insert({ venue_id: venueId[v], venue_name: venueNames[v], user_id: owner.user_id, user_email: owner.user_email, status, notes: `mig ${runId} ${label}`, items, client_key: `mig-${runId}-${label}`, created_at: createdAt, updated_at: createdAt }).select("*").single(),
      `request ${label}`,
    );
    req[label] = row.id;
    reqBefore.set(label, row);
  };
  const cost = async (label: string) => must(await svc.from("venue_ingredient_costs").select("supplier, supplier_id").eq("venue_ingredient_id", item[label]!).single(), `cost ${label}`);
  const lines = async (label: string) => must(await svc.from("venue_request_lines").select("*").eq("request_id", req[label]!).order("created_at").order("id"), `lines ${label}`);
  const suppliersNamed = async (name: string) => must(await svc.from("suppliers").select("id, organisation_id, name").ilike("name", name), "suppliers");

  const gin = `Mig Gin ${runId}`;
  const rum = `Mig Rum ${runId}`;
  const created = "2026-10-01T10:00:00+00:00";

  beforeAll(async () => {
    svc = service();
    for (const v of ["one", "two", "three"] as const) {
      const row = must(await svc.from("venues").select("id, organisation_id").eq("name", venueNames[v]).single(), "venue");
      venueId[v] = row.id;
      orgOf[v] = row.organisation_id;
    }
    orgOf.mig = must(await svc.from("organisations").insert({ name: `Mig Org ${runId}` }).select("id").single(), "throwaway organisation").id;
    venueId.mig = must(await svc.from("venues").insert({ name: `Mig Venue ${runId}`, menus: [], active: false, organisation_id: orgOf.mig }).select("id").single(), "throwaway venue").id;
    purA = must(await svc.from("suppliers").select("id").eq("organisation_id", orgOf.one).eq("name", "Pur Supplier A").single(), "Pur Supplier A. Run scripts/seed-rbac-test.ts").id;
    // Test One (organisation A): one supplier text in three spellings, most often "Mig Sup <run>"; a removed item with text; blank, missing and no-cost items; text naming an existing supplier.
    await addItem("gin", "one", gin, supText);
    await addItem("tonic", "one", `Mig Tonic ${runId}`, `  ${supText}  `);
    await addItem("rum", "one", rum, ` mig   SUP ${runId.toUpperCase()} `, true);
    await addItem("blank", "one", `Mig Blank ${runId}`, "   ");
    await addItem("null", "one", `Mig Null ${runId}`, null);
    await addItem("nocost", "one", `Mig Nocost ${runId}`, undefined);
    await addItem("pur", "one", `Mig Pur ${runId}`, "pur  supplier a");
    // Test Three is also organisation A: the same supplier. The throwaway organisation gets its own supplier of the same name.
    await addItem("ginC", "three", gin, supText);
    await addItem("ginB", "mig", gin, supText);

    await addRequest("submitted", "one", "submitted", [
      { kind: "ingredient", id: "x1", name: `  mig  GIN ${runId} `, qty: 2, detail: "700ml" },
      { kind: "cocktail", id: "test-sour", name: "Test Sour", qty: 1, detail: null },
      { kind: "ingredient", id: "x2", name: `Mig Nowhere ${runId}`, qty: 1, detail: null },
      { kind: "ingredient", id: "x3", name: rum, qty: 1, detail: null },
    ], created);
    await addRequest("in_progress", "one", "in_progress", [{ kind: "ingredient", id: "x1", name: gin, qty: 4 }], created);
    await addRequest("fulfilled", "one", "fulfilled", [{ kind: "ingredient", id: "x1", name: gin, qty: 3 }], created);
    await addRequest("cancelled", "one", "cancelled", [{ kind: "ingredient", id: "x1", name: gin, qty: 1 }], created);
    // Test Two: wines match through the bar's stockItem, by wine id; a wine with no stockItem, or not in the bar, stays a note.
    await addRequest("wines", "two", "submitted", [
      { kind: "wine", id: "test-red-two", name: "Test Red, Test Cellars", qty: 3, detail: "Stock wines · Testshire, UK" },
      { kind: "wine", id: "test-white", name: "Test White, Test Cellars", qty: 1, detail: null },
      { kind: "wine", id: `gone-${runId}`, name: "Gone Wine", qty: 1, detail: null },
    ], created);
    // Can't become lines (blank name): left alone and reported, never half moved.
    await addRequest("bad", "one", "submitted", [{ kind: "ingredient", id: "x1", name: gin, qty: 1 }, { kind: "ingredient", id: "x9", name: "  ", qty: 1 }], created);
    // Nor can quantities the basket would refuse: a fraction, or over 999.
    await addRequest("fraction", "one", "submitted", [{ kind: "ingredient", id: "x1", name: gin, qty: 1.5 }], created);
    await addRequest("over", "one", "in_progress", [{ kind: "ingredient", id: "x1", name: gin, qty: 1000 }], created);
  });

  // The unmovable requests would be reported by every later run, so it goes; so does the throwaway organisation with its supplier, definition and item (no history).
  afterAll(async () => {
    for (const l of ["bad", "fraction", "over"]) if (req[l]) await svc.from("venue_requests").delete().eq("id", req[l]);
    if (!orgOf.mig) return;
    if (item["ginB"]) {
      await svc.from("venue_ingredient_costs").delete().eq("venue_ingredient_id", item["ginB"]);
      await svc.from("venue_ingredients").delete().eq("id", item["ginB"]);
    }
    await svc.from("ingredients").delete().eq("organisation_id", orgOf.mig);
    await svc.from("suppliers").delete().eq("organisation_id", orgOf.mig);
    if (venueId.mig) await svc.from("venues").delete().eq("id", venueId.mig);
    const gone = await svc.from("organisations").delete().eq("id", orgOf.mig).select("id");
    expect(gone.error, gone.error?.message).toBeNull();
  });

  it("only the service role can run it", async () => {
    const anon = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
    code(await anon.rpc("migrate_purchasing", { _apply: false }), "42501");
    const { error } = await anon.auth.signInWithPassword({ email: "admin@backbar-test.invalid", password: testPassword(seed!, "admin@backbar-test.invalid") });
    expect(error).toBeNull();
    code(await anon.rpc("migrate_purchasing", { _apply: false }), "42501");
    code(await anon.rpc("purchasing_check_supplier_text"), "42501");
  });

  let dry: Move;
  it("a dry run writes nothing and reports the plan", async () => {
    dry = await move(false);
    expect(dry.apply).toBe(false);
    // At least this file's rows: suppliers for the text in A and the throwaway organisation; gin, tonic, rum, pur, ginC and ginB linked; 4 + 1 + 1 + 1 + 3 lines on five requests.
    expect(dry.suppliers_added).toBeGreaterThanOrEqual(2);
    expect(dry.items_linked).toBeGreaterThanOrEqual(6);
    expect(dry.requests_lined).toBeGreaterThanOrEqual(5);
    expect(dry.request_lines_added).toBeGreaterThanOrEqual(10);
    expect(dry.items_unlinked_with_text).toBe(0);
    expect(dry.mismatches.some((m) => m.includes(req["bad"]!))).toBe(true);
    expect(dry.mismatches.find((m) => m.includes(req["fraction"]!))).toMatch(/quantity of 1.5, not a whole number from 1 to 999/);
    expect(dry.mismatches.find((m) => m.includes(req["over"]!))).toMatch(/quantity of 1000, not a whole number from 1 to 999/);
    expect(dry.suppliers.filter((s) => s.supplier === supText).map((s) => s.items).sort()).toEqual([1, 4]);
    for (const l of ["gin", "tonic", "rum", "pur", "ginC", "ginB"]) expect((await cost(l)).supplier_id, l).toBeNull();
    expect(await suppliersNamed(supText)).toEqual([]);
    for (const l of Object.keys(req)) expect(await lines(l), l).toEqual([]);
  });

  let applied: Move;
  it("apply makes the planned changes, exactly as the dry run reported them", async () => {
    applied = await move(true);
    expect({ ...applied, apply: false }).toEqual(dry);
  });

  it("links every item with text to its organisation's supplier, ignoring case and spacing; blank stays unlinked", async () => {
    const made = await suppliersNamed(supText);
    expect(made.map((s) => s.organisation_id).sort()).toEqual([orgOf.one, orgOf.mig].sort());
    expect(made.every((s) => s.name === supText)).toBe(true);
    const a = made.find((s) => s.organisation_id === orgOf.one)!.id;
    const b = made.find((s) => s.organisation_id === orgOf.mig)!.id;
    expect(await cost("gin")).toEqual({ supplier: supText, supplier_id: a });
    expect((await cost("tonic")).supplier_id).toBe(a);
    expect((await cost("rum")).supplier_id).toBe(a);
    expect((await cost("ginC")).supplier_id).toBe(a);
    expect((await cost("ginB")).supplier_id).toBe(b);
    expect((await cost("pur")).supplier_id).toBe(purA);
    expect(await suppliersNamed("pur supplier a")).toHaveLength(1); // the existing supplier is reused, not duplicated
  });

  it("blank and missing text stay unlinked", async () => {
    expect(await cost("blank")).toEqual({ supplier: "   ", supplier_id: null });
    expect(await cost("null")).toEqual({ supplier: null, supplier_id: null });
    expect(must(await svc.from("venue_ingredient_costs").select("venue_ingredient_id").eq("venue_ingredient_id", item["nocost"]!), "nocost")).toEqual([]);
  });

  // Lines carry no position (as submit_venue_request makes them, all at one time), so they are compared sorted by name.
  const byName = (a: unknown[], b: unknown[]) => String(a[1]).localeCompare(String(b[1]));
  it("each request item becomes one line, matched as a new request would be", async () => {
    const giA = item["gin"];
    const s = await lines("submitted");
    expect(s.map((l) => [l.kind, l.name, l.venue_ingredient_id, Number(l.qty_requested), l.status, l.reason, l.venue_id]).sort(byName)).toEqual([
      ["ingredient", `mig  GIN ${runId}`, giA, 2, "pending", null, venueId.one],
      ["cocktail", "Test Sour", null, 1, "pending", null, venueId.one],
      ["ingredient", `Mig Nowhere ${runId}`, null, 1, "pending", null, venueId.one],
      ["ingredient", rum, null, 1, "pending", null, venueId.one], // removed items don't match, as in submit_venue_request
    ].sort(byName));
    for (const l of s) {
      expect(new Date(l.created_at).toISOString()).toBe(new Date(created).toISOString());
      expect(l.reviewed_at).toBeNull();
      expect(l.order_line_id).toBeNull();
    }
    // Ruling 21: each line's position is its item's place in the request (1, 2, ...).
    const items = must(await svc.from("venue_requests").select("items").eq("id", req["submitted"]!).single(), "items").items as { name: string }[];
    expect([...s].sort((a, b) => a.position - b.position).map((l) => [l.position, l.name])).toEqual(items.map((it, i) => [i + 1, it.name.trim()]));
    expect((await lines("in_progress")).map((l) => [l.venue_ingredient_id, Number(l.qty_requested), l.status])).toEqual([[giA, 4, "pending"]]);
    const red = must(await svc.from("venue_ingredients").select("id, ingredients!inner(name)").eq("venue_id", venueId.two).eq("ingredients.name", "Test Red Two").single(), "Test Red Two");
    expect((await lines("wines")).map((l) => [l.kind, l.name, l.venue_ingredient_id, Number(l.qty_requested), l.status]).sort(byName)).toEqual([
      ["wine", "Test Red, Test Cellars", red.id, 3, "pending"],
      ["wine", "Test White, Test Cellars", null, 1, "pending"],
      ["wine", "Gone Wine", null, 1, "pending"],
    ].sort(byName));
  });

  it("closed requests' lines are rejected as closed before purchasing, never approved", async () => {
    for (const l of ["fulfilled", "cancelled"]) {
      const [line, ...rest] = await lines(l);
      expect(rest, l).toEqual([]);
      expect(line, l).toMatchObject({ status: "rejected", reason: CLOSED, qty_approved: null, venue_ingredient_id: item["gin"] });
      expect(line!.reviewed_at, l).not.toBeNull();
    }
  });

  it("requests keep their status, notes, items, user and times", async () => {
    for (const [label, before] of reqBefore) {
      const after = must(await svc.from("venue_requests").select("*").eq("id", req[label]!).single(), label);
      expect(after, label).toEqual(before);
    }
    for (const l of ["bad", "fraction", "over"]) expect(await lines(l), l).toEqual([]);
  });

  it("a second apply changes nothing", async () => {
    const counts = async () => Object.fromEntries(await Promise.all(Object.keys(req).map(async (l) => [l, (await lines(l)).length])));
    const before = await counts();
    const again = await move(true);
    expect(again).toMatchObject({ suppliers_added: 0, items_linked: 0, requests_lined: 0, request_lines_added: 0, items_unlinked_with_text: 0 });
    expect(again.mismatches.some((m) => m.includes(req["bad"]!))).toBe(true);
    expect(await counts()).toEqual(before);
    expect(await suppliersNamed(supText)).toHaveLength(2);
  });

  it("the check 0026 runs refuses while an item has supplier text and no supplier, and passes once all are linked", async () => {
    await addItem("late", "one", `Mig Late ${runId}`, `Mig Late Sup ${runId}`);
    const refused = await svc.rpc("purchasing_check_supplier_text");
    code(refused, "22023");
    expect(refused.error?.message).toMatch(/supplier text but no supplier/);
    expect(refused.error?.message).toContain(`Mig Late Sup ${runId}`);
    expect((await move(true)).items_linked).toBe(1);
    ok(await svc.rpc("purchasing_check_supplier_text"));
  });

  // Ruling 22: text edited (by the old code) after the item was linked would be lost silently at the drop, so the move reports it and the check refuses until it is resolved.
  it("text that differs from the linked supplier is a mismatch, and the check 0026 runs refuses it", async () => {
    const other = `Mig Other ${runId}`;
    must(await svc.from("venue_ingredient_costs").update({ supplier: other }).eq("venue_ingredient_id", item["gin"]!).select("venue_ingredient_id"), "edit gin's text");
    try {
      const dryRun = await move(false);
      expect(dryRun.items_text_differs).toBeGreaterThanOrEqual(1);
      expect(dryRun.mismatches.some((m) => m.includes(`linked to ${supText} have supplier text "${other}"`))).toBe(true);
      const refused = await svc.rpc("purchasing_check_supplier_text");
      code(refused, "22023");
      expect(refused.error?.message).toMatch(/differs from their linked supplier/);
      expect(refused.error?.message).toContain(gin);
      // The same name in other case and spacing is not a difference.
      must(await svc.from("venue_ingredient_costs").update({ supplier: ` ${supText.toUpperCase()}  ` }).eq("venue_ingredient_id", item["gin"]!).select("venue_ingredient_id"), "respell gin's text");
      ok(await svc.rpc("purchasing_check_supplier_text"));
    } finally {
      await svc.from("venue_ingredient_costs").update({ supplier: supText }).eq("venue_ingredient_id", item["gin"]!);
    }
    ok(await svc.rpc("purchasing_check_supplier_text"));
  });

  it("items linked to an archived supplier are listed as notes, not mismatches", async () => {
    const b = (await suppliersNamed(supText)).find((s) => s.organisation_id === orgOf.mig)!.id;
    must(await svc.from("suppliers").update({ archived_at: new Date().toISOString() }).eq("id", b).select("id"), "archive the throwaway supplier");
    const dryRun = await move(false);
    expect(dryRun.notes).toContain(`Mig Org ${runId}: 1 item(s) are linked to ${supText}, which is archived`);
    expect(dryRun.mismatches.some((m) => m.includes(`Mig Org ${runId}`))).toBe(false);
  });
});
