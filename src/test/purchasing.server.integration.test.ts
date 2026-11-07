// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { DENIED_MESSAGE } from "@/lib/inventory";
import { addVenueIngredientDirectAs, getCatalogueAs, getHistoryAs, setMinimumAs, updateVenueIngredientAs } from "@/lib/inventory.server";
import { londonDate } from "@/lib/compliance";
import { isOrderConflict, lineValue, tomorrowLondon, ORDER_CONFLICT_MESSAGE, spendBy } from "@/lib/purchasing";
import {
  archiveSupplierAs, cancelPurchaseOrderAs, closePurchaseOrderAs, createPurchaseOrderAs, getOnOrderAs, getOrderAs, getOrdersAs, getRequestLinesAs, getSpendAs, getSuggestionsAs, getSuppliersAs, getVenueSuppliersAs,
  receivePurchaseOrderAs, reviewRequestLineAs, saveSupplierAs, saveVenueSupplierAs, sendPurchaseOrderAs, setItemSupplierAs, setOrderLinesAs, setStockParAs,
} from "@/lib/purchasing.server";
import { stockValue } from "@/lib/stock";
import type { AuthContext } from "@/lib/users.server";
import { isTestProjectUrl, orgNames, PURCHASING_MARKERS, SEED_SUPPLIERS, SEED_VENUE_SUPPLIERS, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// The purchasing server layer (purchasing.server.ts) per role, with each role's real session. Items made here are named "req psrv ..." and stay (history is permanent);
// they are all at Test One. Nothing is ever added at Test Two.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run purchasing tests against anything but the back-bar-test project.");

const run = Date.now().toString(36);
const nm = (s: string) => `req psrv ${run} ${s}`;

describe.skipIf(!url || !key || !seed || !secret)("purchasing server layer on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
  const supplier = new Map<string, string>(); // seed key -> id
  // Built exactly as requireSupabaseAuth builds it: the caller's token on a publishable-key client, verified with getClaims.
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await clients.get(k)!.auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  const emailOf = (k: string) => testAccounts.find((a) => a.key === k)!.email;
  const fails = async (p: Promise<unknown>, message: string | RegExp) => {
    const e = await p.then(() => null, (x: unknown) => x as Error);
    expect(e, "expected a rejection").not.toBeNull();
    typeof message === "string" ? expect(e!.message).toBe(message) : expect(e!.message).toMatch(message);
  };

  // Test One items from Pur Supplier A, made here: a pack item below its minimum with a par, one below its minimum with no par, and a Not counted one with a par.
  const item = { pack: "", noPar: "", uncounted: "" };
  let orderId = "";
  let version = 0;
  let otherVenueOrder: string | null = null; // any order at Test Two (purchasing.integration's fixture), read only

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
    expect((await service().from("organisations").select("id").eq("name", orgNames.a).single()).data?.id).toBe(orgId.a);
    for (const s of SEED_SUPPLIERS) {
      const { data, error } = await service().from("suppliers").select("id").eq("organisation_id", orgId[s.org]).eq("name", s.name).single();
      if (error) throw new Error(`seed supplier ${s.name}: ${error.message}. Run scripts/seed-rbac-test.ts`);
      supplier.set(s.key, data.id);
    }
    otherVenueOrder = (await service().from("purchase_orders").select("id").eq("venue_id", venueId.two).limit(1).maybeSingle()).data?.id ?? null;

    const m = await as("manager1");
    const s = await as("supervisor1");
    item.pack = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("lager"), category: "Beer", unit: "24x330ml", quantity: 1 });
    item.noPar = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("no par"), unit: "700ml", quantity: 0 });
    item.uncounted = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("uncounted"), unit: "700ml", quantity: null });
    for (const vi of Object.values(item)) await setItemSupplierAs(m, { venueIngredientId: vi, supplierId: supplier.get("a1")! });
    await updateVenueIngredientAs(m, { venueIngredientId: item.pack, fields: { price: 0.85, item_code: `PSRV-${run}` } });
    await setMinimumAs(s, { venueIngredientId: item.pack, min: 2 });
    await setStockParAs(s, { venueIngredientId: item.pack, par: 4 });
    await setMinimumAs(s, { venueIngredientId: item.noPar, min: 2 });
    await setMinimumAs(s, { venueIngredientId: item.uncounted, min: 1 });
    await setStockParAs(s, { venueIngredientId: item.uncounted, par: 3 });
  });

  describe("catalogue supplier comes from supplier_id (Ruling 18)", () => {
    it("a Venue Manager sees the linked supplier's id and name; a Bartender sees neither", async () => {
      const row = (await getCatalogueAs(await as("manager1"), venueId.one)).find((r) => r.id === item.pack)!;
      expect(row).toMatchObject({ supplierId: supplier.get("a1"), supplier: "Pur Supplier A", itemCode: `PSRV-${run}`, price: 0.85 });
      const json = JSON.stringify(await getCatalogueAs(await as("bartender1"), venueId.one));
      expect(json).not.toMatch(/"(supplierId|supplier)"/);
      for (const mk of PURCHASING_MARKERS) expect(json).not.toContain(mk);
    });
    it("unlinking clears both; only Venue Manager and above may link", async () => {
      const m = await as("manager1");
      const vi = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("link"), quantity: 1 });
      await setItemSupplierAs(m, { venueIngredientId: vi, supplierId: supplier.get("a2")! });
      expect((await getCatalogueAs(m, venueId.one)).find((r) => r.id === vi)).toMatchObject({ supplierId: supplier.get("a2"), supplier: "Pur Supplier A Two" });
      await setItemSupplierAs(m, { venueIngredientId: vi, supplierId: null });
      expect((await getCatalogueAs(m, venueId.one)).find((r) => r.id === vi)).toMatchObject({ supplierId: null, supplier: null });
      await fails(setItemSupplierAs(await as("supervisor1"), { venueIngredientId: vi, supplierId: supplier.get("a1")! }), DENIED_MESSAGE);
      await fails(setItemSupplierAs(m, { venueIngredientId: vi, supplierId: supplier.get("b1")! }), /active supplier of this venue's organisation/);
    });
  });

  describe("Bartenders and Viewers are refused every purchasing read", () => {
    it.each(["bartender1", "viewer1", "bartender2"])("%s", async (k) => {
      const ctx = await as(k);
      const reads: (() => Promise<unknown>)[] = [
        () => getOrdersAs(ctx, { kind: "all" }), () => getOrderAs(ctx, otherVenueOrder ?? crypto.randomUUID()), () => getSuggestionsAs(ctx, { venueId: venueId.one, supplierId: supplier.get("a1")! }),
        () => getSuppliersAs(ctx), () => getVenueSuppliersAs(ctx, venueId.one), () => getOnOrderAs(ctx, venueId.one), () => getRequestLinesAs(ctx, { kind: "all" }), () => getSpendAs(ctx, { kind: "all" }),
      ];
      for (const r of reads) await fails(r(), DENIED_MESSAGE);
    });
  });

  describe("an order from suggestion to delivery, as a Supervisor", () => {
    it("suggests only the pack item, in packs (par 4 − 1 in stock); offers every item from the supplier", async () => {
      const { items, lines } = await getSuggestionsAs(await as("supervisor1"), { venueId: venueId.one, supplierId: supplier.get("a1")! });
      for (const vi of Object.values(item)) expect(items.some((i) => i.venueIngredientId === vi)).toBe(true);
      expect(items.every((i) => i.name)).toBe(true);
      const mine = lines.filter((l) => Object.values(item).includes(l.venueIngredientId));
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({ venueIngredientId: item.pack, qty: 3, suggested: 3, unit: "24x330ml", price: 0.85, itemCode: `PSRV-${run}` });
    });
    it("creates, fills and sends; what is sent is on order and no longer suggested", async () => {
      const s = await as("supervisor1");
      orderId = await createPurchaseOrderAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")!, notes: nm("order") });
      version = await setOrderLinesAs(s, { orderId, version: 1, lines: [{ venueIngredientId: item.pack, qty: 3, requestLineIds: [] }, { venueIngredientId: item.noPar, qty: 2, requestLineIds: [] }] });
      version = await sendPurchaseOrderAs(s, { orderId, version });
      const on = await getOnOrderAs(s, venueId.one);
      expect([on[item.pack], on[item.noPar], on[item.uncounted]]).toEqual([3, 2, undefined]);
      const { lines } = await getSuggestionsAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")! });
      expect(lines.some((l) => l.venueIngredientId === item.pack)).toBe(false);
    });
    it("lists the order with its expected total in packs (matching the Stock value) and the unpriced line counted", async () => {
      const o = (await getOrdersAs(await as("supervisor1"), { kind: "all" })).find((x) => x.id === orderId)!;
      expect(o).toMatchObject({ venueId: venueId.one, venueName: venueNames.one, supplierName: "Pur Supplier A", status: "sent", lines: 2, unpriced: 1, createdByEmail: emailOf("supervisor1"), sentByEmail: emailOf("supervisor1") });
      expect(o.value).toBeCloseTo(3 * 24 * 0.85, 6);
      expect(o.value).toBe(stockValue({ qty: 3, unit: "24x330ml" }, 0.85));
    });
    it("receives part of it, with a new invoice price: stock, price and history move; the order is part received", async () => {
      const s = await as("supervisor1");
      const detail = (await getOrderAs(s, orderId))!;
      const pack = detail.lines.find((l) => l.venueIngredientId === item.pack)!;
      const noPar = detail.lines.find((l) => l.venueIngredientId === item.noPar)!;
      expect(pack).toMatchObject({ qtyOrdered: 3, qtyReceived: 0, outstanding: 3, expectedPrice: 0.85, itemCode: `PSRV-${run}`, unit: "24x330ml", itemUnit: "24x330ml" });
      expect(detail.venueSupplier).toMatchObject({ accountNumber: SEED_VENUE_SUPPLIERS[0]!.account_number, supplierName: "Pur Supplier A" });
      const key = `psrv-${run}-1`;
      const receipt = await receivePurchaseOrderAs(s, { orderId, version, clientKey: key, lines: [{ orderLineId: pack.id, qty: 1, price: 0.9 }, { orderLineId: noPar.id, qty: 0, price: null }] });
      // A retry with the same key returns the same receipt and changes nothing.
      expect(await receivePurchaseOrderAs(s, { orderId, version, clientKey: key, lines: [{ orderLineId: pack.id, qty: 1, price: 0.9 }] })).toBe(receipt);
      const after = (await getOrderAs(s, orderId))!;
      version = after.order.version;
      expect(after.order.status).toBe("part_received");
      expect(after.lines.find((l) => l.id === pack.id)).toMatchObject({ qtyReceived: 1, outstanding: 2 });
      expect(after.receipts).toHaveLength(1);
      expect(after.receipts[0]).toMatchObject({ id: receipt, receivedByEmail: emailOf("supervisor1") });
      expect((await getOnOrderAs(s, venueId.one))[item.pack]).toBe(2);
      const row = (await getCatalogueAs(s, venueId.one)).find((r) => r.id === item.pack)!;
      expect(row).toMatchObject({ qty: 2, price: 0.9 });
      expect((await getHistoryAs(s, item.pack)).slice(0, 2).map((m) => m.reason).sort()).toEqual(["delivery", "price"]);
    });
    it("spend comes from the receipt's invoice price, in packs", async () => {
      const lines = (await getSpendAs(await as("supervisor1"), { kind: "all" }));
      expect(new Set(lines.map((l) => l.venueId))).toEqual(new Set([venueId.one]));
      const mine = lines.filter((l) => l.unit === "24x330ml" && l.price === 0.9 && l.qty === 1);
      expect(mine.length).toBeGreaterThan(0);
      expect(mine[0]).toMatchObject({ supplierName: "Pur Supplier A", venueName: venueNames.one });
      expect(lineValue(1, "24x330ml", 0.9)).toBeCloseTo(21.6, 6);
      const bySupplier = spendBy(lines, "supplier");
      expect(bySupplier.find((r) => r.key === supplier.get("a1"))?.value).toBeGreaterThanOrEqual(21.6 - 1e-9);
    });
    it("Ruling 25: the order's value and the spend keep the line's unit when the item's unit changes", async () => {
      const m = await as("manager1"), s = await as("supervisor1");
      const before = (await getOrdersAs(s, { kind: "all" })).find((x) => x.id === orderId)!.value;
      const spendBefore = (await getSpendAs(s, { kind: "all" })).filter((l) => l.unit === "24x330ml" && l.price === 0.9);
      await updateVenueIngredientAs(m, { venueIngredientId: item.pack, fields: { unit: "12x330ml" } });
      try {
        expect((await getOrdersAs(s, { kind: "all" })).find((x) => x.id === orderId)!.value).toBe(before);
        expect((await getOrderAs(s, orderId))!.lines.find((l) => l.venueIngredientId === item.pack)!.unit).toBe("24x330ml");
        expect((await getSpendAs(s, { kind: "all" })).filter((l) => l.unit === "24x330ml" && l.price === 0.9)).toEqual(spendBefore);
      } finally {
        await updateVenueIngredientAs(m, { venueIngredientId: item.pack, fields: { unit: "24x330ml" } });
      }
    });
    it("a stale version says the order changed and writes nothing; then it closes", async () => {
      const s = await as("supervisor1");
      const e = await closePurchaseOrderAs(s, { orderId, version: version - 1 }).then(() => null, (x: Error) => x);
      expect(e?.message).toBe(ORDER_CONFLICT_MESSAGE);
      expect(isOrderConflict(e)).toBe(true);
      expect((await getOrderAs(s, orderId))!.order.status).toBe("part_received");
      await closePurchaseOrderAs(s, { orderId, version });
      const closed = (await getOrderAs(s, orderId))!.order;
      expect(closed).toMatchObject({ status: "received", closedByEmail: emailOf("supervisor1") });
      expect((await getOnOrderAs(s, venueId.one))[item.pack]).toBeUndefined();
    });
    it("a database refusal passes its message through, and cancelling a draft works", async () => {
      const s = await as("supervisor1");
      const draft = await createPurchaseOrderAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")! });
      await fails(sendPurchaseOrderAs(s, { orderId: draft, version: 1 }), "Add at least one line before sending this order");
      await cancelPurchaseOrderAs(s, { orderId: draft, version: 1 });
      expect((await getOrderAs(s, draft))!.order.status).toBe("cancelled");
      await fails(createPurchaseOrderAs(await as("bartender1"), { venueId: venueId.one, supplierId: supplier.get("a1")! }), DENIED_MESSAGE);
    });
  });

  describe("expected date", () => {
    it("sending with an expected date stores it and both reads return it; sending without leaves it null; a date before today is refused with the database's message", async () => {
      const s = await as("supervisor1");
      const make = async () => {
        const id = await createPurchaseOrderAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")! });
        const v = await setOrderLinesAs(s, { orderId: id, version: 1, lines: [{ venueIngredientId: item.noPar, qty: 1, requestLineIds: [] }] });
        return { id, v };
      };
      const expected = tomorrowLondon();
      const withDate = await make();
      await fails(sendPurchaseOrderAs(s, { orderId: withDate.id, version: withDate.v, expectedDate: "2000-01-01" }), "The expected date can't be in the past.");
      expect((await getOrderAs(s, withDate.id))!.order).toMatchObject({ status: "draft", expectedDate: null });
      await sendPurchaseOrderAs(s, { orderId: withDate.id, version: withDate.v, expectedDate: expected });
      expect((await getOrderAs(s, withDate.id))!.order).toMatchObject({ status: "sent", expectedDate: expected });
      expect((await getOrdersAs(s, { kind: "all" })).find((x) => x.id === withDate.id)).toMatchObject({ expectedDate: expected });
      const noDate = await make();
      await sendPurchaseOrderAs(s, { orderId: noDate.id, version: noDate.v, expectedDate: null });
      expect((await getOrderAs(s, noDate.id))!.order).toMatchObject({ status: "sent", expectedDate: null });
      expect(expected > londonDate()).toBe(true);
      for (const o of [withDate, noDate]) {
        const v = (await getOrderAs(s, o.id))!.order.version;
        await cancelPurchaseOrderAs(s, { orderId: o.id, version: v });
      }
    });
  });

  describe("several requests for one item (Ruling 23) and request line order (Ruling 21)", () => {
    it("two approved request lines for one item are suggested together and both go on the one order line", async () => {
      const m = await as("manager1"), s = await as("supervisor1");
      const name = nm("requested");
      const vi = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name, unit: "700ml", quantity: 5 });
      await setItemSupplierAs(m, { venueIngredientId: vi, supplierId: supplier.get("a1")! });
      // Two requests, from a Bartender and a Supervisor, each naming the item second in its basket.
      const send = async (k: string, qty: number) => {
        const items = [{ kind: "cocktail", id: "test-sour", name: "Test Sour", qty: 1, detail: null }, { kind: "ingredient", id: name, name, qty, detail: null, item_name: name }];
        const { data, error } = await (await as(k)).supabase.rpc("submit_venue_request", { _items: items, _notes: "", _client_key: `psrv-${run}-${k}` });
        if (error) throw new Error(error.message);
        return data as string;
      };
      const requests = [await send("bartender1", 2), await send("supervisor1", 3)];
      const lines = (await getRequestLinesAs(s, { kind: "all" })).filter((l) => requests.includes(l.requestId));
      // Ruling 21: each request's lines come back in basket order.
      for (const r of requests) expect(lines.filter((l) => l.requestId === r).map((l) => l.kind)).toEqual(["cocktail", "ingredient"]);
      const mine = lines.filter((l) => l.venueIngredientId === vi);
      for (const l of mine) await reviewRequestLineAs(m, { lineId: l.id, approve: true });
      const sug = (await getSuggestionsAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")! })).lines.find((l) => l.venueIngredientId === vi)!;
      expect(sug).toMatchObject({ qty: 5, suggested: 0, requested: 5, requestedBy: expect.arrayContaining([emailOf("bartender1"), emailOf("supervisor1")]) });
      const id = await createPurchaseOrderAs(s, { venueId: venueId.one, supplierId: supplier.get("a1")! });
      await setOrderLinesAs(s, { orderId: id, version: 1, lines: [{ venueIngredientId: vi, qty: sug.qty, requestLineIds: sug.requestLines.map((r) => r.id) }] });
      const line = (await getOrderAs(s, id))!.lines[0]!;
      expect(line.requestLineIds.sort()).toEqual(mine.map((l) => l.id).sort());
      expect(line.requestedBy.sort()).toEqual([emailOf("bartender1"), emailOf("supervisor1")].sort());
      expect((await getRequestLinesAs(s, { kind: "all" })).filter((l) => l.venueIngredientId === vi).every((l) => l.orderLineId === line.id)).toBe(true);
      await cancelPurchaseOrderAs(s, { orderId: id, version: 2 });
    });
  });

  describe("everyone but the Super Admin is limited to their own venue", () => {
    it("a Supervisor asking for another venue or organisation gets their own venue only", async () => {
      const s = await as("supervisor1");
      for (const scope of [{ kind: "venue", id: venueId.two }, { kind: "org", id: orgId.b }, { kind: "all" }] as const) {
        expect((await getOrdersAs(s, scope)).every((o) => o.venueId === venueId.one)).toBe(true);
        expect((await getRequestLinesAs(s, scope)).every((l) => l.venueId === venueId.one)).toBe(true);
        expect((await getSpendAs(s, scope)).every((l) => l.venueId === venueId.one)).toBe(true);
      }
      expect((await getOrdersAs(s, { kind: "venue", id: venueId.two })).some((o) => o.id === orderId)).toBe(true);
      if (otherVenueOrder) expect(await getOrderAs(s, otherVenueOrder)).toBeNull();
      expect((await getVenueSuppliersAs(s, venueId.two)).map((v) => v.venueId)).toEqual([venueId.one]);
      expect((await getSuppliersAs(s, { organisationId: orgId.b })).every((x) => x.organisationId === orgId.a)).toBe(true);
      expect((await getSuggestionsAs(s, { venueId: venueId.two, supplierId: supplier.get("b1")! })).items).toEqual([]);
      expect(await getOnOrderAs(s, venueId.two)).toEqual(await getOnOrderAs(s, venueId.one));
    });
    it("a Venue Manager at Test Two never sees Test One's order, suppliers or spend", async () => {
      const m = await as("manager2");
      expect(await getOrderAs(m, orderId)).toBeNull();
      const json = JSON.stringify([await getOrdersAs(m, { kind: "all" }), await getSuppliersAs(m), await getSpendAs(m, { kind: "all" }), await getRequestLinesAs(m, { kind: "all" })]);
      expect(json).not.toContain(venueId.one);
      expect(json).not.toContain("Pur Supplier A");
      expect((await getSuppliersAs(m)).map((x) => x.name)).toEqual(["Pur Supplier B"]);
    });
    it.each(["manager0", "manager3"])("%s has no active venue and gets nothing", async (k) => {
      const ctx = await as(k);
      expect(await getOrdersAs(ctx, { kind: "all" })).toEqual([]);
      expect(await getOrderAs(ctx, orderId)).toBeNull();
      expect(await getSuppliersAs(ctx)).toEqual([]);
      expect(await getVenueSuppliersAs(ctx, venueId.one)).toEqual([]);
      expect(await getOnOrderAs(ctx, venueId.one)).toEqual({});
      expect(await getRequestLinesAs(ctx, { kind: "all" })).toEqual([]);
      expect(await getSpendAs(ctx, { kind: "all" })).toEqual([]);
    });
    it("staff see their own organisation's suppliers with their own venue's item counts", async () => {
      const rows = await getSuppliersAs(await as("supervisor1"));
      expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(["Pur Supplier A", "Pur Supplier A Two"]));
      expect(rows.every((r) => r.organisationId === orgId.a)).toBe(true);
      expect(rows.find((r) => r.id === supplier.get("a1"))!.items).toBeGreaterThanOrEqual(3);
    });
  });

  describe("the Super Admin", () => {
    it("gets the scope asked for", async () => {
      const a = await as("admin");
      const all = await getOrdersAs(a, { kind: "all" });
      expect(all.some((o) => o.id === orderId)).toBe(true);
      if (otherVenueOrder) expect(all.some((o) => o.id === otherVenueOrder)).toBe(true);
      expect(new Set((await getOrdersAs(a, { kind: "venue", id: venueId.two })).map((o) => o.venueId))).toEqual(new Set(otherVenueOrder ? [venueId.two] : []));
      const orgA = await getOrdersAs(a, { kind: "org", id: orgId.a });
      expect(orgA.every((o) => o.venueId === venueId.one || o.venueId === venueId.three)).toBe(true);
      expect((await getOrderAs(a, orderId))!.order.id).toBe(orderId);
      expect((await getSuppliersAs(a)).some((x) => x.id === supplier.get("b1"))).toBe(true);
      expect((await getSuppliersAs(a, { organisationId: orgId.b })).map((x) => x.id)).toEqual([supplier.get("b1")]);
      expect((await getSuppliersAs(a, { organisationId: orgId.a })).every((x) => x.items === null)).toBe(true);
      expect((await getSuppliersAs(a, { organisationId: orgId.a, venueId: venueId.one })).find((x) => x.id === supplier.get("a1"))!.items).toBeGreaterThanOrEqual(3);
      expect((await getVenueSuppliersAs(a, venueId.one))[0]).toMatchObject({ venueId: venueId.one, accountNumber: SEED_VENUE_SUPPLIERS[0]!.account_number, contact: SEED_VENUE_SUPPLIERS[0]!.contact });
      const lines = await getRequestLinesAs(a, { kind: "venue", id: venueId.two });
      expect(lines.every((l) => l.venueId === venueId.two)).toBe(true);
      // Ruling 21: lines of one request are in position order.
      const all2 = await getRequestLinesAs(a, { kind: "all" });
      const byReq = new Map<string, number[]>();
      for (const l of all2) byReq.set(l.requestId, [...(byReq.get(l.requestId) ?? []), l.position]);
      for (const p of byReq.values()) expect(p).toEqual([...p].sort((x, y) => x - y));
    });
  });

  describe("supplier writes go through their functions", () => {
    it("only the Super Admin saves and archives suppliers", async () => {
      const a = await as("admin");
      const id = await saveSupplierAs(a, { supplierId: null, organisationId: orgId.a, fields: { name: nm("supplier"), phone: "000 0099" } });
      expect((await getSuppliersAs(a, { organisationId: orgId.a })).find((x) => x.id === id)).toMatchObject({ name: nm("supplier"), phone: "000 0099", archivedAt: null });
      await archiveSupplierAs(a, { supplierId: id, archived: true });
      expect((await getSuppliersAs(a, { organisationId: orgId.a })).find((x) => x.id === id)!.archivedAt).not.toBeNull();
      await fails(saveSupplierAs(await as("manager1"), { supplierId: id, organisationId: null, fields: { phone: "1" } }), DENIED_MESSAGE);
      await fails(archiveSupplierAs(await as("manager1"), { supplierId: id, archived: false }), DENIED_MESSAGE);
    });
    it("a Venue Manager edits their venue's details; a Supervisor can't", async () => {
      const contact = SEED_VENUE_SUPPLIERS[0]!.contact;
      await saveVenueSupplierAs(await as("manager1"), { venueId: venueId.one, supplierId: supplier.get("a1")!, fields: { contact } });
      await fails(saveVenueSupplierAs(await as("supervisor1"), { venueId: venueId.one, supplierId: supplier.get("a1")!, fields: { contact: "x" } }), DENIED_MESSAGE);
      expect((await getVenueSuppliersAs(await as("supervisor1"), venueId.one)).find((v) => v.supplierId === supplier.get("a1"))?.contact).toBe(contact);
    });
    it("Bartenders can't set a par", async () => {
      await fails(setStockParAs(await as("bartender1"), { venueIngredientId: item.pack, par: 9 }), DENIED_MESSAGE);
    });
  });
});
