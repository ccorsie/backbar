// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { APP_HOLDINGS, APP_ITEM_NAMES, INVENTORY_COST_MARKERS, isTestProjectUrl, orgNames, SEED_HOLDINGS, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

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
// The bar's own made-up items (APP_HOLDINGS) are seeded as inventory too, for the app tests; these exact-set checks name them.
const appNames = (org: "a" | "b") => [...new Set(APP_HOLDINGS.filter((h) => venueOrg[h.venue] === org).map((h) => h.item.name))];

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
    // The test project also holds the data-move organisations (thousands of rows), so look only at the two test organisations; a bare select stops at 1000 rows.
    const ings: { data: { id: string; name: string; organisation_id: string }[] } = { data: [] };
    for (let from = 0; ; from += 1000) {
      const page = await svc.from("ingredients").select("id, name, organisation_id").in("organisation_id", [orgId.a, orgId.b]).order("id").range(from, from + 999);
      if (page.error) throw new Error(page.error.message);
      ings.data.push(...page.data);
      if (page.data.length < 1000) break;
    }
    for (const i of ings.data) ingId.set(`${i.organisation_id === orgId.a ? "a" : "b"}:${i.name}`, i.id);
    // Paged: the test venues hold more than PostgREST's 1000-row default cap (tests leave "req ..." items behind), so a single select would drop fixture items.
    const rows: { id: string; venue_id: string; ingredients: { name: string } }[] = [];
    for (let from = 0; ; from += 1000) {
      const page = await svc.from("venue_ingredients").select("id, venue_id, ingredient_id, ingredients(name)").in("venue_id", Object.values(venueId)).order("id").range(from, from + 999);
      if (page.error) throw new Error(page.error.message);
      rows.push(...(page.data as unknown as typeof rows));
      if (page.data.length < 1000) break;
    }
    for (const r of rows) {
      const v = (["one", "two", "three"] as const).find((x) => venueId[x] === r.venue_id);
      if (v) vi.set(`${v}:${r.ingredients.name}`, r.id);
    }
    for (const h of SEED_HOLDINGS) if (!viOf(h.venue, h.ingredient)) throw new Error(`Seed row missing: ${h.venue} ${h.ingredient}. Run scripts/seed-rbac-test.ts.`);
  });

  describe("reads", () => {
    // Items other files add stay: "req ..." (inventory, purchasing) and "Mig ..." (purchasing-migrate.integration).
    it.each(staff1)("%s reads exactly their own venue's inventory, organisation and history", async (k) => {
      const rows = ((await db(k).from("venue_ingredients").select("id, venue_id, ingredients(name)")).data as unknown as { id: string; venue_id: string; ingredients: { name: string } }[]).filter((r) => !/^(req|mig) /i.test(r.ingredients.name) && !APP_ITEM_NAMES.includes(r.ingredients.name));
      expect(rows.map((r) => r.id).sort()).toEqual(SEED_HOLDINGS.filter((h) => h.venue === "one").map((h) => viOf("one", h.ingredient)).sort());
      expect(rows.every((r) => r.venue_id === venueId.one)).toBe(true);
      expect((await db(k).from("ingredients").select("name")).data!.map((r) => r.name).filter((n) => !/^(req|mig) /i.test(n) && !APP_ITEM_NAMES.includes(n)).sort()).toEqual(["Inv Counter", "Inv Gin", "Inv Low", "Inv Rum"]);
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
      expect(rows.length).toBe(1 + APP_HOLDINGS.filter((h) => h.venue === "two").length); // the seed only: nothing in these tests ever approves a request at Test Two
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
      const seeded = new Set(SEED_HOLDINGS.map((h) => viOf(h.venue, h.ingredient)));
      // Items approved by the request tests have, at most, a price a manager added later; only the seeded rows are compared.
      const mine = (await db(k).from("venue_ingredient_costs").select("venue_ingredient_id, price, item_code")).data!.filter((r) => seeded.has(r.venue_ingredient_id));
      expect(mine.map((r) => r.venue_ingredient_id).sort()).toEqual(SEED_HOLDINGS.filter((h) => h.venue === "one").map((h) => viOf("one", h.ingredient)).sort());
      expect(mine.find((r) => r.venue_ingredient_id === viOf("one", "Inv Gin"))).toMatchObject({ price: holding("one", "Inv Gin").price, item_code: "INV-001" });
      const refs = (await db(k).from("ingredient_costs").select("ingredient_id, reference_price")).data!;
      expect(refs.map((r) => r.ingredient_id).sort()).toEqual(["Inv Counter", "Inv Gin", "Inv Low", "Inv Rum", ...appNames("a")].map((n) => ingId.get(`a:${n}`)!).sort());
      noRows(await db(k).from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", viOf("three", "Inv Gin")));
      noRows(await db(k).from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", viOf("two", "Inv Tequila")));
      noRows(await db(k).from("ingredient_costs").select("reference_price").eq("ingredient_id", ingId.get("b:Inv Tequila")!));
    });
    it.each(["manager2", "supervisor2"])("%s cannot read Org A's costs", async (k) => {
      const costs = (await db(k).from("venue_ingredient_costs").select("venue_ingredient_id")).data!;
      expect(costs.map((c) => c.venue_ingredient_id).sort()).toEqual(["Inv Tequila", ...appNames("b")].map((n) => viOf("two", n)).sort());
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
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: id(), _fields: { product: "Rum Co", bottle_ml: 700, price: 4.5, item_code: "INV-004" } }));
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
    it("refuses unknown fields, a changed organisation, and any name change", async () => {
      code(await db("admin").rpc("update_ingredient", { _id: gin(), _fields: { organisation_id: orgId.b } }), "22023");
      // Renames go only through rename_ingredient (0017), which also updates the recipes; duplicates are refused there.
      code(await db("admin").rpc("update_ingredient", { _id: gin(), _fields: { name: "INV  rum" } }), "22023");
    });
  });

  describe("stock item requests", () => {
    // Names are unique per run: approved items keep their history for good, so they can never be cleaned up.
    const run = Date.now().toString(36);
    const nm = (s: string) => `Req ${s} ${run}`;
    const emailOf = (k: string) => testAccounts.find((a) => a.key === k)!.email;
    const norm = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
    const requestNew = (k: string, name: string, qty: number | null = 3, venue: string = venueId.one) => db(k).rpc("request_stock_item", { _venue: venue, _name: name, _category: "Spirit", _product: "Brand X", _unit: "700ml", _note: "please", _quantity: qty });
    const requestQty = (k: string, item: string, qty: number | null = 4, venue: string = venueId.one) => db(k).rpc("request_stock_item", { _venue: venue, _name: null, _category: null, _product: null, _unit: null, _note: "recount", _quantity: qty, _venue_ingredient: item });
    const review = (k: string, id: string, approve: boolean, reason: string | null = null, qty: number | null = null) => db(k).rpc("review_stock_item", { _id: id, _approve: approve, _reason: reason, _quantity: qty });
    const reqRow = async (id: string) => {
      const { data, error } = await service().from("stock_item_requests").select("*").eq("id", id).single();
      if (error) throw new Error(error.message);
      return data;
    };
    // Paged: Org A holds more than PostgREST's 1000-row default cap (tests leave "req ..." items behind).
    const orgIngredients = async (org: string, name: string) => {
      const all: { id: string; name: string; category: string }[] = [];
      for (let from = 0; ; from += 1000) {
        const page = (await service().from("ingredients").select("id, name, category").eq("organisation_id", org).order("id").range(from, from + 999)).data ?? [];
        all.push(...page);
        if (page.length < 1000) break;
      }
      return all.filter((i) => norm(i.name) === norm(name));
    };
    const heldAt = async (venue: string, ingredient: string) => (await service().from("venue_ingredients").select("*").eq("venue_id", venue).eq("ingredient_id", ingredient).maybeSingle()).data;
    const id = (r: Result) => {
      ok(r);
      return r.data as string;
    };

    it.each(["bartender1", "viewer1"])("%s's request is Pending with their email, and is not in the catalogue or stock (check 11)", async (k) => {
      const name = nm(`pending ${k}`);
      const rid = id(await requestNew(k, name, 6));
      expect(await reqRow(rid)).toMatchObject({ venue_id: venueId.one, kind: "new", name, category: "Spirit", product: "Brand X", unit: "700ml", note: "please", quantity: 6, status: "pending", requester_email: emailOf(k), reviewer_email: null, reviewed_at: null, venue_ingredient_id: null });
      expect(await orgIngredients(orgId.a, name)).toEqual([]);
      // They can read their own venue's request, and it is not part of what the catalogue returns.
      expect((await db(k).from("stock_item_requests").select("id").eq("id", rid)).data).toEqual([{ id: rid }]);
      expect((await db(k).from("venue_ingredients").select("id, ingredients(name)")).data!.some((r) => (r as unknown as { ingredients: { name: string } }).ingredients.name === name)).toBe(false);
      ok(await review("manager1", rid, false, "cleanup"));
    });
    it("a request needs a quantity above 0, a finite one, and a name", async () => {
      const n = (await service().from("stock_item_requests").select("id", { count: "exact", head: true })).count;
      for (const bad of [0, -1, null, "NaN", "Infinity", "-Infinity"]) code(await requestNew("bartender1", nm("badqty"), bad as number | null), "22023");
      code(await requestNew("bartender1", "   ", 1), "22023");
      code(await requestNew("bartender1", null as unknown as string, 1), "22023");
      code(await requestQty("bartender1", viOf("one", "Inv Counter"), 0), "22023");
      expect((await service().from("stock_item_requests").select("id", { count: "exact", head: true })).count).toBe(n);
    });
    it("the table itself refuses a zero quantity and an unknown kind or status", async () => {
      const row = { venue_id: venueId.one, kind: "new", name: nm("direct"), quantity: 1, requested_by: crypto.randomUUID(), requester_email: "x@y.z" };
      code(await service().from("stock_item_requests").insert({ ...row, quantity: 0 }), "23514");
      code(await service().from("stock_item_requests").insert({ ...row, kind: "other" }), "23514");
      code(await service().from("stock_item_requests").insert({ ...row, status: "done" }), "23514");
      code(await service().from("stock_item_requests").insert({ ...row, kind: "quantity" }), "23514");
    });
    it("name matching ignores case and runs of spaces, tabs and new lines, against the catalogue and against pending requests", async () => {
      code(await requestNew("bartender1", "  inv   GIN "), "22023");
      code(await requestNew("bartender1", "inv\tgin"), "22023");
      const rid = id(await requestNew("bartender1", nm("Dup Name")));
      code(await requestNew("viewer1", `  ${nm("dup   name").toUpperCase()}  `), "22023");
      code(await requestNew("manager1", nm("dup\nname")), "22023");
      // The same name at another venue (another organisation) is its own request.
      const other = id(await requestNew("bartender2", nm("Dup Name"), 1, venueId.two));
      ok(await review("manager2", other, false));
      // Once the first is reviewed the name is free again.
      ok(await review("manager1", rid, false, "dup"));
      ok(await review("manager1", id(await requestNew("viewer1", nm("dup name"))), false));
    });
    it("a rejection carries a reason and changes nothing in the catalogue", async () => {
      const name = nm("reject");
      const before = (await service().from("venue_ingredients").select("id", { count: "exact", head: true })).count;
      const rid = id(await requestNew("bartender1", name));
      ok(await review("supervisor1", rid, false, "not stocked here"));
      expect(await reqRow(rid)).toMatchObject({ status: "rejected", reason: "not stocked here", reviewer_email: emailOf("supervisor1"), venue_ingredient_id: null });
      expect((await reqRow(rid)).reviewed_at).not.toBeNull();
      expect(await orgIngredients(orgId.a, name)).toEqual([]);
      expect((await service().from("venue_ingredients").select("id", { count: "exact", head: true })).count).toBe(before);
      code(await review("manager1", rid, true), "22023");
    });
    it("a Supervisor's approval creates the item at that venue with the quantity, one added movement naming both emails, and no cost row (check 12)", async () => {
      const name = nm("sup approve");
      const spaced = `  ${name.toLowerCase().replace(/ /g, "   ")} `;
      const rid = id(await requestNew("bartender1", spaced, 5));
      ok(await review("supervisor1", rid, true));
      const r = await reqRow(rid);
      expect(r).toMatchObject({ status: "approved", reviewer_email: emailOf("supervisor1"), requester_email: emailOf("bartender1"), quantity: 5, approved_quantity: 5 });
      const ings = await orgIngredients(orgId.a, name);
      expect(ings).toHaveLength(1);
      expect(ings[0]).toMatchObject({ name: norm(name), category: "Spirit" });
      const held = await heldAt(venueId.one, ings[0]!.id);
      expect(held).toMatchObject({ id: r.venue_ingredient_id, qty: 5, product: "Brand X", unit: "700ml", removed_at: null });
      expect(held!.counted_at).not.toBeNull();
      const m = await movements(held!.id);
      expect(m).toHaveLength(1);
      expect(m[0]).toMatchObject({ reason: "added", qty_before: null, qty_after: 5, actor_email: emailOf("supervisor1"), venue_id: venueId.one });
      expect(m[0]!.note).toContain(emailOf("bartender1"));
      expect(m[0]!.note).toContain(emailOf("supervisor1"));
      // Nothing reached Venue Two or its organisation, and there is no price anywhere.
      expect((await service().from("venue_ingredients").select("id").eq("venue_id", venueId.two).eq("ingredient_id", ings[0]!.id)).data).toEqual([]);
      expect(await orgIngredients(orgId.b, name)).toEqual([]);
      expect((await service().from("venue_ingredient_costs").select("*").eq("venue_ingredient_id", held!.id)).data).toEqual([]);
      expect((await service().from("ingredient_costs").select("*").eq("ingredient_id", ings[0]!.id)).data).toEqual([]);
      expect((await db("supervisor1").from("venue_ingredient_costs").select("*").eq("venue_ingredient_id", held!.id)).data).toEqual([]);
      // A Supervisor cannot set the price. A Venue Manager can, later, and then the Supervisor can read it.
      code(await db("supervisor1").rpc("update_venue_ingredient", { _vi: held!.id, _fields: { price: 12.5 } }), RLS);
      expect((await service().from("venue_ingredient_costs").select("*").eq("venue_ingredient_id", held!.id)).data).toEqual([]);
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: held!.id, _fields: { price: 12.5 } }));
      expect((await db("supervisor1").from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", held!.id).single()).data).toEqual({ price: 12.5 });
      expect((await movements(held!.id)).map((x) => x.reason)).toEqual(["added"]);
    });
    it("an approver may amend the quantity before approving; the request keeps what was asked", async () => {
      const rid = id(await requestNew("viewer1", nm("amend"), 2));
      ok(await review("manager1", rid, true, null, 9));
      expect(await reqRow(rid)).toMatchObject({ quantity: 2, approved_quantity: 9, status: "approved" });
      const held = await service().from("venue_ingredients").select("id, qty").eq("id", (await reqRow(rid)).venue_ingredient_id).single();
      expect(held.data!.qty).toBe(9);
      expect((await movements(held.data!.id)).map((x) => [x.reason, x.qty_after])).toEqual([["added", 9]]);
      const bad = id(await requestNew("viewer1", nm("amend bad"), 2));
      for (const q of [0, -3, "NaN", "Infinity"]) code(await review("manager1", bad, true, null, q as number), "22023");
      expect((await reqRow(bad)).status).toBe("pending");
      ok(await review("manager1", bad, false));
    });
    it("approval links to an existing shared definition rather than making a duplicate", async () => {
      const name = nm("Shared Def");
      const made = await service().from("ingredients").insert({ organisation_id: orgId.a, name }).select("id").single();
      ok(made);
      const rid = id(await requestNew("bartender1", `${name.toUpperCase()}  `, 2));
      ok(await review("manager1", rid, true));
      const ings = await orgIngredients(orgId.a, name);
      expect(ings).toHaveLength(1);
      expect(ings[0]!.id).toBe(made.data!.id);
      expect((await heldAt(venueId.one, made.data!.id))).toMatchObject({ qty: 2, id: (await reqRow(rid)).venue_ingredient_id });
    });
    it("a name already active at the venue is refused on request, and on approval if it became active meanwhile", async () => {
      const name = nm("Became Active");
      const first = id(await requestNew("bartender1", name));
      ok(await review("manager1", first, true));
      code(await requestNew("viewer1", name), "22023");
      // Make it clash after the request was made: the Super Admin adds it directly while a request is pending.
      const late = nm("Late Clash");
      const pendingId = id(await requestNew("bartender1", late));
      await service().from("stock_item_requests").update({ status: "rejected", reviewed_by: crypto.randomUUID(), reviewer_email: "x@y.z", reviewed_at: new Date().toISOString() }).eq("id", pendingId);
      const ing = await service().from("ingredients").insert({ organisation_id: orgId.a, name: late }).select("id").single();
      await service().from("venue_ingredients").insert({ venue_id: venueId.one, ingredient_id: ing.data!.id });
      const again = await service().from("stock_item_requests").insert({ venue_id: venueId.one, kind: "new", name: late, quantity: 1, requested_by: crypto.randomUUID(), requester_email: "x@y.z" }).select("id").single();
      ok(again);
      code(await review("manager1", again.data!.id, true), "22023");
      expect((await reqRow(again.data!.id)).status).toBe("pending");
      ok(await review("manager1", again.data!.id, false));
    });
    it("approving twice is refused and adds nothing", async () => {
      const rid = id(await requestNew("bartender1", nm("twice")));
      ok(await review("manager1", rid, true));
      const vid = (await reqRow(rid)).venue_ingredient_id;
      code(await review("manager1", rid, true), "22023");
      code(await review("supervisor1", rid, true), "22023");
      code(await review("admin", rid, false), "22023");
      expect(await movements(vid)).toHaveLength(1);
      expect((await reqRow(rid)).status).toBe("approved");
    });
    it("two approvers at once: one wins, one movement", async () => {
      const rid = id(await requestNew("bartender1", nm("race"), 3));
      const rs = await Promise.all([review("manager1", rid, true, null, 4), review("supervisor1", rid, true, null, 5), review("admin", rid, true, null, 6)]);
      expect(rs.filter((r) => !r.error)).toHaveLength(1);
      rs.filter((r) => r.error).forEach((r) => code(r, "22023"));
      const row = await reqRow(rid);
      expect(await movements(row.venue_ingredient_id)).toHaveLength(1);
      expect((await heldAt(venueId.one, (await service().from("venue_ingredients").select("ingredient_id").eq("id", row.venue_ingredient_id).single()).data!.ingredient_id))!.qty).toBe(row.approved_quantity);
    });
    it.each(["bartender1", "viewer1", "manager2", "supervisor2", "bartender2", "manager0", "manager3", "bartender3"])("%s can never approve, reject or amend a Test One request, not even their own (check 13)", async (k) => {
      const rid = id(await requestNew(k.endsWith("1") ? k : "bartender1", nm(`nope ${k}`), 3));
      code(await review(k, rid, true), RLS);
      code(await review(k, rid, true, null, 99), RLS);
      code(await review(k, rid, false, "no"), RLS);
      expect(await reqRow(rid)).toMatchObject({ status: "pending", quantity: 3, approved_quantity: null, reviewer_email: null });
      ok(await review("manager1", rid, false));
    });
    it("anonymous callers and unknown requests are refused the same way", async () => {
      const rid = id(await requestNew("bartender1", nm("anon")));
      code(await anon().rpc("review_stock_item", { _id: rid, _approve: true, _reason: null, _quantity: null }), RLS);
      code(await review("manager1", crypto.randomUUID(), true), RLS);
      ok(await review("manager1", rid, false));
    });
    it("a Bartender can't decide their own request, and the Super Admin can", async () => {
      const rid = id(await requestNew("bartender1", nm("own")));
      code(await review("bartender1", rid, true), RLS);
      ok(await review("admin", rid, false));
    });
    it("a quantity request is Pending and changes nothing until approved; any role can ask", async () => {
      const item = viOf("one", "Inv Counter");
      for (const k of ["bartender1", "viewer1"]) {
        const before = { q: await qtyOf(item), n: (await movements(item)).length };
        const rid = id(await requestQty(k, item, 8));
        expect(await reqRow(rid)).toMatchObject({ kind: "quantity", venue_ingredient_id: item, quantity: 8, status: "pending", name: "Inv Counter", requester_email: emailOf(k) });
        expect({ q: await qtyOf(item), n: (await movements(item)).length }).toEqual(before);
        code(await requestQty(k === "viewer1" ? "bartender1" : "viewer1", item, 2), "22023"); // one pending per item
        ok(await review("manager1", rid, false));
      }
    });
    it("approving a quantity request goes through adjust_stock: the amended number, reason count, both emails, and a manager or Super Admin can do it", async () => {
      const item = viOf("one", "Inv Counter");
      for (const approver of ["supervisor1", "manager1", "admin"]) {
        const n = (await movements(item)).length;
        const rid = id(await requestQty("bartender1", item, 4));
        ok(await review(approver, rid, true, null, 14));
        expect(await qtyOf(item)).toBe(14);
        const m = (await movements(item)).slice(n);
        expect(m).toHaveLength(1);
        expect(m[0]).toMatchObject({ reason: "count", qty_after: 14, actor_email: emailOf(approver) });
        expect(m[0]!.note).toContain(emailOf("bartender1"));
        expect(m[0]!.note).toContain(emailOf(approver));
        expect(await reqRow(rid)).toMatchObject({ status: "approved", quantity: 4, approved_quantity: 14, reviewer_email: emailOf(approver) });
      }
    });
    it("a quantity request approved without amendment uses the requested number; amending below the old value works", async () => {
      const item = viOf("one", "Inv Counter");
      const rid = id(await requestQty("viewer1", item, 3));
      ok(await review("manager1", rid, true));
      expect(await qtyOf(item)).toBe(3);
    });
    it("a quantity request on a Not counted item sets its first count", async () => {
      const item = viOf("one", "Inv Rum");
      expect(await qtyOf(item)).toBeNull();
      const rid = id(await requestQty("bartender1", item, 5));
      ok(await review("manager1", rid, true));
      expect((await movements(item)).at(-1)).toMatchObject({ qty_before: null, qty_after: 5, reason: "count" });
      await service().from("venue_ingredients").update({ qty: null, counted_at: null }).eq("id", item);
    });
    it("quantity requests for another venue's item, an unknown item, or a removed item are refused", async () => {
      code(await requestQty("bartender1", viOf("two", "Inv Tequila"), 2, venueId.two), RLS);
      code(await requestQty("bartender1", viOf("two", "Inv Tequila"), 2), RLS);
      code(await requestQty("bartender2", viOf("one", "Inv Counter"), 2, venueId.one), RLS);
      code(await requestQty("bartender1", crypto.randomUUID(), 2), RLS);
      code(await requestQty("bartender1", viOf("three", "Inv Gin"), 2), RLS);
      const item = viOf("one", "Inv Rum");
      ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: item }));
      try {
        code(await requestQty("bartender1", item, 2), "22023");
      } finally {
        ok(await db("manager1").rpc("restore_venue_ingredient", { _vi: item }));
      }
    });
    it("an item removed after the request was made is refused at approval and the request stays pending", async () => {
      const item = viOf("one", "Inv Rum");
      const rid = id(await requestQty("bartender1", item, 2));
      ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: item }));
      try {
        code(await review("manager1", rid, true), "22023");
        expect((await reqRow(rid)).status).toBe("pending");
      } finally {
        ok(await db("manager1").rpc("restore_venue_ingredient", { _vi: item }));
      }
      ok(await review("manager1", rid, false));
    });
    it("staff can't request for, or read requests from, another venue (check 14)", async () => {
      const mine = id(await requestNew("bartender1", nm("walled"), 1));
      code(await requestNew("bartender1", nm("elsewhere"), 1, venueId.two), RLS);
      code(await requestNew("bartender1", nm("elsewhere"), 1, venueId.three), RLS);
      code(await requestNew("manager1", nm("elsewhere"), 1, venueId.two), RLS);
      code(await requestNew("manager0", nm("novenue"), 1), RLS);
      code(await requestNew("bartender3", nm("inactive"), 1, venueId.three), RLS);
      code(await anon().rpc("request_stock_item", { _venue: venueId.one, _name: nm("anon"), _category: null, _product: null, _unit: null, _note: null, _quantity: 1 }), RLS);
      for (const k of ["manager2", "supervisor2", "bartender2", "viewer2", "manager0", "manager3", "bartender3"]) noRows(await db(k).from("stock_item_requests").select("id").eq("id", mine));
      for (const k of ["manager2", "bartender2"]) expect((await db(k).from("stock_item_requests").select("venue_id")).data!.every((r) => r.venue_id === venueId.two)).toBe(true);
      noCosts(await anon().from("stock_item_requests").select("id"));
      expect((await db("manager1").from("stock_item_requests").select("venue_id")).data!.every((r) => r.venue_id === venueId.one)).toBe(true);
      expect((await db("admin").from("stock_item_requests").select("id").eq("id", mine)).data).toHaveLength(1);
      ok(await review("manager1", mine, false));
    });
    it("the Super Admin may request for any venue, and the request stays with that venue", async () => {
      const rid = id(await requestNew("admin", nm("admin two"), 2, venueId.two));
      expect(await reqRow(rid)).toMatchObject({ venue_id: venueId.two, status: "pending", requester_email: emailOf("admin") });
      noRows(await db("manager1").from("stock_item_requests").select("id").eq("id", rid));
      ok(await review("manager2", rid, false));
    });
    it("nobody writes the requests table directly, not even the Super Admin", async () => {
      const row = { venue_id: venueId.one, kind: "new", name: nm("sneaky"), quantity: 1, requested_by: crypto.randomUUID(), requester_email: "x@y.z" };
      const rid = id(await requestNew("bartender1", nm("direct writes"), 1));
      for (const k of ["admin", ...staff1, "manager2"]) {
        insertDenied(await db(k).from("stock_item_requests").insert(row));
        blocked(await db(k).from("stock_item_requests").update({ status: "approved" }).eq("id", rid).select());
        blocked(await db(k).from("stock_item_requests").delete().eq("id", rid).select());
      }
      expect((await reqRow(rid)).status).toBe("pending");
      ok(await review("manager1", rid, false));
    });
    it("the email comes from the session, not from anything sent", async () => {
      const rid = id(await requestNew("bartender1", nm("who")));
      expect((await reqRow(rid)).requester_email).toBe(emailOf("bartender1"));
      const r = await db("bartender1").rpc("request_stock_item", { _venue: venueId.one, _name: nm("who2"), _category: null, _product: null, _unit: null, _note: null, _quantity: 1, requester_email: "evil@x.y" });
      expect(r.error).not.toBeNull();
      ok(await review("manager1", rid, false));
    });
    describe("add_venue_ingredient", () => {
      const add = (k: string, name: string, qty: number | null = 2, venue: string = venueId.one) => db(k).rpc("add_venue_ingredient", { _venue: venue, _name: name, _category: "Spirit", _product: "Brand Y", _unit: "700ml", _note: "direct", _quantity: qty });
      it.each(["manager1", "supervisor1", "admin"])("%s adds directly, with their email in the movement", async (k) => {
        const name = nm(`direct ${k}`);
        const rid = id(await add(k, name, 4));
        const r = await reqRow(rid);
        expect(r).toMatchObject({ status: "approved", requester_email: emailOf(k), reviewer_email: emailOf(k), kind: "new" });
        const ings = await orgIngredients(orgId.a, name);
        expect(ings).toHaveLength(1);
        const held = await heldAt(venueId.one, ings[0]!.id);
        expect(held).toMatchObject({ qty: 4, id: r.venue_ingredient_id });
        const m = await movements(held!.id);
        expect(m).toHaveLength(1);
        expect(m[0]).toMatchObject({ reason: "added", qty_after: 4, actor_email: emailOf(k) });
        expect((await service().from("venue_ingredient_costs").select("*").eq("venue_ingredient_id", held!.id)).data).toEqual([]);
        code(await add(k, `  ${name.toUpperCase()} `, 1), "22023");
      });
      it.each(["bartender1", "viewer1"])("%s only creates a pending request", async (k) => {
        const name = nm(`indirect ${k}`);
        const rid = id(await add(k, name, 4));
        expect(await reqRow(rid)).toMatchObject({ status: "pending", requester_email: emailOf(k), reviewer_email: null });
        expect(await orgIngredients(orgId.a, name)).toEqual([]);
        ok(await review("manager1", rid, false));
      });
      it("refuses other venues, a bad quantity, and a clash with a pending request", async () => {
        code(await add("manager1", nm("x"), 1, venueId.two), RLS);
        code(await add("supervisor1", nm("x"), 1, venueId.three), RLS);
        code(await add("manager1", nm("x"), 0), "22023");
        const rid = id(await requestNew("bartender1", nm("pend then add")));
        code(await add("manager1", nm("PEND then   add")), "22023");
        ok(await review("manager1", rid, false));
      });
    });
    describe("text length limits, the same as the server function validators", () => {
      const long = (n: number) => "x".repeat(n + 1);
      const fields = { _category: "Spirit", _product: "Brand Z", _unit: "700ml", _note: "ok" };
      const over: [string, Record<string, string>, string][] = [
        ["category", { _category: long(200) }, "Category is too long"],
        ["product", { _product: long(200) }, "Product is too long"],
        ["unit", { _unit: long(50) }, "Unit is too long"],
        ["note", { _note: long(1000) }, "Note is too long"],
      ];
      const tooLong = (r: Result, message: string) => {
        code(r, "22023");
        expect(r.error?.message).toBe(message);
      };
      it.each(over)("an oversized %s is refused by request, add and direct add, and nothing is written", async (_f, bad, message) => {
        const before = { req: (await service().from("stock_item_requests").select("id", { count: "exact", head: true })).count, rows: (await service().from("venue_ingredients").select("id", { count: "exact", head: true })).count };
        const name = nm(`long ${_f}`);
        tooLong(await db("bartender1").rpc("request_stock_item", { _venue: venueId.one, _name: name, ...fields, ...bad, _quantity: 1 }), message);
        tooLong(await db("viewer1").rpc("request_stock_item", { _venue: venueId.one, _name: null, _category: null, _product: null, _unit: null, _note: null, ...bad, _quantity: 1, _venue_ingredient: viOf("one", "Inv Counter") }), message);
        tooLong(await db("manager1").rpc("add_venue_ingredient", { _venue: venueId.one, _name: name, ...fields, ...bad, _quantity: 1 }), message);
        tooLong(await db("supervisor1").rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: name, ...fields, ...bad, _quantity: null }), message);
        expect((await service().from("stock_item_requests").select("id", { count: "exact", head: true })).count).toBe(before.req);
        expect((await service().from("venue_ingredients").select("id", { count: "exact", head: true })).count).toBe(before.rows);
        expect(await orgIngredients(orgId.a, name)).toEqual([]);
      });
      it("text exactly at each limit is accepted", async () => {
        const rid = id(await db("bartender1").rpc("request_stock_item", { _venue: venueId.one, _name: nm("at limit"), _category: "c".repeat(200), _product: "p".repeat(200), _unit: "u".repeat(50), _note: "n".repeat(1000), _quantity: 1 }));
        ok(await review("manager1", rid, false, "r".repeat(1000)));
      });
      it("an oversized rejection or approval reason is refused, and the request stays pending", async () => {
        const rid = id(await requestNew("bartender1", nm("long reason")));
        tooLong(await review("manager1", rid, false, long(1000)), "Reason is too long");
        tooLong(await review("supervisor1", rid, true, long(1000)), "Reason is too long");
        expect(await reqRow(rid)).toMatchObject({ status: "pending", reason: null });
        ok(await review("manager1", rid, false));
      });
      it("an oversized category on a new shared definition is refused", async () => {
        tooLong(await db("admin").rpc("add_ingredient_definition", { _org: orgId.b, _name: nm("long def"), _category: long(200) }), "Category is too long");
        expect(await orgIngredients(orgId.b, nm("long def"))).toEqual([]);
      });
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
      ["request_stock_item", { _venue: venueId.one, _name: "x", _category: null, _product: null, _unit: null, _note: null, _quantity: 1 }],
      ["review_stock_item", { _id: crypto.randomUUID(), _approve: false }],
      ["add_venue_ingredient", { _venue: venueId.one, _name: "x", _category: null, _product: null, _unit: null, _note: null, _quantity: 1 }],
    ];
    // Real arguments, so a missing revoke would let the call run (and a Super Admin would succeed) instead of failing on a misspelt name.
    const helperCalls = (): [string, Record<string, unknown>][] => [
      ["inventory_deny", {}],
      ["inventory_lock_row", { _vi: one(), _roles: ["venue_manager"] }],
      ["inventory_log", { _vi: one(), _venue: venueId.one, _before: 1, _after: 1, _reason: "count", _note: null }],
      ["inventory_check_fields", { _fields: {}, _numeric: [], _text: [], _arrays: [] }],
      ["inventory_email", {}],
      ["inventory_norm_name", { _name: "x" }],
      ["inventory_check_text", { _category: null, _product: null, _unit: null, _note: null }],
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
