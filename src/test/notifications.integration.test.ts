// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import { DENIED_MESSAGE } from "@/lib/inventory";
import { getNotificationsAs, markNotificationsSeenAs, type NotificationsHooks } from "@/lib/notifications.server";
import { dateLabel } from "@/lib/purchasing";
import type { AuthContext } from "@/lib/users.server";
import { INVENTORY_COST_MARKERS, isTestProjectUrl, NTF_SEED, orgNames, PURCHASING_MARKERS, SEED_SUPPLIERS, testAccounts, testPassword, venueNames, venueOrg, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
// Notifications (Plan D, migration 0034): the expected delivery date on an order, set only when the order is sent.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run notification tests against anything but the back-bar-test project.");

// One sign-in per account for the whole file (the auth rate limit is tight): the three groups below share these sessions.
type Session = { client: SupabaseClient; id: string };
let signedIn: Promise<Map<string, Session>> | null = null;
const signInAll = () => (signedIn ??= (async () => {
  const out = new Map<string, Session>();
  for (const a of testAccounts) {
    const client = createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await client.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
    if (error) throw new Error(`Sign-in failed for ${a.key}: ${error.message}. Run scripts/seed-rbac-test.ts first.`);
    out.set(a.key, { client, id: data.user!.id });
  }
  return out;
})());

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
    for (const [k, v] of await signInAll()) clients.set(k, v.client);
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

// Seen keys (migration 0035): which alerts each user has already seen. One row per user, written only by mark_notifications_seen.
describe.skipIf(!url || !key || !seed || !secret)("notification seen keys on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const ids = new Map<string, string>();
  const db = (k: string) => clients.get(k)!;
  const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();
  const code = (r: Result, c: string) => expect(r.error?.code, r.error?.message).toBe(c);
  const mark = (k: string, keys: string[]) => db(k).rpc("mark_notifications_seen", { _keys: keys });
  const stored = async (k: string) => {
    const r = await service().from("notification_seen").select("keys, seen_at").eq("user_id", ids.get(k)!).maybeSingle();
    if (r.error) throw new Error(r.error.message);
    return r.data as { keys: string[]; seen_at: string } | null;
  };
  const writers = ["admin", "useradmin", "manager1", "supervisor1", "bartender1", "supervisor2"];

  beforeAll(async () => {
    for (const [k, v] of await signInAll()) { clients.set(k, v.client); ids.set(k, v.id); }
    // Start clean: the table is service-only for writes, and these accounts are the test accounts.
    const r = await service().from("notification_seen").delete().in("user_id", [...ids.values()]);
    if (r.error) throw new Error(r.error.message);
  }, 120_000);

  it.each(writers)("%s writes their own row and gets it back", async (k) => {
    ok(await mark(k, ["a:1", "b:2"]));
    const row = await stored(k);
    expect(row?.keys).toEqual(["a:1", "b:2"]);
    const own = await db(k).from("notification_seen").select("user_id, keys");
    ok(own);
    expect(own.data).toEqual([{ user_id: ids.get(k), keys: ["a:1", "b:2"] }]);
  });

  it("each role reads only its own row, never another user's", async () => {
    ok(await mark("manager1", ["m1"]));
    ok(await mark("bartender1", ["b1"]));
    for (const k of ["manager1", "bartender1", "admin"]) {
      const r = await db(k).from("notification_seen").select("user_id");
      ok(r);
      expect((r.data as { user_id: string }[]).map((x) => x.user_id)).toEqual([ids.get(k)]);
    }
    const other = await db("bartender1").from("notification_seen").select("keys").eq("user_id", ids.get("manager1")!);
    ok(other);
    expect(other.data).toEqual([]);
  });

  it("the function writes the caller's row whatever is sent", async () => {
    ok(await mark("supervisor1", ["mine"]));
    // A user id passed as an extra argument is not accepted, and no other row is touched.
    const r = await db("supervisor1").rpc("mark_notifications_seen", { _keys: ["x"], _user: ids.get("manager1") } as never);
    expect(r.error).not.toBeNull();
    expect((await stored("manager1"))?.keys).toEqual(["m1"]);
    expect((await stored("supervisor1"))?.keys).toEqual(["mine"]);
  });

  it.each(["admin", "manager1", "supervisor1", "bartender1", "viewer1", "useradmin"])("%s cannot insert, update or delete directly", async (k) => {
    const before = await stored(k);
    const ins = await db(k).from("notification_seen").insert({ user_id: ids.get(k)!, keys: ["evil"], seen_at: new Date().toISOString() });
    code(ins, RLS);
    const upd = await db(k).from("notification_seen").update({ keys: ["evil"] }).eq("user_id", ids.get(k)!).select();
    if (upd.error) code(upd, RLS);
    else expect(upd.data).toEqual([]);
    const del = await db(k).from("notification_seen").delete().eq("user_id", ids.get(k)!).select();
    if (del.error) code(del, RLS);
    else expect(del.data).toEqual([]);
    expect(await stored(k)).toEqual(before);
  });

  it("a Viewer is refused by mark_notifications_seen and nothing is written", async () => {
    const r = await mark("viewer1", ["v"]);
    code(r, RLS);
    expect(await stored("viewer1")).toBeNull();
  });

  it("a second call replaces the keys, it does not append", async () => {
    ok(await mark("manager2", ["one", "two", "three"]));
    const first = await stored("manager2");
    ok(await mark("manager2", ["four"]));
    const second = await stored("manager2");
    expect(second?.keys).toEqual(["four"]);
    expect(new Date(second!.seen_at).getTime()).toBeGreaterThanOrEqual(new Date(first!.seen_at).getTime());
    ok(await mark("manager2", []));
    expect((await stored("manager2"))?.keys).toEqual([]);
  });

  it("500 keys are accepted, 501 are refused with 22023 and the old keys stay", async () => {
    const keys = (n: number) => Array.from({ length: n }, (_, i) => `k${i}`);
    ok(await mark("bartender2", keys(500)));
    expect((await stored("bartender2"))?.keys).toHaveLength(500);
    ok(await mark("bartender2", ["keep"]));
    const r = await mark("bartender2", keys(501));
    code(r, "22023");
    expect(r.error?.message).toMatch(/too many|at most 500/i);
    expect((await stored("bartender2"))?.keys).toEqual(["keep"]);
  });

  it("a key of 201 characters is refused and nothing is written; 200 is accepted", async () => {
    ok(await mark("supervisor2", ["x".repeat(200)]));
    ok(await mark("supervisor2", ["safe"]));
    const r = await mark("supervisor2", ["y".repeat(201)]);
    expect(r.error).not.toBeNull();
    expect(r.error?.code).toBe("22023"); // the function raises before the insert, so the table check is never reached
    expect((await stored("supervisor2"))?.keys).toEqual(["safe"]);
  });

  it("anon cannot execute it or read the table", async () => {
    const a = anon();
    const r = await a.rpc("mark_notifications_seen", { _keys: ["a"] });
    expect(r.error).not.toBeNull();
    expect(["42501", "PGRST202"]).toContain(r.error?.code);
    // The 3-argument send_purchase_order (migration 0034) is not executable by anon either.
    const s = await a.rpc("send_purchase_order", { _order: "00000000-0000-4000-8000-000000000000", _version: 1, _expected: null });
    expect(s.error).not.toBeNull();
    expect(["42501", "PGRST202"]).toContain(s.error?.code);
    const t = await a.from("notification_seen").select("user_id");
    if (t.error) expect(["42501", "PGRST205"]).toContain(t.error.code);
    else expect(t.data).toEqual([]);
  });
});

// The server layer (notifications.server.ts) per role with each role's real session, on the rows scripts/seed-rbac-test.ts puts at Test One:
// an overdue check, a failed reading, a low item, a late order and a waiting request line. Test Two is never seeded; head office sees Test One's summaries.
describe.skipIf(!url || !key || !seed || !secret)("notifications server layer on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const userId = new Map<string, string>();
  const venueId = {} as Record<TestVenue, string>;
  let lateOrderLabel = "";
  // Built exactly as requireSupabaseAuth builds it: the caller's token on a publishable-key client, verified with getClaims.
  const as = async (k: string): Promise<AuthContext> => {
    const token = (await clients.get(k)!.auth.getSession()).data.session!.access_token;
    const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.auth.getClaims(token);
    if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
    return { supabase, userId: data.claims.sub, claims: data.claims };
  };
  const get = async (k: string, venue?: string, hooks?: NotificationsHooks) => getNotificationsAs(await as(k), venue, hooks);
  const types = (r: { alerts: { type: string }[] }) => r.alerts.map((a) => a.type).sort();
  const titles = (r: { alerts: { title: string }[] }) => r.alerts.map((a) => a.title);
  const ALL_TYPES = ["check_failed", "check_overdue", "low_stock", "order_late", "request_waiting"];
  const alertKeys = ["href", "key", "severity", "since", "title", "type", "venueId", "venueName"];

  const must = <T,>(r: { data: T; error: { message: string } | null }, what: string): NonNullable<T> => {
    if (r.error) throw new Error(`${what}: ${r.error.message}`);
    if (r.data == null) throw new Error(`${what}: no row`);
    return r.data;
  };

  beforeAll(async () => {
    for (const [k, v] of await signInAll()) { clients.set(k, v.client); userId.set(k, v.id); }
    const svc = service();
    for (const v of ["one", "two", "three"] as const) venueId[v] = must(await svc.from("venues").select("id").eq("name", venueNames[v]).single(), "venue").id;
    // The failed reading is for today's period: add one if the seed ran on an earlier day (entries are append-only, so this only ever adds).
    const failed = must(await svc.from("compliance_checks").select("id").eq("venue_id", venueId.one).eq("name", NTF_SEED.failedCheck).single(), "Seed check missing. Run scripts/seed-rbac-test.ts first");
    const today = londonDate(0);
    const have = must(await svc.from("compliance_entries").select("id").eq("check_id", failed.id).eq("period_start", today).limit(5), "entries");
    if (!have.length) must(await svc.from("compliance_entries").insert({ check_id: failed.id, venue_id: venueId.one, period_start: today, reading: 9, result: "failed", note: "Test: too warm", done_by_email: "test" }).select("id").single(), "failed entry");
    const late = must(await svc.from("purchase_orders").select("id").eq("venue_id", venueId.one).eq("notes", NTF_SEED.lateOrderNotes).single(), "Seed late order missing. Run scripts/seed-rbac-test.ts first");
    lateOrderLabel = late.id.slice(0, 8);
    const r = await svc.from("notification_seen").delete().in("user_id", [...userId.values()]);
    if (r.error) throw new Error(r.error.message);
  }, 120_000);

  it.each(["manager1", "supervisor1"])("%s gets all five alerts at their own venue", async (k) => {
    const r = await get(k);
    expect(r.partial).toBe(false);
    for (const a of r.alerts) expect(a.venueId).toBe(venueId.one);
    for (const a of r.alerts) expect(a.venueName).toBe(venueNames.one);
    // Other tests also make low items, orders and requests at Test One, so check the seeded ones are there rather than the exact set.
    expect(new Set(types(r))).toEqual(new Set(ALL_TYPES));
    expect(titles(r)).toEqual(expect.arrayContaining([
      `${NTF_SEED.overdueCheck} is overdue`,
      `${NTF_SEED.failedCheck} failed`,
      `${NTF_SEED.lowItem} is running low (1 left, minimum 3)`,
      `Order ${lateOrderLabel} is late (expected ${dateLabel(NTF_SEED.lateOrderDate)})`,
      `${NTF_SEED.pendingLine} is waiting for review`,
    ]));
    const sev = (t: string) => r.alerts.find((a) => a.type === t)!.severity;
    expect([sev("check_overdue"), sev("check_failed"), sev("order_late"), sev("low_stock"), sev("request_waiting")]).toEqual(["red", "red", "red", "amber", "amber"]);
    expect(r.alerts.find((a) => a.type === "order_late" && a.title.includes(lateOrderLabel))!.href).toMatch(/^\/orders\/[0-9a-f-]{36}$/);
  });

  it("a Venue Manager sending another venue's id gets their own venue's alerts", async () => {
    const own = await get("manager1");
    const sent = await get("manager1", venueId.two);
    expect(sent).toEqual(own);
    expect(sent.alerts.length).toBeGreaterThan(0);
    expect(await get("supervisor1", venueId.three)).toEqual(await get("supervisor1"));
  });

  it("each check reads entries from its own window start, never from a longer-period check's", async () => {
    const svc = service();
    const start = londonDate(-30);
    const long = must(await svc.from("compliance_checks").insert({ venue_id: venueId.one, name: "NTF long period check", kind: "tick", unit: null, min_value: null, max_value: null, schedule: "every_n_days", weekday: null, day_of_month: null, every_n: 365, start_date: start, archived_at: null, created_by_email: "test" }).select("id").single(), "long check").id as string;
    try {
      const ctx = await as("manager1");
      const queries: { ids: string[]; since: string }[] = [];
      const realFrom = ctx.supabase.from.bind(ctx.supabase);
      // Records the check ids and the period_start floor of every compliance_entries read.
      (ctx.supabase as { from: unknown }).from = (table: string) => {
        const qb = realFrom(table as never) as any;
        if (table !== "compliance_entries") return qb;
        const rec: { ids: string[]; since: string } = { ids: [], since: "" };
        const sel = qb.select.bind(qb);
        qb.select = (...a: unknown[]) => {
          const q = sel(...a);
          const inn = q.in.bind(q), gte = q.gte.bind(q);
          q.in = (c: string, v: string[]) => { if (c === "check_id") rec.ids = v; return inn(c, v); };
          q.gte = (c: string, v: string) => { if (c === "period_start") rec.since = v; return gte(c, v); };
          if (!queries.includes(rec)) queries.push(rec);
          return q;
        };
        return qb;
      };
      const r = await getNotificationsAs(ctx);
      expect(r.partial).toBe(false);
      const longQ = queries.filter((q) => q.ids.includes(long));
      expect(longQ).toHaveLength(1);
      expect(longQ[0]!.since).toBe(start); // its own period start: the first period has no previous one
      expect(longQ[0]!.ids).toEqual([long]); // nobody else shares that window
      // Other test files leave weekly or monthly checks at Test One, so only the seeded daily check is pinned: it reads from yesterday, not from the long check's start.
      const daily = must(await svc.from("compliance_checks").select("id").eq("venue_id", venueId.one).eq("name", NTF_SEED.overdueCheck).is("archived_at", null).single(), "daily check").id as string;
      const dailyQ = queries.filter((q) => q.ids.includes(daily));
      expect(dailyQ).toHaveLength(1);
      expect(dailyQ[0]!.since).toBe(londonDate(-1));
      expect(dailyQ[0]!.ids).not.toContain(long);
      expect(titles(r)).toContain(`${NTF_SEED.overdueCheck} is overdue`);
    } finally {
      await svc.from("compliance_checks").update({ archived_at: new Date().toISOString() }).eq("id", long);
    }
  });

  it("a Bartender gets overdue checks only, and the other reads are never issued", async () => {
    const reads: string[] = [];
    const r = await get("bartender1", undefined, { beforeRead: (s) => { reads.push(s); } });
    expect(reads.sort()).toEqual(["compliance", "seen", "venues"]);
    expect(r.partial).toBe(false);
    expect(new Set(types(r))).toEqual(new Set(["check_overdue"]));
    expect(titles(r)).toContain(`${NTF_SEED.overdueCheck} is overdue`);
    expect(titles(r).join("|")).not.toMatch(/running low|is late|waiting for review/);
    expect(titles(r)).not.toContain(`${NTF_SEED.failedCheck} failed`); // a failed check is not a Bartender alert
    expect((await get("bartender1", venueId.two)).alerts).toEqual(r.alerts);
  });

  it("a Viewer gets nothing and no read is issued", async () => {
    const reads: string[] = [];
    const r = await get("viewer1", undefined, { beforeRead: (s) => { reads.push(s); } });
    expect(r).toEqual({ alerts: [], seen: [], partial: false });
    expect(reads).toEqual([]);
    expect(await get("viewer2", venueId.one)).toEqual({ alerts: [], seen: [], partial: false });
  });

  it.each(["manager2", "supervisor2", "bartender2"])("%s at Test Two (another brand) sees none of Test One's alerts", async (k) => {
    for (const venue of [undefined, venueId.one]) {
      const r = await get(k, venue);
      expect(r.partial).toBe(false);
      for (const a of r.alerts) expect(a.venueId).toBe(venueId.two);
      expect(titles(r).join("|")).not.toContain("ntf seed");
      expect(titles(r).join("|")).not.toContain(NTF_SEED.lowItem);
    }
  });

  it.each(["admin", "useradmin"])("head office (%s) gets one summary per venue and type, and can narrow to one venue", async (k) => {
    const all = await get(k);
    expect(all.partial).toBe(false);
    const one = all.alerts.filter((a) => a.venueId === venueId.one);
    expect(one.map((a) => a.type).sort()).toEqual(ALL_TYPES); // exactly one summary per type
    for (const a of one) {
      expect(a.key).toMatch(new RegExp(`^ho:${venueId.one}:${a.type}:\\d+$`));
      expect(a.title).toMatch(/^Test One: \d+ /);
      expect(a.venueName).toBe(venueNames.one);
    }
    expect(one.find((a) => a.type === "low_stock")!.title).toMatch(/^Test One: \d+ items? low on stock$/);
    expect(one.find((a) => a.type === "check_overdue")!.href).toBe(`/compliance?venue=venue:${venueId.one}`);
    // Summaries only, and the inactive venue gives nothing.
    expect(all.alerts.every((a) => a.key.startsWith("ho:"))).toBe(true);
    expect(all.alerts.some((a) => a.venueId === venueId.three)).toBe(false);

    const narrowed = await get(k, venueId.one);
    expect(narrowed.alerts).toEqual(one);
    expect((await get(k, venueId.two)).alerts.every((a) => a.venueId === venueId.two)).toBe(true);
    expect((await get(k, venueId.three)).alerts).toEqual([]);
  });

  it("every alert has exactly the Alert fields, and no price, cost or supplier reaches any role", async () => {
    for (const k of ["admin", "useradmin", "manager1", "supervisor1", "bartender1", "manager2"]) {
      const r = await get(k);
      for (const a of r.alerts) expect(Object.keys(a).sort(), k).toEqual(alertKeys);
      const text = JSON.stringify(r);
      expect(text, k).not.toMatch(/price|cost|supplier|item_?code/i);
      for (const m of [...INVENTORY_COST_MARKERS, ...PURCHASING_MARKERS, "INV-006"]) expect(text, `${k} ${m}`).not.toContain(m);
    }
  });

  it("returns the caller's seen keys, which markNotificationsSeenAs replaces", async () => {
    const ctx = await as("manager1");
    expect((await getNotificationsAs(ctx)).seen).toEqual([]);
    await markNotificationsSeenAs(ctx, ["a:1", "b:2"]);
    expect((await getNotificationsAs(ctx)).seen).toEqual(["a:1", "b:2"]);
    expect((await get("supervisor1")).seen).toEqual([]); // someone else's row is never read
    await markNotificationsSeenAs(ctx, []);
    expect((await getNotificationsAs(ctx)).seen).toEqual([]);
    await expect(markNotificationsSeenAs(await as("viewer1"), ["x"])).rejects.toThrow(DENIED_MESSAGE);
  });

  it.each(["compliance", "stock", "orders", "requests"] as const)("when the %s read fails, the other three still come back and partial is true", async (source) => {
    const r = await get("manager1", undefined, { beforeRead: (s) => { if (s === source) throw new Error("boom"); } });
    expect(r.partial).toBe(true);
    const kinds = new Set(types(r));
    const owned: Record<typeof source, string[]> = { compliance: ["check_overdue", "check_failed"], stock: ["low_stock"], orders: ["order_late"], requests: ["request_waiting"] };
    for (const t of ALL_TYPES) expect(kinds.has(t), `${source} down: ${t}`).toBe(!owned[source].includes(t));
  });

  it("when the seen read fails the alerts stay, seen is empty and partial is true", async () => {
    const ctx = await as("manager1");
    await markNotificationsSeenAs(ctx, ["keep"]);
    const r = await getNotificationsAs(ctx, undefined, { beforeRead: (s) => { if (s === "seen") throw new Error("boom"); } });
    expect(r.partial).toBe(true);
    expect(r.seen).toEqual([]);
    expect(new Set(types(r))).toEqual(new Set(ALL_TYPES));
    await markNotificationsSeenAs(ctx, []);
  });

  it("when the venues read fails there is nothing to name, so alerts are empty and partial is true", async () => {
    const r = await get("manager1", undefined, { beforeRead: (s) => { if (s === "venues") throw new Error("boom"); } });
    expect(r).toEqual({ alerts: [], seen: [], partial: true });
  });

  it("an account with no venue, or at the inactive venue, gets nothing", async () => {
    expect((await get("manager0")).alerts).toEqual([]);
    expect((await get("manager3")).alerts).toEqual([]);
    expect((await get("bartender3")).alerts).toEqual([]);
  });
});
