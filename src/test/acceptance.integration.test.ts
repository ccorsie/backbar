// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { byIngredient, isLow, summarise, type OverviewRow } from "@/lib/inventory";
import { addVenueIngredientDirectAs, adjustStockAs, getCatalogueAs, getHistoryAs, getOverviewAs, loadInventory, removeVenueIngredientAs, requestStockItemAs, restoreVenueIngredientAs, reviewStockItemAs, setMinimumAs, updateVenueIngredientAs } from "@/lib/inventory.server";
import type { Role } from "@/lib/permissions";
import type { AuthContext } from "@/lib/users.server";
import { isTestProjectUrl, orgNames, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Spec B1 section 9 acceptance checks 1 to 8, run end to end on the back-bar-test project with the seeded role accounts, at three venues across two organisations
// (Test One and the inactive Test Three in Org A, Test Two in Org B). Checks 9 to 15 are proven elsewhere; the Task 8 report maps each to its test.
// Items made here are named "req acc ..." so inventory.integration.test.ts ignores them. Nothing is ever added at Test Two, whose exact contents other files check.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run acceptance tests against anything but the back-bar-test project.");

const run = Date.now().toString(36);
const nm = (s: string) => `req acc ${run} ${s}`;
const roleOf = (k: string) => testAccounts.find((a) => a.key === k)!.role as Role;
const emailOf = (k: string) => testAccounts.find((a) => a.key === k)!.email;

describe.skipIf(!url || !key || !seed || !secret)("spec B1 acceptance checks on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await clients.get(k)!.auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  /** Everything a venue holds, with its costs and every movement, read with the service key: what "unchanged" is measured against. */
  const snapshot = async (v: TestVenue) => {
    const rows = await service().from("venue_ingredients").select("id, ingredient_id, product, bottle_ml, unit, qty, min_qty, counted_at, removed_at, updated_at, venue_ingredient_costs(price, supplier_id, item_code)").eq("venue_id", venueId[v]).order("id");
    const moves = await service().from("stock_movements").select("id").eq("venue_id", venueId[v]).order("id");
    if (rows.error || moves.error) throw new Error((rows.error ?? moves.error)!.message);
    return { rows: rows.data, moves: moves.data.map((m) => m.id) };
  };
  const definitionsNamed = async (org: "a" | "b", name: string) => (await service().from("ingredients").select("id").eq("organisation_id", orgId[org]).ilike("name", name)).data ?? [];
  const heldAt = async (v: TestVenue, name: string) => ((await service().from("venue_ingredients").select("id, ingredients!inner(name)").eq("venue_id", venueId[v]).ilike("ingredients.name", name)).data ?? []);
  /** Active rows the service key sees across every venue not deleted, paged: the independent answer the overview must match. */
  const allActive = async () => {
    const out: { id: string; venue_id: string; qty: number | null; min_qty: number | null; unit: string | null }[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await service().from("venue_ingredients").select("id, venue_id, qty, min_qty, unit, venues!inner(deleted_at)").is("removed_at", null).is("venues.deleted_at", null).order("id").range(from, from + 999);
      if (error) throw new Error(error.message);
      out.push(...data.map((r) => ({ id: r.id, venue_id: r.venue_id, qty: r.qty === null ? null : Number(r.qty), min_qty: r.min_qty === null ? null : Number(r.min_qty), unit: r.unit })));
      if (data.length < 1000) return out;
    }
  };

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
    }
    for (const v of ["one", "two", "three"] as const) {
      const { data, error } = await service().from("venues").select("id, organisation_id").eq("name", venueNames[v]).single();
      if (error) throw new Error(error.message);
      venueId[v] = data.id;
      orgId[venueOrg[v]] = data.organisation_id;
    }
    expect(orgId.a).not.toBe(orgId.b); // two organisations
    for (const o of ["a", "b"] as const) expect((await service().from("organisations").select("id").eq("name", orgNames[o]).single()).data?.id).toBe(orgId[o]);
  });

  describe("check 1: adding an ingredient to Venue A creates no record at Venue B", () => {
    it.each(["manager1", "supervisor1", "admin"])("%s adds directly at Test One; Test Three (same organisation) and Test Two (other organisation) are untouched", async (k) => {
      const [two, three] = [await snapshot("two"), await snapshot("three")];
      const name = nm(`add ${k}`);
      const id = await addVenueIngredientDirectAs(await as(k), { venueId: venueId.one, name, unit: "700ml", quantity: 2 });
      expect((await heldAt("one", name)).map((r) => r.id)).toEqual([id]);
      expect(await heldAt("three", name)).toEqual([]);
      expect(await heldAt("two", name)).toEqual([]);
      expect(await definitionsNamed("a", name)).toHaveLength(1);
      expect(await definitionsNamed("b", name)).toEqual([]);
      expect(await snapshot("two")).toEqual(two);
      expect(await snapshot("three")).toEqual(three);
    });
    it("a Bartender's request approved by a Supervisor lands at Test One only", async () => {
      const [two, three] = [await snapshot("two"), await snapshot("three")];
      const name = nm("requested");
      const rid = await requestStockItemAs(await as("bartender1"), { venueId: venueId.one, name, quantity: 3 });
      await reviewStockItemAs(await as("supervisor1"), { requestId: rid, approve: true });
      expect(await heldAt("one", name)).toHaveLength(1);
      expect(await heldAt("three", name)).toEqual([]);
      expect(await definitionsNamed("b", name)).toEqual([]);
      expect(await snapshot("two")).toEqual(two);
      expect(await snapshot("three")).toEqual(three);
    });
  });

  describe("check 2: updating Venue A's stock leaves Venue B unchanged", () => {
    it("a quantity, a minimum, an edit, a removal and a restore at Test One change nothing at Test Three, which holds the same shared definition, or at Test Two", async () => {
      const admin = await as("admin"), m = await as("manager1"), s = await as("supervisor1");
      const name = nm("shared");
      const a = await addVenueIngredientDirectAs(admin, { venueId: venueId.one, name, unit: "700ml", quantity: 4 });
      await addVenueIngredientDirectAs(admin, { venueId: venueId.three, name, unit: "700ml", quantity: 6 });
      const [two, three] = [await snapshot("two"), await snapshot("three")];
      await adjustStockAs(m, { venueIngredientId: a, qty: 1, reason: "count" });
      await adjustStockAs(s, { venueIngredientId: a, qty: 0, reason: "adjustment", note: "broken bottle" });
      await setMinimumAs(s, { venueIngredientId: a, min: 2 });
      // The supplier is a link to one of the organisation's suppliers (supplier_id), shown by name.
      const supplierA = (await service().from("suppliers").select("id").eq("organisation_id", orgId.a).eq("name", "Pur Supplier A").single()).data!.id as string;
      await updateVenueIngredientAs(m, { venueIngredientId: a, fields: { product: "Brand A", price: 3.21, supplier_id: supplierA } });
      await removeVenueIngredientAs(m, { venueIngredientId: a });
      await restoreVenueIngredientAs(m, { venueIngredientId: a });
      expect(await snapshot("two")).toEqual(two);
      expect(await snapshot("three")).toEqual(three);
      expect((await getCatalogueAs(admin, venueId.three)).find((r) => r.name === name)).toMatchObject({ qty: 6, minQty: null, product: null });
      expect((await getCatalogueAs(admin, venueId.one)).find((r) => r.id === a)).toMatchObject({ qty: 0, minQty: 2, product: "Brand A", price: 3.21, supplierId: supplierA, supplier: "Pur Supplier A", removedAt: null });
    });
  });

  describe("check 3: Ingredients and Stock always show the same records", () => {
    // Both pages read one venue through getCatalogue (Ingredients cards, Stock table) and getOverview (Stock totals); Home and the basket read loadInventory's stock list.
    it.each(["admin", "manager1", "supervisor1", "bartender1", "viewer1", "manager2"])("%s: catalogue, overview and the venue stock list hold the same rows with the same figures", async (k) => {
      const ctx = await as(k);
      const v: TestVenue = k.endsWith("2") ? "two" : "one";
      const catalogue = (await getCatalogueAs(ctx, venueId[v])).filter((r) => !r.removedAt);
      const overview = (await getOverviewAs(ctx, { kind: "venue", id: venueId[v] })).rows;
      const stock = (await loadInventory(ctx.supabase, roleOf(k), venueId[v])).stock!;
      const fig = (r: { qty: number | null; unit?: string | null | undefined }) => [r.qty, r.unit ?? null];
      expect(catalogue.length).toBeGreaterThan(0);
      expect(overview.map((r) => r.id).sort()).toEqual(catalogue.map((r) => r.id).sort());
      for (const o of overview) {
        const c = catalogue.find((r) => r.id === o.id)!;
        expect([o.name, o.qty, o.minQty, o.unit, o.product, o.price]).toEqual([c.name, c.qty, c.minQty, c.unit, c.product, c.price]);
      }
      expect(stock.rows.map((r) => r.name).sort()).toEqual(catalogue.map((r) => r.name).sort());
      for (const r of stock.rows) expect(fig(r)).toEqual(fig(catalogue.find((c) => c.name === r.name)!));
    });
    it("a change made from either page shows on both", async () => {
      const m = await as("manager1");
      const id = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("both pages"), quantity: null });
      await adjustStockAs(m, { venueIngredientId: id, qty: 7, reason: "count" });
      expect((await getCatalogueAs(m, venueId.one)).find((r) => r.id === id)?.qty).toBe(7);
      expect((await getOverviewAs(m, { kind: "venue", id: venueId.one })).rows.find((r) => r.id === id)?.qty).toBe(7);
      expect((await loadInventory(m.supabase, "venue_manager", venueId.one)).stock!.rows.find((r) => r.name === nm("both pages"))?.qty).toBe(7);
    });
  });

  describe("check 4: Super Admin can switch between venues", () => {
    // The dropdown itself is src/test/venue-picker*.test.ts(x) and the browser check; this is what each choice loads.
    it("each choice in the dropdown returns exactly that venue, brand or everything", async () => {
      const admin = await as("admin");
      for (const v of ["one", "two", "three"] as const) {
        const o = await getOverviewAs(admin, { kind: "venue", id: venueId[v] });
        expect(o.scope).toEqual({ kind: "venue", id: venueId[v] });
        expect(o.rows.length).toBeGreaterThan(0);
        expect(new Set(o.rows.map((r) => r.venueId))).toEqual(new Set([venueId[v]]));
        expect(new Set((await getCatalogueAs(admin, venueId[v])).map((r) => r.venueId))).toEqual(new Set([venueId[v]]));
      }
      for (const o of ["a", "b"] as const) {
        const rows = (await getOverviewAs(admin, { kind: "org", id: orgId[o] })).rows;
        expect(new Set(rows.map((r) => r.organisationId))).toEqual(new Set([orgId[o]]));
        expect(new Set(rows.map((r) => r.venueId))).toEqual(new Set((["one", "two", "three"] as const).filter((v) => venueOrg[v] === o).map((v) => venueId[v])));
      }
      const all = new Set((await getOverviewAs(admin, { kind: "all" })).rows.map((r) => r.venueId));
      for (const v of ["one", "two", "three"] as const) expect(all.has(venueId[v])).toBe(true);
    });
  });

  describe("check 5: All Venues totals are correct, and every venue's quantity stays visible", () => {
    it("the totals match an independent count, Not counted is never 0, and every holding appears with its own quantity", async () => {
      // A Not counted holding and a 0 one of the same ingredient, at two venues.
      const admin = await as("admin");
      const name = nm("nc vs zero");
      const nc = await addVenueIngredientDirectAs(admin, { venueId: venueId.one, name, unit: "700ml", quantity: null });
      const zero = await addVenueIngredientDirectAs(admin, { venueId: venueId.three, name, unit: "700ml", quantity: 0 });
      const rows = (await getOverviewAs(admin, { kind: "all" })).rows;
      const truth = await allActive();
      expect(rows.map((r) => r.id).sort()).toEqual(truth.map((r) => r.id).sort());
      const t = summarise(rows);
      expect(t.items).toBe(truth.length);
      expect(t.counted).toBe(truth.filter((r) => r.qty !== null).length);
      expect(t.notCounted).toBe(truth.filter((r) => r.qty === null).length);
      expect(t.outOfStock).toBe(truth.filter((r) => r.qty === 0).length);
      expect(t.low).toBe(truth.filter((r) => isLow({ qty: r.qty, minQty: r.min_qty })).length);
      for (const q of t.quantities) expect(q.qty).toBeCloseTo(truth.filter((r) => r.qty !== null && (r.unit ?? null) === q.unit).reduce((s, r) => s + r.qty!, 0), 6);
      // Every holding is visible in the per-ingredient table, with its own venue and quantity.
      const visible = new Map(byIngredient(rows, { kind: "all" }).flatMap((h) => h.venues.map((v) => [v.rowId, v] as const)));
      expect(visible.size).toBe(truth.length);
      for (const r of truth) expect(visible.get(r.id)?.qty).toBe(r.qty);
      const held = byIngredient(rows, { kind: "all" }).find((h) => h.name === name)!;
      expect(held.venues.map((v) => [v.rowId, v.qty]).sort()).toEqual([[nc, null], [zero, 0]].sort());
      expect(held.totals).toMatchObject({ items: 2, counted: 1, notCounted: 1, outOfStock: 1 });
      expect(held.totals.quantities).toEqual([{ unit: "700ml", qty: 0 }]);
    });
    it("a brand's totals are its own venues' rows only", async () => {
      const admin = await as("admin");
      const truth = (await allActive()).filter((r) => r.venue_id === venueId.one || r.venue_id === venueId.three);
      const t = summarise((await getOverviewAs(admin, { kind: "org", id: orgId.a })).rows);
      expect([t.items, t.notCounted, t.outOfStock]).toEqual([truth.length, truth.filter((r) => r.qty === null).length, truth.filter((r) => r.qty === 0).length]);
    });
  });

  describe("check 6: single venue views are accurate", () => {
    it.each(["admin", "manager1", "supervisor1"])("%s: every field of Test One's catalogue matches the database, costs included", async (k) => {
      const ctx = await as(k);
      const rows = await getCatalogueAs(ctx, venueId.one);
      // Paged: Test One holds more than PostgREST's 1000-row default cap (tests leave "req ..." items behind).
      const dbRows: unknown[] = [];
      for (let from = 0; ; from += 1000) {
        const page = (await service().from("venue_ingredients").select("id, qty, min_qty, unit, product, bottle_ml, removed_at, ingredients(name), venue_ingredient_costs(price, supplier_id, item_code, suppliers(name))").eq("venue_id", venueId.one).order("id").range(from, from + 999)).data ?? [];
        dbRows.push(...page);
        if (page.length < 1000) break;
      }
      const db = dbRows as unknown as { id: string; qty: number | null; min_qty: number | null; unit: string | null; product: string | null; bottle_ml: number | null; removed_at: string | null; ingredients: { name: string }; venue_ingredient_costs: { price: number | null; supplier_id: string | null; item_code: string | null; suppliers: { name: string } | null } | null }[];
      expect(rows.map((r) => r.id).sort()).toEqual(db.map((r) => r.id).sort());
      const n = (x: number | string | null) => (x === null ? null : Number(x));
      for (const r of rows) {
        const d = db.find((x) => x.id === r.id)!;
        expect([r.name, r.qty, r.minQty, r.unit, r.product, r.bottleMl, r.removedAt]).toEqual([d.ingredients.name, n(d.qty), n(d.min_qty), d.unit, d.product, n(d.bottle_ml), d.removed_at]);
        const c = d.venue_ingredient_costs;
        expect([r.price ?? null, r.supplierId ?? null, r.supplier ?? null, r.itemCode ?? null]).toEqual([n(c?.price ?? null), c?.supplier_id ?? null, c?.suppliers?.name ?? null, c?.item_code ?? null]);
      }
    });
    it.each(["bartender1", "viewer1"])("%s: the same rows and quantities, with no cost field", async (k) => {
      const ctx = await as(k);
      const rows = await getCatalogueAs(ctx, venueId.one);
      // Paged, as above: the table holds more than PostgREST's 1000-row cap.
      const want: { id: string; qty: number | string | null }[] = [];
      for (let from = 0; ; from += 1000) {
        const page = (await service().from("venue_ingredients").select("id, qty").eq("venue_id", venueId.one).is("removed_at", null).order("id").range(from, from + 999)).data ?? [];
        want.push(...page);
        if (page.length < 1000) break;
      }
      expect(rows.map((r) => [r.id, r.qty]).sort()).toEqual(want.map((r) => [r.id, r.qty === null ? null : Number(r.qty)]).sort());
      for (const r of rows) for (const f of ["price", "supplier", "supplierId", "itemCode", "referencePrice"]) expect(r).not.toHaveProperty(f);
    });
    it("the venue's totals are the sum of its own rows", async () => {
      const rows: OverviewRow[] = (await getOverviewAs(await as("manager1"), { kind: "venue", id: venueId.one })).rows;
      const t = summarise(rows);
      expect(t.items).toBe(rows.length);
      expect(t.counted + t.notCounted).toBe(rows.length);
      expect(t.outOfStock).toBe(rows.filter((r) => r.qty === 0).length);
      expect(t.low).toBe(rows.filter(isLow).length);
    });
  });

  describe("check 7: staff can't read another venue's inventory, by page, server function or direct database access", () => {
    // Pages use the server functions below (the smoke test drives them through the built server); direct reads are in inventory.integration.test.ts "reads".
    it.each(["manager1", "supervisor1", "bartender1", "viewer1", "manager2", "supervisor2", "bartender2", "viewer2"])("%s gets nothing of the other venues by any route", async (k) => {
      const ctx = await as(k);
      const mine: TestVenue = k.endsWith("2") ? "two" : "one";
      const others = (["one", "two", "three"] as const).filter((v) => v !== mine);
      for (const v of others) {
        expect((await getCatalogueAs(ctx, venueId[v])).every((r) => r.venueId === venueId[mine])).toBe(true);
        expect((await getOverviewAs(ctx, { kind: "venue", id: venueId[v] })).rows.every((r) => r.venueId === venueId[mine])).toBe(true);
        const theirs = (await service().from("venue_ingredients").select("id").eq("venue_id", venueId[v]).limit(3)).data!;
        for (const r of theirs) expect(await getHistoryAs(ctx, r.id)).toEqual([]);
        expect((await ctx.supabase.from("venue_ingredients").select("id").eq("venue_id", venueId[v])).data).toEqual([]);
        expect((await ctx.supabase.from("stock_movements").select("id").eq("venue_id", venueId[v])).data).toEqual([]);
      }
      expect((await loadInventory(ctx.supabase, roleOf(k), venueId[others[0]!])).stock).toBeNull();
    });
  });

  describe("check 8: every change writes one correct movement, and movements can't be changed or deleted", () => {
    it("add, count, adjustment, minimum, remove and restore each write exactly one movement with the right figures and person; an edit writes none", async () => {
      const m = await as("manager1"), s = await as("supervisor1"), admin = await as("admin");
      const id = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("movements"), quantity: 3 });
      const steps: [string, () => Promise<unknown>, { reason: string; qtyBefore: number | null; qtyAfter: number | null; actorEmail: string } | null][] = [
        ["count", () => adjustStockAs(s, { venueIngredientId: id, qty: 5, reason: "count" }), { reason: "count", qtyBefore: 3, qtyAfter: 5, actorEmail: emailOf("supervisor1") }],
        ["adjustment", () => adjustStockAs(m, { venueIngredientId: id, qty: 4, reason: "adjustment", note: "spill" }), { reason: "adjustment", qtyBefore: 5, qtyAfter: 4, actorEmail: emailOf("manager1") }],
        ["minimum", () => setMinimumAs(s, { venueIngredientId: id, min: 2 }), { reason: "minimum", qtyBefore: 4, qtyAfter: 4, actorEmail: emailOf("supervisor1") }],
        ["edit", () => updateVenueIngredientAs(m, { venueIngredientId: id, fields: { product: "Brand M", price: 1.5 } }), null],
        ["remove", () => removeVenueIngredientAs(m, { venueIngredientId: id }), { reason: "removed", qtyBefore: 4, qtyAfter: 4, actorEmail: emailOf("manager1") }],
        ["restore", () => restoreVenueIngredientAs(admin, { venueIngredientId: id }), { reason: "restored", qtyBefore: 4, qtyAfter: 4, actorEmail: emailOf("admin") }],
      ];
      let count = (await getHistoryAs(m, id)).length;
      expect(count).toBe(1);
      for (const [label, act, want] of steps) {
        await act();
        const h = await getHistoryAs(m, id);
        expect(h.length, label).toBe(count + (want ? 1 : 0));
        if (want) expect(h[0], label).toMatchObject({ ...want, venueId: venueId.one });
        count = h.length;
      }
      expect((await getHistoryAs(m, id)).at(-1)).toMatchObject({ reason: "added", qtyBefore: null, qtyAfter: 3, actorEmail: emailOf("manager1") });
      // A refused change writes nothing.
      await adjustStockAs(await as("bartender1"), { venueIngredientId: id, qty: 9, reason: "count" }).catch(() => undefined);
      expect((await getHistoryAs(m, id)).length).toBe(count);
      // Nobody, not even the service key, can change or delete a movement.
      const before = await getHistoryAs(m, id);
      for (const c of [service(), (await as("admin")).supabase, m.supabase]) {
        const u = await c.from("stock_movements").update({ qty_after: 999 }).eq("venue_ingredient_id", id).select();
        const d = await c.from("stock_movements").delete().eq("venue_ingredient_id", id).select();
        for (const r of [u, d]) r.error ? expect(r.error.code).toBe("42501") : expect(r.data).toEqual([]);
      }
      expect(await getHistoryAs(m, id)).toEqual(before);
    });
  });
});
