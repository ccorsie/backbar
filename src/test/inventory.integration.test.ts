// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { INVENTORY_COST_MARKERS, isTestProjectUrl, orgNames, SEED_HOLDINGS, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run inventory tests against anything but the back-bar-test project.");

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const RLS = "42501";
// A write the database refused: a permission error, or RLS hiding every row from an update/delete.
const blocked = (r: Result) => {
  if (r.error) expect(r.error.code, r.error.message).toBe(RLS);
  else expect(r.data).toEqual([]);
};
const insertDenied = (r: Result) => expect(r.error?.code, r.error?.message).toBe(RLS);
const noRows = (r: Result) => {
  expect(r.error, r.error?.message).toBeNull();
  expect(r.data).toEqual([]);
};
// A cost-table read by someone who may not see costs: either refused or empty, never data.
const noCosts = (r: Result) => {
  if (r.error) expect(r.error.code, r.error.message).toBe(RLS);
  else expect(r.data).toEqual([]);
};
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
const code = (r: Result, c: string) => expect(r.error?.code, r.error?.message).toBe(c);

const staff1 = ["manager1", "supervisor1", "bartender1", "viewer1"];
const holding = (venue: TestVenue, ingredient: string) => SEED_HOLDINGS.find((h) => h.venue === venue && h.ingredient === ingredient)!;

describe.skipIf(!url || !key || !seed || !secret)("per-venue inventory on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const db = (k: string) => clients.get(k)!;
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
  const vi = new Map<string, string>(); // `${venue}:${ingredient}` -> venue_ingredients.id
  const ingId = new Map<string, string>(); // `${org}:${name}` -> ingredients.id
  const viOf = (v: TestVenue, name: string) => vi.get(`${v}:${name}`)!;
  const movements = async (id: string) => {
    const { data, error } = await service().from("stock_movements").select("*").eq("venue_ingredient_id", id).order("seq");
    if (error) throw new Error(error.message);
    return data;
  };
  const qtyOf = async (id: string) => {
    const { data, error } = await service().from("venue_ingredients").select("qty").eq("id", id).single();
    if (error) throw new Error(error.message);
    return data.qty as number | null;
  };

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
    }
    const svc = service();
    for (const v of ["one", "two", "three"] as const) {
      const { data, error } = await svc.from("venues").select("id, organisation_id").eq("name", venueNames[v]).single();
      if (error) throw new Error(error.message);
      venueId[v] = data.id;
      orgId[venueOrg[v]] = data.organisation_id;
    }
    for (const o of ["a", "b"] as const) expect((await svc.from("organisations").select("id").eq("name", orgNames[o]).single()).data?.id).toBe(orgId[o]);
    const ings = await svc.from("ingredients").select("id, name, organisation_id");
    for (const i of ings.data!) ingId.set(`${i.organisation_id === orgId.a ? "a" : "b"}:${i.name}`, i.id);
    const rows = await svc.from("venue_ingredients").select("id, venue_id, ingredient_id, ingredients(name)");
    if (rows.error) throw new Error(rows.error.message);
    for (const r of rows.data as unknown as { id: string; venue_id: string; ingredients: { name: string } }[]) {
      const v = (["one", "two", "three"] as const).find((x) => venueId[x] === r.venue_id);
      if (v) vi.set(`${v}:${r.ingredients.name}`, r.id);
    }
    for (const h of SEED_HOLDINGS) if (!viOf(h.venue, h.ingredient)) throw new Error(`Seed row missing: ${h.venue} ${h.ingredient}. Run scripts/seed-rbac-test.ts.`);
  });

  describe("reads", () => {
    it.each(staff1)("%s reads exactly their own venue's inventory, organisation and history", async (k) => {
      const rows = (await db(k).from("venue_ingredients").select("id, venue_id")).data!;
      expect(rows.map((r) => r.id).sort()).toEqual(SEED_HOLDINGS.filter((h) => h.venue === "one").map((h) => viOf("one", h.ingredient)).sort());
      expect(rows.every((r) => r.venue_id === venueId.one)).toBe(true);
      expect((await db(k).from("ingredients").select("name")).data!.map((r) => r.name).sort()).toEqual(["Inv Counter", "Inv Gin", "Inv Rum"]);
      expect((await db(k).from("organisations").select("id")).data).toEqual([{ id: orgId.a }]);
      const moves = (await db(k).from("stock_movements").select("venue_id")).data!;
      expect(moves.length).toBeGreaterThan(0);
      expect(moves.every((m) => m.venue_id === venueId.one)).toBe(true);
    });
    it.each(staff1)("%s gets zero rows for another venue in the same organisation and for another organisation", async (k) => {
      noRows(await db(k).from("venue_ingredients").select("id").eq("venue_id", venueId.three));
      noRows(await db(k).from("venue_ingredients").select("id").eq("venue_id", venueId.two));
      noRows(await db(k).from("stock_movements").select("id").eq("venue_id", venueId.three));
      noRows(await db(k).from("stock_movements").select("id").eq("venue_id", venueId.two));
      noRows(await db(k).from("ingredients").select("id").eq("organisation_id", orgId.b));
      noRows(await db(k).from("organisations").select("id").eq("id", orgId.b));
    });
    it.each(["manager2", "supervisor2", "bartender2", "viewer2"])("%s is equally walled off from Org A", async (k) => {
      const rows = (await db(k).from("venue_ingredients").select("venue_id")).data!;
      expect(rows.length).toBe(1);
      expect(rows.every((r) => r.venue_id === venueId.two)).toBe(true);
      noRows(await db(k).from("ingredients").select("id").eq("organisation_id", orgId.a));
      noRows(await db(k).from("stock_movements").select("id").eq("venue_id", venueId.one));
    });
    it("the admin reads everything", async () => {
      expect((await db("admin").from("organisations").select("id")).data!.length).toBeGreaterThanOrEqual(2);
      expect((await db("admin").from("venue_ingredients").select("id")).data!.length).toBeGreaterThanOrEqual(SEED_HOLDINGS.length);
      expect((await db("admin").from("ingredient_costs").select("ingredient_id")).data!.length).toBeGreaterThanOrEqual(4);
    });
    it.each(["manager0", "manager3", "bartender3"])("%s (no venue, or a deactivated one) reads nothing", async (k) => {
      noRows(await db(k).from("venue_ingredients").select("id"));
      noRows(await db(k).from("ingredients").select("id"));
      noRows(await db(k).from("stock_movements").select("id"));
      noRows(await db(k).from("organisations").select("id"));
      noCosts(await db(k).from("venue_ingredient_costs").select("price"));
    });
    it("an anonymous caller reads nothing", async () => {
      for (const t of ["organisations", "ingredients", "ingredient_costs", "venue_ingredients", "venue_ingredient_costs", "stock_movements"]) {
        const r = await anon().from(t).select("*");
        if (r.error) expect(r.error.code).toBe(RLS);
        else expect(r.data).toEqual([]);
      }
    });
  });

  describe("cost tables", () => {
    it.each(["manager1", "supervisor1"])("%s reads their own venue's and organisation's costs only", async (k) => {
      const mine = (await db(k).from("venue_ingredient_costs").select("venue_ingredient_id, price, supplier, item_code")).data!;
      expect(mine.map((r) => r.venue_ingredient_id).sort()).toEqual(SEED_HOLDINGS.filter((h) => h.venue === "one").map((h) => viOf("one", h.ingredient)).sort());
      expect(mine.find((r) => r.venue_ingredient_id === viOf("one", "Inv Gin"))).toMatchObject({ price: holding("one", "Inv Gin").price, supplier: "Inv Supplier", item_code: "INV-001" });
      const refs = (await db(k).from("ingredient_costs").select("ingredient_id, reference_price")).data!;
      expect(refs.map((r) => r.ingredient_id).sort()).toEqual(["Inv Counter", "Inv Gin", "Inv Rum"].map((n) => ingId.get(`a:${n}`)!).sort());
      noRows(await db(k).from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", viOf("three", "Inv Gin")));
      noRows(await db(k).from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", viOf("two", "Inv Tequila")));
      noRows(await db(k).from("ingredient_costs").select("reference_price").eq("ingredient_id", ingId.get("b:Inv Tequila")!));
    });
    it.each(["manager2", "supervisor2"])("%s cannot read Org A's costs", async (k) => {
      const costs = (await db(k).from("venue_ingredient_costs").select("venue_ingredient_id")).data!;
      expect(costs).toEqual([{ venue_ingredient_id: viOf("two", "Inv Tequila") }]);
      noRows(await db(k).from("ingredient_costs").select("reference_price").eq("ingredient_id", ingId.get("a:Inv Gin")!));
    });
    it.each(["bartender1", "viewer1", "bartender2", "viewer2"])("%s gets 42501 or zero rows from both cost tables", async (k) => {
      noCosts(await db(k).from("venue_ingredient_costs").select("*"));
      noCosts(await db(k).from("ingredient_costs").select("*"));
    });
    it.each(["bartender1", "viewer1"])("%s sees no cost marker anywhere they can read", async (k) => {
      const all = JSON.stringify([
        (await db(k).from("venue_ingredients").select("*")).data,
        (await db(k).from("ingredients").select("*")).data,
        (await db(k).from("stock_movements").select("*")).data,
        (await db(k).from("organisations").select("*")).data,
      ]);
      for (const m of INVENTORY_COST_MARKERS) expect(all, m).not.toContain(m);
      for (const col of ["price", "supplier", "item_code", "reference_price"]) expect(all, col).not.toContain(`"${col}"`);
    });
  });

  describe("direct writes are all denied", () => {
    // table, a column that is never null, and a harmless column to try to write
    const tables = [["organisations", "created_at", { name: "y" }], ["ingredients", "created_at", { category: "y" }], ["ingredient_costs", "ingredient_id", { reference_price: 0 }], ["venue_ingredients", "created_at", { unit: "y" }], ["venue_ingredient_costs", "venue_ingredient_id", { price: 0 }], ["stock_movements", "created_at", { note: "y" }]] as const;
    it.each(["admin", ...staff1, "manager2"])("%s cannot insert, update or delete in any inventory table", async (k) => {
      const before = (await service().from("venue_ingredients").select("*").order("id")).data;
      insertDenied(await db(k).from("organisations").insert({ name: `x-${k}` }));
      insertDenied(await db(k).from("ingredients").insert({ organisation_id: orgId.a, name: `x-${k}` }));
      insertDenied(await db(k).from("ingredient_costs").insert({ ingredient_id: ingId.get("a:Inv Gin")!, reference_price: 1 }));
      insertDenied(await db(k).from("venue_ingredients").insert({ venue_id: venueId.one, ingredient_id: ingId.get("a:Inv Gin")!, qty: 1 }));
      insertDenied(await db(k).from("venue_ingredient_costs").insert({ venue_ingredient_id: viOf("one", "Inv Gin"), price: 1 }));
      insertDenied(await db(k).from("stock_movements").insert({ venue_id: venueId.one, venue_ingredient_id: viOf("one", "Inv Gin"), qty_before: 1, qty_after: 1, reason: "count" }));
      for (const [t, col, patch] of tables) {
        blocked(await db(k).from(t).update(patch).not(col, "is", null).select());
        blocked(await db(k).from(t).delete().not(col, "is", null).select());
      }
      blocked(await db(k).from("venue_ingredients").update({ qty: 999 }).eq("id", viOf("one", "Inv Gin")).select());
      blocked(await db(k).from("venue_ingredient_costs").update({ price: 0 }).eq("venue_ingredient_id", viOf("one", "Inv Gin")).select());
      expect((await service().from("venue_ingredients").select("*").order("id")).data).toEqual(before);
    });
  });

  describe("stock_movements is append-only", () => {
    // This proves the grant layer (no UPDATE/DELETE privilege for anyone). The trigger behind it can only be reached with owner rights, so it is proven by a rolled-back SQL check in the Task 1 report, not here.
    it("nobody can update or delete a movement, not even the service key", async () => {
      const id = viOf("one", "Inv Gin");
      const before = await movements(id);
      expect(before.length).toBeGreaterThan(0);
      for (const c of [service(), db("admin"), db("manager1")]) {
        blocked(await c.from("stock_movements").update({ qty_after: 12345 }).eq("venue_ingredient_id", id).select());
        blocked(await c.from("stock_movements").delete().eq("venue_ingredient_id", id).select());
      }
      expect(await movements(id)).toEqual(before);
    });
    it("a row with history cannot be deleted, directly or through its venue or ingredient", async () => {
      const svc = service();
      code(await svc.from("venue_ingredients").delete().eq("id", viOf("one", "Inv Gin")).select(), "23503");
      code(await svc.from("venues").delete().eq("id", venueId.one).select(), "23503");
      code(await svc.from("ingredients").delete().eq("id", ingId.get("a:Inv Gin")!).select(), "23503");
      expect(await movements(viOf("one", "Inv Gin"))).not.toHaveLength(0);
    });
    it("a movement must belong to the venue of the row it describes", async () => {
      code(await service().from("stock_movements").insert({ venue_id: venueId.two, venue_ingredient_id: viOf("one", "Inv Gin"), qty_before: 1, qty_after: 1, reason: "count" }), "23503");
    });
  });

  describe("database constraints", () => {
    it("a venue can't hold another organisation's ingredient", async () => {
      const svc = service();
      code(await svc.from("venue_ingredients").insert({ venue_id: venueId.one, ingredient_id: ingId.get("b:Inv Tequila")! }), "23514");
      code(await svc.from("venue_ingredients").insert({ venue_id: venueId.two, ingredient_id: ingId.get("a:Inv Gin")! }), "23514");
      code(await svc.from("venue_ingredients").update({ ingredient_id: ingId.get("b:Inv Tequila")! }).eq("id", viOf("one", "Inv Rum")).select(), "23514");
    });
    it("a venue or ingredient holding inventory can't change organisation", async () => {
      const svc = service();
      code(await svc.from("venues").update({ organisation_id: orgId.b }).eq("id", venueId.one).select(), "23514");
      code(await svc.from("ingredients").update({ organisation_id: orgId.b }).eq("id", ingId.get("a:Inv Gin")!).select(), "23514");
    });
    it("negative quantities are refused by the table itself", async () => {
      code(await service().from("venue_ingredients").update({ qty: -1 }).eq("id", viOf("one", "Inv Counter")).select(), "23514");
      code(await service().from("venue_ingredients").update({ min_qty: -1 }).eq("id", viOf("one", "Inv Counter")).select(), "23514");
    });
    it.each(["NaN", "Infinity", "-Infinity"])("%s is refused by every numeric CHECK", async (bad) => {
      const svc = service();
      const id = viOf("one", "Inv Counter");
      code(await svc.from("venue_ingredients").update({ qty: bad }).eq("id", id).select(), "23514");
      code(await svc.from("venue_ingredients").update({ min_qty: bad }).eq("id", id).select(), "23514");
      code(await svc.from("venue_ingredients").update({ bottle_ml: bad }).eq("id", id).select(), "23514");
      code(await svc.from("venue_ingredient_costs").update({ price: bad }).eq("venue_ingredient_id", id).select(), "23514");
      code(await svc.from("ingredient_costs").update({ reference_price: bad }).eq("ingredient_id", ingId.get("a:Inv Gin")!).select(), "23514");
      code(await svc.from("ingredients").update({ bottle_ml: bad }).eq("id", ingId.get("a:Inv Gin")!).select(), "23514");
      code(await svc.from("ingredients").update({ abv: bad }).eq("id", ingId.get("a:Inv Gin")!).select(), "23514");
    });
    it("an ingredient name differing only by case or spacing is a duplicate", async () => {
      const svc = service();
      code(await svc.from("ingredients").insert({ organisation_id: orgId.a, name: "  inv   GIN " }), "23505");
    });
    it("an unknown movement reason is refused", async () => {
      code(await service().from("stock_movements").insert({ venue_id: venueId.one, venue_ingredient_id: viOf("one", "Inv Gin"), qty_before: 1, qty_after: 1, reason: "typo" }), "23514");
    });
  });

  describe("adjust_stock", () => {
    const adjust = (k: string, id: string, qty: number | null, reason = "count", note: string | null = null) => db(k).rpc("adjust_stock", { _vi: id, _qty: qty, _reason: reason, _note: note });
    it.each(["manager1", "supervisor1", "admin"])("%s sets a quantity and one movement records it", async (k) => {
      const id = viOf("one", "Inv Counter");
      const before = await qtyOf(id);
      const n = (await movements(id)).length;
      const r = await adjust(k, id, 7, "count", `note ${k}`);
      ok(r);
      expect(r.data).toBe(7);
      expect(await qtyOf(id)).toBe(7);
      const after = await movements(id);
      expect(after).toHaveLength(n + 1);
      expect(after.at(-1)).toMatchObject({ qty_before: before, qty_after: 7, reason: "count", note: `note ${k}`, actor_email: testAccounts.find((a) => a.key === k)!.email, venue_id: venueId.one });
    });
    it("0 is out of stock and a different state from not counted", async () => {
      const id = viOf("one", "Inv Rum");
      expect((await service().from("venue_ingredients").select("qty").eq("id", id).single()).data?.qty).toBeNull();
      ok(await adjust("manager1", id, 0, "adjustment"));
      expect(await qtyOf(id)).toBe(0);
      expect((await movements(id)).at(-1)).toMatchObject({ qty_before: null, qty_after: 0, reason: "adjustment" });
      await service().from("venue_ingredients").update({ qty: null, counted_at: null }).eq("id", id);
    });
    it.each(["bartender1", "viewer1", "manager2", "supervisor2", "manager0", "manager3"])("%s is refused for Test One's row, and nothing changes", async (k) => {
      const id = viOf("one", "Inv Counter");
      const before = { q: await qtyOf(id), n: (await movements(id)).length };
      code(await adjust(k, id, 3), RLS);
      expect({ q: await qtyOf(id), n: (await movements(id)).length }).toEqual(before);
    });
    it("refuses negatives, null, bad reasons, unknown rows and anonymous callers", async () => {
      const id = viOf("one", "Inv Counter");
      const before = await qtyOf(id);
      code(await adjust("manager1", id, -1), "22023");
      code(await adjust("manager1", id, null), "22023");
      code(await adjust("manager1", id, 1, "migrated"), "22023");
      code(await adjust("manager1", crypto.randomUUID(), 1), RLS);
      code(await anon().rpc("adjust_stock", { _vi: id, _qty: 1, _reason: "count" }), RLS);
      expect(await qtyOf(id)).toBe(before);
    });
    it.each(["NaN", "Infinity", "-Infinity"])("adjust_stock refuses %s and writes nothing (history is permanent)", async (bad) => {
      const id = viOf("one", "Inv Counter");
      const before = { q: await qtyOf(id), n: (await movements(id)).length };
      const r = await db("manager1").rpc("adjust_stock", { _vi: id, _qty: bad, _reason: "count" });
      code(r, "22023");
      expect({ q: await qtyOf(id), n: (await movements(id)).length }).toEqual(before);
    });
    it("conflict check: a matching expected value succeeds, a stale one raises BB409 and writes nothing", async () => {
      const id = viOf("one", "Inv Counter");
      const cur = await qtyOf(id);
      const n = (await movements(id)).length;
      const stale = await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 11, _reason: "count", _expected: (cur ?? 0) + 1, _check_expected: true });
      code(stale, "BB409");
      expect({ q: await qtyOf(id), n: (await movements(id)).length }).toEqual({ q: cur, n });
      const fresh = await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 11, _reason: "count", _expected: cur, _check_expected: true });
      ok(fresh);
      expect(await qtyOf(id)).toBe(11);
      expect((await movements(id)).length).toBe(n + 1);
      // Not asked to check: expected is ignored.
      ok(await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 12, _reason: "count", _expected: 999 }));
      // Expected null on a counted row is a conflict.
      code(await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 13, _reason: "count", _expected: null, _check_expected: true }), "BB409");
      expect(await qtyOf(id)).toBe(12);
    });
    it("conflict check on a Not counted row: expected null succeeds, any number conflicts", async () => {
      const id = viOf("one", "Inv Rum");
      expect(await qtyOf(id)).toBeNull();
      const n = (await movements(id)).length;
      code(await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 2, _reason: "count", _expected: 0, _check_expected: true }), "BB409");
      expect(await qtyOf(id)).toBeNull();
      ok(await db("manager1").rpc("adjust_stock", { _vi: id, _qty: 2, _reason: "count", _expected: null, _check_expected: true }));
      expect(await qtyOf(id)).toBe(2);
      expect((await movements(id)).slice(n)).toHaveLength(1);
      await service().from("venue_ingredients").update({ qty: null, counted_at: null }).eq("id", id);
    });
    it("a stale expected value is refused for someone without rights before the conflict is revealed", async () => {
      code(await db("bartender1").rpc("adjust_stock", { _vi: viOf("one", "Inv Counter"), _qty: 1, _reason: "count", _expected: 12345, _check_expected: true }), RLS);
    });
    it("a Test One manager can't adjust Test Three's row in the same organisation, nor Test Two's", async () => {
      code(await adjust("manager1", viOf("three", "Inv Gin"), 1), RLS);
      code(await adjust("manager1", viOf("two", "Inv Tequila"), 1), RLS);
      expect(await qtyOf(viOf("three", "Inv Gin"))).toBe(9);
      expect(await qtyOf(viOf("two", "Inv Tequila"))).toBe(4);
    });
    it("10 parallel adjustments all land in history, each chained to the last, and the final quantity matches the last movement", async () => {
      const id = viOf("one", "Inv Counter");
      const start = await qtyOf(id);
      const n = (await movements(id)).length;
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => adjust(i % 2 ? "manager1" : "supervisor1", id, 100 + i, "adjustment", `parallel ${i}`)));
      results.forEach((r) => ok(r));
      const all = await movements(id);
      const mine = all.slice(n);
      expect(mine).toHaveLength(10);
      expect(mine[0]!.qty_before).toBe(start);
      for (let i = 1; i < mine.length; i++) expect(mine[i]!.qty_before).toBe(mine[i - 1]!.qty_after);
      expect(new Set(mine.map((m) => m.qty_after))).toEqual(new Set(Array.from({ length: 10 }, (_, i) => 100 + i)));
      expect(await qtyOf(id)).toBe(mine.at(-1)!.qty_after);
    });
  });

  describe("set_stock_minimum", () => {
    it.each(["manager1", "supervisor1"])("%s sets a minimum and it is recorded", async (k) => {
      const id = viOf("one", "Inv Gin");
      const n = (await movements(id)).length;
      ok(await db(k).rpc("set_stock_minimum", { _vi: id, _min: 3 }));
      expect((await service().from("venue_ingredients").select("min_qty").eq("id", id).single()).data?.min_qty).toBe(3);
      expect((await movements(id)).slice(n)).toHaveLength(1);
      expect((await movements(id)).at(-1)).toMatchObject({ reason: "minimum", qty_before: 5, qty_after: 5, actor_email: testAccounts.find((a) => a.key === k)!.email });
      ok(await db(k).rpc("set_stock_minimum", { _vi: id, _min: 2 }));
    });
    it.each(["bartender1", "viewer1", "manager2"])("%s is refused", async (k) => {
      code(await db(k).rpc("set_stock_minimum", { _vi: viOf("one", "Inv Gin"), _min: 9 }), RLS);
    });
    it.each(["NaN", "Infinity", "-Infinity"])("refuses a minimum of %s and writes nothing", async (bad) => {
      const id = viOf("one", "Inv Gin");
      const n = (await movements(id)).length;
      code(await db("manager1").rpc("set_stock_minimum", { _vi: id, _min: bad }), "22023");
      expect((await movements(id)).length).toBe(n);
    });
    it("refuses a negative minimum", async () => {
      code(await db("manager1").rpc("set_stock_minimum", { _vi: viOf("one", "Inv Gin"), _min: -1 }), "22023");
    });
  });

  describe("update_venue_ingredient, remove and restore", () => {
    const id = () => viOf("one", "Inv Rum");
    it("a Venue Manager edits venue fields and costs; the costs table follows", async () => {
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { product: "Rum Co", bottle_ml: 700, price: 4.5, supplier: "Inv Supplier", item_code: "INV-004" } }));
      expect((await service().from("venue_ingredients").select("product, bottle_ml").eq("id", id()).single()).data).toMatchObject({ product: "Rum Co", bottle_ml: 700 });
      expect((await db("manager1").from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", id()).single()).data).toEqual({ price: 4.5 });
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { price: holding("one", "Inv Rum").price } }));
    });
    it("editing one venue never changes another", async () => {
      expect((await service().from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", viOf("three", "Inv Gin")).single()).data).toEqual({ price: holding("three", "Inv Gin").price });
    });
    it.each(["supervisor1", "bartender1", "viewer1", "manager2"])("%s cannot edit, remove or restore", async (k) => {
      code(await db(k).rpc("update_venue_ingredient", { _vi: id(), _fields: { price: 0 } }), RLS);
      code(await db(k).rpc("remove_venue_ingredient", { _vi: id() }), RLS);
      code(await db(k).rpc("restore_venue_ingredient", { _vi: id() }), RLS);
    });
    it("unknown or mistyped fields are refused", async () => {
      code(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { qty: 5 } }), "22023");
      code(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { venue_id: venueId.two } }), "22023");
      code(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { price: "free" } }), "22023");
    });
    it("remove keeps the row and its history, blocks stock changes, and restore brings it back", async () => {
      const n = (await movements(id())).length;
      ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: id() }));
      const removed = (await service().from("venue_ingredients").select("removed_at").eq("id", id()).single()).data;
      expect(removed?.removed_at).not.toBeNull();
      code(await db("manager1").rpc("remove_venue_ingredient", { _vi: id() }), "22023");
      code(await db("manager1").rpc("adjust_stock", { _vi: id(), _qty: 1, _reason: "count" }), "22023");
      ok(await db("manager1").rpc("restore_venue_ingredient", { _vi: id() }));
      code(await db("manager1").rpc("restore_venue_ingredient", { _vi: id() }), "22023");
      const after = await movements(id());
      expect(after.slice(n).map((m) => m.reason)).toEqual(["removed", "restored"]);
      expect((await service().from("venue_ingredients").select("removed_at").eq("id", id()).single()).data?.removed_at).toBeNull();
    });
  });

  describe("update_ingredient", () => {
    const gin = () => ingId.get("a:Inv Gin")!;
    it("only Super Admin edits a shared definition and its reference price", async () => {
      ok(await db("admin").rpc("update_ingredient", { _id: ingId.get("a:Inv Rum")!, _fields: { category: "Rum", abv: 40, substitutes: ["Inv Gin"], reference_price: 4.5 } }));
      const r = (await service().from("ingredients").select("category, abv, substitutes").eq("id", ingId.get("a:Inv Rum")!).single()).data;
      expect(r).toMatchObject({ category: "Rum", abv: 40, substitutes: ["Inv Gin"] });
      expect((await service().from("ingredient_costs").select("reference_price").eq("ingredient_id", ingId.get("a:Inv Rum")!).single()).data?.reference_price).toBe(4.5);
      ok(await db("admin").rpc("update_ingredient", { _id: ingId.get("a:Inv Rum")!, _fields: { category: "Spirit", abv: 37.5, substitutes: [], reference_price: 4.44 } }));
    });
    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s is refused", async (k) => {
      code(await db(k).rpc("update_ingredient", { _id: gin(), _fields: { category: "x" } }), RLS);
    });
    it("refuses unknown fields, a changed organisation, and a duplicate name", async () => {
      code(await db("admin").rpc("update_ingredient", { _id: gin(), _fields: { organisation_id: orgId.b } }), "22023");
      code(await db("admin").rpc("update_ingredient", { _id: gin(), _fields: { name: "INV  rum" } }), "23505");
    });
  });

  describe("function grants", () => {
    // "permission denied for function" is the execute-privilege error itself, not one of the function's own checks.
    const noExecute = (r: Result) => {
      expect(r.error?.code, r.error?.message).toBe(RLS);
      expect(r.error?.message).toMatch(/permission denied for function/);
    };
    const one = () => viOf("one", "Inv Gin");
    const publicCalls = (): [string, Record<string, unknown>][] => [
      ["adjust_stock", { _vi: one(), _qty: 1, _reason: "count" }],
      ["set_stock_minimum", { _vi: one(), _min: 1 }],
      ["update_venue_ingredient", { _vi: one(), _fields: {} }],
      ["remove_venue_ingredient", { _vi: one() }],
      ["restore_venue_ingredient", { _vi: one() }],
      ["update_ingredient", { _id: ingId.get("a:Inv Gin")!, _fields: {} }],
    ];
    // Real arguments, so a missing revoke would let the call run (and a Super Admin would succeed) instead of failing on a misspelt name.
    const helperCalls = (): [string, Record<string, unknown>][] => [
      ["inventory_deny", {}],
      ["inventory_lock_row", { _vi: one(), _roles: ["venue_manager"] }],
      ["inventory_log", { _vi: one(), _venue: venueId.one, _before: 1, _after: 1, _reason: "count", _note: null }],
      ["inventory_check_fields", { _fields: {}, _numeric: [], _text: [], _arrays: [] }],
    ];
    it.each(publicCalls().map(([fn]) => fn))("anonymous callers have no execute privilege on %s", async (fn) => {
      noExecute(await anon().rpc(fn, publicCalls().find(([n]) => n === fn)![1]));
    });
    it.each(helperCalls().map(([fn]) => fn))("neither anonymous nor signed-in callers (Super Admin included) have execute privilege on the internal helper %s", async (fn) => {
      const args = helperCalls().find(([n]) => n === fn)![1];
      noExecute(await anon().rpc(fn, args));
      noExecute(await db("admin").rpc(fn, args));
      noExecute(await db("manager1").rpc(fn, args));
    });
  });
});
