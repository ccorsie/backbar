// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { byIngredient, CONFLICT_MESSAGE, DENIED_MESSAGE, isConflict, summarise } from "@/lib/inventory";
import {
  addIngredientDefinitionAs, addVenueIngredientDirectAs, adjustStockAs, getCatalogueAs, getHistoryAs, getOverviewAs, getPendingRequestsAs, removeVenueIngredientAs, requestStockItemAs, restoreVenueIngredientAs, reviewStockItemAs, setMinimumAs, updateVenueIngredientAs,
} from "@/lib/inventory.server";
import { stockValue } from "@/lib/stock";
import type { AuthContext } from "@/lib/users.server";
import { INVENTORY_COST_MARKERS, isTestProjectUrl, PURCHASING_MARKERS, orgNames, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run inventory tests against anything but the back-bar-test project.");

const run = Date.now().toString(36);
// Items made here are named "req ..." so inventory.integration.test.ts (which ignores those) is unaffected. Nothing is ever added at Test Two.
const nm = (s: string) => `req srv ${run} ${s}`;

describe.skipIf(!url || !key || !seed || !secret)("inventory server layer on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const venueId = {} as Record<TestVenue, string>;
  const orgId = {} as Record<"a" | "b", string>;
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
  });

  describe("scope: everyone but Super Admin is limited to their own venue", () => {
    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s asking for all, another organisation or another venue gets only Test One", async (k) => {
      const ctx = await as(k);
      for (const scope of [{ kind: "all" }, { kind: "org", id: orgId.b }, { kind: "org", id: orgId.a }, { kind: "venue", id: venueId.two }, { kind: "venue", id: venueId.three }] as const) {
        const o = await getOverviewAs(ctx, scope);
        expect(o.scope).toEqual({ kind: "venue", id: venueId.one });
        expect(o.rows.length).toBeGreaterThan(0);
        expect(new Set(o.rows.map((r) => r.venueId))).toEqual(new Set([venueId.one]));
      }
      for (const v of ["one", "two", "three"] as const) {
        const rows = await getCatalogueAs(ctx, venueId[v]);
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map((r) => r.venueId))).toEqual(new Set([venueId.one]));
      }
      expect((await getPendingRequestsAs(ctx, { kind: "all" })).every((p) => p.venueId === venueId.one)).toBe(true);
    });
    it.each(["manager2", "bartender2"])("%s at Test Two sees only Test Two, never Org A", async (k) => {
      const ctx = await as(k);
      const o = await getOverviewAs(ctx, { kind: "all" });
      expect(new Set(o.rows.map((r) => r.venueId))).toEqual(new Set([venueId.two]));
      expect(o.rows.every((r) => r.organisationId === orgId.b)).toBe(true);
      expect((await getCatalogueAs(ctx, venueId.one)).every((r) => r.venueId === venueId.two)).toBe(true);
    });
    it.each(["manager0", "manager3", "bartender3"])("%s has no active venue and gets nothing", async (k) => {
      const ctx = await as(k);
      expect((await getOverviewAs(ctx, { kind: "all" })).rows).toEqual([]);
      expect(await getCatalogueAs(ctx, venueId.one)).toEqual([]);
      expect(await getPendingRequestsAs(ctx, { kind: "all" })).toEqual([]);
    });
    it("Super Admin gets the scope asked for", async () => {
      const ctx = await as("admin");
      const all = await getOverviewAs(ctx, { kind: "all" });
      const orgs = new Set(all.rows.map((r) => r.organisationId)); // the test project also holds the data-move organisations
      expect(orgs.has(orgId.a) && orgs.has(orgId.b)).toBe(true);
      const a = await getOverviewAs(ctx, { kind: "org", id: orgId.a });
      expect(a.rows.length).toBeGreaterThan(0);
      expect(new Set(a.rows.map((r) => r.organisationId))).toEqual(new Set([orgId.a]));
      const two = await getOverviewAs(ctx, { kind: "venue", id: venueId.two });
      expect(new Set(two.rows.map((r) => r.venueId))).toEqual(new Set([venueId.two]));
      expect(new Set((await getCatalogueAs(ctx, venueId.two)).map((r) => r.venueId))).toEqual(new Set([venueId.two]));
    });
  });

  describe("costs come only through the caller's own client", () => {
    const costKeys = /"(price|supplier|supplierId|itemCode|referencePrice)"/;
    // The supplier is the linked one (supplier_id), shown by its name.
    const supplierOf = async (name: string) => (await service().from("suppliers").select("id").eq("name", name).single()).data!.id as string;
    it.each(["manager1", "supervisor1"])("%s gets this venue's costs and the reference prices", async (k) => {
      const ctx = await as(k);
      const gin = (await getCatalogueAs(ctx, venueId.one)).find((r) => r.name === "Inv Gin")!;
      expect(gin).toMatchObject({ price: 7.77, supplierId: await supplierOf("Pur Supplier A"), supplier: "Pur Supplier A", itemCode: "INV-001", referencePrice: 5.55 });
      expect((await getOverviewAs(ctx, { kind: "all" })).rows.find((r) => r.name === "Inv Gin")?.price).toBe(7.77);
    });
    it.each(["bartender1", "viewer1"])("%s gets no cost field or marker in any response", async (k) => {
      const ctx = await as(k);
      const json = JSON.stringify([await getCatalogueAs(ctx, venueId.one), await getOverviewAs(ctx, { kind: "all" }), await getPendingRequestsAs(ctx, { kind: "all" })]);
      expect(json).not.toMatch(costKeys);
      for (const m of [...INVENTORY_COST_MARKERS, ...PURCHASING_MARKERS]) expect(json).not.toContain(m);
    });
    it("a Supervisor at Test Two gets Test Two's costs and none of Test One's, even when asking for Test One", async () => {
      const ctx = await as("supervisor2");
      const rows = await getCatalogueAs(ctx, venueId.one);
      const tequila = rows.find((r) => r.name === "Inv Tequila")!;
      expect(new Set(rows.map((r) => r.venueId))).toEqual(new Set([venueId.two]));
      expect(tequila).toMatchObject({ price: 9.19, supplierId: await supplierOf("Pur Supplier B"), supplier: "Pur Supplier B", itemCode: "INV-002", referencePrice: 6.66 });
      expect(rows.some((r) => r.name === "Inv Gin")).toBe(false);
      const json = JSON.stringify([rows, (await getOverviewAs(ctx, { kind: "org", id: orgId.a })).rows]);
      for (const leaked of ["7.77", "5.55", "INV-001", "INV-003", "Pur Supplier A"]) expect(json, leaked).not.toContain(leaked);
    });
  });

  describe("direct add", () => {
    it.each([["manager1", null], ["supervisor1", 0]] as const)("%s adds an item to their venue (quantity %s) with a movement naming them", async (k, qty) => {
      const ctx = await as(k);
      const name = nm(`direct ${k}`);
      const id = await addVenueIngredientDirectAs(ctx, { venueId: venueId.one, name: `  ${name.toUpperCase()}  `, category: "Spirit", unit: "700ml", note: "from test", quantity: qty });
      const row = (await getCatalogueAs(ctx, venueId.one)).find((r) => r.id === id)!;
      expect(row.qty).toBe(qty); // null stays Not counted; 0 stays Out of stock
      expect(row.name).toBe(name.toUpperCase());
      const moves = await getHistoryAs(ctx, id);
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ reason: "added", qtyBefore: null, qtyAfter: qty, actorEmail: emailOf(k) });
      expect(moves[0]!.note).toContain(emailOf(k));
      expect(row.price).toBeUndefined(); // no cost row until a Venue Manager adds a price
      await fails(addVenueIngredientDirectAs(ctx, { venueId: venueId.one, name: name.toLowerCase().replace(/ /g, "   "), quantity: 1 }), "This item is already in this venue's catalogue");
    });
    it("Super Admin adds at any venue in an organisation, Not counted, and the definition is shared by name", async () => {
      const admin = await as("admin");
      const name = nm("shared");
      const a = await addVenueIngredientDirectAs(admin, { venueId: venueId.one, name, quantity: null });
      const b = await addVenueIngredientDirectAs(admin, { venueId: venueId.three, name: name.toUpperCase(), quantity: 0 });
      const rows = (await getOverviewAs(admin, { kind: "org", id: orgId.a })).rows.filter((r) => r.id === a || r.id === b);
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.ingredientId)).size).toBe(1); // one shared definition
      // All Venues: one venue Not counted, another at 0. They stay different in totals and in the per-ingredient view.
      const t = summarise(rows);
      expect(t).toMatchObject({ items: 2, counted: 1, notCounted: 1, outOfStock: 1 });
      expect(t.quantities).toEqual([{ unit: null, qty: 0 }]); // the zero counts as counted; Not counted adds nothing
      const [h] = byIngredient(rows);
      expect(h!.venues.map((v) => [v.venueName, v.qty]).sort()).toEqual([[venueNames.one, null], [venueNames.three, 0]]);
    });
    it("refuses bad values, other venues and roles that can't add directly", async () => {
      await fails(addVenueIngredientDirectAs(await as("bartender1"), { venueId: venueId.one, name: nm("b"), quantity: 1 }), DENIED_MESSAGE);
      await fails(addVenueIngredientDirectAs(await as("viewer1"), { venueId: venueId.one, name: nm("v"), quantity: null }), DENIED_MESSAGE);
      await fails(addVenueIngredientDirectAs(await as("manager1"), { venueId: venueId.two, name: nm("x"), quantity: 1 }), DENIED_MESSAGE);
      await fails(addVenueIngredientDirectAs(await as("manager1"), { venueId: venueId.three, name: nm("x"), quantity: 1 }), DENIED_MESSAGE);
      await fails(addVenueIngredientDirectAs(await as("manager1"), { venueId: venueId.one, name: nm("neg"), quantity: -1 }), "Quantity must be a finite number, zero or more");
      await fails(addVenueIngredientDirectAs(await as("manager1"), { venueId: venueId.one, name: "   ", quantity: 1 }), "Name must be 1 to 200 characters");
      expect((await service().from("ingredients").select("id").eq("organisation_id", orgId.b).ilike("name", `req srv ${run}%`)).data).toEqual([]);
    });
  });

  describe("definition-only path for the recipe editor", () => {
    it("Super Admin creates a shared definition that no venue holds, with a reference price only they and managers of that organisation can read", async () => {
      const admin = await as("admin");
      const name = nm("definition");
      const id = await addIngredientDefinitionAs(admin, { organisationId: orgId.b, name: `  ${name}  `, category: "Spirit", abv: 40, bottleMl: 700, referencePrice: 4.21, substitutes: ["Inv Tequila"] });
      const { data } = await service().from("ingredients").select("name, abv, bottle_ml, substitutes, organisation_id").eq("id", id).single();
      expect(data).toMatchObject({ name, abv: 40, bottle_ml: 700, substitutes: ["Inv Tequila"], organisation_id: orgId.b });
      expect((await service().from("venue_ingredients").select("id").eq("ingredient_id", id)).data).toEqual([]);
      expect((await service().from("ingredient_costs").select("reference_price").eq("ingredient_id", id).single()).data?.reference_price).toBe(4.21);
      await fails(addIngredientDefinitionAs(admin, { organisationId: orgId.b, name: name.toUpperCase().replace(/ /g, "  ") }), "An ingredient with this name already exists in this organisation");
      await fails(addIngredientDefinitionAs(admin, { organisationId: orgId.b, name: nm("abv"), abv: 101 }), "ABV must be between 0 and 100");
      await fails(addIngredientDefinitionAs(admin, { organisationId: orgId.b, name: nm("price"), referencePrice: -1 }), "Price must be a finite number, zero or more");
      await fails(addIngredientDefinitionAs(admin, { organisationId: crypto.randomUUID(), name: nm("org") }), "No such organisation");
    });
    it.each(["manager1", "supervisor1", "bartender1", "viewer1", "manager0"])("%s is refused", async (k) => {
      await fails(addIngredientDefinitionAs(await as(k), { organisationId: orgId.a, name: nm(`def ${k}`) }), DENIED_MESSAGE);
      expect((await service().from("ingredients").select("id").ilike("name", nm(`def ${k}`))).data).toEqual([]);
    });
  });

  describe("requests, review and history through the server layer", () => {
    it("a Bartender's request is pending for their venue only; a Supervisor amends and approves it; history names both", async () => {
      const name = nm("requested");
      const reqId = await requestStockItemAs(await as("bartender1"), { venueId: venueId.one, name, category: "Spirit", unit: "700ml", note: "please", quantity: 6 });
      const mine = (await getPendingRequestsAs(await as("bartender1"), { kind: "all" })).find((p) => p.id === reqId)!;
      expect(mine).toMatchObject({ kind: "new", name, quantity: 6, requesterEmail: emailOf("bartender1"), venueId: venueId.one, venueName: venueNames.one });
      expect((await getPendingRequestsAs(await as("manager2"), { kind: "all" })).some((p) => p.id === reqId)).toBe(false);
      expect((await getPendingRequestsAs(await as("admin"), { kind: "org", id: orgId.a })).some((p) => p.id === reqId)).toBe(true);
      expect((await getPendingRequestsAs(await as("admin"), { kind: "org", id: orgId.b })).some((p) => p.id === reqId)).toBe(false);
      await fails(reviewStockItemAs(await as("bartender1"), { requestId: reqId, approve: true }), DENIED_MESSAGE);
      await fails(reviewStockItemAs(await as("manager2"), { requestId: reqId, approve: true }), DENIED_MESSAGE);
      await reviewStockItemAs(await as("supervisor1"), { requestId: reqId, approve: true, quantity: 4 });
      expect((await getPendingRequestsAs(await as("manager1"), { kind: "all" })).some((p) => p.id === reqId)).toBe(false);
      await fails(reviewStockItemAs(await as("manager1"), { requestId: reqId, approve: true }), "This request has already been reviewed");
      const row = (await getCatalogueAs(await as("bartender1"), venueId.one)).find((r) => r.name === name)!;
      expect(row.qty).toBe(4);
      const moves = await getHistoryAs(await as("viewer1"), row.id);
      expect(moves).toHaveLength(1);
      expect(moves[0]!.note).toContain(emailOf("bartender1"));
      expect(moves[0]!.note).toContain(emailOf("supervisor1"));
      // Another venue's item has no history for them.
      expect(await getHistoryAs(await as("bartender2"), row.id)).toEqual([]);
    });
    it("a request for an existing item's quantity can be filed by a Viewer and is refused for another venue's item", async () => {
      const ctx = await as("viewer1");
      const item = (await getCatalogueAs(ctx, venueId.one)).find((r) => r.name === "Inv Gin")!;
      const reqId = await requestStockItemAs(ctx, { venueId: venueId.one, name: "", quantity: 3, venueIngredientId: item.id });
      expect((await getPendingRequestsAs(ctx, { kind: "all" })).find((p) => p.id === reqId)).toMatchObject({ kind: "quantity", venueIngredientId: item.id, quantity: 3 });
      await fails(requestStockItemAs(ctx, { venueId: venueId.one, name: "", quantity: 3, venueIngredientId: item.id }), "There is already a pending request for this item at this venue");
      await reviewStockItemAs(await as("manager1"), { requestId: reqId, approve: false, reason: "not needed" });
      await fails(requestStockItemAs(await as("viewer1"), { venueId: venueId.two, name: nm("n"), quantity: 1 }), DENIED_MESSAGE);
    });
    it("history lists newest first with the actor's email, for quantity, minimum, removal and restore", async () => {
      const ctx = await as("manager1");
      const id = await addVenueIngredientDirectAs(ctx, { venueId: venueId.one, name: nm("history"), quantity: 2 });
      await adjustStockAs(ctx, { venueIngredientId: id, qty: 5, reason: "count" });
      await setMinimumAs(ctx, { venueIngredientId: id, min: 3 });
      await removeVenueIngredientAs(ctx, { venueIngredientId: id });
      // Removed items are visible to a Venue Manager (to restore) and a Supervisor (so they're told to ask, not offered Add) but not to a Bartender.
      expect((await getCatalogueAs(ctx, venueId.one)).find((r) => r.id === id)?.removedAt).toBeTruthy();
      expect((await getCatalogueAs(await as("supervisor1"), venueId.one)).find((r) => r.id === id)?.removedAt).toBeTruthy();
      expect((await getCatalogueAs(await as("bartender1"), venueId.one)).some((r) => r.id === id)).toBe(false);
      expect((await getOverviewAs(ctx, { kind: "all" })).rows.some((r) => r.id === id)).toBe(false);
      await restoreVenueIngredientAs(ctx, { venueIngredientId: id });
      const moves = await getHistoryAs(ctx, id);
      expect(moves.map((m) => m.reason)).toEqual(["restored", "removed", "minimum", "count", "added"]);
      expect(moves.every((m) => m.actorEmail === emailOf("manager1"))).toBe(true);
      expect(moves.map((m) => m.seq)).toEqual([...moves.map((m) => m.seq)].sort((x, y) => y - x));
      const low = (await getOverviewAs(ctx, { kind: "all" })).rows.find((r) => r.id === id)!;
      expect(low).toMatchObject({ qty: 5, minQty: 3 });
    });
  });

  describe("write errors", () => {
    it("42501 reads as 'You can't do that at this venue.' and changes nothing", async () => {
      const item = (await getCatalogueAs(await as("manager1"), venueId.one)).find((r) => r.name === "Inv Gin")!;
      const before = item.qty;
      await fails(adjustStockAs(await as("bartender1"), { venueIngredientId: item.id, qty: 1, reason: "count" }), DENIED_MESSAGE);
      await fails(adjustStockAs(await as("manager2"), { venueIngredientId: item.id, qty: 1, reason: "count" }), DENIED_MESSAGE);
      await fails(setMinimumAs(await as("bartender1"), { venueIngredientId: item.id, min: 1 }), DENIED_MESSAGE);
      expect((await getCatalogueAs(await as("manager1"), venueId.one)).find((r) => r.id === item.id)?.qty).toBe(before);
    });
    it("22023 passes the database's message through", async () => {
      const item = (await getCatalogueAs(await as("manager1"), venueId.one)).find((r) => r.name === "Inv Gin")!;
      await fails(adjustStockAs(await as("manager1"), { venueIngredientId: item.id, qty: -1, reason: "count" }), "Quantity must be a finite number, zero or more");
      await fails(setMinimumAs(await as("manager1"), { venueIngredientId: item.id, min: -2 }), "Minimum must be a finite number, zero or more");
    });
    it("BB409 is a conflict the page can detect, and nothing is written", async () => {
      const ctx = await as("manager1");
      const id = await addVenueIngredientDirectAs(ctx, { venueId: venueId.one, name: nm("conflict"), quantity: 2 });
      const stale = await adjustStockAs(ctx, { venueIngredientId: id, qty: 9, reason: "count", expected: 1, checkExpected: true }).then(() => null, (e: Error) => e);
      expect(stale?.message).toBe(CONFLICT_MESSAGE);
      expect(isConflict(stale)).toBe(true);
      expect((await getHistoryAs(ctx, id)).map((m) => m.reason)).toEqual(["added"]);
      await adjustStockAs(ctx, { venueIngredientId: id, qty: 9, reason: "count", expected: 2, checkExpected: true });
      expect((await getCatalogueAs(ctx, venueId.one)).find((r) => r.id === id)?.qty).toBe(9);
      // Not counted: expecting null succeeds, expecting a number conflicts.
      const nc = await addVenueIngredientDirectAs(ctx, { venueId: venueId.one, name: nm("conflict nc"), quantity: null });
      await fails(adjustStockAs(ctx, { venueIngredientId: nc, qty: 1, reason: "count", expected: 0, checkExpected: true }), CONFLICT_MESSAGE);
      await adjustStockAs(ctx, { venueIngredientId: nc, qty: 1, reason: "count", expected: null, checkExpected: true });
    });
  });

  describe("value", () => {
    it("counts packs, and the All Venues value is the same sum the Home page makes over the same rows", async () => {
      const m = await as("manager1");
      const id = await addVenueIngredientDirectAs(m, { venueId: venueId.one, name: nm("beer pack"), unit: "12x330ml", quantity: 1.5 });
      await updateVenueIngredientAs(m, { venueIngredientId: id, fields: { price: 2 } });
      const mine = await getOverviewAs(m, { kind: "venue", id: venueId.one });
      expect(mine.rows.find((r) => r.id === id)).toMatchObject({ qty: 1.5, unit: "12x330ml", price: 2 });
      expect(summarise(mine.rows.filter((r) => r.id === id)).value).toBe(36); // 1.5 packs x 12 x 2, not 1.5 x 2
      const home = (rows: typeof mine.rows) => rows.reduce((t, r) => t + (stockValue({ qty: r.qty, unit: r.unit ?? undefined }, r.price ?? r.referencePrice) ?? 0), 0);
      expect(summarise(mine.rows).value).toBeCloseTo(home(mine.rows), 6);
      const all = (await getOverviewAs(await as("admin"), { kind: "all" })).rows;
      expect(summarise(all).value).toBeCloseTo(home(all), 6);
      expect(all.find((r) => r.id === id)?.price).toBe(2);
    });
  });

  describe("All Venues read", () => {
    it("pages past 1000 rows and returns every active holding; time reported", async () => {
      const admin = await as("admin");
      const t0 = performance.now();
      const o = await getOverviewAs(admin, { kind: "all" });
      const ms = Math.round(performance.now() - t0);
      const { data: venues } = await service().from("venues").select("id").is("deleted_at", null);
      let want = 0;
      for (let from = 0; ; from += 1000) {
        const { data } = await service().from("venue_ingredients").select("id, venue_id").is("removed_at", null).order("id").range(from, from + 999);
        want += (data ?? []).filter((r) => venues!.some((v) => v.id === r.venue_id)).length;
        if ((data?.length ?? 0) < 1000) break;
      }
      process.stderr.write(`ALL VENUES READ: ${o.rows.length} rows in ${ms} ms
`);
      expect(o.rows.length).toBe(want);
      expect(new Set(o.rows.map((r) => r.id)).size).toBe(o.rows.length);
    });
  });
});
