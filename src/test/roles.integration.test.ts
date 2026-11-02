import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, it } from "vitest";

import type { Role } from "@/lib/permissions";
import { isLiveUrl, testAccounts, testPassword, venueNames, type TestAccount, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Never against live.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
if (url && isLiveUrl(url)) throw new Error("Refusing to run role tests against the live project.");

const run = crypto.randomUUID().slice(0, 8);
const denied = (r: { data: unknown; error: unknown }) => expect(Boolean(r.error) || (Array.isArray(r.data) && r.data.length === 0) || r.data === null).toBe(true);

describe.skipIf(!url || !key || !seed)("role-based access on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const clients = new Map<string, SupabaseClient>();
  const ids = new Map<string, string>();
  const venueId = {} as Record<TestVenue, string>;
  const db = (k: string) => clients.get(k)!;
  const staffOf = (v: 1 | 2) => testAccounts.filter((a) => a.venue === (v === 1 ? "one" : "two"));
  const stateOf = async (table: string, col: string, v: string) => (await db("admin").from(table).select("*").eq(col, v)).data ?? [];

  beforeAll(async () => {
    for (const a of testAccounts) {
      const c = anon();
      const { data, error } = await c.auth.signInWithPassword({ email: a.email, password: testPassword(seed!, a.email) });
      if (error || !data.user) throw new Error(`Sign-in failed for ${a.key}: ${error?.message}. Run scripts/seed-rbac-test.ts first.`);
      clients.set(a.key, c);
      ids.set(a.key, data.user.id);
    }
    for (const v of ["one", "two"] as const) {
      const { data, error } = await db("admin").from("venues").select("id").eq("name", venueNames[v]).single();
      if (error) throw new Error(error.message);
      venueId[v] = data.id;
    }
  });

  describe("allowed counterparts", () => {
    it.each(testAccounts)("$key reports its own role and venue membership", async (a: TestAccount) => {
      expect((await db(a.key).rpc("my_role")).data).toBe(a.role);
      for (const v of ["one", "two"] as const) {
        const roles: Role[][] = [[a.role], ["admin"], ["venue_manager"], ["supervisor", "bartender"], ["viewer"]];
        for (const set of roles) {
          const { data, error } = await db(a.key).rpc("has_venue_role", { _venue: venueId[v], _roles: set });
          expect(error).toBeNull();
          const expected = a.role === "admin" || (a.venue === v && set.includes(a.role));
          expect(data, `${a.key} ${v} ${set}`).toBe(expected);
        }
      }
    });
    it("admin reads every venue, member, request and bar_state", async () => {
      expect((await db("admin").from("venues").select("id")).data).toHaveLength(2);
      expect((await db("admin").from("venue_members").select("user_id")).data!.length).toBeGreaterThanOrEqual(8);
      expect((await db("admin").from("venue_requests").select("id")).data!.length).toBeGreaterThanOrEqual(2);
      expect((await db("admin").from("bar_state").select("id")).data).toHaveLength(1);
    });
    it.each(staffOf(1))("$key reads exactly its own venue row", async (a: TestAccount) => {
      const { data } = await db(a.key).from("venues").select("id");
      expect(data).toEqual([{ id: venueId.one }]);
    });
    it("a Venue Manager reads every member of their own venue", async () => {
      const { data } = await db("manager1").from("venue_members").select("user_id, venue_id");
      expect(new Set(data!.map((r) => r.user_id))).toEqual(new Set(staffOf(1).map((a) => ids.get(a.key))));
      expect(data!.every((r) => r.venue_id === venueId.one)).toBe(true);
    });
    it.each(["manager1", "supervisor1", "bartender1"])("%s can submit a request for their own venue", async (k) => {
      const r = await db(k).from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: ids.get(k), notes: "rbac test", items: [], client_key: `rbac-${run}-${k}` });
      expect(r.error).toBeNull();
    });
  });

  describe("cross-venue reads", () => {
    it.each(staffOf(1))("$key cannot read Test Two's venue, members or requests", async (a: TestAccount) => {
      expect((await db(a.key).from("venues").select("id").eq("id", venueId.two)).data).toEqual([]);
      expect((await db(a.key).from("venue_members").select("user_id").eq("venue_id", venueId.two)).data).toEqual([]);
      expect((await db(a.key).from("venue_requests").select("id").eq("venue_id", venueId.two)).data).toEqual([]);
      const members = (await db(a.key).from("venue_members").select("venue_id")).data!;
      expect(members.every((m) => m.venue_id === venueId.one)).toBe(true);
      const reqs = (await db(a.key).from("venue_requests").select("venue_id")).data!;
      expect(reqs.every((m) => m.venue_id === venueId.one)).toBe(true);
    });
    it.each(["supervisor1", "bartender1", "viewer1"])("%s sees only their own membership row", async (k) => {
      expect((await db(k).from("venue_members").select("user_id")).data).toEqual([{ user_id: ids.get(k) }]);
    });
    it("a Test Two manager is equally walled off from Test One", async () => {
      expect((await db("manager2").from("venues").select("id").eq("id", venueId.one)).data).toEqual([]);
      expect((await db("manager2").from("venue_members").select("user_id").eq("venue_id", venueId.one)).data).toEqual([]);
      expect((await db("manager2").from("venue_requests").select("id").eq("venue_id", venueId.one)).data).toEqual([]);
    });
  });

  describe("request inserts", () => {
    it.each(staffOf(1))("$key cannot insert a request for Test Two", async (a: TestAccount) => {
      const r = await db(a.key).from("venue_requests").insert({ venue_id: venueId.two, venue_name: venueNames.two, user_id: ids.get(a.key), items: [], client_key: `rbac-${run}-x2-${a.key}` });
      expect(r.error).not.toBeNull();
    });
    it.each(["manager1", "supervisor1", "bartender1"])("%s cannot insert a request as another user", async (k) => {
      const r = await db(k).from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: ids.get("viewer1"), items: [], client_key: `rbac-${run}-as-${k}` });
      expect(r.error).not.toBeNull();
    });
    it("a Viewer cannot insert a request even for their own venue", async () => {
      const r = await db("viewer1").from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: ids.get("viewer1"), items: [], client_key: `rbac-${run}-viewer` });
      expect(r.error).not.toBeNull();
      expect((await stateOf("venue_requests", "client_key", `rbac-${run}-viewer`)).length).toBe(0);
    });
    it("a request cannot be inserted already fulfilled", async () => {
      const r = await db("manager1").from("venue_requests").insert({ venue_id: venueId.one, venue_name: venueNames.one, user_id: ids.get("manager1"), status: "fulfilled", items: [], client_key: `rbac-${run}-status` });
      expect(r.error).not.toBeNull();
    });
  });

  describe("bar_state", () => {
    it.each(testAccounts.filter((a) => a.role !== "admin"))("$key cannot read bar_state", async (a: TestAccount) => {
      denied(await db(a.key).from("bar_state").select("*"));
      expect((await db(a.key).from("bar_state").select("*")).data).toEqual([]);
    });
    it.each(["manager1", "viewer1"])("%s cannot change bar_state", async (k) => {
      denied(await db(k).from("bar_state").update({ data: { hacked: true } }).eq("id", 1).select());
      expect(JSON.stringify((await stateOf("bar_state", "id", "1"))[0].data)).not.toContain("hacked");
    });
    it("the seeded 9.99 price is visible only to admin", async () => {
      expect(JSON.stringify((await db("admin").from("bar_state").select("data")).data)).toContain("9.99");
    });
  });

  describe("roles and membership writes", () => {
    const roleOf = async (k: string) => (await stateOf("user_roles", "user_id", ids.get(k)!)).map((r) => r.role);
    const venueOfMember = async (k: string) => (await stateOf("venue_members", "user_id", ids.get(k)!)).map((r) => r.venue_id);
    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s cannot raise their own role", async (k) => {
      const before = await roleOf(k);
      denied(await db(k).from("user_roles").update({ role: "admin" }).eq("user_id", ids.get(k)!).select());
      expect((await db(k).from("user_roles").insert({ user_id: ids.get(k), role: "admin" })).error).not.toBeNull();
      expect(await roleOf(k)).toEqual(before);
    });
    it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s cannot change or add their own venue membership", async (k) => {
      const before = await venueOfMember(k);
      denied(await db(k).from("venue_members").update({ venue_id: venueId.two }).eq("user_id", ids.get(k)!).select());
      expect((await db(k).from("venue_members").insert({ user_id: ids.get(k), venue_id: venueId.two })).error).not.toBeNull();
      denied(await db(k).from("venue_members").delete().eq("user_id", ids.get(k)!).select());
      expect(await venueOfMember(k)).toEqual(before);
    });
    it("a Venue Manager cannot write venue_members for anyone, including their own venue's staff", async () => {
      const before = await venueOfMember("supervisor1");
      denied(await db("manager1").from("venue_members").update({ venue_id: venueId.two }).eq("user_id", ids.get("supervisor1")!).select());
      denied(await db("manager1").from("venue_members").delete().eq("user_id", ids.get("supervisor1")!).select());
      denied(await db("manager1").from("venue_members").update({ venue_id: venueId.one }).eq("user_id", ids.get("manager2")!).select());
      expect((await db("manager1").from("venue_members").insert({ user_id: ids.get("viewer2"), venue_id: venueId.one })).error).not.toBeNull();
      expect(await venueOfMember("supervisor1")).toEqual(before);
      expect(await venueOfMember("manager2")).toEqual([venueId.two]);
      expect(await venueOfMember("viewer2")).toEqual([venueId.two]);
    });
    it("a Venue Manager cannot change another account's role", async () => {
      denied(await db("manager1").from("user_roles").update({ role: "viewer" }).eq("user_id", ids.get("manager2")!).select());
      denied(await db("manager1").from("user_roles").update({ role: "venue_manager" }).eq("user_id", ids.get("viewer1")!).select());
      expect(await roleOf("manager2")).toEqual(["venue_manager"]);
      expect(await roleOf("viewer1")).toEqual(["viewer"]);
    });
    it("staff cannot read other accounts' role rows", async () => {
      expect((await db("manager1").from("user_roles").select("user_id")).data).toEqual([{ user_id: ids.get("manager1") }]);
    });
  });

  describe("signed out", () => {
    it("cannot call my_role", async () => expect((await anon().rpc("my_role")).error).not.toBeNull());
    it("cannot call has_venue_role", async () => expect((await anon().rpc("has_venue_role", { _venue: venueId.one, _roles: ["venue_manager"] })).error).not.toBeNull());
    it("cannot read any table", async () => {
      for (const t of ["bar_state", "venues", "venue_members", "venue_requests", "user_roles"]) expect((await anon().from(t).select("*")).data ?? []).toEqual([]);
    });
  });

});
