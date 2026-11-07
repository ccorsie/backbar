// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { isTestProjectUrl, orgNames, PURCHASING_MARKERS, SEED_HOLDINGS, SEED_SUPPLIERS, SEED_VENUE_SUPPLIERS, seedSupplierKey, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// Purchasing tables (migration 0019): who reads what, no direct writes, and the supplier, venue supplier, par and item-supplier functions.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run purchasing tests against anything but the back-bar-test project.");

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
// A read by someone who may not see the table: either refused or empty, never data.
const nothing = (r: Result) => {
  if (r.error) expect(r.error.code, r.error.message).toBe(RLS);
  else expect(r.data).toEqual([]);
};
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
const code = (r: Result, c: string) => expect(r.error?.code, r.error?.message).toBe(c);

const venues = ["one", "two", "three"] as const;
// The per-venue tables, each with the fixture row the tests look for.
const venueTables = ["purchase_orders", "purchase_order_lines", "goods_receipts", "goods_receipt_lines", "venue_request_lines"] as const;
type VenueTable = (typeof venueTables)[number];
const firstHolding = (v: TestVenue) => SEED_HOLDINGS.find((h) => h.venue === v)!;
const managerOf: Record<TestVenue, string> = { one: "manager1", two: "manager2", three: "manager3" };
const runId = Date.now().toString(36);

describe.skipIf(!url || !key || !seed || !secret)("purchasing tables on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const userIds = new Map<string, string>();
  const db = (k: string) => clients.get(k)!;
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
  const supplierId = new Map<string, string>(); // seed key -> suppliers.id
  const vi = new Map<string, string>(); // `${venue}:${ingredient}` -> venue_ingredients.id
  const viOf = (v: TestVenue, name: string) => vi.get(`${v}:${name}`)!;
  // One fixture row per venue and table: an order, its line, a receipt, a receipt line and the request line the order line came from.
  const fixture = {} as Record<TestVenue, Record<VenueTable, string>>;
  // The data, or a thrown error; a missing row is an error too (use the result directly where null is expected).
  const must = <T,>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    if (r.data == null) throw new Error(`${what}: no row`);
    return r.data;
  };
  const movements = async (id: string) => must(await service().from("stock_movements").select("*").eq("venue_ingredient_id", id).order("seq"), "movements");
  const viRow = async (id: string) => must(await service().from("venue_ingredients").select("qty, min_qty, par_qty").eq("id", id).single(), "venue item");
  const costRow = async (id: string) => must(await service().from("venue_ingredient_costs").select("supplier_id, supplier").eq("venue_ingredient_id", id).single(), "cost row");

  // Idempotent: reuses the fixture rows from an earlier run (found by the receipt's client key), so re-running adds nothing.
  const ensureFixture = async (v: TestVenue) => {
    const svc = service();
    const h = firstHolding(v);
    const item = viOf(v, h.ingredient);
    const manager = testAccounts.find((a) => a.key === managerOf[v])!;
    const clientKey = `pur-fixture-${v}`;
    const found = await svc.from("goods_receipts").select("id, order_id").eq("client_key", clientKey).maybeSingle();
    if (found.error) throw new Error(`find receipt: ${found.error.message}`);
    const existing = found.data;
    if (existing) {
      const line = must(await svc.from("purchase_order_lines").select("id").eq("order_id", existing.order_id).single(), "find order line");
      const rl = must(await svc.from("goods_receipt_lines").select("id").eq("receipt_id", existing.id).single(), "find receipt line");
      const reqLine = must(await svc.from("venue_request_lines").select("id").eq("order_line_id", line.id).single(), "find request line");
      fixture[v] = { purchase_orders: existing.order_id, purchase_order_lines: line.id, goods_receipts: existing.id, goods_receipt_lines: rl.id, venue_request_lines: reqLine.id };
      return;
    }
    const request = must(await svc.from("venue_requests").select("id").eq("client_key", `rbac-seed-${v}`).single(), "seed request");
    const now = new Date().toISOString();
    const reqLine = must(
      await svc.from("venue_request_lines").insert({ request_id: request.id, venue_id: venueId[v], kind: "ingredient", name: h.ingredient, venue_ingredient_id: item, qty_requested: 2, qty_approved: 2, status: "approved", reviewed_by: userIds.get(manager.key), reviewer_email: manager.email, reviewed_at: now }).select("id").single(),
      "request line",
    );
    const order = must(
      await svc.from("purchase_orders").insert({ venue_id: venueId[v], supplier_id: supplierId.get(seedSupplierKey(v, h.ingredient)), status: "part_received", created_by: userIds.get(manager.key), created_by_email: manager.email, sent_by: userIds.get(manager.key), sent_by_email: manager.email, sent_at: now }).select("id").single(),
      "order",
    );
    const line = must(await svc.from("purchase_order_lines").insert({ order_id: order.id, venue_id: venueId[v], venue_ingredient_id: item, qty_ordered: 2, expected_price: h.price, item_code: h.itemCode, unit: h.unit }).select("id").single(), "order line");
    must(await svc.from("venue_request_lines").update({ status: "ordered", order_line_id: line.id }).eq("id", reqLine.id).select("id"), "link request line");
    const receipt = must(await svc.from("goods_receipts").insert({ order_id: order.id, venue_id: venueId[v], client_key: clientKey, received_by: userIds.get(manager.key), received_by_email: manager.email }).select("id").single(), "receipt");
    const rl = must(await svc.from("goods_receipt_lines").insert({ receipt_id: receipt.id, order_id: order.id, venue_id: venueId[v], order_line_id: line.id, qty_received: 1, invoice_price: h.price }).select("id").single(), "receipt line");
    fixture[v] = { purchase_orders: order.id, purchase_order_lines: line.id, goods_receipts: receipt.id, goods_receipt_lines: rl.id, venue_request_lines: reqLine.id };
  };

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { data, error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
      userIds.set(a.key, data.user.id);
    }
    const svc = service();
    for (const v of venues) {
      const data = must(await svc.from("venues").select("id, organisation_id").eq("name", venueNames[v]).single(), "venue");
      venueId[v] = data.id;
      orgId[venueOrg[v]] = data.organisation_id;
    }
    for (const o of ["a", "b"] as const) expect(must(await svc.from("organisations").select("id").eq("name", orgNames[o]).single(), "organisation").id).toBe(orgId[o]);
    for (const s of SEED_SUPPLIERS) supplierId.set(s.key, must(await svc.from("suppliers").select("id").eq("organisation_id", orgId[s.org]).eq("name", s.name).single(), `seed supplier ${s.name}. Run scripts/seed-rbac-test.ts`).id);
    // Paged: the test venues hold more than PostgREST's 1000-row default cap (tests leave "req ..." items behind), so a single select would drop fixture items.
    const rows: { id: string; venue_id: string; ingredients: { name: string } }[] = [];
    for (let from = 0; ; from += 1000) {
      const page = must(await svc.from("venue_ingredients").select("id, venue_id, ingredients(name)").in("venue_id", Object.values(venueId)).order("id").range(from, from + 999), "venue items") as unknown as typeof rows;
      rows.push(...page);
      if (page.length < 1000) break;
    }
    for (const r of rows) {
      const v = venues.find((x) => venueId[x] === r.venue_id);
      if (v) vi.set(`${v}:${r.ingredients.name}`, r.id);
    }
    for (const v of venues) await ensureFixture(v);
  });

  describe("seed", () => {
    it("every seeded item is linked to its organisation's supplier", async () => {
      for (const h of SEED_HOLDINGS) expect((await costRow(viOf(h.venue, h.ingredient))).supplier_id, `${h.venue} ${h.ingredient}`).toBe(supplierId.get(seedSupplierKey(h.venue, h.ingredient)));
    });
  });

  describe("reads", () => {
    const seededA = SEED_SUPPLIERS.filter((s) => s.org === "a").map((s) => s.name).sort();
    it.each(["manager1", "supervisor1"])("%s reads their organisation's suppliers and their own venue's purchasing rows only", async (k) => {
      const sup = must(await db(k).from("suppliers").select("name, organisation_id"), "suppliers");
      expect(sup.every((s) => s.organisation_id === orgId.a)).toBe(true);
      expect(sup.map((s) => s.name).filter((n) => n.startsWith("Pur Supplier")).sort()).toEqual(seededA);
      const vs = must(await db(k).from("venue_suppliers").select("venue_id, supplier_id, account_number"), "venue suppliers");
      expect(vs).toEqual([{ venue_id: venueId.one, supplier_id: supplierId.get("a1"), account_number: SEED_VENUE_SUPPLIERS[0]!.account_number }]);
      for (const t of venueTables) {
        const r = must(await db(k).from(t).select("id, venue_id"), t);
        expect(r.every((x) => x.venue_id === venueId.one), t).toBe(true);
        expect(r.map((x) => x.id), t).toContain(fixture.one[t]);
      }
    });
    it.each(["manager1", "supervisor1"])("%s gets zero rows for another venue in the organisation and for another organisation", async (k) => {
      noRows(await db(k).from("suppliers").select("id").eq("organisation_id", orgId.b));
      for (const v of ["two", "three"] as const) {
        noRows(await db(k).from("venue_suppliers").select("supplier_id").eq("venue_id", venueId[v]));
        for (const t of venueTables) {
          noRows(await db(k).from(t).select("id").eq("venue_id", venueId[v]));
          noRows(await db(k).from(t).select("id").eq("id", fixture[v][t]));
        }
      }
    });
    it.each(["manager2", "supervisor2"])("%s is walled off from Org A", async (k) => {
      const sup = must(await db(k).from("suppliers").select("name, organisation_id"), "suppliers");
      expect(sup.every((s) => s.organisation_id === orgId.b)).toBe(true);
      expect(sup.map((s) => s.name)).toContain("Pur Supplier B");
      noRows(await db(k).from("venue_suppliers").select("supplier_id"));
      for (const t of venueTables) {
        const r = must(await db(k).from(t).select("id, venue_id"), t);
        expect(r.every((x) => x.venue_id === venueId.two), t).toBe(true);
        expect(r.map((x) => x.id), t).toContain(fixture.two[t]);
        noRows(await db(k).from(t).select("id").eq("id", fixture.one[t]));
      }
    });
    it.each(["bartender1", "viewer1", "bartender2", "viewer2"])("%s gets zero rows or 42501 from every purchasing table", async (k) => {
      for (const t of ["suppliers", "venue_suppliers", ...venueTables]) nothing(await db(k).from(t).select("*"));
    });
    it.each(["bartender1", "viewer1"])("%s sees no supplier detail in the cost table either", async (k) => {
      nothing(await db(k).from("venue_ingredient_costs").select("supplier_id"));
      const all = JSON.stringify([(await db(k).from("venue_ingredients").select("*")).data, (await db(k).from("stock_movements").select("*")).data]);
      for (const m of PURCHASING_MARKERS) expect(all, m).not.toContain(m);
    });
    it.each(["manager0", "manager3", "bartender3"])("%s (no venue, or a deactivated one) reads nothing", async (k) => {
      for (const t of ["suppliers", "venue_suppliers", ...venueTables]) nothing(await db(k).from(t).select("*"));
    });
    it("the admin reads every venue and organisation", async () => {
      const sup = must(await db("admin").from("suppliers").select("id"), "suppliers").map((s) => s.id);
      for (const id of supplierId.values()) expect(sup).toContain(id);
      expect(must(await db("admin").from("venue_suppliers").select("venue_id").eq("venue_id", venueId.one), "venue suppliers")).toHaveLength(1);
      for (const t of venueTables) for (const v of venues) expect(must(await db("admin").from(t).select("id").eq("id", fixture[v][t]), t), `${t} ${v}`).toHaveLength(1);
    });
    it("an anonymous caller reads nothing", async () => {
      for (const t of ["suppliers", "venue_suppliers", ...venueTables]) nothing(await anon().from(t).select("*"));
    });
  });

  describe("direct writes are all denied", () => {
    // table, a column that is never null, and a harmless column to try to write
    const tables = [
      ["suppliers", "created_at", { notes: "y" }],
      ["venue_suppliers", "created_at", { notes: "y" }],
      ["purchase_orders", "created_at", { notes: "y" }],
      ["purchase_order_lines", "created_at", { qty_ordered: 9 }],
      ["goods_receipts", "received_at", { note: "y" }],
      ["goods_receipt_lines", "qty_received", { qty_received: 9 }],
      ["venue_request_lines", "created_at", { reason: "y" }],
    ] as const;
    it.each(["admin", "manager1", "supervisor1", "bartender1", "viewer1", "manager2"])("%s cannot insert, update or delete in any purchasing table", async (k) => {
      const before = must(await service().from("purchase_orders").select("*").in("id", venues.map((v) => fixture[v].purchase_orders)).order("id"), "orders");
      insertDenied(await db(k).from("suppliers").insert({ organisation_id: orgId.a, name: `x-${k}` }));
      insertDenied(await db(k).from("venue_suppliers").insert({ venue_id: venueId.one, supplier_id: supplierId.get("a2") }));
      insertDenied(await db(k).from("purchase_orders").insert({ venue_id: venueId.one, supplier_id: supplierId.get("a1"), created_by: userIds.get(k), created_by_email: "x" }));
      insertDenied(await db(k).from("purchase_order_lines").insert({ order_id: fixture.one.purchase_orders, venue_id: venueId.one, venue_ingredient_id: viOf("one", "Inv Gin"), qty_ordered: 1 }));
      insertDenied(await db(k).from("goods_receipts").insert({ order_id: fixture.one.purchase_orders, venue_id: venueId.one, client_key: `x-${k}`, received_by: userIds.get(k), received_by_email: "x" }));
      insertDenied(await db(k).from("goods_receipt_lines").insert({ receipt_id: fixture.one.goods_receipts, order_id: fixture.one.purchase_orders, venue_id: venueId.one, order_line_id: fixture.one.purchase_order_lines, qty_received: 1 }));
      insertDenied(await db(k).from("venue_request_lines").insert({ request_id: crypto.randomUUID(), venue_id: venueId.one, kind: "ingredient", name: "x", qty_requested: 1 }));
      for (const [t, col, patch] of tables) {
        blocked(await db(k).from(t).update(patch).not(col, "is", null).select());
        blocked(await db(k).from(t).delete().not(col, "is", null).select());
      }
      blocked(await db(k).from("venue_ingredients").update({ par_qty: 99 }).eq("id", viOf("one", "Inv Gin")).select());
      blocked(await db(k).from("venue_ingredient_costs").update({ supplier_id: supplierId.get("b1") }).eq("venue_ingredient_id", viOf("one", "Inv Gin")).select());
      expect(must(await service().from("purchase_orders").select("*").in("id", venues.map((v) => fixture[v].purchase_orders)).order("id"), "orders")).toEqual(before);
      expect((await costRow(viOf("one", "Inv Gin"))).supplier_id).toBe(supplierId.get("a1"));
    });
  });

  describe("table rules", () => {
    it("history accepts the delivery and price reasons and still refuses unknown ones", async () => {
      // The check runs before the foreign key, so a made-up item gives 23503 for an allowed reason and 23514 for a refused one; nothing is written either way.
      const row = (reason: string) => ({ venue_id: venueId.one, venue_ingredient_id: crypto.randomUUID(), qty_before: 1, qty_after: 1, reason, actor_email: "test" });
      for (const r of ["delivery", "price"]) code(await service().from("stock_movements").insert(row(r)), "23503");
      code(await service().from("stock_movements").insert(row("bogus")), "23514");
    });
    it("par may never be below the minimum, even for the service key", async () => {
      code(await service().from("venue_ingredients").update({ par_qty: 1 }).eq("id", viOf("one", "Inv Gin")), "23514");
    });
    it("an item cannot be linked to another organisation's supplier, even by the service key", async () => {
      code(await service().from("venue_ingredient_costs").update({ supplier_id: supplierId.get("b1") }).eq("venue_ingredient_id", viOf("one", "Inv Gin")), "23514");
      code(await service().from("venue_suppliers").insert({ venue_id: venueId.one, supplier_id: supplierId.get("b1") }), "23514");
    });
    it("a receipt's client key is single-use per order", async () => {
      code(await service().from("goods_receipts").insert({ order_id: fixture.one.purchase_orders, venue_id: venueId.one, client_key: "pur-fixture-one", received_by: userIds.get("manager1"), received_by_email: "x" }), "23505");
    });
    it("order quantities are whole numbers above zero", async () => {
      for (const q of [0, 1.5, -1]) code(await service().from("purchase_order_lines").insert({ order_id: fixture.one.purchase_orders, venue_id: venueId.one, venue_ingredient_id: viOf("one", "Inv Gin"), qty_ordered: q }), "23514");
    });
    it("a line cannot point at another venue's order or item", async () => {
      code(await service().from("purchase_order_lines").insert({ order_id: fixture.two.purchase_orders, venue_id: venueId.one, venue_ingredient_id: viOf("one", "Inv Gin"), qty_ordered: 1 }), "23503");
      code(await service().from("purchase_order_lines").insert({ order_id: fixture.one.purchase_orders, venue_id: venueId.one, venue_ingredient_id: viOf("two", "Inv Tequila"), qty_ordered: 1 }), "23503");
    });
  });

  describe("save_supplier and archive_supplier", () => {
    const name = `req pur ${runId}`;
    let created = "";
    it("the admin creates a supplier, edits it and archives and restores it", async () => {
      const r = await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `  ${name}  `, phone: "000 0009", email: null, website: null, notes: "made up" } });
      ok(r);
      created = r.data as string;
      expect(must(await service().from("suppliers").select("organisation_id, name, phone, notes, archived_at").eq("id", created).single(), "supplier")).toEqual({ organisation_id: orgId.a, name, phone: "000 0009", notes: "made up", archived_at: null });
      ok(await db("admin").rpc("save_supplier", { _id: created, _org: null, _fields: { phone: "000 0010" } }));
      expect(must(await service().from("suppliers").select("phone, name").eq("id", created).single(), "supplier")).toEqual({ phone: "000 0010", name });
      ok(await db("admin").rpc("archive_supplier", { _id: created, _archived: true }));
      expect(must(await service().from("suppliers").select("archived_at").eq("id", created).single(), "supplier").archived_at).not.toBeNull();
      ok(await db("admin").rpc("archive_supplier", { _id: created, _archived: false }));
      expect(must(await service().from("suppliers").select("archived_at").eq("id", created).single(), "supplier").archived_at).toBeNull();
      ok(await db("admin").rpc("archive_supplier", { _id: created, _archived: true }));
    });
    it.each(["manager1", "supervisor1", "bartender1", "viewer1", "manager0"])("%s cannot create, edit or archive a supplier", async (k) => {
      code(await db(k).rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `x ${k} ${runId}` } }), RLS);
      code(await db(k).rpc("save_supplier", { _id: supplierId.get("a1"), _org: null, _fields: { phone: "1" } }), RLS);
      code(await db(k).rpc("archive_supplier", { _id: supplierId.get("a1"), _archived: true }), RLS);
      expect(must(await service().from("suppliers").select("phone, archived_at").eq("id", supplierId.get("a1")!).single(), "supplier")).toEqual({ phone: SEED_SUPPLIERS[0]!.phone, archived_at: null });
    });
    it.each(["pur supplier a", "PUR  SUPPLIER   A", " Pur Supplier A "])("refuses %j, a duplicate of an existing name ignoring case and spacing", async (dup) => {
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: dup } }), "22023");
    });
    it("refuses renaming one supplier to another's name", async () => {
      code(await db("admin").rpc("save_supplier", { _id: supplierId.get("a2"), _org: null, _fields: { name: "pur supplier a" } }), "22023");
    });
    it("refuses a blank or long name, long text, unknown or mistyped fields, a missing organisation, and moving a supplier to another organisation", async () => {
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: "   " } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: {} }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: "x".repeat(201) } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `long ${runId}`, notes: "x".repeat(1001) } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `long ${runId}`, phone: "x".repeat(201) } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `bad ${runId}`, archived_at: null } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: 5 } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: null, _fields: { name: `none ${runId}` } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: null, _org: crypto.randomUUID(), _fields: { name: `none ${runId}` } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: supplierId.get("a2"), _org: orgId.b, _fields: { phone: "1" } }), "22023");
      code(await db("admin").rpc("save_supplier", { _id: crypto.randomUUID(), _org: null, _fields: { phone: "1" } }), "22023");
      code(await db("admin").rpc("archive_supplier", { _id: crypto.randomUUID(), _archived: true }), "22023");
      expect(must(await service().from("suppliers").select("id").in("name", [`long ${runId}`, `bad ${runId}`, `none ${runId}`]), "suppliers")).toEqual([]);
    });
    it("an archived supplier cannot be linked to an item", async () => {
      expect(created).not.toBe("");
      code(await db("manager1").rpc("update_venue_ingredient", { _vi: viOf("one", "Inv Rum"), _fields: { supplier_id: created } }), "22023");
      expect((await costRow(viOf("one", "Inv Rum"))).supplier_id).toBe(supplierId.get("a1"));
    });
  });

  describe("save_venue_supplier", () => {
    const seeded = SEED_VENUE_SUPPLIERS[0]!;
    const details = { account_number: seeded.account_number, contact: seeded.contact, order_cutoff: seeded.order_cutoff, delivery_days: seeded.delivery_days, notes: seeded.notes };
    const readBack = async (v: TestVenue, s: string) => (await service().from("venue_suppliers").select("account_number, contact, order_cutoff, delivery_days, notes").eq("venue_id", venueId[v]).eq("supplier_id", supplierId.get(s)!).maybeSingle()).data;
    it.each(["manager1", "admin"])("%s edits Test One's details", async (k) => {
      ok(await db(k).rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { contact: `Pur Contact ${k}` } }));
      expect(await readBack("one", "a1")).toEqual({ ...details, contact: `Pur Contact ${k}` });
      ok(await db(k).rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: details }));
      expect(await readBack("one", "a1")).toEqual(details);
    });
    it.each([["supervisor1", "one"], ["bartender1", "one"], ["viewer1", "one"], ["manager2", "one"], ["manager1", "two"], ["manager1", "three"], ["manager3", "three"], ["manager0", "one"]] as const)("%s is refused at Test %s", async (k, v) => {
      const s = venueOrg[v] === "b" ? "b1" : "a2";
      code(await db(k).rpc("save_venue_supplier", { _venue: venueId[v], _supplier: supplierId.get(s), _fields: { account_number: "x" } }), RLS);
      expect(await readBack(v, s)).toBeNull();
    });
    it("refuses another organisation's supplier, a missing one, unknown fields and long text", async () => {
      code(await db("manager1").rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("b1"), _fields: { account_number: "x" } }), "22023");
      code(await db("manager1").rpc("save_venue_supplier", { _venue: venueId.one, _supplier: crypto.randomUUID(), _fields: { account_number: "x" } }), "22023");
      code(await db("manager1").rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { venue_id: venueId.two } }), "22023");
      code(await db("manager1").rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { account_number: "x".repeat(201) } }), "22023");
      code(await db("manager1").rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { notes: "x".repeat(1001) } }), "22023");
      expect(await readBack("one", "a1")).toEqual(details);
    });
  });

  describe("set_stock_par", () => {
    const gin = () => viOf("one", "Inv Gin"); // min 2 in the seed
    it.each(["manager1", "supervisor1", "admin"])("%s sets and clears a par, recorded as a minimum movement", async (k) => {
      const n = (await movements(gin())).length;
      ok(await db(k).rpc("set_stock_par", { _vi: gin(), _par: 6 }));
      expect((await viRow(gin())).par_qty).toBe(6);
      const after = await movements(gin());
      expect(after.slice(n)).toHaveLength(1);
      expect(after.at(-1)).toMatchObject({ reason: "minimum", qty_before: 5, qty_after: 5, actor_email: testAccounts.find((a) => a.key === k)!.email });
      expect(after.at(-1)!.note).toMatch(/^par\b/);
      ok(await db(k).rpc("set_stock_par", { _vi: gin(), _par: null }));
      expect((await viRow(gin())).par_qty).toBeNull();
    });
    it("a par equal to the minimum is allowed, and a par with no minimum is allowed", async () => {
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: gin(), _par: 2 }));
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: gin(), _par: null }));
      const rum = viOf("one", "Inv Rum"); // no minimum
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: rum, _par: 3 }));
      expect((await viRow(rum)).par_qty).toBe(3);
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: rum, _par: null }));
    });
    it.each(["bartender1", "viewer1", "manager2", "supervisor2", "manager3", "manager0"])("%s is refused", async (k) => {
      code(await db(k).rpc("set_stock_par", { _vi: gin(), _par: 6 }), RLS);
      expect((await viRow(gin())).par_qty).toBeNull();
    });
    it.each([1, -1, "NaN", "Infinity", "-Infinity"])("refuses a par of %s and writes nothing", async (bad) => {
      const n = (await movements(gin())).length;
      code(await db("manager1").rpc("set_stock_par", { _vi: gin(), _par: bad }), "22023");
      expect((await movements(gin())).length).toBe(n);
      expect((await viRow(gin())).par_qty).toBeNull();
    });
    it("a minimum above the par is refused, and one at or below it is allowed", async () => {
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: gin(), _par: 4 }));
      const n = (await movements(gin())).length;
      code(await db("supervisor1").rpc("set_stock_minimum", { _vi: gin(), _min: 5 }), "22023");
      expect((await movements(gin())).length).toBe(n);
      ok(await db("supervisor1").rpc("set_stock_minimum", { _vi: gin(), _min: 4 }));
      ok(await db("supervisor1").rpc("set_stock_minimum", { _vi: gin(), _min: 2 }));
      ok(await db("supervisor1").rpc("set_stock_par", { _vi: gin(), _par: null }));
      expect(await viRow(gin())).toMatchObject({ min_qty: 2, par_qty: null });
    });
  });

  describe("update_venue_ingredient with supplier_id", () => {
    const rum = () => viOf("one", "Inv Rum");
    it("a Venue Manager links an item to another supplier of the organisation, clears it, and links it back; other fields are kept", async () => {
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a2") } }));
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a2"), supplier: null });
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: null } }));
      expect((await costRow(rum())).supplier_id).toBeNull();
      ok(await db("admin").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a1") } }));
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a1"), supplier: null });
    });
    // 0024 (Ruling 22): the old free-text supplier only fed the move. Choosing a supplier, or clearing it, clears that text, so it can't disagree with the link at the drop
    // and a later move can't re-link an item a manager unlinked. Old text is written here with the service key, as the old code would have left it.
    it("choosing or clearing a supplier clears the item's old supplier text", async () => {
      must(await service().from("venue_ingredient_costs").update({ supplier: "Old Text Co" }).eq("venue_ingredient_id", rum()).select("venue_ingredient_id"), "old text");
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a2") } }));
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a2"), supplier: null });
      must(await service().from("venue_ingredient_costs").update({ supplier: "Old Text Co" }).eq("venue_ingredient_id", rum()).select("venue_ingredient_id"), "old text");
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: null } }));
      expect(await costRow(rum())).toEqual({ supplier_id: null, supplier: null });
      // Other cost edits leave the text alone.
      must(await service().from("venue_ingredient_costs").update({ supplier: "Old Text Co" }).eq("venue_ingredient_id", rum()).select("venue_ingredient_id"), "old text");
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { item_code: "INV-004" } }));
      expect((await costRow(rum())).supplier).toBe("Old Text Co");
      ok(await db("admin").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a1") } }));
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a1"), supplier: null });
    });
    it("refuses another organisation's supplier, a missing one and a malformed id", async () => {
      for (const s of [supplierId.get("b1"), crypto.randomUUID(), "not-a-uuid", 5]) code(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: s } }), "22023");
      expect((await costRow(rum())).supplier_id).toBe(supplierId.get("a1"));
    });
    it.each(["supervisor1", "bartender1", "viewer1", "manager2"])("%s cannot link items", async (k) => {
      code(await db(k).rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a2") } }), RLS);
      expect((await costRow(rum())).supplier_id).toBe(supplierId.get("a1"));
    });
  });

  // Migration 0020: orders and deliveries. Every item these tests order is made here at Test One ("req pur ..."), so the seeded figures never move.
  describe("purchase orders and deliveries", () => {
    const msg = (r: Result, c: string, re: RegExp) => {
      code(r, c);
      expect(r.error?.message).toMatch(re);
    };
    const nameOf = (label: string) => `req pur ${runId} ${label}`;
    const item = new Map<string, string>(); // label -> venue_ingredients.id
    const vid = (label: string) => item.get(label)!;
    // A Test One item linked to a supplier, with a price and item code, made by the Venue Manager. qty null = Not counted.
    const makeItem = async (label: string, qty: number | null, price: number | null, supplier = "a1") => {
      const r = await db("manager1").rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: nameOf(label), _category: "Spirit", _product: `Brand ${label}`, _unit: "700ml", _note: null, _quantity: qty });
      ok(r);
      const id = r.data as string;
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: id, _fields: { price, item_code: `PUR-T-${label}`, supplier_id: supplierId.get(supplier) } }));
      item.set(label, id);
      return id;
    };
    const create = (k: string, supplier = "a1", venue = venueId.one, notes: string | null = null) => db(k).rpc("create_purchase_order", { _venue: venue, _supplier: supplierId.get(supplier) ?? supplier, _notes: notes });
    const setLines = (k: string, order: string, lines: unknown, version: number) => db(k).rpc("set_order_lines", { _order: order, _lines: lines, _version: version });
    const send = (k: string, order: string, version: number) => db(k).rpc("send_purchase_order", { _order: order, _version: version });
    const cancel = (k: string, order: string, version: number) => db(k).rpc("cancel_purchase_order", { _order: order, _version: version });
    const close = (k: string, order: string, version: number) => db(k).rpc("close_purchase_order", { _order: order, _version: version });
    const receive = (k: string, order: string, lines: unknown, key: string, version: number, note: string | null = null) => db(k).rpc("receive_purchase_order", { _order: order, _lines: lines, _client_key: key, _version: version, _note: note });
    const orderRow = async (id: string) => must(await service().from("purchase_orders").select("*").eq("id", id).single(), "order");
    const linesOf = async (id: string) => must(await service().from("purchase_order_lines").select("*").eq("order_id", id).order("created_at").order("id"), "order lines");
    const lineFor = async (order: string, vi: string) => (await linesOf(order)).find((l) => l.venue_ingredient_id === vi)!;
    const receiptsOf = async (id: string) => must(await service().from("goods_receipts").select("*").eq("order_id", id), "receipts");
    const qtyOf = async (id: string) => (await viRow(id)).qty as number | null;
    const priceOf = async (id: string) => must(await service().from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", id).single(), "price").price as number | null;
    const val = (r: Result) => {
      ok(r);
      return r.data as never;
    };
    // A draft by supervisor1 with these lines, sent. Returns the order and its version.
    const sentOrder = async (lines: { vi: string; qty: number; request_line?: string; request_lines?: string[] }[], supplier = "a1") => {
      const id = val(await create("supervisor1", supplier)) as string;
      const v = val(await setLines("supervisor1", id, lines, 1)) as number;
      return { id, version: val(await send("supervisor1", id, v)) as number };
    };
    let reqSeq = 0;
    // A request at Test One (seeded with the service role: Ruling 1), one row per line. status defaults to approved; vi null is a line that isn't on the list.
    const makeRequest = async (lines: { vi: string | null; status?: "pending" | "approved" | "rejected" }[]) => {
      const svc = service();
      const req = must(await svc.from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: userIds.get("bartender1"), user_email: "bartender1@backbar-test.invalid", status: "in_progress", items: [], client_key: `pur-req-${runId}-${reqSeq++}` }).select("id").single(), "request");
      const ids: string[] = [];
      for (const l of lines) {
        const status = l.status ?? "approved";
        const row = { request_id: req.id, venue_id: venueId.one, kind: l.vi ? "ingredient" : "cocktail", name: "req pur line", venue_ingredient_id: l.vi, qty_requested: 2, qty_approved: status === "rejected" ? null : status === "approved" ? 2 : null, status, reviewed_by: status === "pending" ? null : userIds.get("manager1"), reviewer_email: status === "pending" ? null : "manager1@backbar-test.invalid", reviewed_at: status === "pending" ? null : new Date().toISOString() };
        ids.push(must(await svc.from("venue_request_lines").insert(row).select("id").single(), "request line").id);
      }
      return { id: req.id as string, lines: ids };
    };
    const reqLine = async (id: string) => must(await service().from("venue_request_lines").select("status, order_line_id").eq("id", id).single(), "request line");
    const reqStatus = async (id: string) => must(await service().from("venue_requests").select("status").eq("id", id).single(), "request").status;
    // Ruling 23: the request line's order_line_id is the one link (the order line has no copy), and it always points at a line for the same item.
    const linksAgree = async (order: string, requestLines: string[]) => {
      expect((await linesOf(order)).every((l) => !("request_line_id" in l))).toBe(true);
      const rls = must(await service().from("venue_request_lines").select("id, order_line_id, venue_ingredient_id").in("id", requestLines), "request lines");
      const linked = rls.flatMap((r) => (r.order_line_id ? [r.order_line_id as string] : []));
      const targets = linked.length ? must(await service().from("purchase_order_lines").select("id, venue_ingredient_id").in("id", linked), "linked lines") : [];
      for (const r of rls) if (r.order_line_id) expect(targets.find((t) => t.id === r.order_line_id)?.venue_ingredient_id, `request line ${r.id}`).toBe(r.venue_ingredient_id);
    };

    beforeAll(async () => {
      await makeItem("A", 2, 4);
      await makeItem("B", null, 5); // Not counted
      await makeItem("C", 1, null); // no price yet
      for (const l of ["D", "E", "M", "R", "P", "Q", "K", "X"]) await makeItem(l, 1, 2);
    });

    describe("create, fill and send", () => {
      it("a Supervisor at Test One creates a draft, fills it, replaces its lines and sends it", async () => {
        const id = val(await create("supervisor1", "a1", venueId.one, "for the weekend")) as string;
        expect(await orderRow(id)).toMatchObject({ venue_id: venueId.one, supplier_id: supplierId.get("a1"), status: "draft", version: 1, notes: "for the weekend", created_by: userIds.get("supervisor1"), created_by_email: "supervisor1@backbar-test.invalid", sent_at: null });
        expect(val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 3 }, { vi: vid("C"), qty: 1 }], 1))).toBe(2);
        const lines = await linesOf(id);
        expect(lines.map((l) => [l.venue_ingredient_id, l.qty_ordered, l.expected_price, l.product, l.item_code]).sort()).toEqual([
          [vid("A"), 3, 4, "Brand A", "PUR-T-A"],
          [vid("C"), 1, null, "Brand C", "PUR-T-C"],
        ].sort());
        expect(val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 2 }], 2))).toBe(3);
        expect((await linesOf(id)).map((l) => [l.venue_ingredient_id, l.qty_ordered])).toEqual([[vid("A"), 2]]);
        expect(val(await send("supervisor1", id, 3))).toBe(4);
        expect(await orderRow(id)).toMatchObject({ status: "sent", version: 4, sent_by: userIds.get("supervisor1"), sent_by_email: "supervisor1@backbar-test.invalid" });
        expect((await orderRow(id)).sent_at).not.toBeNull();
      });
      it.each(["manager1", "admin"])("%s can create, fill and send at Test One, recorded as themself", async (k) => {
        const id = val(await create(k)) as string;
        const v = val(await setLines(k, id, [{ vi: vid("A"), qty: 1 }], 1)) as number;
        ok(await send(k, id, v));
        expect(await orderRow(id)).toMatchObject({ status: "sent", created_by: userIds.get(k), sent_by: userIds.get(k) });
      });
      it.each(["supervisor2", "manager2", "bartender1", "viewer1", "bartender2", "viewer2", "manager0", "manager3"])("%s is refused every order function at Test One", async (k) => {
        code(await create(k), RLS);
        const draft = val(await create("supervisor1")) as string;
        const sent = await sentOrder([{ vi: vid("A"), qty: 1 }]);
        const before = [await orderRow(draft), await orderRow(sent.id)];
        code(await setLines(k, draft, [{ vi: vid("A"), qty: 1 }], 1), RLS);
        code(await send(k, draft, 1), RLS);
        code(await cancel(k, draft, 1), RLS);
        code(await cancel(k, sent.id, sent.version), RLS);
        code(await receive(k, sent.id, [{ line: (await linesOf(sent.id))[0]!.id, qty: 1 }], `deny-${k}-${runId}`, sent.version), RLS);
        code(await close(k, sent.id, sent.version), RLS);
        expect([await orderRow(draft), await orderRow(sent.id)]).toEqual(before);
        expect(await linesOf(draft)).toEqual([]);
        expect(await receiptsOf(sent.id)).toEqual([]);
      });
      it("manager3 cannot order for their deactivated venue either", async () => {
        code(await create("manager3", "a1", venueId.three), RLS);
      });
      it("an unknown order looks the same as a forbidden one", async () => {
        code(await setLines("supervisor1", crypto.randomUUID(), [], 1), RLS);
        code(await send("supervisor1", crypto.randomUUID(), 1), RLS);
      });
      it("refuses another organisation's supplier, a missing one, an archived one and long notes", async () => {
        msg(await create("supervisor1", "b1"), "22023", /supplier/i);
        msg(await create("supervisor1", crypto.randomUUID()), "22023", /supplier/i);
        msg(await create("supervisor1", "a1", venueId.one, "x".repeat(1001)), "22023", /too long/i);
        const archived = val(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `req pur archived ${runId}` } })) as string;
        ok(await db("admin").rpc("archive_supplier", { _id: archived, _archived: true }));
        msg(await create("supervisor1", archived), "22023", /archived/i);
      });
      it("refuses to send an order whose supplier was archived after it was drafted", async () => {
        const s = val(await db("admin").rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `req pur later ${runId}` } })) as string;
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: vid("K"), _fields: { supplier_id: s } }));
        const id = val(await create("supervisor1", s)) as string;
        const v = val(await setLines("supervisor1", id, [{ vi: vid("K"), qty: 1 }], 1)) as number;
        ok(await db("admin").rpc("archive_supplier", { _id: s, _archived: true }));
        msg(await send("supervisor1", id, v), "22023", /archived/i);
        expect((await orderRow(id)).status).toBe("draft");
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: vid("K"), _fields: { supplier_id: supplierId.get("a1") } }));
      });
      it("a line for an item of another supplier or another venue is refused, and nothing is written", async () => {
        const id = val(await create("supervisor1")) as string;
        msg(await setLines("supervisor1", id, [{ vi: viOf("one", "Inv Counter"), qty: 1 }], 1), "22023", /Inv Counter/);
        for (const other of [viOf("three", "Inv Gin"), viOf("two", "Inv Tequila"), crypto.randomUUID()]) msg(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1 }, { vi: other, qty: 1 }], 1), "22023", /this venue/i);
        expect(await linesOf(id)).toEqual([]);
        expect((await orderRow(id)).version).toBe(1);
      });
      it.each([0, -1, 1.5, NaN, Infinity, "2", null])("refuses an order quantity of %s", async (q) => {
        const id = val(await create("supervisor1")) as string;
        msg(await setLines("supervisor1", id, [{ vi: vid("A"), qty: q }], 1), "22023", /quantit/i);
        expect(await linesOf(id)).toEqual([]);
      });
      it("refuses malformed lines: not a list, unknown keys, a missing or malformed item, the same item twice", async () => {
        const id = val(await create("supervisor1")) as string;
        for (const bad of [{ vi: vid("A"), qty: 1 }, "x", [{ vi: vid("A"), qty: 1, price: 3 }], [{ qty: 1 }], [{ vi: "nope", qty: 1 }], [{ vi: vid("A"), qty: 1 }, { vi: vid("A"), qty: 2 }], [5]]) code(await setLines("supervisor1", id, bad, 1), "22023");
        expect(await linesOf(id)).toEqual([]);
      });
      it("a sent order's lines can't change, and it can't be sent twice", async () => {
        const o = await sentOrder([{ vi: vid("A"), qty: 1 }]);
        msg(await setLines("supervisor1", o.id, [{ vi: vid("A"), qty: 5 }], o.version), "22023", /draft/i);
        code(await send("supervisor1", o.id, o.version), "22023");
        expect((await linesOf(o.id)).map((l) => l.qty_ordered)).toEqual([1]);
      });
      it("an order with no lines can't be sent", async () => {
        const id = val(await create("supervisor1")) as string;
        msg(await send("supervisor1", id, 1), "22023", /line/i);
      });
      it("a stale version raises BB409 and writes nothing", async () => {
        const id = val(await create("supervisor1")) as string;
        ok(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1 }], 1));
        code(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 4 }], 1), "BB409");
        code(await send("supervisor1", id, 1), "BB409");
        code(await cancel("supervisor1", id, 1), "BB409");
        expect(await orderRow(id)).toMatchObject({ status: "draft", version: 2 });
        expect((await linesOf(id)).map((l) => l.qty_ordered)).toEqual([1]);
      });
    });

    describe("an item moved or removed after it was put on an order", () => {
      it("a draft can't be sent with a moved or removed item, and the message names it", async () => {
        const id = val(await create("supervisor1")) as string;
        let v = val(await setLines("supervisor1", id, [{ vi: vid("D"), qty: 1 }, { vi: vid("E"), qty: 1 }], 1)) as number;
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: vid("D"), _fields: { supplier_id: supplierId.get("a2") } }));
        msg(await send("supervisor1", id, v), "22023", new RegExp(nameOf("D")));
        v = val(await setLines("supervisor1", id, [{ vi: vid("E"), qty: 1 }], v)) as number;
        ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: vid("E") }));
        msg(await send("supervisor1", id, v), "22023", new RegExp(nameOf("E")));
        expect((await orderRow(id)).status).toBe("draft");
        // Nor can a removed item go on a draft.
        msg(await setLines("supervisor1", id, [{ vi: vid("E"), qty: 1 }], v), "22023", /restore it first/i);
      });
      it("a sent order can still be received for a moved item; a removed item's line is refused until it is restored", async () => {
        const o = await sentOrder([{ vi: vid("M"), qty: 2 }, { vi: vid("R"), qty: 2 }]);
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: vid("M"), _fields: { supplier_id: supplierId.get("a2") } }));
        ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: vid("R") }));
        const m = await lineFor(o.id, vid("M"));
        const r = await lineFor(o.id, vid("R"));
        msg(await receive("supervisor1", o.id, [{ line: m.id, qty: 2 }, { line: r.id, qty: 2 }], `rm-${runId}`, o.version), "22023", /restore it first/i);
        expect(await qtyOf(vid("M"))).toBe(1);
        ok(await receive("supervisor1", o.id, [{ line: m.id, qty: 2 }], `mv-${runId}`, o.version));
        expect(await qtyOf(vid("M"))).toBe(3);
        expect((await orderRow(o.id)).status).toBe("part_received");
        ok(await db("manager1").rpc("restore_venue_ingredient", { _vi: vid("R") }));
        ok(await receive("supervisor1", o.id, [{ line: r.id, qty: 2 }], `rs-${runId}`, o.version + 1));
        expect(await qtyOf(vid("R"))).toBe(3);
        expect((await orderRow(o.id)).status).toBe("received");
      });
    });

    describe("cancel", () => {
      it("works from draft and from sent, recording who cancelled", async () => {
        const draft = val(await create("supervisor1")) as string;
        expect(val(await cancel("supervisor1", draft, 1))).toBe(2);
        expect(await orderRow(draft)).toMatchObject({ status: "cancelled", closed_by: userIds.get("supervisor1"), closed_by_email: "supervisor1@backbar-test.invalid" });
        const o = await sentOrder([{ vi: vid("A"), qty: 1 }]);
        ok(await cancel("manager1", o.id, o.version));
        expect(await orderRow(o.id)).toMatchObject({ status: "cancelled", closed_by: userIds.get("manager1") });
        msg(await cancel("manager1", o.id, o.version + 1), "22023", /cancel/i);
        code(await receive("manager1", o.id, [{ line: (await linesOf(o.id))[0]!.id, qty: 1 }], `cx-${runId}`, o.version + 1), "22023");
      });
      it("is refused after any receipt, even one where everything was missing", async () => {
        const o = await sentOrder([{ vi: vid("A"), qty: 1 }]);
        const line = (await linesOf(o.id))[0]!.id;
        ok(await receive("supervisor1", o.id, [{ line, qty: 0 }], `zero-${runId}`, o.version));
        msg(await cancel("supervisor1", o.id, o.version + 1), "22023", /received/i);
        expect((await orderRow(o.id)).status).toBe("part_received");
      });
    });

    describe("receive and close", () => {
      it("adds stock as delivery movements, updates changed prices with a price movement, and sets part received then received", async () => {
        const o = await sentOrder([{ vi: vid("A"), qty: 3 }, { vi: vid("B"), qty: 2 }, { vi: vid("C"), qty: 1 }]);
        const [a, b, c] = [await lineFor(o.id, vid("A")), await lineFor(o.id, vid("B")), await lineFor(o.id, vid("C"))];
        const n = { A: (await movements(vid("A"))).length, B: (await movements(vid("B"))).length, C: (await movements(vid("C"))).length };
        const aBefore = (await qtyOf(vid("A")))!;
        const r1 = val(await receive("supervisor1", o.id, [{ line: a.id, qty: 1, price: 4.5 }, { line: b.id, qty: 2 }, { line: c.id, qty: 0 }], `r1-${runId}`, o.version, "first drop")) as string;
        expect(await orderRow(o.id)).toMatchObject({ status: "part_received", version: o.version + 1 });
        expect(must(await service().from("goods_receipts").select("*").eq("id", r1).single(), "receipt")).toMatchObject({ order_id: o.id, venue_id: venueId.one, note: "first drop", received_by: userIds.get("supervisor1"), received_by_email: "supervisor1@backbar-test.invalid" });
        const rl = must(await service().from("goods_receipt_lines").select("order_line_id, qty_received, invoice_price").eq("receipt_id", r1), "receipt lines");
        expect(rl.sort((x, y) => x.order_line_id.localeCompare(y.order_line_id))).toEqual(
          [
            { order_line_id: a.id, qty_received: 1, invoice_price: 4.5 },
            { order_line_id: b.id, qty_received: 2, invoice_price: 5 }, // omitted price: as expected
            { order_line_id: c.id, qty_received: 0, invoice_price: null },
          ].sort((x, y) => x.order_line_id.localeCompare(y.order_line_id)),
        );
        // A: one delivery and one price movement; the note names the order and receipt, and the old and new price.
        const am = (await movements(vid("A"))).slice(n.A);
        expect(am.map((m) => [m.reason, m.qty_before, m.qty_after])).toEqual([["delivery", aBefore, aBefore + 1], ["price", aBefore + 1, aBefore + 1]]);
        expect(am[0]!.note).toContain(o.id);
        expect(am[0]!.note).toContain(r1);
        // Ruling 32: a delivery's note names the order and receipt, never the supplier.
        expect(am[0]!.note).toBe(`Delivery, order ${o.id}, receipt ${r1}`);
        expect(am[1]!.note).toMatch(/4\b.*4\.5/);
        // Ruling 32: reading stock_movements directly, cost roles get the price movement; Bartender and Viewer get the delivery only; another venue gets nothing.
        const seen = async (k: string) => must(await db(k).from("stock_movements").select("reason, note").eq("venue_ingredient_id", vid("A")).in("id", am.map((m) => m.id)), `movements as ${k}`).map((m) => m.reason).sort();
        for (const k of ["admin", "manager1", "supervisor1"]) expect(await seen(k), k).toEqual(["delivery", "price"]);
        for (const k of ["bartender1", "viewer1"]) expect(await seen(k), k).toEqual(["delivery"]);
        for (const k of ["manager2", "bartender2"]) expect(await seen(k), k).toEqual([]);
        for (const k of ["bartender1", "viewer1"]) expect(must(await db(k).from("stock_movements").select("id").eq("venue_ingredient_id", vid("A")).eq("reason", "price"), k)).toEqual([]);
        expect(am.every((m) => m.actor_email === "supervisor1@backbar-test.invalid")).toBe(true);
        expect(await priceOf(vid("A"))).toBe(4.5);
        // B was Not counted: it becomes the received quantity. No price given, so no price movement.
        expect(await qtyOf(vid("B"))).toBe(2);
        expect((await movements(vid("B"))).slice(n.B).map((m) => [m.reason, m.qty_before, m.qty_after])).toEqual([["delivery", null, 2]]);
        expect(await priceOf(vid("B"))).toBe(5);
        // C: zero received writes no movement.
        expect((await movements(vid("C"))).length).toBe(n.C);
        // Second delivery: A over-received (1 + 3 > 3), C arrives with a first price.
        const r2 = val(await receive("manager1", o.id, [{ line: a.id, qty: 3 }, { line: c.id, qty: 1, price: 6 }], `r2-${runId}`, o.version + 1)) as string;
        expect(r2).not.toBe(r1);
        expect(await orderRow(o.id)).toMatchObject({ status: "received", version: o.version + 2 });
        expect(await qtyOf(vid("A"))).toBe(aBefore + 4);
        expect(must(await service().from("goods_receipt_lines").select("qty_received").eq("receipt_id", r2).eq("order_line_id", a.id).single(), "over").qty_received).toBe(3);
        const cm = (await movements(vid("C"))).slice(n.C);
        expect(cm.map((m) => [m.reason, m.qty_before, m.qty_after])).toEqual([["delivery", 1, 2], ["price", 2, 2]]);
        expect(cm[1]!.note).toMatch(/none.*6/);
        expect(await priceOf(vid("C"))).toBe(6);
        msg(await receive("manager1", o.id, [{ line: a.id, qty: 1 }], `r3-${runId}`, o.version + 2), "22023", /received/i);
      });
      it("a refused line writes nothing for the other lines (one transaction)", async () => {
        const o = await sentOrder([{ vi: vid("A"), qty: 1 }, { vi: vid("C"), qty: 1 }]);
        const [a, c] = [await lineFor(o.id, vid("A")), await lineFor(o.id, vid("C"))];
        const before = { qty: await qtyOf(vid("A")), n: (await movements(vid("A"))).length };
        for (const bad of [-1, 1.5, NaN, Infinity, "1", null]) msg(await receive("supervisor1", o.id, [{ line: a.id, qty: 1 }, { line: c.id, qty: bad }], `bad-${runId}`, o.version), "22023", /quantit/i);
        for (const price of [-1, "3"]) code(await receive("supervisor1", o.id, [{ line: a.id, qty: 1, price }], `badp-${runId}`, o.version), "22023");
        const other = await sentOrder([{ vi: vid("A"), qty: 1 }]);
        for (const lines of [[], [{ line: (await linesOf(other.id))[0]!.id, qty: 1 }], [{ line: a.id, qty: 1 }, { line: a.id, qty: 1 }], [{ line: a.id, qty: 1, extra: 1 }], "x"]) code(await receive("supervisor1", o.id, lines, `badl-${runId}`, o.version), "22023");
        for (const key of ["", "   ", "k".repeat(201)]) code(await receive("supervisor1", o.id, [{ line: a.id, qty: 1 }], key, o.version), "22023");
        code(await receive("supervisor1", o.id, [{ line: a.id, qty: 1 }], `badn-${runId}`, o.version, "x".repeat(1001)), "22023");
        expect({ qty: await qtyOf(vid("A")), n: (await movements(vid("A"))).length }).toEqual(before);
        expect(await receiptsOf(o.id)).toEqual([]);
        expect(await orderRow(o.id)).toMatchObject({ status: "sent", version: o.version });
      });
      it("a draft can't be received", async () => {
        const id = val(await create("supervisor1")) as string;
        const v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1 }], 1)) as number;
        msg(await receive("supervisor1", id, [{ line: (await linesOf(id))[0]!.id, qty: 1 }], `draft-${runId}`, v), "22023", /sent/i);
      });
      it("close sets a part-received order to received and records who closed it; only a part-received order can be closed", async () => {
        const o = await sentOrder([{ vi: vid("A"), qty: 2 }]);
        msg(await close("supervisor1", o.id, o.version), "22023", /part/i);
        ok(await receive("supervisor1", o.id, [{ line: (await linesOf(o.id))[0]!.id, qty: 1 }], `cl-${runId}`, o.version));
        code(await close("supervisor1", o.id, o.version), "BB409");
        expect(val(await close("manager1", o.id, o.version + 1))).toBe(o.version + 2);
        expect(await orderRow(o.id)).toMatchObject({ status: "received", closed_by: userIds.get("manager1"), closed_by_email: "manager1@backbar-test.invalid" });
        code(await close("manager1", o.id, o.version + 2), "22023");
      });
      it("two people receiving the same order at once: one receipt, one BB409, stock rises once", async () => {
        const o = await sentOrder([{ vi: vid("P"), qty: 4 }]);
        const line = (await linesOf(o.id))[0]!.id;
        const before = { qty: await qtyOf(vid("P")), n: (await movements(vid("P"))).length };
        const rs = await Promise.all([receive("manager1", o.id, [{ line, qty: 4 }], `par-a-${runId}`, o.version), receive("supervisor1", o.id, [{ line, qty: 4 }], `par-b-${runId}`, o.version)]);
        expect(rs.filter((r) => !r.error)).toHaveLength(1);
        const failed = rs.filter((r) => r.error);
        expect(failed).toHaveLength(1);
        code(failed[0]!, "BB409");
        expect(await receiptsOf(o.id)).toHaveLength(1);
        expect(await qtyOf(vid("P"))).toBe(before.qty! + 4);
        expect((await movements(vid("P"))).length).toBe(before.n + 1);
      });
      it("a double-clicked or retried delivery with the same client key: stock rises once and the same receipt comes back", async () => {
        const o = await sentOrder([{ vi: vid("Q"), qty: 2 }]);
        const line = (await linesOf(o.id))[0]!.id;
        const before = { qty: await qtyOf(vid("Q")), n: (await movements(vid("Q"))).length };
        const key = `dbl-${runId}`;
        const rs = await Promise.all([receive("supervisor1", o.id, [{ line, qty: 2 }], key, o.version), receive("supervisor1", o.id, [{ line, qty: 2 }], key, o.version)]);
        for (const r of rs) ok(r);
        expect(rs[0]!.data).toBe(rs[1]!.data);
        // A later retry, still carrying the old version, gets the same receipt rather than a conflict.
        expect(val(await receive("supervisor1", o.id, [{ line, qty: 2 }], key, o.version))).toBe(rs[0]!.data);
        expect(await receiptsOf(o.id)).toHaveLength(1);
        expect(await qtyOf(vid("Q"))).toBe(before.qty! + 2);
        expect((await movements(vid("Q"))).length).toBe(before.n + 1);
        expect((await orderRow(o.id)).version).toBe(o.version + 1);
      });
    });

    describe("order line unit (Ruling 25)", () => {
      it("an order line keeps the item's unit as it was when the line was added", async () => {
        const u = await makeItem("U", 1, 2);
        const id = val(await create("supervisor1")) as string;
        ok(await setLines("supervisor1", id, [{ vi: u, qty: 1 }], 1));
        expect((await lineFor(id, u)).unit).toBe("700ml");
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: u, _fields: { unit: "6x700ml" } }));
        expect((await lineFor(id, u)).unit).toBe("700ml");
        ok(await cancel("supervisor1", id, 2));
      });
    });

    describe("request lines (Ruling 2)", () => {
      it("Ruling 23: two approved lines for one item go on one order line; send, cancel and receive move both", async () => {
        const rq = await makeRequest([{ vi: vid("A") }, { vi: vid("A") }]);
        const [l1, l2] = rq.lines as [string, string];
        const id = val(await create("supervisor1")) as string;
        let v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 4, request_lines: [l1, l2] }], 1)) as number;
        const line = await lineFor(id, vid("A"));
        expect([(await reqLine(l1)).order_line_id, (await reqLine(l2)).order_line_id]).toEqual([line.id, line.id]);
        await linksAgree(id, rq.lines);
        v = val(await send("supervisor1", id, v)) as number;
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["ordered", "ordered"]);
        ok(await cancel("supervisor1", id, v));
        expect([await reqLine(l1), await reqLine(l2)]).toEqual([{ status: "approved", order_line_id: null }, { status: "approved", order_line_id: null }]);
        // On a new order (the single request_line and the list together), received in full: both received and the request fulfilled.
        const o = await sentOrder([{ vi: vid("A"), qty: 4, request_line: l1, request_lines: [l2] }]);
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["ordered", "ordered"]);
        const ol = await lineFor(o.id, vid("A"));
        ok(await receive("supervisor1", o.id, [{ line: ol.id, qty: 4 }], `r23-${runId}`, o.version));
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["received", "received"]);
        expect(await reqStatus(rq.id)).toBe("fulfilled");
        await linksAgree(o.id, rq.lines);
      });
      it("Ruling 23: request_lines must be a list of ids, each named once", async () => {
        const rq = await makeRequest([{ vi: vid("A") }]);
        const [l1] = rq.lines as [string];
        const id = val(await create("supervisor1")) as string;
        for (const bad of [{ request_lines: l1 }, { request_lines: [l1, l1] }, { request_line: l1, request_lines: [l1] }, { request_lines: ["nope"] }, { request_lines: [5] }]) code(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1, ...bad }], 1), "22023");
        expect(await linesOf(id)).toEqual([]);
        expect(await reqLine(l1)).toEqual({ status: "approved", order_line_id: null });
        ok(await cancel("supervisor1", id, 1));
      });
      it("set links both ways, replace unlinks dropped lines, send marks them ordered, cancel returns them to approved and clears both links", async () => {
        const rq = await makeRequest([{ vi: vid("A") }, { vi: vid("X") }]);
        const [l1, l2] = rq.lines as [string, string];
        const id = val(await create("supervisor1")) as string;
        let v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 2, request_line: l1 }, { vi: vid("X"), qty: 2, request_line: l2 }], 1)) as number;
        await linksAgree(id, rq.lines);
        expect(await reqLine(l1)).toEqual({ status: "approved", order_line_id: (await lineFor(id, vid("A"))).id });
        expect((await reqLine(l2)).order_line_id).toBe((await lineFor(id, vid("X"))).id);
        // Replace: l2 dropped, l1 relinked to the new line. No raw 23503.
        v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 3, request_line: l1 }], v)) as number;
        await linksAgree(id, rq.lines);
        expect(await reqLine(l2)).toEqual({ status: "approved", order_line_id: null });
        expect((await reqLine(l1)).order_line_id).toBe((await lineFor(id, vid("A"))).id);
        // Replace again with no request link: l1 unlinked too.
        v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 3 }], v)) as number;
        expect(await reqLine(l1)).toEqual({ status: "approved", order_line_id: null });
        v = val(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 3, request_line: l1 }], v)) as number;
        v = val(await send("supervisor1", id, v)) as number;
        expect((await reqLine(l1)).status).toBe("ordered");
        await linksAgree(id, rq.lines);
        ok(await cancel("supervisor1", id, v));
        expect(await reqLine(l1)).toEqual({ status: "approved", order_line_id: null });
        expect(await linesOf(id)).toHaveLength(1);
        await linksAgree(id, rq.lines);
      });
      it("only an approved, unlinked request line of this venue, for the same item, may be linked", async () => {
        const rq = await makeRequest([{ vi: vid("A"), status: "pending" }, { vi: vid("A"), status: "rejected" }, { vi: vid("X") }, { vi: viOf("one", "Inv Counter") }]);
        const [pending, rejected, approved, otherSupplier] = rq.lines as [string, string, string, string];
        const id = val(await create("supervisor1")) as string;
        for (const rl of [pending, rejected, crypto.randomUUID()]) msg(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1, request_line: rl }], 1), "22023", /request/i);
        msg(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1, request_line: approved }], 1), "22023", /request/i); // a different item
        code(await setLines("supervisor1", id, [{ vi: viOf("one", "Inv Counter"), qty: 1, request_line: otherSupplier }], 1), "22023"); // item on another supplier
        code(await setLines("supervisor1", id, [{ vi: vid("A"), qty: 1, request_line: "nope" }], 1), "22023");
        code(await setLines("supervisor1", id, [{ vi: vid("X"), qty: 1, request_line: approved }, { vi: vid("A"), qty: 1, request_line: approved }], 1), "22023");
        expect(await linesOf(id)).toEqual([]);
        // Already on another order.
        ok(await setLines("supervisor1", id, [{ vi: vid("X"), qty: 1, request_line: approved }], 1));
        const other = val(await create("supervisor1")) as string;
        msg(await setLines("supervisor1", other, [{ vi: vid("X"), qty: 1, request_line: approved }], 1), "22023", /another order/i);
        await linksAgree(id, rq.lines);
        ok(await cancel("supervisor1", id, 2));
      });
      it("receiving marks fully received lines received; closing marks the rest; the request is fulfilled once every orderable line is received or rejected", async () => {
        const rq = await makeRequest([{ vi: vid("A") }, { vi: vid("X") }, { vi: null, status: "pending" }, { vi: vid("C"), status: "rejected" }]);
        const [l1, l2] = rq.lines as [string, string];
        const o = await sentOrder([{ vi: vid("A"), qty: 2, request_line: l1 }, { vi: vid("X"), qty: 2, request_line: l2 }]);
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["ordered", "ordered"]);
        const [a, x] = [await lineFor(o.id, vid("A")), await lineFor(o.id, vid("X"))];
        ok(await receive("supervisor1", o.id, [{ line: a.id, qty: 2 }, { line: x.id, qty: 1 }], `rq-${runId}`, o.version));
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["received", "ordered"]);
        expect(await reqStatus(rq.id)).toBe("in_progress");
        ok(await close("supervisor1", o.id, o.version + 1));
        expect([(await reqLine(l1)).status, (await reqLine(l2)).status]).toEqual(["received", "received"]);
        expect(await reqStatus(rq.id)).toBe("fulfilled");
        await linksAgree(o.id, rq.lines);
      });
      it("a request with an orderable line still pending is not fulfilled", async () => {
        const rq = await makeRequest([{ vi: vid("A") }, { vi: vid("X"), status: "pending" }]);
        const o = await sentOrder([{ vi: vid("A"), qty: 1, request_line: rq.lines[0]! }]);
        ok(await receive("supervisor1", o.id, [{ line: (await linesOf(o.id))[0]!.id, qty: 1 }], `rqp-${runId}`, o.version));
        expect((await reqLine(rq.lines[0]!)).status).toBe("received");
        expect(await reqStatus(rq.id)).toBe("in_progress");
      });
    });
  });

  // Migration 0021: requests are sent through submit_venue_request (venue, name and email from the session) and reviewed line by line through review_request_line.
  describe("requests and request lines", () => {
    const msg = (r: Result, c: string, re: RegExp) => {
      code(r, c);
      expect(r.error?.message).toMatch(re);
    };
    let keySeq = 0;
    const newKey = () => `pur-sub-${runId}-${keySeq++}`;
    type Item = { kind: string; id: string; name: string; qty: number; detail?: string | null; item_name?: string | null };
    const gin: Item = { kind: "ingredient", id: "Inv Gin", name: "Inv Gin", qty: 2, detail: "Spirit · 700ml", item_name: "Inv Gin" };
    const rum: Item = { kind: "ingredient", id: "Inv Rum", name: "Inv Rum", qty: 1, detail: "Spirit · 700ml", item_name: "Inv Rum" };
    const sour: Item = { kind: "cocktail", id: "test-sour", name: "Test Sour", qty: 1, detail: "Test Menu · Coupe", item_name: null };
    const submit = (k: string, items: unknown, clientKey = newKey(), notes: string | null = "") => db(k).rpc("submit_venue_request", { _items: items, _notes: notes, _client_key: clientKey });
    const review = (k: string, line: string, approve: boolean | null, quantity: number | string | null = null, reason: string | null = null) => db(k).rpc("review_request_line", { _line: line, _approve: approve, _quantity: quantity, _reason: reason });
    const requestRow = async (id: string) => must(await service().from("venue_requests").select("*").eq("id", id).single(), "request");
    const requestByKey = async (clientKey: string) => must(await service().from("venue_requests").select("id").eq("client_key", clientKey), "requests");
    const linesOfRequest = async (id: string) => must(await service().from("venue_request_lines").select("*").eq("request_id", id).order("created_at").order("id"), "request lines");
    const lineRow = async (id: string) => must(await service().from("venue_request_lines").select("*").eq("id", id).single(), "request line");
    // A request at Test One from bartender1 with these items; returns its id and its lines in the order sent.
    const sent = async (items: Item[], k = "bartender1") => {
      const r = await submit(k, items);
      ok(r);
      const id = r.data as string;
      const lines = await linesOfRequest(id);
      return { id, lines: items.map((it) => lines.find((l) => l.name === it.name)!.id as string) };
    };

    describe("submit_venue_request", () => {
      it("a Bartender's request takes the venue, venue name, user and email from the session, and makes one line per item", async () => {
        const clientKey = newKey();
        const r = await submit("bartender1", [gin, sour], clientKey, "  for Friday  ");
        ok(r);
        const row = await requestRow(r.data as string);
        expect(row).toMatchObject({ venue_id: venueId.one, venue_name: venueNames.one, user_id: userIds.get("bartender1"), user_email: "bartender1@backbar-test.invalid", status: "submitted", notes: "for Friday", client_key: clientKey });
        // The items copy is kept as sent, without the matching hint.
        expect(row.items).toEqual([
          { kind: "ingredient", id: "Inv Gin", name: "Inv Gin", qty: 2, detail: "Spirit · 700ml" },
          { kind: "cocktail", id: "test-sour", name: "Test Sour", qty: 1, detail: "Test Menu · Coupe" },
        ]);
        const lines = await linesOfRequest(row.id);
        expect(lines.map((l) => [l.kind, l.name, l.venue_ingredient_id, l.qty_requested, l.qty_approved, l.status, l.venue_id, l.reviewed_at, l.order_line_id]).sort()).toEqual([
          ["cocktail", "Test Sour", null, 1, null, "pending", venueId.one, null, null],
          ["ingredient", "Inv Gin", viOf("one", "Inv Gin"), 2, null, "pending", venueId.one, null, null],
        ].sort());
      });
      it("Ruling 21: lines keep the basket's item order in position", async () => {
        const r = await submit("bartender1", [sour, rum, gin]);
        ok(r);
        expect(must(await service().from("venue_request_lines").select("name, position").eq("request_id", r.data as string).order("position"), "lines")).toEqual([
          { name: "Test Sour", position: 1 }, { name: "Inv Rum", position: 2 }, { name: "Inv Gin", position: 3 },
        ]);
      });
      it.each(["manager1", "supervisor1"])("%s can send a request for their own venue", async (k) => {
        const r = await submit(k, [gin]);
        ok(r);
        expect(await requestRow(r.data as string)).toMatchObject({ venue_id: venueId.one, user_id: userIds.get(k) });
      });
      it("another venue's id, name or email in the payload can't change where the request goes or who sent it", async () => {
        const clientKey = newKey();
        // There is no venue, name or email parameter at all.
        code(await db("bartender1").rpc("submit_venue_request", { _items: [gin], _notes: "", _client_key: clientKey, _venue: venueId.two, _venue_name: venueNames.two, _email: "manager2@backbar-test.invalid" }), "PGRST202");
        // Extra keys on an item are refused rather than stored.
        msg(await submit("bartender1", [{ ...gin, venue_id: venueId.two, venue_name: venueNames.two, user_email: "manager2@backbar-test.invalid" }], clientKey), "22023", /item/i);
        expect(await requestByKey(clientKey)).toEqual([]);
        const r = await submit("bartender2", [{ ...gin, item_name: "Inv Tequila" }], clientKey);
        ok(r);
        expect(await requestRow(r.data as string)).toMatchObject({ venue_id: venueId.two, venue_name: venueNames.two, user_id: userIds.get("bartender2"), user_email: "bartender2@backbar-test.invalid" });
        expect((await linesOfRequest(r.data as string))[0]!.venue_ingredient_id).toBe(viOf("two", "Inv Tequila"));
      });
      it.each(["viewer1", "viewer2"])("%s is refused and nothing is saved", async (k) => {
        const clientKey = newKey();
        code(await submit(k, [gin], clientKey), RLS);
        expect(await requestByKey(clientKey)).toEqual([]);
      });
      it.each(["admin", "manager0", "manager3", "bartender3"])("%s has no active venue and is refused", async (k) => {
        const clientKey = newKey();
        msg(await submit(k, [gin], clientKey), "22023", /isn't linked to an active venue/);
        expect(await requestByKey(clientKey)).toEqual([]);
      });
      it("a cocktail line and a line matching nothing on the venue's list become note-only lines with no item", async () => {
        const { lines } = await sent([
          { ...sour, item_name: "Inv Gin" }, // a cocktail never links, whatever it names
          { kind: "ingredient", id: "Mystery Syrup", name: "Mystery Syrup", qty: 1, detail: null, item_name: "Mystery Syrup" },
          { kind: "ingredient", id: "Inv Tequila", name: "Inv Tequila", qty: 1, item_name: "Inv Tequila" }, // only Test Two holds it
          { kind: "wine", id: "test-white", name: "Test White, Test Cellars", qty: 1, item_name: null }, // a wine with no stock item
        ]);
        for (const l of lines) expect((await lineRow(l)).venue_ingredient_id, l).toBeNull();
      });
      it("names match the venue's active items ignoring case and spacing", async () => {
        const { lines } = await sent([{ kind: "ingredient", id: "x", name: "Rum, loosely named", qty: 1, item_name: "  inv   RUM " }]);
        expect((await lineRow(lines[0]!)).venue_ingredient_id).toBe(viOf("one", "Inv Rum"));
      });
      it("an item removed from the venue's list is not matched", async () => {
        const name = `req sub ${runId} removed`;
        const r = await db("manager1").rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: name, _category: "Spirit", _product: null, _unit: "700ml", _note: null, _quantity: 1 });
        ok(r);
        ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: r.data }));
        const { lines } = await sent([{ kind: "ingredient", id: name, name, qty: 1, item_name: name }]);
        expect((await lineRow(lines[0]!)).venue_ingredient_id).toBeNull();
      });
      it("a wine line links to the item named by its stock item", async () => {
        const r = await submit("bartender2", [{ kind: "wine", id: "test-red-two", name: "Test Red, Test Cellars", qty: 3, detail: "Stock wines · Testshire, UK", item_name: "Test Red Two" }]);
        ok(r);
        const [line] = await linesOfRequest(r.data as string);
        expect(line).toMatchObject({ kind: "wine", name: "Test Red, Test Cellars", venue_ingredient_id: viOf("two", "Test Red Two"), qty_requested: 3, venue_id: venueId.two });
      });
      it("the same client key twice gives one request with one set of lines", async () => {
        const clientKey = newKey();
        const first = await submit("supervisor1", [gin, sour], clientKey);
        ok(first);
        const again = await submit("supervisor1", [gin, sour], clientKey);
        ok(again);
        expect(again.data).toBe(first.data);
        expect(await requestByKey(clientKey)).toHaveLength(1);
        expect(await linesOfRequest(first.data as string)).toHaveLength(2);
      });
      it("someone else's client key is refused, not handed back", async () => {
        const clientKey = newKey();
        ok(await submit("supervisor1", [gin], clientKey));
        code(await submit("bartender2", [gin], clientKey), "22023");
        expect(await requestByKey(clientKey)).toHaveLength(1);
      });
      it("bad baskets are refused and nothing is saved", async () => {
        const bad: [unknown, RegExp][] = [
          [[], /empty/i],
          ["nope", /basket/i],
          [[{ ...gin, qty: 0 }], /between 1 and 999/],
          [[{ ...gin, qty: 1000 }], /between 1 and 999/],
          [[{ ...gin, qty: 1.5 }], /between 1 and 999/],
          [[{ ...gin, qty: "2" }], /between 1 and 999/],
          [[{ ...gin, kind: "garnish" }], /item/i],
          [[{ ...gin, name: "  " }], /name/i],
          [[{ ...gin, name: "x".repeat(201) }], /too long/i],
          [[{ ...gin, detail: "x".repeat(1001) }], /too long/i],
          [[{ ...gin, item_name: 5 }], /item/i],
        ];
        for (const [items, re] of bad) {
          const clientKey = newKey();
          msg(await submit("bartender1", items, clientKey), "22023", re);
          expect(await requestByKey(clientKey), JSON.stringify(items)).toEqual([]);
        }
        const clientKey = newKey();
        msg(await submit("bartender1", [gin], clientKey, "x".repeat(2001)), "22023", /too long/i);
        expect(await requestByKey(clientKey)).toEqual([]);
        code(await submit("bartender1", [gin], "  "), "22023");
      });
    });

    describe("direct writes to venue_requests", () => {
      it.each(["admin", "manager1", "supervisor1", "bartender1", "viewer1", "manager2"])("%s cannot insert, update or delete a request directly", async (k) => {
        const clientKey = newKey();
        insertDenied(await db(k).from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: userIds.get(k), notes: "", items: [], client_key: clientKey }));
        expect(await requestByKey(clientKey)).toEqual([]);
        const before = must(await service().from("venue_requests").select("*").eq("client_key", "rbac-seed-one").single(), "seed request");
        blocked(await db(k).from("venue_requests").update({ status: "fulfilled", notes: "tampered" }).eq("id", before.id).select());
        blocked(await db(k).from("venue_requests").delete().eq("id", before.id).select());
        expect(must(await service().from("venue_requests").select("*").eq("id", before.id).single(), "seed request")).toEqual(before);
      });
    });

    describe("review_request_line", () => {
      it("approving keeps the asked quantity, records the reviewer and moves the request to in progress", async () => {
        const rq = await sent([gin, rum]);
        ok(await review("supervisor1", rq.lines[0]!, true));
        const l = await lineRow(rq.lines[0]!);
        expect(l).toMatchObject({ status: "approved", qty_requested: 2, qty_approved: 2, reviewed_by: userIds.get("supervisor1"), reviewer_email: "supervisor1@backbar-test.invalid", reason: null, order_line_id: null });
        expect(l.reviewed_at).not.toBeNull();
        expect((await requestRow(rq.id)).status).toBe("in_progress");
        expect((await lineRow(rq.lines[1]!)).status).toBe("pending");
      });
      it("amending changes the approved quantity only", async () => {
        const rq = await sent([gin]);
        const before = await lineRow(rq.lines[0]!);
        ok(await review("manager1", rq.lines[0]!, true, 5, "two cases"));
        const after = await lineRow(rq.lines[0]!);
        expect(after).toMatchObject({ status: "approved", qty_requested: 2, qty_approved: 5, reason: "two cases", reviewed_by: userIds.get("manager1") });
        const decision = ["status", "qty_approved", "reason", "reviewed_by", "reviewer_email", "reviewed_at"];
        const rest = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([c]) => !decision.includes(c)));
        expect(rest(after)).toEqual(rest(before));
      });
      it("an amended quantity must be a whole number above zero", async () => {
        const rq = await sent([gin]);
        for (const q of [0, -1, 1.5, "NaN", "Infinity", "-Infinity"]) msg(await review("manager1", rq.lines[0]!, true, q), "22023", /whole number/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
        expect((await requestRow(rq.id)).status).toBe("submitted");
      });
      it("an amended quantity above 999 (the basket's limit) is refused", async () => {
        const rq = await sent([gin]);
        msg(await review("manager1", rq.lines[0]!, true, 1000), "22023", /between 1 and 999/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
        ok(await review("manager1", rq.lines[0]!, true, 999));
        expect((await lineRow(rq.lines[0]!)).qty_approved).toBe(999);
      });
      it("a blank or whitespace reason is stored as null", async () => {
        const rq = await sent([gin, rum]);
        ok(await review("manager1", rq.lines[0]!, false, null, "   "));
        ok(await review("manager1", rq.lines[1]!, true, null, ""));
        expect([(await lineRow(rq.lines[0]!)).reason, (await lineRow(rq.lines[1]!)).reason]).toEqual([null, null]);
      });
      it("a line whose item has since been removed can't be approved, only rejected", async () => {
        const name = `req pur ${runId} removed item`;
        const add = await db("manager1").rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: name, _category: "Spirit", _product: null, _unit: "700ml", _note: null, _quantity: 1 });
        ok(add);
        const rq = await sent([{ kind: "ingredient", id: name, name, qty: 1, detail: null, item_name: name }]);
        expect((await lineRow(rq.lines[0]!)).venue_ingredient_id).toBe(add.data);
        ok(await db("manager1").rpc("remove_venue_ingredient", { _vi: add.data }));
        msg(await review("manager1", rq.lines[0]!, true), "22023", /restore it first/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
        ok(await review("manager1", rq.lines[0]!, false));
      });
      it("Ruling 16: a request of notes only is not fulfilled while any of its lines is pending", async () => {
        const rq = await sent([sour, { ...sour, id: "test-other", name: "Test Other" }]);
        ok(await review("manager1", rq.lines[0]!, false));
        expect((await requestRow(rq.id)).status).toBe("in_progress");
        ok(await review("manager1", rq.lines[1]!, false));
        expect((await requestRow(rq.id)).status).toBe("fulfilled");
      });
      it("rejecting records the reason and no approved quantity", async () => {
        const rq = await sent([gin, rum]);
        ok(await review("manager1", rq.lines[0]!, false, null, "we have plenty"));
        expect(await lineRow(rq.lines[0]!)).toMatchObject({ status: "rejected", qty_approved: null, reason: "we have plenty", reviewed_by: userIds.get("manager1") });
        expect((await requestRow(rq.id)).status).toBe("in_progress");
      });
      it("a reason over 1000 characters is refused", async () => {
        const rq = await sent([gin]);
        msg(await review("manager1", rq.lines[0]!, false, null, "x".repeat(1001)), "22023", /too long/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
      });
      it("a note-only line can't be approved, only rejected", async () => {
        const rq = await sent([sour, gin]);
        msg(await review("manager1", rq.lines[0]!, true), "22023", /can't be approved/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
        expect((await requestRow(rq.id)).status).toBe("submitted");
        ok(await review("manager1", rq.lines[0]!, false));
        expect(await lineRow(rq.lines[0]!)).toMatchObject({ status: "rejected", reason: null });
      });
      it("a reviewed line can't be reviewed again", async () => {
        const rq = await sent([gin, rum]);
        ok(await review("manager1", rq.lines[0]!, true));
        ok(await review("manager1", rq.lines[1]!, false));
        for (const [l, a] of [[rq.lines[0]!, false], [rq.lines[0]!, true], [rq.lines[1]!, true]] as const) msg(await review("supervisor1", l, a), "22023", /already been reviewed/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("approved");
        expect((await lineRow(rq.lines[1]!)).status).toBe("rejected");
      });
      it("a line already on an order can't be reviewed", async () => {
        const before = await lineRow(fixture.one.venue_request_lines);
        expect(before.order_line_id).not.toBeNull();
        for (const a of [true, false]) msg(await review("manager1", fixture.one.venue_request_lines, a), "22023", /on an order/i);
        expect(await lineRow(fixture.one.venue_request_lines)).toEqual(before);
      });
      it("a choice of approve or reject is needed", async () => {
        const rq = await sent([gin]);
        msg(await review("manager1", rq.lines[0]!, null), "22023", /approve or reject/i);
      });
      it("a line of a cancelled request can't be reviewed", async () => {
        const rq = await sent([gin]);
        must(await service().from("venue_requests").update({ status: "cancelled" }).eq("id", rq.id).select("id"), "cancel");
        msg(await review("manager1", rq.lines[0]!, true), "22023", /cancelled/i);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
      });
      it("rejecting the last open orderable line makes the request fulfilled; a pending note line doesn't hold it open", async () => {
        const rq = await sent([gin, rum, sour]);
        ok(await review("manager1", rq.lines[0]!, false));
        expect((await requestRow(rq.id)).status).toBe("in_progress");
        ok(await review("manager1", rq.lines[1]!, false));
        expect((await requestRow(rq.id)).status).toBe("fulfilled");
        expect((await lineRow(rq.lines[2]!)).status).toBe("pending");
      });
      it("a request with an approved line not yet received is not fulfilled by rejecting the rest", async () => {
        const rq = await sent([gin, rum]);
        ok(await review("manager1", rq.lines[0]!, true));
        ok(await review("manager1", rq.lines[1]!, false));
        expect((await requestRow(rq.id)).status).toBe("in_progress");
      });
      it.each(["bartender1", "viewer1"])("%s can't review a line at their own venue", async (k) => {
        const rq = await sent([gin]);
        code(await review(k, rq.lines[0]!, true), RLS);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
      });
      it.each(["manager2", "supervisor2", "manager3", "manager0"])("%s (another venue, or none) can't review Test One's line", async (k) => {
        const rq = await sent([gin]);
        code(await review(k, rq.lines[0]!, true), RLS);
        code(await review(k, rq.lines[0]!, false), RLS);
        expect((await lineRow(rq.lines[0]!)).status).toBe("pending");
        expect((await requestRow(rq.id)).status).toBe("submitted");
      });
      // Head office (0033): the Super Admin and the User Admin review at every venue, recorded as themselves. This reverses the old "Super Admin read-only" rule.
      it.each([["admin", "one"], ["admin", "two"], ["useradmin", "one"], ["useradmin", "two"]] as const)("%s approves (amended) and rejects lines at Test %s", async (k, v) => {
        const tequila: Item = { ...gin, name: "Inv Tequila", id: "Inv Tequila", item_name: "Inv Tequila" };
        const bartender = v === "one" ? "bartender1" : "bartender2";
        const rq = await sent(v === "one" ? [gin, rum] : [tequila, sour], bartender);
        ok(await review(k, rq.lines[0]!, true, 7));
        expect(await lineRow(rq.lines[0]!)).toMatchObject({ status: "approved", qty_approved: 7, reviewed_by: userIds.get(k), reviewer_email: `${k}@backbar-test.invalid`, venue_id: venueId[v] });
        ok(await review(k, rq.lines[1]!, false, null, "not this week"));
        expect(await lineRow(rq.lines[1]!)).toMatchObject({ status: "rejected", reason: "not this week", reviewer_email: `${k}@backbar-test.invalid` });
        expect((await requestRow(rq.id)).status).toBe("in_progress");
        msg(await review(k, (await sent([v === "one" ? gin : tequila], bartender)).lines[0]!, true, 1000), "22023", /between 1 and 999/);
      });
      it("an unknown line looks the same as a forbidden one", async () => {
        code(await review("manager1", crypto.randomUUID(), true), RLS);
      });
      it("an approved line can then go on an order", async () => {
        const rq = await sent([gin]);
        ok(await review("supervisor1", rq.lines[0]!, true, 3));
        const order = await db("supervisor1").rpc("create_purchase_order", { _venue: venueId.one, _supplier: supplierId.get("a1"), _notes: null });
        ok(order);
        ok(await db("supervisor1").rpc("set_order_lines", { _order: order.data, _lines: [{ vi: viOf("one", "Inv Gin"), qty: 3, request_line: rq.lines[0] }], _version: 1 }));
        expect((await lineRow(rq.lines[0]!)).order_line_id).not.toBeNull();
        ok(await db("supervisor1").rpc("cancel_purchase_order", { _order: order.data, _version: 2 }));
        expect(await lineRow(rq.lines[0]!)).toMatchObject({ status: "approved", order_line_id: null });
      });
    });
  });

  // Head office (0033): a supply request sent for a chosen venue, and the User Admin's full purchasing, stock counts and pars at any venue.
  // Everything made here is at Test One ("req pur ua ..."); at Test Two only requests are sent, which never change its stock list.
  describe("head office", () => {
    const msg = (r: Result, c: string, re: RegExp) => {
      code(r, c);
      expect(r.error?.message).toMatch(re);
    };
    let keySeq = 0;
    const newKey = () => `pur-ho-${runId}-${keySeq++}`;
    const gin = { kind: "ingredient", id: "Inv Gin", name: "Inv Gin", qty: 2, detail: "Spirit · 700ml", item_name: "Inv Gin" };
    const tequila = { kind: "ingredient", id: "Inv Tequila", name: "Inv Tequila", qty: 1, detail: "Spirit · 700ml", item_name: "Inv Tequila" };
    const submitFor = (k: string, items: unknown, venue: string | null, clientKey = newKey()) => db(k).rpc("submit_venue_request", { _items: items, _notes: "head office", _client_key: clientKey, _venue: venue });
    const requestByKey = async (clientKey: string) => must(await service().from("venue_requests").select("*").eq("client_key", clientKey), "requests");

    describe("submit_venue_request for a chosen venue", () => {
      it.each([["admin", "one", gin], ["admin", "two", tequila], ["useradmin", "one", gin], ["useradmin", "two", tequila]] as const)("%s sends a request for Test %s, recorded under the sender", async (k, v, item) => {
        const clientKey = newKey();
        const r = await submitFor(k, [item], venueId[v], clientKey);
        ok(r);
        const [row] = await requestByKey(clientKey);
        expect(row).toMatchObject({ id: r.data, venue_id: venueId[v], venue_name: venueNames[v], user_id: userIds.get(k), user_email: `${k}@backbar-test.invalid`, status: "submitted", notes: "head office" });
        const lines = must(await service().from("venue_request_lines").select("id, venue_id, name, venue_ingredient_id, status").eq("request_id", row.id), "lines");
        expect(lines.map(({ id: _id, ...l }) => l)).toEqual([{ venue_id: venueId[v], name: item.name, venue_ingredient_id: viOf(v, item.name), status: "pending" }]);
        // The same approval flow: that venue's manager reviews it, and the other venue's can't.
        code(await db(v === "one" ? "manager2" : "manager1").rpc("review_request_line", { _line: lines[0]!.id, _approve: true, _quantity: null, _reason: null }), RLS);
        ok(await db(managerOf[v]).rpc("review_request_line", { _line: lines[0]!.id, _approve: true, _quantity: null, _reason: null }));
      });
      it.each(["admin", "useradmin"])("%s must name an active venue", async (k) => {
        const a = newKey(), b = newKey(), c = newKey();
        msg(await submitFor(k, [gin], null, a), "22023", /Choose the venue/);
        msg(await submitFor(k, [gin], venueId.three, b), "22023", /isn't active/);
        msg(await submitFor(k, [gin], crypto.randomUUID(), c), "22023", /isn't active/);
        for (const x of [a, b, c]) expect(await requestByKey(x)).toEqual([]);
      });
      it.each(["manager1", "supervisor1", "bartender1"])("%s can't send for another venue; naming their own is the same as naming none", async (k) => {
        const other = newKey();
        code(await submitFor(k, [gin], venueId.two, other), RLS);
        code(await submitFor(k, [gin], venueId.three, other), RLS);
        expect(await requestByKey(other)).toEqual([]);
        const own = newKey();
        ok(await submitFor(k, [gin], venueId.one, own));
        expect((await requestByKey(own))[0]).toMatchObject({ venue_id: venueId.one, user_id: userIds.get(k) });
      });
      it.each(["viewer1", "manager0", "bartender3"])("%s is still refused, whatever venue it names", async (k) => {
        const clientKey = newKey();
        const r = await submitFor(k, [gin], venueId.one, clientKey);
        expect(["42501", "22023"]).toContain(r.error?.code);
        expect(await requestByKey(clientKey)).toEqual([]);
      });
    });

    describe("the User Admin's purchasing, stock counts and pars", () => {
      const ua = () => db("useradmin");
      const name = `req pur ua ${runId}`;
      let item = "";
      beforeAll(async () => {
        const r = await db("manager1").rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: name, _category: "Spirit", _product: "Brand UA", _unit: "700ml", _note: null, _quantity: 2 });
        ok(r);
        item = r.data as string;
        ok(await db("manager1").rpc("update_venue_ingredient", { _vi: item, _fields: { price: 3, item_code: "PUR-UA", supplier_id: supplierId.get("a1") } }));
      });

      it("reads every venue's suppliers, account details, orders, deliveries, request lines and costs", async () => {
        const sup = must(await ua().from("suppliers").select("id"), "suppliers").map((x) => x.id);
        for (const id of supplierId.values()) expect(sup).toContain(id);
        expect(must(await ua().from("venue_suppliers").select("venue_id").eq("venue_id", venueId.one), "venue suppliers")).toHaveLength(1);
        for (const t of venueTables) for (const v of venues) expect(must(await ua().from(t).select("id").eq("id", fixture[v][t]), t), `${t} ${v}`).toHaveLength(1);
        for (const v of ["one", "two"] as const) {
          const h = firstHolding(v);
          expect(must(await ua().from("venue_ingredient_costs").select("price, item_code").eq("venue_ingredient_id", viOf(v, h.ingredient)).single(), "cost")).toEqual({ price: h.price, item_code: h.itemCode });
        }
      });

      it("creates, fills, sends and receives an order at Test One with an invoice price, recorded as itself", async () => {
        const o = await ua().rpc("create_purchase_order", { _venue: venueId.one, _supplier: supplierId.get("a1"), _notes: null });
        ok(o);
        const id = o.data as string;
        const v1 = await ua().rpc("set_order_lines", { _order: id, _lines: [{ vi: item, qty: 2 }], _version: 1 });
        ok(v1);
        const v2 = await ua().rpc("send_purchase_order", { _order: id, _version: v1.data });
        ok(v2);
        const before = must(await service().from("venue_ingredients").select("qty").eq("id", item).single(), "item").qty as number;
        const line = must(await service().from("purchase_order_lines").select("id").eq("order_id", id).single(), "line").id;
        const rc = await ua().rpc("receive_purchase_order", { _order: id, _lines: [{ line, qty: 2, price: 3.5 }], _client_key: `ua-rc-${runId}`, _version: v2.data, _note: null });
        ok(rc);
        expect(must(await service().from("purchase_orders").select("status, created_by_email, sent_by_email").eq("id", id).single(), "order")).toEqual({ status: "received", created_by_email: "useradmin@backbar-test.invalid", sent_by_email: "useradmin@backbar-test.invalid" });
        expect(must(await service().from("goods_receipts").select("received_by_email").eq("id", rc.data as string).single(), "receipt").received_by_email).toBe("useradmin@backbar-test.invalid");
        expect(must(await service().from("venue_ingredients").select("qty").eq("id", item).single(), "item").qty).toBe(before + 2);
        expect(must(await service().from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", item).single(), "price").price).toBe(3.5);
        expect(must(await ua().from("stock_movements").select("reason").eq("venue_ingredient_id", item).eq("reason", "price"), "price movements")).toHaveLength(1);
        // A draft can be cancelled too.
        const d = await ua().rpc("create_purchase_order", { _venue: venueId.one, _supplier: supplierId.get("a1"), _notes: null });
        ok(d);
        ok(await ua().rpc("cancel_purchase_order", { _order: d.data, _version: 1 }));
      });

      it("keeps the brand supplier list and a venue's account details", async () => {
        const r = await ua().rpc("save_supplier", { _id: null, _org: orgId.a, _fields: { name: `req pur ua sup ${runId}` } });
        ok(r);
        ok(await ua().rpc("save_supplier", { _id: r.data, _org: null, _fields: { phone: "000 0011" } }));
        ok(await ua().rpc("archive_supplier", { _id: r.data, _archived: true }));
        expect(must(await service().from("suppliers").select("phone, archived_at").eq("id", r.data as string).single(), "supplier").archived_at).not.toBeNull();
        const before = must(await service().from("venue_suppliers").select("contact").eq("venue_id", venueId.one).eq("supplier_id", supplierId.get("a1")!).single(), "details").contact;
        ok(await ua().rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { contact: "Pur Contact ua" } }));
        expect(must(await service().from("venue_suppliers").select("contact").eq("venue_id", venueId.one).eq("supplier_id", supplierId.get("a1")!).single(), "details").contact).toBe("Pur Contact ua");
        ok(await ua().rpc("save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: { contact: before } }));
      });

      it("counts stock, sets a minimum and a par, each recorded as itself", async () => {
        ok(await ua().rpc("adjust_stock", { _vi: item, _qty: 9, _reason: "count", _note: null, _expected: null, _check_expected: false }));
        ok(await ua().rpc("set_stock_minimum", { _vi: item, _min: 1 }));
        ok(await ua().rpc("set_stock_par", { _vi: item, _par: 6 }));
        expect(await viRow(item)).toEqual({ qty: 9, min_qty: 1, par_qty: 6 });
        const last = (await movements(item)).slice(-3);
        expect(last.map((m) => m.reason)).toEqual(["count", "minimum", "minimum"]);
        expect(last.every((m) => m.actor_email === "useradmin@backbar-test.invalid")).toBe(true);
      });

      it("is still refused catalogue prices and items, item requests and renames", async () => {
        code(await ua().rpc("update_venue_ingredient", { _vi: item, _fields: { price: 1 } }), RLS);
        code(await ua().rpc("update_venue_ingredient", { _vi: item, _fields: { supplier_id: null } }), RLS);
        code(await ua().rpc("remove_venue_ingredient", { _vi: item }), RLS);
        code(await ua().rpc("add_venue_ingredient_direct", { _venue: venueId.one, _name: `req pur ua add ${runId}`, _category: null, _product: null, _unit: null, _note: null, _quantity: 1 }), RLS);
        code(await ua().rpc("request_stock_item", { _venue: venueId.one, _name: `req pur ua ask ${runId}`, _category: null, _product: null, _unit: null, _note: null, _quantity: 1 }), RLS);
        const ingredient = must(await service().from("venue_ingredients").select("ingredient_id").eq("id", item).single(), "item").ingredient_id;
        code(await ua().rpc("update_ingredient", { _id: ingredient, _fields: { reference_price: 1 } }), RLS);
        code(await ua().rpc("rename_ingredient", { _id: ingredient, _name: `req pur ua rename ${runId}` }), RLS);
        expect(must(await service().from("venue_ingredient_costs").select("price, supplier_id").eq("venue_ingredient_id", item).single(), "cost")).toEqual({ price: 3.5, supplier_id: supplierId.get("a1") });
        blocked(await ua().from("venue_ingredients").update({ qty: 1 }).eq("id", item).select());
        blocked(await ua().from("venue_ingredient_costs").update({ price: 1 }).eq("venue_ingredient_id", item).select());
        insertDenied(await ua().from("suppliers").insert({ organisation_id: orgId.a, name: `x ua ${runId}` }));
      });
    });

    it.each(["bartender1", "viewer1"])("%s still can't review, count or order", async (k) => {
      code(await db(k).rpc("create_purchase_order", { _venue: venueId.one, _supplier: supplierId.get("a1"), _notes: null }), RLS);
      code(await db(k).rpc("set_stock_par", { _vi: viOf("one", "Inv Gin"), _par: 6 }), RLS);
      code(await db(k).rpc("review_request_line", { _line: fixture.one.venue_request_lines, _approve: true, _quantity: null, _reason: null }), RLS);
    });
  });

  describe("function grants", () => {
    const noExecute = (r: Result) => {
      expect(r.error?.code, r.error?.message).toBe(RLS);
      expect(r.error?.message).toMatch(/permission denied for function/);
    };
    const noOrder = crypto.randomUUID(); // anonymous callers are refused before the order is looked up
    const calls = (): [string, Record<string, unknown>][] => [
      ["save_supplier", { _id: null, _org: orgId.a, _fields: { name: "x" } }],
      ["archive_supplier", { _id: supplierId.get("a1"), _archived: true }],
      ["save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: {} }],
      ["set_stock_par", { _vi: viOf("one", "Inv Gin"), _par: 3 }],
      ["create_purchase_order", { _venue: venueId.one, _supplier: supplierId.get("a1"), _notes: null }],
      ["set_order_lines", { _order: noOrder, _lines: [], _version: 1 }],
      ["send_purchase_order", { _order: noOrder, _version: 1 }],
      ["cancel_purchase_order", { _order: noOrder, _version: 1 }],
      ["receive_purchase_order", { _order: noOrder, _lines: [], _client_key: "x", _version: 1, _note: null }],
      ["close_purchase_order", { _order: noOrder, _version: 1 }],
      ["submit_venue_request", { _items: [], _notes: "", _client_key: "x", _venue: null }],
      ["review_request_line", { _line: crypto.randomUUID(), _approve: true, _quantity: null, _reason: null }],
    ];
    it.each(calls().map(([fn]) => fn))("anonymous callers have no execute privilege on %s", async (fn) => {
      noExecute(await anon().rpc(fn, calls().find(([n]) => n === fn)![1]));
    });
  });
});
