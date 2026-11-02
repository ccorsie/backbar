// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Role } from "@/lib/permissions";
import { replaceRole } from "@/lib/staff-rules";
import { isTestProjectUrl, testAccounts, testPassword, venueNames, type TestAccount, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run role tests against anything but the back-bar-test project.");

const run = crypto.randomUUID().slice(0, 8);
type Result = { data: unknown; error: { code?: string; message?: string } | null };
const RLS = "42501"; // insufficient_privilege: raised for both RLS violations and missing table grants
// A write the database refused: an RLS/permission error, or RLS hiding every row from an update/delete. Any other error (network, JWT) is not a denial.
const blocked = (r: Result) => {
  if (r.error) expect(r.error.code, r.error.message).toBe(RLS);
  else expect(r.data).toEqual([]);
};
// An insert the database refused. Must be an RLS/permission error, so a primary-key clash (23505) cannot pass for a denial.
const insertDenied = (r: Result) => expect(r.error?.code, r.error?.message).toBe(RLS);
// A read that succeeded but RLS returned nothing.
const noRows = (r: Result) => {
  expect(r.error, r.error?.message).toBeNull();
  expect(r.data).toEqual([]);
};
const ok = (r: Result) => expect(r.error, r.error?.message).toBeNull();

describe.skipIf(!url || !key || !seed)("role-based access on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const ids = new Map<string, string>();
  const venueId = {} as Record<TestVenue, string>;
  const db = (k: string) => clients.get(k)!;
  const staffOf = (v: TestVenue) => testAccounts.filter((a) => a.venue === v);
  const staff1 = ["manager1", "supervisor1", "bartender1", "viewer1"];
  // Reads through the admin client; throws on error so a failed read can never look like "no rows".
  const stateOf = async (table: string, col: string, v: string | number) => {
    const { data, error } = await db("admin").from(table).select("*").eq(col, v);
    if (error) throw new Error(`admin read of ${table} failed: ${error.message}`);
    return data;
  };
  // user_roles is readable only by its owner, so each account's role is read through its own client.
  const roleOf = async (k: string) => {
    const { data, error } = await db(k).from("user_roles").select("role").eq("user_id", ids.get(k)!);
    if (error) throw new Error(`role read for ${k} failed: ${error.message}`);
    return data.map((r) => r.role);
  };
  const venueOfMember = async (k: string) => (await stateOf("venue_members", "user_id", ids.get(k)!)).map((r) => r.venue_id);
  const request = (k: string, v: TestVenue, tag: string) => ({ venue_id: venueId[v], venue_name: venueNames[v], user_id: ids.get(k), notes: "rbac test", items: [], client_key: `rbac-${run}-${tag}` });

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { data, error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error || !data.user) throw new Error(`Sign-in failed for ${a.key}: ${error?.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
      ids.set(a.key, data.user.id);
    }
    for (const v of ["one", "two", "three"] as const) {
      const { data, error } = await db("admin").from("venues").select("id").eq("name", venueNames[v]).single();
      if (error) throw new Error(error.message);
      venueId[v] = data.id;
    }
  });

  afterAll(async () => {
    if (!clients.size) return;
    // Put back anything an admin test linked, and close the requests this run created. Nobody has DELETE on venue_requests (not even admin), so they stay as cancelled test rows.
    await db("admin").from("venue_members").delete().eq("user_id", ids.get("manager0")!);
    await db("admin").from("venue_requests").update({ status: "cancelled" }).like("client_key", `rbac-${run}-%`);
  });

  describe("allowed counterparts", () => {
    it.each(testAccounts)("$key reports its own role and venue membership", async (a: TestAccount) => {
      expect((await db(a.key).rpc("my_role")).data).toBe(a.role);
      for (const v of ["one", "two", "three"] as const) {
        const roles: Role[][] = [[a.role], ["admin"], ["venue_manager"], ["supervisor", "bartender"], ["viewer"]];
        for (const set of roles) {
          const { data, error } = await db(a.key).rpc("has_venue_role", { _venue: venueId[v], _roles: set });
          expect(error).toBeNull();
          const expected = a.role === "admin" || (a.venue === v && v !== "three" && set.includes(a.role));
          expect(data, `${a.key} ${v} ${set}`).toBe(expected);
        }
      }
    });
    it("admin reads every venue, member, request and bar_state", async () => {
      expect((await db("admin").from("venues").select("id")).data).toHaveLength(3);
      expect((await db("admin").from("venue_members").select("user_id")).data!.length).toBeGreaterThanOrEqual(10);
      expect((await db("admin").from("venue_requests").select("id")).data!.length).toBeGreaterThanOrEqual(3);
      expect((await db("admin").from("bar_state").select("id")).data).toHaveLength(1);
    });
    it("admin can write bar_state and venue_members", async () => {
      const before = (await stateOf("bar_state", "id", 1))[0].data;
      const w = await db("admin").from("bar_state").update({ data: { ...before, adminWrite: run } }).eq("id", 1).select();
      ok(w);
      expect(w.data).toHaveLength(1);
      ok(await db("admin").from("bar_state").update({ data: before }).eq("id", 1));
      expect((await stateOf("bar_state", "id", 1))[0].data).toEqual(before);
      const m = await db("admin").from("venue_members").insert({ user_id: ids.get("manager0"), venue_id: venueId.one }).select();
      ok(m);
      expect(m.data).toHaveLength(1);
      const d = await db("admin").from("venue_members").delete().eq("user_id", ids.get("manager0")!).select();
      ok(d);
      expect(d.data).toHaveLength(1);
    });
    it.each(staffOf("one"))("$key reads exactly its own venue row", async (a: TestAccount) => {
      expect((await db(a.key).from("venues").select("id")).data).toEqual([{ id: venueId.one }]);
    });
    it("a Venue Manager reads every member of their own venue", async () => {
      const { data } = await db("manager1").from("venue_members").select("user_id, venue_id");
      expect(new Set(data!.map((r) => r.user_id))).toEqual(new Set(staffOf("one").map((a) => ids.get(a.key))));
      expect(data!.every((r) => r.venue_id === venueId.one)).toBe(true);
    });
    it.each(["manager1", "supervisor1", "bartender1"])("%s can submit a request for their own venue", async (k) => {
      ok(await db(k).from("venue_requests").insert(request(k, "one", k)));
    });
  });

  describe("cross-venue reads", () => {
    it.each(staffOf("one"))("$key cannot read Test Two's venue, members or requests", async (a: TestAccount) => {
      noRows(await db(a.key).from("venues").select("id").eq("id", venueId.two));
      noRows(await db(a.key).from("venue_members").select("user_id").eq("venue_id", venueId.two));
      noRows(await db(a.key).from("venue_requests").select("id").eq("venue_id", venueId.two));
      const members = (await db(a.key).from("venue_members").select("venue_id")).data!;
      expect(members.every((m) => m.venue_id === venueId.one)).toBe(true);
      const reqs = (await db(a.key).from("venue_requests").select("venue_id")).data!;
      expect(reqs.length).toBeGreaterThan(0);
      expect(reqs.every((m) => m.venue_id === venueId.one)).toBe(true);
    });
    it.each(["supervisor1", "bartender1", "viewer1"])("%s sees only their own membership row", async (k) => {
      expect((await db(k).from("venue_members").select("user_id")).data).toEqual([{ user_id: ids.get(k) }]);
    });
    it("a Test Two manager is equally walled off from Test One", async () => {
      noRows(await db("manager2").from("venues").select("id").eq("id", venueId.one));
      noRows(await db("manager2").from("venue_members").select("user_id").eq("venue_id", venueId.one));
      noRows(await db("manager2").from("venue_requests").select("id").eq("venue_id", venueId.one));
    });
  });

  describe("request inserts", () => {
    it.each(staff1)("%s cannot insert a request for Test Two", async (k) => {
      insertDenied(await db(k).from("venue_requests").insert(request(k, "two", `x2-${k}`)));
    });
    it.each(["manager1", "supervisor1", "bartender1"])("%s cannot insert a request as another user", async (k) => {
      insertDenied(await db(k).from("venue_requests").insert({ ...request(k, "one", `as-${k}`), user_id: ids.get("viewer1") }));
    });
    it("a Viewer cannot insert a request even for their own venue", async () => {
      insertDenied(await db("viewer1").from("venue_requests").insert(request("viewer1", "one", "viewer")));
      expect(await stateOf("venue_requests", "client_key", `rbac-${run}-viewer`)).toHaveLength(0);
    });
    it("a request cannot be inserted already fulfilled", async () => {
      insertDenied(await db("manager1").from("venue_requests").insert({ ...request("manager1", "one", "status"), status: "fulfilled" }));
    });
  });

  describe("request updates and deletes", () => {
    const seeded = async (v: "one" | "two") => (await stateOf("venue_requests", "client_key", `rbac-seed-${v}`))[0];
    it.each(staff1.flatMap((k) => (["one", "two"] as const).map((v) => [k, v] as const)))("%s cannot update or delete the seeded request at Test %s", async (k, v) => {
      const before = await seeded(v);
      blocked(await db(k).from("venue_requests").update({ status: "fulfilled", notes: "tampered" }).eq("id", before.id).select());
      blocked(await db(k).from("venue_requests").delete().eq("id", before.id).select());
      expect(await seeded(v)).toEqual(before);
    });
  });

  describe("venues writes", () => {
    it.each(staff1)("%s cannot change their venue's menus, active flag or public_token", async (k) => {
      const [before] = await stateOf("venues", "id", venueId.one);
      for (const patch of [{ menus: ["Hacked"] }, { active: false }, { public_token: crypto.randomUUID() }, { name: "Hacked" }]) blocked(await db(k).from("venues").update(patch).eq("id", venueId.one).select());
      blocked(await db(k).from("venues").update({ menus: ["Hacked"] }).eq("id", venueId.two).select());
      blocked(await db(k).from("venues").delete().eq("id", venueId.one).select());
      insertDenied(await db(k).from("venues").insert({ name: `Hacked ${k}` }));
      expect((await stateOf("venues", "id", venueId.one))[0]).toEqual(before);
      expect(await stateOf("venues", "name", `Hacked ${k}`)).toHaveLength(0);
    });
  });

  describe("bar_state", () => {
    it.each(testAccounts.filter((a) => a.role !== "admin"))("$key cannot read bar_state", async (a: TestAccount) => {
      noRows(await db(a.key).from("bar_state").select("*"));
    });
    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s cannot update, insert or delete bar_state", async (k) => {
      const before = (await stateOf("bar_state", "id", 1))[0];
      blocked(await db(k).from("bar_state").update({ data: { hacked: true } }).eq("id", 1).select());
      insertDenied(await db(k).from("bar_state").insert({ id: 1, data: { hacked: true } }));
      blocked(await db(k).from("bar_state").delete().eq("id", 1).select());
      expect((await stateOf("bar_state", "id", 1))[0]).toEqual(before);
    });
    it("the seeded 9.99 price is visible only to admin", async () => {
      expect(JSON.stringify((await db("admin").from("bar_state").select("data")).data)).toContain("9.99");
    });
  });

  describe("roles and membership writes", () => {
    it.each(staff1)("%s cannot raise their own role", async (k) => {
      const before = await roleOf(k);
      expect(before).toHaveLength(1);
      blocked(await db(k).from("user_roles").update({ role: "admin" }).eq("user_id", ids.get(k)!).select());
      insertDenied(await db(k).from("user_roles").insert({ user_id: ids.get(k), role: "admin" }));
      blocked(await db(k).from("user_roles").delete().eq("user_id", ids.get(k)!).select());
      expect(await roleOf(k)).toEqual(before);
    });
    // manager0 is a Venue Manager with no venue and no venue_members row, so an insert for them can only be refused by RLS, never by the primary key.
    it.each(staff1)("%s cannot add a membership row for a venue-less account", async (k) => {
      insertDenied(await db(k).from("venue_members").insert({ user_id: ids.get("manager0"), venue_id: venueId.two }));
      insertDenied(await db(k).from("venue_members").insert({ user_id: ids.get("manager0"), venue_id: venueId.one }));
      expect(await venueOfMember("manager0")).toEqual([]);
    });
    it("a venue-less Venue Manager cannot give themselves a venue", async () => {
      expect(await roleOf("manager0")).toEqual(["venue_manager"]);
      for (const v of ["one", "two"] as const) insertDenied(await db("manager0").from("venue_members").insert({ user_id: ids.get("manager0"), venue_id: venueId[v] }));
      expect(await venueOfMember("manager0")).toEqual([]);
    });
    it.each(staff1)("%s cannot change or remove their own venue membership", async (k) => {
      const before = await venueOfMember(k);
      blocked(await db(k).from("venue_members").update({ venue_id: venueId.two }).eq("user_id", ids.get(k)!).select());
      blocked(await db(k).from("venue_members").delete().eq("user_id", ids.get(k)!).select());
      expect(await venueOfMember(k)).toEqual(before);
    });
    it("a Venue Manager cannot write venue_members for anyone", async () => {
      const before = await venueOfMember("supervisor1");
      blocked(await db("manager1").from("venue_members").update({ venue_id: venueId.two }).eq("user_id", ids.get("supervisor1")!).select());
      blocked(await db("manager1").from("venue_members").delete().eq("user_id", ids.get("supervisor1")!).select());
      blocked(await db("manager1").from("venue_members").update({ venue_id: venueId.one }).eq("user_id", ids.get("manager2")!).select());
      expect(await venueOfMember("supervisor1")).toEqual(before);
      expect(await venueOfMember("manager2")).toEqual([venueId.two]);
    });
    it("a Venue Manager cannot change another account's role", async () => {
      blocked(await db("manager1").from("user_roles").update({ role: "viewer" }).eq("user_id", ids.get("manager2")!).select());
      blocked(await db("manager1").from("user_roles").update({ role: "venue_manager" }).eq("user_id", ids.get("viewer1")!).select());
      expect(await roleOf("manager2")).toEqual(["venue_manager"]);
      expect(await roleOf("viewer1")).toEqual(["viewer"]);
    });
    it("staff cannot read other accounts' role rows", async () => {
      expect((await db("manager1").from("user_roles").select("user_id")).data).toEqual([{ user_id: ids.get("manager1") }]);
    });
  });

  describe("a venue-less Venue Manager", () => {
    it("reads no venue, no other members and no requests, and cannot insert one", async () => {
      noRows(await db("manager0").from("venues").select("id"));
      noRows(await db("manager0").from("venue_members").select("user_id").neq("user_id", ids.get("manager0")!));
      noRows(await db("manager0").from("venue_requests").select("id"));
      insertDenied(await db("manager0").from("venue_requests").insert(request("manager0", "one", "novenue")));
    });
  });

  describe("an inactive venue", () => {
    it.each(staffOf("three"))("$key gets false from has_venue_role, no venue id, and can read nothing of the venue", async (a: TestAccount) => {
      const h = await db(a.key).rpc("has_venue_role", { _venue: venueId.three, _roles: ["venue_manager", "supervisor", "bartender", "viewer"] });
      ok(h);
      expect(h.data).toBe(false);
      const v = await db(a.key).rpc("my_venue_id");
      ok(v);
      expect(v.data).toBeNull();
      noRows(await db(a.key).from("venues").select("id"));
      noRows(await db(a.key).from("venue_requests").select("id"));
      noRows(await db(a.key).from("venue_members").select("user_id").neq("user_id", ids.get(a.key)!));
      noRows(await db(a.key).from("bar_state").select("id"));
    });
    it.each(staffOf("three"))("$key cannot insert a request for the inactive venue", async (a: TestAccount) => {
      insertDenied(await db(a.key).from("venue_requests").insert(request(a.key, "three", `inactive-${a.key}`)));
    });
  });

  describe("replacing a role (staff-rules replaceRole, through a service-role client: user_roles has no write policy)", () => {
    it.skipIf(!secret)("leaves the user with exactly one role row, and the new role is what my_role reports", async () => {
      const service = createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
      const id = ids.get("viewer1")!;
      try {
        await replaceRole(service, id, "bartender");
        expect(await roleOf("viewer1")).toEqual(["bartender"]);
        expect((await db("viewer1").rpc("my_role")).data).toBe("bartender");
      } finally {
        await replaceRole(service, id, "viewer");
      }
      expect(await roleOf("viewer1")).toEqual(["viewer"]);
    });
  });

  describe("signed out", () => {
    it("cannot call my_role", async () => expect((await anon().rpc("my_role")).error?.code).toBe(RLS));
    it("cannot call has_venue_role", async () => expect((await anon().rpc("has_venue_role", { _venue: venueId.one, _roles: ["venue_manager"] })).error?.code).toBe(RLS));
    it.each(["bar_state", "venues", "venue_members", "venue_requests", "user_roles"])("cannot read %s", async (t) => {
      const r = await anon().from(t).select("*");
      if (r.error) expect(r.error.code).toBe(RLS);
      else expect(r.data).toEqual([]);
    });
  });
});
