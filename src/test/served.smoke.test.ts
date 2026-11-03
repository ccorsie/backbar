// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createClient } from "@supabase/supabase-js";
import { fromCrossJSON, toJSONAsync } from "seroval";
import { beforeAll, describe, expect, it } from "vitest";

import { DENIED_MESSAGE } from "@/lib/inventory";
import { INVENTORY_COST_MARKERS, isTestProjectUrl, TEST_COST_MARKERS, TEST_COCKTAIL, accountByKey, testAccounts, testPassword, venueNames } from "./rbac-fixtures";

// Opt-in: the real served path of a production build, over HTTP: middleware, validators and the lazy *.server imports. scripts/smoke-served.ts starts the server and runs this.
const base = process.env["SMOKE_BASE_URL"];
const outputDir = process.env["SMOKE_OUTPUT_DIR"];
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
if (base && (!url || !isTestProjectUrl(url))) throw new Error("Refusing to run the smoke test against anything but the back-bar-test project.");
if (base && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw new Error("The smoke test only talks to a local server.");

type FnName = "listUsers" | "getVenueBar" | "submitRequest" | "setStaffRole" | "getPublicMenu" | "getCatalogue" | "getOverview" | "getHistory" | "getPendingRequests" | "requestStockItem" | "reviewStockItem" | "adjustStock" | "setStockMinimum";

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
    it("the public menu is served with no sign-in and no prices", async () => {
      const r = await call("getPublicMenu", { data: { token: await menuToken() } });
      expect(result<{ venue: string }>(r).venue).toBe(venueNames.one);
      expect(r.text).not.toMatch(/price|qty|supplier/i);
    });
  });

  describe("inventory, per role", () => {
    type Row = { id: string; venueId: string; name: string; qty: number | null; minQty: number | null; price?: number | null };
    type Overview = { scope: { kind: string; id?: string }; rows: Row[] };
    const costKeys = /"(price|supplier|itemCode|referencePrice)"/;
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
      expect(result<unknown>(await call("reviewStockItem", { token: token("supervisor1"), data: { requestId, approve: true, quantity: 3 } }))).toBeUndefined();
      const row = result<Row[]>(await call("getCatalogue", { token: token("bartender1"), data: { venueId: venue.one } })).find((r) => r.name === name)!;
      expect(row.qty).toBe(3);
      itemId = row.id;
    });
    it("a Supervisor updates the quantity and a Venue Manager sets the minimum; history names them", async () => {
      expect(result<number>(await call("adjustStock", { token: token("supervisor1"), data: { venueIngredientId: itemId, qty: 5, reason: "count" } }))).toBe(5);
      expect(result<unknown>(await call("setStockMinimum", { token: token("manager1"), data: { venueIngredientId: itemId, min: 2 } }))).toBeUndefined();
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
    it("the QR menu still carries no price or stock", async () => {
      const r = await call("getPublicMenu", { data: { token: await menuToken() } });
      expect(r.text).not.toMatch(/price|qty|supplier|stock|itemCode|minQty/i);
      for (const m of [...TEST_COST_MARKERS, ...INVENTORY_COST_MARKERS]) expect(r.text).not.toContain(m);
      const page = await (await fetch(`${base}/m/${await menuToken()}`)).text();
      for (const m of [...TEST_COST_MARKERS, ...INVENTORY_COST_MARKERS, name]) expect(page).not.toContain(m);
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
