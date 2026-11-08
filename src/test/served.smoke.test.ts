// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { fromCrossJSON, toJSONAsync } from "seroval";
import { beforeAll, describe, expect, it } from "vitest";

import { DENIED_MESSAGE, ORDER_CONFLICT_MESSAGE } from "@/lib/inventory";
import { INVENTORY_COST_MARKERS, isTestProjectUrl, NTF_SEED, PUBLIC_MENU_FORBIDDEN, PURCHASING_MARKERS, TEST_COST_MARKERS, TEST_COCKTAIL, TEST_INGREDIENT, accountByKey, testAccounts, testPassword, venueNames } from "./rbac-fixtures";

// Opt-in: the real served path of a production build, over HTTP: middleware, validators and the lazy *.server imports. scripts/smoke-served.ts starts the server and runs this.
const base = process.env["SMOKE_BASE_URL"];
const outputDir = process.env["SMOKE_OUTPUT_DIR"];
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
if (base && (!url || !isTestProjectUrl(url))) throw new Error("Refusing to run the smoke test against anything but the back-bar-test project.");
if (base && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error("The smoke test only talks to a local server.");

type FnName = "listUsers" | "getVenueBar" | "submitRequest" | "setStaffRole" | "getPublicMenu" | "getCatalogue" | "getOverview" | "getHistory" | "getPendingRequests" | "requestStockItem" | "reviewStockItem" | "adjustStock" | "setStockMinimum"
  | "addVenueIngredientDirect" | "updateVenueIngredient" | "setStockPar" | "setItemSupplier" | "getSuppliers" | "getVenueSuppliers" | "getSuggestions" | "getOrders" | "getOrder" | "getOnOrder" | "getSpend" | "getRequestLines"
  | "createPurchaseOrder" | "setOrderLines" | "sendPurchaseOrder" | "cancelPurchaseOrder" | "closePurchaseOrder" | "receivePurchaseOrder" | "reviewRequestLine" | "getNotifications";

describe.skipIf(!base || !outputDir || !url || !key || !seed)("the built server, on the test project", () => {
  const fnIds = new Map<string, string>();
  const tokens = new Map<string, string>();
  // Function ids are hashes the build generates, so they're read from the build under test.
  const readFnIds = () => {
    const dir = path.join(outputDir!, "server", "_ssr");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".mjs"))) {
      for (const m of readFileSync(path.join(dir, f), "utf8").matchAll(/id: "([0-9a-f]{64})",\s*name: "(\w+)"/g)) fnIds.set(m[2]!, m[1]!);
    }
  };
  // Sends what the browser's fetcher sends, with the Authorization header attachSupabaseAuth adds.
  const call = async (name: FnName, opts: { token?: string; data?: unknown; site?: string } = {}) => {
    const id = fnIds.get(name);
    if (!id) throw new Error(`${name} isn't in this build.`);
    const payload = opts.data === undefined ? undefined : JSON.stringify(await toJSONAsync({ data: opts.data }));
    const headers: Record<string, string> = { "x-tsr-serverFn": "true", "Sec-Fetch-Site": opts.site ?? "same-origin", ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) };
    const isGet = name === "getPublicMenu";
    const target = `${base}/_serverFn/${id}${isGet && payload ? `?payload=${encodeURIComponent(payload)}` : ""}`;
    const res = await fetch(target, { method: isGet ? "GET" : "POST", headers: { ...headers, ...(!isGet && payload ? { "Content-Type": "application/json" } : {}) }, ...(!isGet && payload ? { body: payload } : {}) });
    return { status: res.status, text: await res.text() };
  };
  // A server function that throws answers 200 with { result: undefined, error }, which the browser rethrows. Read straight from the wire format: t 2 is a constant, so no result was returned.
  const refused = async (r: { status: number; text: string }, message: string) => {
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    const { k, v } = (JSON.parse(r.text) as { p: { k: string[]; v: { t: number; s: { message?: { s: string } } }[] } }).p;
    expect(v[k.indexOf("error")]?.s.message?.s).toBe(message);
    expect(v[k.indexOf("result")]?.t).toBe(2);
  };
  const result = <T,>(r: { status: number; text: string }): T => {
    expect(r.status, r.text.slice(0, 300)).toBe(200);
    // An error can't be deserialised here (the build's error plugin isn't loaded), so a refusal is reported by its message.
    const { k, v } = (JSON.parse(r.text) as { p: { k?: string[]; v?: { s?: { message?: { s: string } } }[] } }).p;
    const message = k && v ? v[k.indexOf("error")]?.s?.message?.s : undefined;
    if (message !== undefined) throw new Error(`Refused: ${message}`);
    return (fromCrossJSON(JSON.parse(r.text), { refs: new Map() }) as { result: T }).result;
  };
  const token = (k: string) => tokens.get(k)!;
  const menuToken = async () => {
    const c = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token("admin")}` } } });
    const { data, error } = await c.from("venues").select("public_token").eq("name", venueNames.one).single();
    if (error) throw new Error(error.message);
    return data.public_token as string;
  };

  beforeAll(async () => {
    readFnIds();
    for (const k of ["admin", "manager1", "supervisor1", "bartender1", "viewer1", "manager2", "supervisor2", "bartender2"]) {
      const a = accountByKey(k);
      const c = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error || !data.session) throw new Error(`Sign-in failed for ${k}: ${error?.message}. Run scripts/seed-rbac-test.ts first.`);
      tokens.set(k, data.session.access_token);
    }
  });

  describe("requireSupabaseAuth", () => {
    it("refuses a call with no token", async () => {
      await refused(await call("getVenueBar"), "Unauthorized: No authorization header provided");
    });
    it("refuses a forged token claiming to be a Venue Manager", async () => {
      const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
      const sub = JSON.parse(Buffer.from(token("manager1").split(".")[1]!, "base64url").toString()).sub as string;
      const forged = `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub, role: "authenticated", aud: "authenticated", exp: 4102444800 })}.${Buffer.from("forged").toString("base64url")}`;
      await refused(await call("listUsers", { token: forged }), "Unauthorized: Invalid token");
    });
    it("refuses a token that isn't a JWT", async () => {
      await refused(await call("listUsers", { token: "not-a-token" }), "Unauthorized: Invalid token");
    });
  });

  describe("handlers, through the lazy server import", () => {
    type Bar = { venue: { name: string } | null; role: string; state: { cocktails: { id: string }[]; venueStock: { rows: { name: string }[] } | null } | null };
    it("a Bartender's getVenueBar succeeds with no prices", async () => {
      const r = await call("getVenueBar", { token: token("bartender1") });
      const bar = result<Bar>(r);
      expect(bar.role).toBe("bartender");
      expect(bar.venue?.name).toBe(venueNames.one);
      expect(bar.state!.cocktails.map((c) => c.id)).toEqual([TEST_COCKTAIL.id]);
      expect(bar.state!.venueStock!.rows.length).toBeGreaterThan(0);
      for (const m of TEST_COST_MARKERS) expect(r.text).not.toContain(m);
    });
    it("a Supervisor's getVenueBar succeeds and includes their venue's costs", async () => {
      const r = await call("getVenueBar", { token: token("supervisor1") });
      expect(result<Bar>(r).role).toBe("supervisor");
      expect(r.text).toContain("9.99");
    });
    it("a Venue Manager's listUsers succeeds with only their venue", async () => {
      const rows = result<{ email: string; role: string }[]>(await call("listUsers", { token: token("manager1") }));
      expect(rows.map((r) => r.email).sort()).toEqual(testAccounts.filter((a) => a.venue === "one").map((a) => a.email).sort());
    });
    it("a Bartender's listUsers is refused", async () => {
      await refused(await call("listUsers", { token: token("bartender1") }), "You can't manage accounts.");
    });
    it("a Viewer's submitRequest is refused", async () => {
      await refused(await call("submitRequest", { token: token("viewer1"), data: { lines: [{ kind: "cocktail", id: TEST_COCKTAIL.id, qty: 1 }], notes: "", clientKey: "rbac-smoke-viewer" } }), "Your role can't submit requests.");
    });
    it("the public menu is served with no sign-in, its selling prices and no costs", async () => {
      const r = await call("getPublicMenu", { data: { token: await menuToken() } });
      const m = result<{ venue: string; drinks: { id: string; price: number | null }[] }>(r);
      expect(m.venue).toBe(venueNames.one);
      expect(m.drinks.find((d) => d.id === TEST_COCKTAIL.id)?.price).toBe(44.44);
      expect(r.text).not.toMatch(/qty|supplier|cost/i);
    });
  });

  describe("inventory, per role", () => {
    type Row = { id: string; venueId: string; name: string; qty: number | null; minQty: number | null; price?: number | null };
    type Overview = { scope: { kind: string; id?: string }; rows: Row[] };
    const costKeys = /"(price|supplier|supplierId|itemCode|referencePrice)"/;
    const run = Date.now().toString(36);
    // "req ..." names are ignored by inventory.integration.test.ts; nothing is ever added at Test Two.
    const name = `req smoke ${run}`;
    const venue = { one: "", two: "" };
    let requestId = "", itemId = "";
    beforeAll(async () => {
      const c = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token("admin")}` } } });
      for (const v of ["one", "two"] as const) {
        const { data, error } = await c.from("venues").select("id").eq("name", venueNames[v]).single();
        if (error) throw new Error(error.message);
        venue[v] = data.id as string;
      }
    });

    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s's catalogue and overview are Test One's only, whatever is asked", async (k) => {
      for (const asked of [venue.one, venue.two]) {
        const rows = result<Row[]>(await call("getCatalogue", { token: token(k), data: { venueId: asked } }));
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map((r) => r.venueId))).toEqual(new Set([venue.one]));
      }
      for (const scope of ["all", `venue:${venue.two}`]) {
        const o = result<Overview>(await call("getOverview", { token: token(k), data: { scope } }));
        expect(o.scope).toEqual({ kind: "venue", id: venue.one });
        expect(new Set(o.rows.map((r) => r.venueId))).toEqual(new Set([venue.one]));
      }
    });
    it.each(["manager1", "supervisor1"])("%s gets their venue's costs", async (k) => {
      const r = await call("getCatalogue", { token: token(k), data: { venueId: venue.one } });
      expect(result<Row[]>(r).find((x) => x.name === "Inv Gin")?.price).toBe(7.77);
      expect(r.text).toContain("INV-001");
    });
    it.each(["bartender1", "viewer1"])("%s gets no cost field or marker from the catalogue or overview", async (k) => {
      for (const r of [await call("getCatalogue", { token: token(k), data: { venueId: venue.one } }), await call("getOverview", { token: token(k), data: { scope: "all" } })]) {
        expect(result<Row[] | Overview>(r)).toBeTruthy();
        expect(r.text).not.toMatch(costKeys);
        for (const m of INVENTORY_COST_MARKERS) expect(r.text).not.toContain(m);
      }
    });
    it("the Super Admin's overview covers both organisations, and a venue scope is that venue", async () => {
      const all = result<Overview>(await call("getOverview", { token: token("admin"), data: { scope: "all" } }));
      const ids = new Set(all.rows.map((r) => r.venueId));
      expect(ids.has(venue.one) && ids.has(venue.two)).toBe(true);
      const two = result<Overview>(await call("getOverview", { token: token("admin"), data: { scope: `venue:${venue.two}` } }));
      expect(new Set(two.rows.map((r) => r.venueId))).toEqual(new Set([venue.two]));
    });
    it("a Bartender requests an item for their venue and is refused for another", async () => {
      requestId = result<string>(await call("requestStockItem", { token: token("bartender1"), data: { venueId: venue.one, name, category: "Spirit", unit: "700ml", quantity: 2 } }));
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
      await refused(await call("requestStockItem", { token: token("bartender1"), data: { venueId: venue.two, name, quantity: 2 } }), DENIED_MESSAGE);
      const pending = result<{ id: string; requesterEmail: string }[]>(await call("getPendingRequests", { token: token("supervisor1"), data: { scope: "all" } }));
      expect(pending.find((p) => p.id === requestId)?.requesterEmail).toBe(accountByKey("bartender1").email);
      expect(result<{ id: string }[]>(await call("getPendingRequests", { token: token("manager2"), data: { scope: "all" } })).some((p) => p.id === requestId)).toBe(false);
    });
    it.each(["bartender1", "viewer1", "manager2", "supervisor2"])("%s can't approve it", async (k) => {
      await refused(await call("reviewStockItem", { token: token(k), data: { requestId, approve: true } }), DENIED_MESSAGE);
    });
    it("a Supervisor approves it with an amended quantity, and it joins Test One's catalogue", async () => {
      result<unknown>(await call("reviewStockItem", { token: token("supervisor1"), data: { requestId, approve: true, quantity: 3 } }));
      const row = result<Row[]>(await call("getCatalogue", { token: token("bartender1"), data: { venueId: venue.one } })).find((r) => r.name === name)!;
      expect(row.qty).toBe(3);
      itemId = row.id;
    });
    it("a Supervisor updates the quantity and a Venue Manager sets the minimum; history names them", async () => {
      expect(result<number>(await call("adjustStock", { token: token("supervisor1"), data: { venueIngredientId: itemId, qty: 5, reason: "count" } }))).toBe(5);
      result<unknown>(await call("setStockMinimum", { token: token("manager1"), data: { venueIngredientId: itemId, min: 2 } }));
      const row = result<Row[]>(await call("getCatalogue", { token: token("viewer1"), data: { venueId: venue.one } })).find((r) => r.id === itemId)!;
      expect([row.qty, row.minQty]).toEqual([5, 2]);
      const h = result<{ reason: string; actorEmail: string }[]>(await call("getHistory", { token: token("viewer1"), data: { venueIngredientId: itemId } }));
      expect(h.map((m) => [m.reason, m.actorEmail])).toEqual([["minimum", accountByKey("manager1").email], ["count", accountByKey("supervisor1").email], ["added", accountByKey("supervisor1").email]]);
      expect(result<unknown[]>(await call("getHistory", { token: token("bartender2"), data: { venueIngredientId: itemId } }))).toEqual([]);
    });
    it.each(["bartender1", "viewer1", "manager2", "supervisor2", "bartender2"])("%s can't change the quantity or minimum, and nothing changes", async (k) => {
      await refused(await call("adjustStock", { token: token(k), data: { venueIngredientId: itemId, qty: 99, reason: "count" } }), DENIED_MESSAGE);
      await refused(await call("setStockMinimum", { token: token(k), data: { venueIngredientId: itemId, min: 99 } }), DENIED_MESSAGE);
      const row = result<Row[]>(await call("getCatalogue", { token: token("manager1"), data: { venueId: venue.one } })).find((r) => r.id === itemId)!;
      expect([row.qty, row.minQty]).toEqual([5, 2]);
    });
    it("validators refuse a bad venue id and a bad quantity before anything is saved", async () => {
      await refused(await call("getCatalogue", { token: token("manager1"), data: { venueId: "nope" } }), "Invalid venue.");
      await refused(await call("adjustStock", { token: token("manager1"), data: { venueIngredientId: itemId, qty: -1, reason: "count" } }), "Quantity must be a finite number, zero or more");
    });
    it("the QR menu still carries no cost, ingredient price or stock", async () => {
      const r = await call("getPublicMenu", { data: { token: await menuToken() } });
      expect(r.text).not.toMatch(/qty|supplier|stock|itemCode|minQty|cost/i);
      for (const m of [...PUBLIC_MENU_FORBIDDEN, ...INVENTORY_COST_MARKERS]) expect(r.text).not.toContain(m);
      const page = await (await fetch(`${base}/m/${await menuToken()}`)).text();
      for (const m of [...PUBLIC_MENU_FORBIDDEN, ...INVENTORY_COST_MARKERS, name]) expect(page).not.toContain(m);
    });
  });

  describe("purchasing, per role", { timeout: 30_000 }, () => {
    // Each ordering role gets its own made-up item at Test One ("req smoke pur ..."), so seeded prices and stock never move. Nothing is added at Test Two.
    const run = Date.now().toString(36);
    const venue = { one: "", two: "" };
    let supplierA = "";
    const items = new Map<string, { id: string; name: string }>();
    const orders = new Map<string, string>(); // role -> order id
    const placers = ["admin", "manager1", "supervisor1"] as const;
    // The delivered price as a number on the wire (a bare "4.5" also turns up inside timestamps).
    const DELIVERED = `"s":4.5}`;
    type RequestLine = { id: string; requestId: string; venueIngredientId: string | null; status: string; qtyApproved: number | null };
    type Suggested = { venueIngredientId: string; qty: number; suggested: number; requested: number; requestLines: { id: string }[] };
    type OrderDetail = { order: { id: string; status: string; version: number; venueId: string; value: number | null }; lines: { id: string; venueIngredientId: string; qtyOrdered: number; qtyReceived: number; expectedPrice: number | null; unit: string | null }[]; venueSupplier: { accountNumber: string | null } | null };
    type Row = { id: string; name: string; qty: number | null; price?: number | null };
    // What a refused call said, whatever it was.
    const errorOf = (r: { status: number; text: string }) => {
      expect(r.status, r.text.slice(0, 300)).toBe(200);
      const { k, v } = (JSON.parse(r.text) as { p: { k: string[]; v: { t: number; s: { message?: { s: string } } }[] } }).p;
      expect(v[k.indexOf("result")]?.t).toBe(2);
      return v[k.indexOf("error")]?.s.message?.s;
    };
    const order = async (k: string, orderId: string) => result<OrderDetail | null>(await call("getOrder", { token: token(k), data: { orderId } }));

    beforeAll(async () => {
      const c = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token("admin")}` } } });
      for (const v of ["one", "two"] as const) {
        const { data, error } = await c.from("venues").select("id").eq("name", venueNames[v]).single();
        if (error) throw new Error(error.message);
        venue[v] = data.id as string;
      }
      supplierA = result<{ id: string; name: string }[]>(await call("getSuppliers", { token: token("manager1") })).find((s) => s.name === "Pur Supplier A")!.id;
      // In stock 1, minimum 2, par 6, price 4.00, from Pur Supplier A: the par suggests 5.
      for (const k of placers) {
        const name = `req smoke pur ${k} ${run}`;
        const id = result<string>(await call("addVenueIngredientDirect", { token: token("manager1"), data: { venueId: venue.one, name, category: "Spirit", unit: "700ml", quantity: 1 } }));
        result<unknown>(await call("updateVenueIngredient", { token: token("manager1"), data: { venueIngredientId: id, fields: { price: 4 } } }));
        result<unknown>(await call("setItemSupplier", { token: token("manager1"), data: { venueIngredientId: id, supplierId: supplierA } }));
        result<unknown>(await call("setStockMinimum", { token: token("manager1"), data: { venueIngredientId: id, min: 2 } }));
        result<unknown>(await call("setStockPar", { token: token("supervisor1"), data: { venueIngredientId: id, par: 6 } }));
        items.set(k, { id, name });
      }
    });

    // The basket only offers ingredients of the venue's menus, so the Bartender asks for the menu's Test Gin. Its line rides on the same order with nothing delivered,
    // and the order is then closed, so Test Gin's stock and price never move.
    it.each(placers)("%s: a request is reviewed; an order is created, filled, sent, part received with a new price and closed", async (k) => {
      const item = items.get(k)!;
      const me = accountByKey(k).email;
      const catalogue = async () => result<(Row & { supplierId?: string | null })[]>(await call("getCatalogue", { token: token("manager1"), data: { venueId: venue.one } }));
      const gin = (await catalogue()).find((r) => r.name === TEST_INGREDIENT.name)!;
      expect(gin.supplierId).toBe(supplierA);
      // A Bartender asks for 2; the request line matches the venue's item.
      const sent = result<{ id: string; duplicate: boolean }>(await call("submitRequest", { token: token("bartender1"), data: { lines: [{ kind: "ingredient", id: TEST_INGREDIENT.name, qty: 2 }], notes: "", clientKey: `smoke-pur-${k}-${run}` } }));
      const readLine = async () => result<RequestLine[]>(await call("getRequestLines", { token: token(k), data: { scope: `venue:${venue.one}` } })).find((l) => l.requestId === sent.id)!;
      const line = await readLine();
      expect(line).toMatchObject({ venueIngredientId: gin.id, status: "pending" });
      // Head office (the Super Admin) reviews any venue's requests since 0033, recorded as themself.
      result<unknown>(await call("reviewRequestLine", { token: token(k), data: { lineId: line.id, approve: true, quantity: 3 } }));
      expect(await readLine()).toMatchObject({ status: "approved", qtyApproved: 3, reviewerEmail: me });

      // Suggestions: the new item's par 6 − 1 in stock = 5; Test Gin for the approved request (with any other approved line for it).
      const sug = result<{ lines: Suggested[] }>(await call("getSuggestions", { token: token(k), data: { venueId: venue.one, supplierId: supplierA } })).lines;
      const mine = sug.find((l) => l.venueIngredientId === item.id)!;
      expect([mine.suggested, mine.requested, mine.qty]).toEqual([5, 0, 5]);
      const asked = sug.find((l) => l.venueIngredientId === gin.id)!;
      expect(asked.requestLines.map((r) => r.id)).toContain(line.id);

      const orderId = result<string>(await call("createPurchaseOrder", { token: token(k), data: { venueId: venue.one, supplierId: supplierA } }));
      orders.set(k, orderId);
      const lines = [{ venueIngredientId: item.id, qty: mine.qty }, { venueIngredientId: gin.id, qty: asked.qty, requestLineIds: asked.requestLines.map((r) => r.id) }];
      expect(result<number>(await call("setOrderLines", { token: token(k), data: { orderId, version: 1, lines } }))).toBe(2);
      let o = (await order(k, orderId))!;
      expect(o.order).toMatchObject({ status: "draft", version: 2, venueId: venue.one });
      const mineLine = o.lines.find((l) => l.venueIngredientId === item.id)!;
      const ginLine = o.lines.find((l) => l.venueIngredientId === gin.id)!;
      expect([mineLine.qtyOrdered, mineLine.expectedPrice, mineLine.unit]).toEqual([5, 4, "700ml"]);
      expect(ginLine.expectedPrice).toBe(gin.price);
      expect(o.order.value).toBeCloseTo(5 * 4 + asked.qty * gin.price!, 6);
      expect(o.venueSupplier?.accountNumber).toBe("PUR-ACC-001");
      expect(result<number>(await call("sendPurchaseOrder", { token: token(k), data: { orderId, version: 2 } }))).toBe(3);
      expect(result<Record<string, number>>(await call("getOnOrder", { token: token(k), data: { venueId: venue.one } }))[item.id]).toBe(5);
      expect((await readLine()).status).toBe("ordered");

      // A stale version is refused. The new item arrives in full at 4.50, Test Gin doesn't come; a retry with the same client key returns the same receipt.
      const receive = (version: number) => call("receivePurchaseOrder", { token: token(k), data: { orderId, version, clientKey: `smoke-pur-rcv-${k}-${run}`, lines: [{ orderLineId: mineLine.id, qty: 5, price: 4.5 }, { orderLineId: ginLine.id, qty: 0 }] } });
      await refused(await receive(2), ORDER_CONFLICT_MESSAGE);
      const receipt = result<string>(await receive(3));
      expect(result<string>(await receive(3))).toBe(receipt);
      o = (await order(k, orderId))!;
      expect(o.order).toMatchObject({ status: "part_received", version: 4 });
      expect(o.lines.find((l) => l.id === mineLine.id)).toMatchObject({ qtyReceived: 5 });
      expect((await readLine()).status).toBe("ordered");
      // "The rest isn't coming": closing receives the order and the request line.
      expect(result<number>(await call("closePurchaseOrder", { token: token(k), data: { orderId, version: 4 } }))).toBe(5);
      expect((await order(k, orderId))!.order.status).toBe("received");
      expect((await readLine()).status).toBe("received");

      // Stock 1 + 5 and price 4.50 on the new item, history naming whoever received it; Test Gin unchanged; spend counts the delivery.
      const after = await catalogue();
      expect(after.filter((r) => r.id === item.id).map((r) => [r.qty, r.price])).toEqual([[6, 4.5]]);
      expect(after.filter((r) => r.id === gin.id).map((r) => [r.qty, r.price])).toEqual([[gin.qty, gin.price]]);
      const h = result<{ reason: string; actorEmail: string }[]>(await call("getHistory", { token: token("manager1"), data: { venueIngredientId: item.id } }));
      expect(h.filter((m) => m.reason === "delivery" || m.reason === "price").map((m) => [m.reason, m.actorEmail]).sort()).toEqual([["delivery", me], ["price", me]]);
      const spend = result<{ venueId: string; qty: number; price: number | null }[]>(await call("getSpend", { token: token(k), data: { scope: `venue:${venue.one}` } }));
      expect(spend.some((l) => l.venueId === venue.one && l.qty === 5 && l.price === 4.5)).toBe(true);
      expect(result<{ id: string }[]>(await call("getOrders", { token: token(k), data: { scope: `venue:${venue.one}` } })).some((x) => x.id === orderId)).toBe(true);
    });

    it.each(["bartender1", "viewer1"])("%s is refused every purchasing read and write, and nothing they read carries a price, spend or account detail", async (k) => {
      const orderId = orders.get("manager1")!;
      const reads: [FnName, unknown][] = [
        ["getOrders", { scope: "all" }], ["getOrder", { orderId }], ["getSuggestions", { venueId: venue.one, supplierId: supplierA }], ["getSuppliers", {}],
        ["getVenueSuppliers", { venueId: venue.one }], ["getOnOrder", { venueId: venue.one }], ["getRequestLines", { scope: "all" }], ["getSpend", { scope: "all" }],
      ];
      for (const [fn, data] of reads) {
        const r = await call(fn, { token: token(k), data });
        expect(errorOf(r), fn).toBe(DENIED_MESSAGE);
        for (const m of [...PURCHASING_MARKERS, DELIVERED]) expect(r.text, fn).not.toContain(m);
      }
      await refused(await call("createPurchaseOrder", { token: token(k), data: { venueId: venue.one, supplierId: supplierA } }), DENIED_MESSAGE);
      await refused(await call("sendPurchaseOrder", { token: token(k), data: { orderId, version: 1 } }), DENIED_MESSAGE);
      await refused(await call("receivePurchaseOrder", { token: token(k), data: { orderId, version: 4, clientKey: `smoke-pur-no-${k}-${run}`, lines: [{ orderLineId: crypto.randomUUID(), qty: 1 }] } }), DENIED_MESSAGE);
      await refused(await call("setStockPar", { token: token(k), data: { venueIngredientId: items.get("manager1")!.id, par: 9 } }), DENIED_MESSAGE);
      // Their own catalogue, stock and bar after the deliveries: no cost field, and no price, supplier or account detail anywhere. (The bar keeps its key names,
      // e.g. a recipe line's supplier, which every role sees, so it is checked by value: the delivered price and the markers.)
      const bar = await call("getVenueBar", { token: token(k) });
      for (const m of [...PURCHASING_MARKERS, ...INVENTORY_COST_MARKERS, DELIVERED]) expect(bar.text).not.toContain(m);
      for (const r of [await call("getCatalogue", { token: token(k), data: { venueId: venue.one } }), await call("getOverview", { token: token(k), data: { scope: "all" } })]) {
        expect(r.status).toBe(200);
        expect(r.text).not.toMatch(/"(price|supplier|supplierId|itemCode|referencePrice|expectedPrice|invoicePrice|accountNumber)"/);
        for (const m of [...PURCHASING_MARKERS, ...INVENTORY_COST_MARKERS, DELIVERED]) expect(r.text).not.toContain(m);
      }
      expect(result<Row[]>(await call("getCatalogue", { token: token(k), data: { venueId: venue.one } })).find((x) => x.id === items.get("manager1")!.id)?.qty).toBe(6);
    });

    // Spec 3: prices and supplier details never reach Bartenders or Viewers from the server. The delivered item's history holds a delivery and a price change.
    it.each(["bartender1", "viewer1"])("%s's stock history of a delivered item carries no price and no supplier", async (k) => {
      const h = await call("getHistory", { token: token(k), data: { venueIngredientId: items.get("manager1")!.id } });
      const rows = result<{ reason: string; note: string | null }[]>(h);
      expect(rows.some((m) => m.reason === "delivery")).toBe(true);
      for (const m of rows) expect(m.note ?? "", m.reason).not.toMatch(/price \d|Pur Supplier|4\.5/);
      for (const m of [...PURCHASING_MARKERS, ...INVENTORY_COST_MARKERS]) expect(h.text).not.toContain(m);
    });

    it.each(["manager2", "supervisor2"])("%s, at another venue and brand, can't see or touch Test One's orders, requests or suppliers", async (k) => {
      const orderId = orders.get("supervisor1")!;
      expect(await order(k, orderId)).toBeNull();
      for (const scope of ["all", `venue:${venue.one}`]) {
        expect(result<{ venueId: string }[]>(await call("getOrders", { token: token(k), data: { scope } })).every((x) => x.venueId === venue.two)).toBe(true);
        expect(result<{ venueId: string }[]>(await call("getRequestLines", { token: token(k), data: { scope } })).every((x) => x.venueId === venue.two)).toBe(true);
      }
      expect(result<{ name: string }[]>(await call("getSuppliers", { token: token(k) })).map((s) => s.name)).not.toContain("Pur Supplier A");
      const vs = await call("getVenueSuppliers", { token: token(k), data: { venueId: venue.one } });
      expect(vs.text).not.toContain("PUR-ACC");
      await refused(await call("createPurchaseOrder", { token: token(k), data: { venueId: venue.one, supplierId: supplierA } }), DENIED_MESSAGE);
      await refused(await call("cancelPurchaseOrder", { token: token(k), data: { orderId, version: 4 } }), DENIED_MESSAGE);
      await refused(await call("setStockPar", { token: token(k), data: { venueIngredientId: items.get("supervisor1")!.id, par: 9 } }), DENIED_MESSAGE);
      const lines = result<RequestLine[]>(await call("getRequestLines", { token: token("manager1"), data: { scope: `venue:${venue.one}` } }));
      await refused(await call("reviewRequestLine", { token: token(k), data: { lineId: lines[0]!.id, approve: false } }), DENIED_MESSAGE);
      expect((await order("supervisor1", orderId))!.order.status).toBe("received");
    });
  });

  describe("notifications, per role", () => {
    type A = { key: string; type: string; severity: string; venueId: string; venueName: string; title: string; href: string; since: string };
    type Answer = { alerts: A[]; seen: string[]; partial: boolean };
    // Exactly the Alert type's keys: nothing else (price, cost, supplier, item code) can ride along.
    const ALERT_KEYS = ["href", "key", "severity", "since", "title", "type", "venueId", "venueName"];
    const venueOne = { id: "" };
    const ask = async (k: string, data?: unknown) => {
      const r = await call("getNotifications", { token: token(k), data });
      return { r, answer: result<Answer>(r) };
    };
    beforeAll(async () => {
      const c = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false }, global: { headers: { Authorization: `Bearer ${token("admin")}` } } });
      const { data, error } = await c.from("venues").select("id").eq("name", venueNames.one).single();
      if (error) throw new Error(error.message);
      venueOne.id = data.id as string;
    });

    it("a Viewer gets the empty answer", async () => {
      const { answer } = await ask("viewer1");
      expect(answer).toEqual({ alerts: [], seen: [], partial: false });
    });
    it.each(["admin", "manager1", "supervisor1", "bartender1", "manager2", "supervisor2", "bartender2"])("%s's alerts have only the Alert keys, and no price, cost, supplier or item code", async (k) => {
      const { r, answer } = await ask(k);
      expect(answer.partial).toBe(false);
      for (const a of answer.alerts) expect(Object.keys(a).sort(), a.key).toEqual(ALERT_KEYS);
      expect(r.text).not.toMatch(/"(price|cost|supplier|supplierId|itemCode|referencePrice|expectedPrice|invoicePrice|accountNumber)"/);
      // A price like 9.99 also turns up inside timestamps (…19.995688), so numbers are matched as whole numbers.
      for (const m of [...TEST_COST_MARKERS, ...INVENTORY_COST_MARKERS, ...PURCHASING_MARKERS]) {
        if (/^[0-9.]+$/.test(m)) expect(r.text, m).not.toMatch(new RegExp("(?<![0-9.])" + m.replace(/\./g, "[.]") + "(?![0-9])"));
        else expect(r.text, m).not.toContain(m);
      }
    });
    it("a Venue Manager and a Supervisor see Test One's seeded alerts, and only Test One's", async () => {
      for (const k of ["manager1", "supervisor1"]) {
        const { answer } = await ask(k);
        const titles = answer.alerts.map((a) => a.title).join("|");
        for (const t of [NTF_SEED.overdueCheck, NTF_SEED.failedCheck, NTF_SEED.lowItem]) expect(titles, `${k}: ${t}`).toContain(t);
        expect(new Set(answer.alerts.map((a) => a.venueId))).toEqual(new Set([venueOne.id]));
        expect(new Set(answer.alerts.map((a) => a.type))).toEqual(new Set(["check_overdue", "check_failed", "low_stock", "order_late", "request_waiting"]));
      }
    });
    it("a Bartender sees overdue checks only", async () => {
      const { answer } = await ask("bartender1");
      expect(answer.alerts.length).toBeGreaterThan(0);
      expect(new Set(answer.alerts.map((a) => a.type))).toEqual(new Set(["check_overdue"]));
      expect(new Set(answer.alerts.map((a) => a.venueId))).toEqual(new Set([venueOne.id]));
    });
    it("the Super Admin gets head-office summaries that keep the venue in the link", async () => {
      const { answer } = await ask("admin");
      expect(answer.alerts.length).toBeGreaterThan(0);
      for (const a of answer.alerts) {
        expect(a.key).toMatch(/^ho:[0-9a-f-]{36}:[a-z_]+:\d+$/);
        expect(a.href).toBe(`${a.href.split("?")[0]}?venue=venue:${a.venueId}`);
      }
      expect(answer.alerts.some((a) => a.venueId === venueOne.id)).toBe(true);
    });
    it("another venue's staff never see Test One's alerts, whatever venue they name", async () => {
      for (const k of ["manager2", "supervisor2", "bartender2"]) {
        const { answer } = await ask(k, { venueId: venueOne.id });
        expect(answer.alerts.some((a) => a.venueId === venueOne.id), k).toBe(false);
      }
    });
    it("a bad venue id is refused by the validator", async () => {
      await refused(await call("getNotifications", { token: token("manager1"), data: { venueId: "nope" } }), "Invalid venue.");
    });
  });

  describe("page loads", () => {
    const load = async (to: string) => {
      const res = await fetch(`${base}${to}`);
      return { status: res.status, html: await res.text() };
    };
    it.each(["/", "/home"])("%s serves the app shell", async (to) => {
      const { status, html } = await load(to);
      expect(status).toBe(200);
      expect(html).toContain("<html");
      expect(html).not.toContain("This page didn't load");
    });
    it("/notifications serves the app shell", async () => {
      const { status, html } = await load("/notifications");
      expect(status).toBe(200);
      expect(html).toContain("<html");
      expect(html).not.toContain("This page didn't load");
    });
    it("/m/<token> renders the venue's menu on the server, with no costs", async () => {
      const { status, html } = await load(`/m/${await menuToken()}`);
      expect(status).toBe(200);
      expect(html).toContain(venueNames.one);
      expect(html).toContain(TEST_COCKTAIL.name);
      for (const m of TEST_COST_MARKERS) expect(html).not.toContain(m);
    });
  });

  describe("validators", () => {
    it("reject a bad clientKey before anything is saved", async () => {
      await refused(await call("submitRequest", { token: token("bartender1"), data: { lines: [], notes: "", clientKey: "no" } }), "Invalid request.");
    });
    it("reject a bad account id", async () => {
      await refused(await call("setStaffRole", { token: token("manager1"), data: { id: "not-a-uuid", role: "viewer" } }), "Invalid account.");
    });
    it("reject a bad public menu token", async () => {
      await refused(await call("getPublicMenu", { data: { token: "nope" } }), "Menu not found");
    });
  });

  describe("cross-site protection", () => {
    it("refuses a cross-site call, even with a valid token", async () => {
      const r = await call("listUsers", { token: token("manager1"), site: "cross-site" });
      expect(r.status).toBe(403);
      expect(r.text).not.toContain("backbar-test");
    });
  });
});
