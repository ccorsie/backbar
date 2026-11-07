// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { isTestProjectUrl, orgNames, SEED_SUPPLIERS, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// Notifications (Plan D, migration 0034): the expected delivery date on an order, set only when the order is sent.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run notification tests against anything but the back-bar-test project.");

type Result = { data: unknown; error: { code?: string; message?: string } | null };
const RLS = "42501";

// Europe/London calendar date, shifted by whole days.
const londonDate = (offsetDays: number) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
};

describe.skipIf(!url || !key || !seed || !secret)("order expected date on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const db = (k: string) => clients.get(k)!;
  const venueId = {} as Record<TestVenue, string>;
  let supplierA1 = "";
  let item = "";
  const must = <T,>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    if (r.data == null) throw new Error(`${what}: no row`);
    return r.data;
  };
  const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
  const code = (r: Result, c: string) => expect(r.error?.code, r.error?.message).toBe(c);

  // A draft at Test One with one line, made by supervisor1. Returns the order id and its version.
  const draft = async () => {
    const o = await db("supervisor1").rpc("create_purchase_order", { _venue: venueId.one, _supplier: supplierA1, _notes: null });
    ok(o);
    const id = o.data as string;
    const v = await db("supervisor1").rpc("set_order_lines", { _order: id, _lines: [{ vi: item, qty: 1 }], _version: 1 });
    ok(v);
    return { id, version: v.data as number };
  };
  const send = (k: string, order: string, version: number, expected?: string | null) =>
    db(k).rpc("send_purchase_order", expected === undefined ? { _order: order, _version: version } : { _order: order, _version: version, _expected: expected });
  const row = async (id: string) => must(await service().from("purchase_orders").select("status, expected_date, version").eq("id", id).single(), "order");

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
    }
    const svc = service();
    const orgs: Record<string, string> = {};
    for (const v of ["one", "two", "three"] as const) {
      const data = must(await svc.from("venues").select("id, organisation_id").eq("name", venueNames[v]).single(), "venue");
      venueId[v] = data.id;
      orgs[venueOrg[v]] = data.organisation_id;
    }
    const a1 = SEED_SUPPLIERS.find((s) => s.key === "a1")!;
    const org = must(await svc.from("organisations").select("id").eq("name", orgNames[a1.org]).single(), "organisation");
    supplierA1 = must(await svc.from("suppliers").select("id").eq("organisation_id", org.id).eq("name", a1.name).single(), "supplier").id;
    const rows = must(await svc.from("venue_ingredients").select("id, ingredients(name), venue_ingredient_costs(supplier_id)").eq("venue_id", venueId.one), "items") as unknown as { id: string; ingredients: { name: string }; venue_ingredient_costs: { supplier_id: string | null } | { supplier_id: string | null }[] | null }[];
    const inv = rows.find((r) => r.ingredients.name === "Inv Gin");
    if (!inv) throw new Error("Seed item Inv Gin not found. Run scripts/seed-rbac-test.ts first.");
    item = inv.id;
  }, 120_000);

  it("a Supervisor sends with tomorrow's date and it is stored", async () => {
    const d = await draft();
    const tomorrow = londonDate(1);
    const r = await send("supervisor1", d.id, d.version, tomorrow);
    ok(r);
    const o = await row(d.id);
    expect(o.status).toBe("sent");
    expect(o.expected_date).toBe(tomorrow);
    expect(o.version).toBe(r.data);
  });

  it("today's date (London) is accepted", async () => {
    const d = await draft();
    const today = londonDate(0);
    ok(await send("supervisor1", d.id, d.version, today));
    expect((await row(d.id)).expected_date).toBe(today);
  });

  it("yesterday's date is refused with 22023 and the order stays a draft", async () => {
    const d = await draft();
    const r = await send("supervisor1", d.id, d.version, londonDate(-1));
    code(r, "22023");
    expect(r.error?.message).toMatch(/can't be in the past/);
    const o = await row(d.id);
    expect(o.status).toBe("draft");
    expect(o.expected_date).toBeNull();
    expect(o.version).toBe(d.version);
  });

  it("sending with no date (old two-argument call) stores null", async () => {
    const d = await draft();
    ok(await send("supervisor1", d.id, d.version));
    const o = await row(d.id);
    expect(o.status).toBe("sent");
    expect(o.expected_date).toBeNull();
  });

  it("sending with an explicit null date stores null", async () => {
    const d = await draft();
    ok(await send("supervisor1", d.id, d.version, null));
    expect((await row(d.id)).expected_date).toBeNull();
  });

  it.each(["bartender1", "viewer1", "supervisor2"])("%s cannot send an order at Test One, with or without a date", async (k) => {
    const d = await draft();
    code(await send(k, d.id, d.version, londonDate(2)), RLS);
    code(await send(k, d.id, d.version), RLS);
    const o = await row(d.id);
    expect(o.status).toBe("draft");
    expect(o.expected_date).toBeNull();
  });

  it.each(["admin", "manager1", "supervisor1", "bartender1", "viewer1", "supervisor2"])("%s cannot change expected_date directly", async (k) => {
    const d = await draft();
    ok(await send("supervisor1", d.id, d.version, londonDate(3)));
    const r = await db(k).from("purchase_orders").update({ expected_date: londonDate(9) }).eq("id", d.id).select();
    if (r.error) expect(r.error.code, r.error.message).toBe(RLS);
    else expect(r.data).toEqual([]);
    expect((await row(d.id)).expected_date).toBe(londonDate(3));
  });
});
