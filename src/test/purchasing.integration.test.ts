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
      const line = must(await svc.from("purchase_order_lines").select("id, request_line_id").eq("order_id", existing.order_id).single(), "find order line");
      const rl = must(await svc.from("goods_receipt_lines").select("id").eq("receipt_id", existing.id).single(), "find receipt line");
      fixture[v] = { purchase_orders: existing.order_id, purchase_order_lines: line.id, goods_receipts: existing.id, goods_receipt_lines: rl.id, venue_request_lines: line.request_line_id };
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
    const line = must(await svc.from("purchase_order_lines").insert({ order_id: order.id, venue_id: venueId[v], venue_ingredient_id: item, qty_ordered: 2, expected_price: h.price, item_code: h.itemCode, request_line_id: reqLine.id }).select("id").single(), "order line");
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
    const rows = must(await svc.from("venue_ingredients").select("id, venue_id, ingredients(name)").in("venue_id", Object.values(venueId)), "venue items") as unknown as { id: string; venue_id: string; ingredients: { name: string } }[];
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
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a2"), supplier: "Inv Supplier" });
      ok(await db("manager1").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: null } }));
      expect((await costRow(rum())).supplier_id).toBeNull();
      ok(await db("admin").rpc("update_venue_ingredient", { _vi: rum(), _fields: { supplier_id: supplierId.get("a1") } }));
      expect(await costRow(rum())).toEqual({ supplier_id: supplierId.get("a1"), supplier: "Inv Supplier" });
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

  describe("function grants", () => {
    const noExecute = (r: Result) => {
      expect(r.error?.code, r.error?.message).toBe(RLS);
      expect(r.error?.message).toMatch(/permission denied for function/);
    };
    const calls = (): [string, Record<string, unknown>][] => [
      ["save_supplier", { _id: null, _org: orgId.a, _fields: { name: "x" } }],
      ["archive_supplier", { _id: supplierId.get("a1"), _archived: true }],
      ["save_venue_supplier", { _venue: venueId.one, _supplier: supplierId.get("a1"), _fields: {} }],
      ["set_stock_par", { _vi: viOf("one", "Inv Gin"), _par: 3 }],
    ];
    it.each(calls().map(([fn]) => fn))("anonymous callers have no execute privilege on %s", async (fn) => {
      noExecute(await anon().rpc(fn, calls().find(([n]) => n === fn)![1]));
    });
  });
});
