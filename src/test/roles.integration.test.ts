// @vitest-environment node
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { supabaseAdmin } from "@/integrations/supabase/client.server";
import type { Role } from "@/lib/permissions";
import { replaceRole } from "@/lib/staff-rules";
import { createStaffAs, deleteUserAs, listUsersAs, requestPasswordResetAs, setStaffRoleAs, setStaffVenueAs, type AuthContext } from "@/lib/users.server";
import { getOrdersAs, reviewRequestLineAs } from "@/lib/purchasing.server";
import { addLibraryIngredientsAs, getCatalogueAs, getIngredientsAs, getOverviewAs, importLibraryAs } from "@/lib/inventory.server";
import { publicMenu, publicMoreToSip, submitRequestAs, venueBarFor } from "@/lib/venues.server";
import { TEST_CURRENCY, TEST_MENU_NAME, TEST_PRICE_LIST } from "./rbac-fixtures";
import { isTestProjectUrl, PUBLIC_MENU_FORBIDDEN, SEED_SUPPLIERS, seedSupplierKey, TEST_COCKTAIL, TEST_COST_MARKERS, TEST_INGREDIENT, TEST_ONE_ITEM, TEST_RECIPE_SUPPLIER, TEST_TWO_ITEM, TEST_TWO_WINE, TEST_WINE, testAccounts, testPassword, venueNames, type TestAccount, type TestVenue } from "./rbac-fixtures";

// Opt-in: runs against the disposable back-bar-test project seeded by scripts/seed-rbac-test.ts. Only that project is allowed.
const url = process.env["RBAC_TEST_URL"];
const key = process.env["RBAC_TEST_PUBLISHABLE_KEY"];
const seed = process.env["RBAC_TEST_PASSWORD_SEED"];
const secret = process.env["RBAC_TEST_SECRET_KEY"];
if (url && !isTestProjectUrl(url)) throw new Error("Refusing to run role tests against anything but the back-bar-test project.");
// The server logic reads these. `bun run` loads .env into this process, so without this overwrite they would point at the live project. Applies to this test process only.
if (url && key && secret) {
  process.env["SUPABASE_URL"] = url;
  process.env["SUPABASE_PUBLISHABLE_KEY"] = key;
  process.env["SUPABASE_SERVICE_ROLE_KEY"] = secret;
}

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

const TMP = "rbac-tmp-"; // throwaway accounts made by this file, removed afterwards
const accountEmail = (k: string) => testAccounts.find((a) => a.key === k)!.email;

describe.skipIf(!url || !key || !seed || !secret)("role-based access on the test project", () => {
  const anon = () => createClient(url!, key!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = () => createClient(url!, secret!, { auth: { persistSession: false, autoRefreshToken: false } });
  // Removes throwaway accounts, including any a crashed run left behind, which would otherwise break the exact-membership checks.
  const sweepTmp = async () => {
    const svc = service();
    const { data, error } = await svc.auth.admin.listUsers({ perPage: 200 });
    if (error) throw new Error(error.message);
    for (const u of data.users.filter((x) => x.email?.startsWith(TMP))) {
      const gone = await svc.auth.admin.deleteUser(u.id);
      if (gone.error) throw new Error(`Could not remove a throwaway account: ${gone.error.message}`);
      const link = await svc.from("venue_members").delete().eq("user_id", u.id);
      if (link.error) throw new Error(link.error.message);
    }
  };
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
    // Last check before anything runs: the service client the server logic uses must really point at the test project.
    if (!isTestProjectUrl(String((supabaseAdmin as unknown as { supabaseUrl: unknown }).supabaseUrl))) throw new Error("Refusing to run: the server client isn't on the back-bar-test project.");
    await sweepTmp();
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
    await sweepTmp();
    if (!clients.size) return;
    // Put back anything an admin test linked, and close the requests this run created. Signed-in users can't write venue_requests directly (0021), so the service key closes them; they stay as cancelled test rows.
    await db("admin").from("venue_members").delete().eq("user_id", ids.get("manager0")!);
    await service().from("venue_requests").update({ status: "cancelled" }).like("client_key", `rbac-${run}-%`);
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
      // The test project also holds the venues the inventory data move created, so at least the three test venues.
      expect((await db("admin").from("venues").select("id")).data!.length).toBeGreaterThanOrEqual(3);
      expect((await db("admin").from("venues").select("name").in("name", Object.values(venueNames))).data).toHaveLength(3);
      expect((await db("admin").from("venue_members").select("user_id")).data!.length).toBeGreaterThanOrEqual(10);
      expect((await db("admin").from("venue_requests").select("id")).data!.length).toBeGreaterThanOrEqual(3);
      expect((await db("admin").from("bar_state").select("id")).data).toHaveLength(1);
    });
    it("admin writes bar_state only through save_bar_state, and can write venue_members", async () => {
      const before = (await stateOf("bar_state", "id", 1))[0].data;
      // After 0018 the direct write policies are gone: an update matches no rows.
      blocked(await db("admin").from("bar_state").update({ data: { ...before, adminWrite: run } }).eq("id", 1).select());
      ok(await db("admin").rpc("save_bar_state", { _data: { ...before, adminWrite: run } }));
      expect((await stateOf("bar_state", "id", 1))[0].data.adminWrite).toBe(run);
      ok(await db("admin").rpc("save_bar_state", { _data: before }));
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
      // Through submit_venue_request (0021): direct inserts are refused for everyone.
      ok(await db(k).rpc("submit_venue_request", { _items: [{ kind: "cocktail", id: TEST_COCKTAIL.id, name: TEST_COCKTAIL.name, qty: 1, detail: "" }], _notes: "rbac test", _client_key: `rbac-${run}-${k}` }));
      expect((await stateOf("venue_requests", "client_key", `rbac-${run}-${k}`))[0]).toMatchObject({ venue_id: venueId.one, user_id: ids.get(k) });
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

  // After 0021 no signed-in user may insert or update venue_requests directly; these stay as denials.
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
    // No 9.99 canary here any more: after 0018 bar_state holds no costs; they live in the cost tables, whose access is tested in inventory.integration.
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
    it("leaves the user with exactly one role row, and the new role is what my_role reports", async () => {
      const svc = service();
      const id = ids.get("viewer1")!;
      try {
        await replaceRole(svc, id, "bartender");
        expect(await roleOf("viewer1")).toEqual(["bartender"]);
        expect((await db("viewer1").rpc("my_role")).data).toBe("bartender");
      } finally {
        await replaceRole(svc, id, "viewer");
      }
      expect(await roleOf("viewer1")).toEqual(["viewer"]);
    });
  });

  // The real handler logic behind the server functions, called with each role's real session against the test project.
  // The context is built exactly as requireSupabaseAuth builds it: the caller's token on a publishable-key client, verified with getClaims.
  describe("server logic", () => {
    let svc: SupabaseClient;
    beforeAll(() => { svc = service(); });
    const contextFor = async (token: string): Promise<AuthContext> => {
      const supabase = createClient(url!, key!, { global: { headers: { Authorization: `Bearer ${token}` } }, auth: { persistSession: false, autoRefreshToken: false } });
      const { data, error } = await supabase.auth.getClaims(token);
      if (error || !data?.claims) throw new Error(`Invalid token: ${error?.message}`);
      return { supabase, userId: data.claims.sub, claims: data.claims };
    };
    const as = async (k: string) => contextFor((await db(k).auth.getSession()).data.session!.access_token);
    const signIn = (email: string, password: string) => anon().auth.signInWithPassword({ email, password });
    const pw = (email: string) => testPassword(seed!, email);
    const rolesOf = async (id: string) => {
      const { data, error } = await svc.from("user_roles").select("role").eq("user_id", id);
      if (error) throw new Error(error.message);
      return data.map((r) => r.role);
    };
    const venueOf = async (id: string) => {
      const { data, error } = await svc.from("venue_members").select("venue_id").eq("user_id", id);
      if (error) throw new Error(error.message);
      return data.map((r) => r.venue_id);
    };
    const accountId = async (email: string) => {
      const { data, error } = await svc.auth.admin.listUsers({ perPage: 200 });
      if (error) throw new Error(error.message);
      return data.users.find((u) => u.email === email)?.id;
    };
    let tmpCount = 0;
    const tmpEmail = () => `${TMP}${run}-${++tmpCount}@backbar-test.invalid`;
    const tmp = async (role: Role, v: TestVenue | null) => {
      const email = tmpEmail();
      const { data, error } = await svc.auth.admin.createUser({ email, password: pw(email), email_confirm: true, app_metadata: { created_by_admin: true } });
      if (error) throw new Error(error.message);
      const id = data.user.id;
      if (role === "admin") {
        const del = await svc.from("user_roles").delete().eq("user_id", id);
        if (del.error) throw new Error(del.error.message);
        const ins = await svc.from("user_roles").insert({ user_id: id, role });
        if (ins.error) throw new Error(ins.error.message);
      } else await replaceRole(svc, id, role);
      if (v) {
        const link = await svc.from("venue_members").insert({ user_id: id, venue_id: venueId[v] });
        if (link.error) throw new Error(link.error.message);
      }
      return { id, email };
    };
    const staffInput = (email: string, role: Role, extra: { venueId?: string; invite?: boolean } = {}) => ({ email, password: pw(email), invite: false, origin: "http://localhost:3000", role, ...extra });
    const adminId = () => ids.get("admin")!;

    describe("staff who can't manage accounts", () => {
      it.each(["supervisor1", "bartender1", "viewer1"])("%s is refused every staff action", async (k) => {
        const ctx = await as(k);
        const email = tmpEmail();
        const target = ids.get("viewer2")!;
        await expect(listUsersAs(ctx)).rejects.toThrow("You can't manage accounts.");
        await expect(createStaffAs(ctx, staffInput(email, "viewer"))).rejects.toThrow("You can't manage accounts.");
        await expect(setStaffRoleAs(ctx, { id: target, role: "bartender" })).rejects.toThrow("You can't manage accounts.");
        await expect(deleteUserAs(ctx, { id: target })).rejects.toThrow("You can't manage accounts.");
        expect(await accountId(email)).toBeUndefined();
        expect(await rolesOf(target)).toEqual(["viewer"]);
      });
    });

    describe("a Venue Manager without an active venue", () => {
      it.each([["manager0", "no venue"], ["manager3", "an inactive venue"]])("%s (%s) is refused every staff action and never reaches other venues", async (k) => {
        const ctx = await as(k);
        const refused = "Your account isn't linked to an active venue, so you can't manage staff.";
        const email = tmpEmail();
        await expect(listUsersAs(ctx)).rejects.toThrow(refused);
        await expect(createStaffAs(ctx, staffInput(email, "viewer"))).rejects.toThrow(refused);
        await expect(createStaffAs(ctx, staffInput(email, "viewer", { venueId: venueId.one }))).rejects.toThrow(refused);
        for (const target of ["bartender1", "bartender3"]) {
          await expect(setStaffRoleAs(ctx, { id: ids.get(target)!, role: "viewer" })).rejects.toThrow(refused);
          await expect(deleteUserAs(ctx, { id: ids.get(target)! })).rejects.toThrow(refused);
          expect(await rolesOf(ids.get(target)!)).toEqual(["bartender"]);
        }
        expect(await accountId(email)).toBeUndefined();
      });
    });

    describe("a Venue Manager's limits", () => {
      it("refuses a Super Admin's id", async () => {
        const ctx = await as("manager1");
        await expect(setStaffRoleAs(ctx, { id: adminId(), role: "viewer" })).rejects.toThrow("That account isn't at your venue.");
        await expect(deleteUserAs(ctx, { id: adminId() })).rejects.toThrow("That account isn't at your venue.");
        expect(await rolesOf(adminId())).toEqual(["admin"]);
        expect((await signIn(accountEmail("admin"), pw(accountEmail("admin")))).error).toBeNull();
      });
      it("refuses a Super Admin linked to the manager's own venue", async () => {
        const a = await tmp("admin", "one");
        const ctx = await as("manager1");
        await expect(setStaffRoleAs(ctx, { id: a.id, role: "viewer" })).rejects.toThrow("You can't manage that account.");
        await expect(deleteUserAs(ctx, { id: a.id })).rejects.toThrow("You can't manage that account.");
        expect(await rolesOf(a.id)).toEqual(["admin"]);
      });
      it("refuses their own id, in any letter case", async () => {
        const ctx = await as("manager1");
        const own = ids.get("manager1")!;
        for (const id of [own, own.toUpperCase()]) {
          await expect(setStaffRoleAs(ctx, { id, role: "viewer" })).rejects.toThrow("You can't change or remove your own account.");
          await expect(deleteUserAs(ctx, { id })).rejects.toThrow("You can't change or remove your own account.");
        }
        expect(await rolesOf(own)).toEqual(["venue_manager"]);
      });
      it("refuses another Venue Manager at their own venue", async () => {
        const peer = await tmp("venue_manager", "one");
        const ctx = await as("manager1");
        await expect(setStaffRoleAs(ctx, { id: peer.id, role: "viewer" })).rejects.toThrow("You can't manage that account.");
        await expect(deleteUserAs(ctx, { id: peer.id })).rejects.toThrow("You can't manage that account.");
        expect(await rolesOf(peer.id)).toEqual(["venue_manager"]);
      });
      it("refuses staff at another venue", async () => {
        const ctx = await as("manager1");
        const target = ids.get("bartender2")!;
        await expect(setStaffRoleAs(ctx, { id: target, role: "viewer" })).rejects.toThrow("That account isn't at your venue.");
        await expect(deleteUserAs(ctx, { id: target })).rejects.toThrow("That account isn't at your venue.");
        expect(await rolesOf(target)).toEqual(["bartender"]);
        expect(await venueOf(target)).toEqual([venueId.two]);
      });
      it.each(["venue_manager", "admin"] as const)("refuses assigning %s, by role change or on a new account", async (role) => {
        const ctx = await as("manager1");
        const email = tmpEmail();
        const target = await tmp("bartender", "one");
        await expect(setStaffRoleAs(ctx, { id: target.id, role })).rejects.toThrow(`You can't give the ${role} role.`);
        await expect(createStaffAs(ctx, staffInput(email, role))).rejects.toThrow(`You can't give the ${role} role.`);
        expect(await rolesOf(target.id)).toEqual(["bartender"]);
        expect(await accountId(email)).toBeUndefined();
      });
      it.each([["exact", (e: string) => e], ["upper case", (e: string) => e.toUpperCase()]] as const)("refuses an email that exists at another venue (%s), and that person stays put", async (_, form) => {
        const ctx = await as("manager1");
        const person = accountEmail("viewer2");
        await expect(createStaffAs(ctx, staffInput(form(person), "bartender", { invite: true }))).rejects.toThrow("That email already has an account. Nothing was changed.");
        expect(await venueOf(ids.get("viewer2")!)).toEqual([venueId.two]);
        expect(await rolesOf(ids.get("viewer2")!)).toEqual(["viewer"]);
        expect((await signIn(person, pw(person))).error).toBeNull();
      });
      it("refuses a password account, with nothing created", async () => {
        const email = tmpEmail();
        await expect(createStaffAs(await as("manager1"), staffInput(email, "bartender"))).rejects.toThrow("Venue Managers can only invite staff by email.");
        expect(await accountId(email)).toBeUndefined();
      });
      // The email itself can't be sent in tests, so only the send is replaced: it makes the account Supabase would make. Everything around it is the real logic.
      it("ignores another venue's id in the payload, and never trusts the browser's origin for the invite link", async () => {
        const email = tmpEmail();
        const send = vi.spyOn(supabaseAdmin.auth.admin, "inviteUserByEmail").mockImplementation(async (to) => {
          const made = await svc.auth.admin.createUser({ email: to, password: pw(to), email_confirm: true, app_metadata: { created_by_admin: true } });
          if (made.error) throw new Error(made.error.message);
          return { data: { user: made.data.user }, error: null };
        });
        try {
          const input = { ...staffInput(email, "bartender", { venueId: venueId.two, invite: true }), origin: "https://evil.example" };
          expect(await createStaffAs(await as("manager1"), input)).toEqual({ emailed: true });
          expect(send).toHaveBeenCalledWith(email, { redirectTo: "https://backbar.uk/set-password" });
        } finally {
          send.mockRestore();
        }
        const id = (await accountId(email))!;
        expect(await venueOf(id)).toEqual([venueId.one]);
        expect(await rolesOf(id)).toEqual(["bartender"]);
      });
    });

    describe("listUsers", () => {
      it("as a Venue Manager returns only their own venue", async () => {
        const rows = await listUsersAs(await as("manager2"));
        expect(new Set(rows.map((r) => r.id))).toEqual(new Set(staffOf("two").map((a) => ids.get(a.key))));
        expect(rows.every((r) => r.venueId === venueId.two)).toBe(true);
        expect(rows.find((r) => r.id === ids.get("bartender2"))?.role).toBe("bartender");
      });
      it("as a Super Admin returns every venue", async () => {
        const rows = await listUsersAs(await as("admin"));
        for (const a of testAccounts) expect(rows.find((r) => r.id === ids.get(a.key))?.role, a.key).toBe(a.role);
      });
      it("gives last login to the Super Admin only", async () => {
        // Every test account signed in during beforeAll, so each has a last login.
        const admin = await listUsersAs(await as("admin"));
        expect(typeof admin.find((r) => r.id === ids.get("bartender1"))?.lastSignIn).toBe("string");
        for (const k of ["useradmin", "manager1"]) {
          const rows = await listUsersAs(await as(k));
          expect(rows.length, k).toBeGreaterThan(0);
          expect(rows.every((r) => r.lastSignIn === null), k).toBe(true);
        }
      });
    });

    describe("forgot password", () => {
      it("answers the same for a known and an unknown email, with the allowlisted /set-password link", async () => {
        const send = vi.spyOn(supabaseAdmin.auth, "resetPasswordForEmail").mockImplementation(async (to) =>
          to === accountEmail("bartender1") ? { data: {}, error: null } : ({ data: null, error: { status: 400, code: "x", message: "no such user" } } as never));
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          expect(await requestPasswordResetAs({ email: accountEmail("bartender1"), origin: "https://evil.example" })).toEqual({ ok: true });
          expect(await requestPasswordResetAs({ email: `${TMP}nobody@test.invalid`, origin: "https://evil.example" })).toEqual({ ok: true });
          expect(send).toHaveBeenCalledWith(accountEmail("bartender1"), { redirectTo: `${(process.env["SITE_URL"] || "https://backbar.uk").replace(/\/+$/, "")}/set-password` });
        } finally {
          send.mockRestore(); log.mockRestore();
        }
      });
    });

    describe("changing a role", () => {
      it("a Venue Manager's change leaves exactly one row, and my_role reports it", async () => {
        const t = await tmp("viewer", "one");
        expect(await setStaffRoleAs(await as("manager1"), { id: t.id, role: "supervisor" })).toEqual({ ok: true });
        expect(await rolesOf(t.id)).toEqual(["supervisor"]);
        const c = anon();
        expect((await c.auth.signInWithPassword({ email: t.email, password: pw(t.email) })).error).toBeNull();
        expect((await c.rpc("my_role")).data).toBe("supervisor");
      });
      it("repairs an account holding two role rows, so no higher role survives", async () => {
        const t = await tmp("supervisor", "one");
        const extra = await svc.from("user_roles").insert({ user_id: t.id, role: "bartender" });
        expect(extra.error).toBeNull();
        await setStaffRoleAs(await as("manager1"), { id: t.id, role: "viewer" });
        expect(await rolesOf(t.id)).toEqual(["viewer"]);
      });
      it("a Super Admin can give a role to an account with none; a Venue Manager can't", async () => {
        const t = await tmp("viewer", "one");
        const clear = await svc.from("user_roles").delete().eq("user_id", t.id);
        expect(clear.error).toBeNull();
        await expect(setStaffRoleAs(await as("manager1"), { id: t.id, role: "bartender" })).rejects.toThrow("You can't manage that account.");
        expect(await rolesOf(t.id)).toEqual([]);
        await setStaffRoleAs(await as("admin"), { id: t.id, role: "bartender" });
        expect(await rolesOf(t.id)).toEqual(["bartender"]);
      });
      it("a Super Admin can change staff at any venue, but not themselves or another Super Admin", async () => {
        const ctx = await as("admin");
        const t = await tmp("viewer", "two");
        const other = await tmp("admin", null);
        await setStaffRoleAs(ctx, { id: t.id, role: "venue_manager" });
        expect(await rolesOf(t.id)).toEqual(["venue_manager"]);
        await expect(setStaffRoleAs(ctx, { id: adminId(), role: "viewer" })).rejects.toThrow("You can't change or remove your own account.");
        await expect(setStaffRoleAs(ctx, { id: other.id, role: "viewer" })).rejects.toThrow("A Super Admin account can't be changed or removed here.");
        await expect(deleteUserAs(ctx, { id: other.id })).rejects.toThrow("A Super Admin account can't be changed or removed here.");
        await expect(deleteUserAs(ctx, { id: adminId() })).rejects.toThrow("You can't change or remove your own account.");
        expect(await rolesOf(other.id)).toEqual(["admin"]);
        expect(await rolesOf(adminId())).toEqual(["admin"]);
      });
    });

    describe("creating an account as a Super Admin", () => {
      it("uses the venue in the payload", async () => {
        const email = tmpEmail();
        expect(await createStaffAs(await as("admin"), staffInput(email, "venue_manager", { venueId: venueId.two }))).toEqual({ emailed: false });
        const id = (await accountId(email))!;
        expect(await venueOf(id)).toEqual([venueId.two]);
        expect(await rolesOf(id)).toEqual(["venue_manager"]);
      });
    });

    describe("deleting an account", () => {
      it("a deleted account can no longer sign in, and leaves no role or venue link", async () => {
        const t = await tmp("bartender", "one");
        expect((await signIn(t.email, pw(t.email))).error).toBeNull();
        expect(await deleteUserAs(await as("manager1"), { id: t.id })).toEqual({ ok: true });
        expect((await signIn(t.email, pw(t.email))).error).not.toBeNull();
        expect(await rolesOf(t.id)).toEqual([]);
        expect(await venueOf(t.id)).toEqual([]);
      });
      // The token itself stays verifiable until it expires, so the context is built after deletion, as a new request would. It must carry no power.
      it("an old token used after deletion has no role and no venue", async () => {
        const t = await tmp("venue_manager", "one");
        const { data } = await signIn(t.email, pw(t.email));
        await deleteUserAs(await as("admin"), { id: t.id });
        const late = await contextFor(data.session!.access_token);
        const role = await late.supabase.rpc("my_role");
        expect(role.error).toBeNull();
        expect(role.data).toBeNull();
        await expect(listUsersAs(late)).rejects.toThrow("You can't manage accounts.");
        expect(await venueBarFor(late)).toEqual({ venue: null, state: null, role: "viewer" });
      });
      it("staff who have sent requests can be deleted, and the request history stays", async () => {
        const t = await tmp("bartender", "one");
        const { data } = await signIn(t.email, pw(t.email));
        const clientKey = `rbac-${run}-history`;
        await submitRequestAs(await contextFor(data.session!.access_token), { lines: [{ kind: "cocktail", id: TEST_COCKTAIL.id, qty: 1 }], notes: "", clientKey });
        await deleteUserAs(await as("manager1"), { id: t.id });
        expect((await signIn(t.email, pw(t.email))).error).not.toBeNull();
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(1);
      });
    });

    // User Admin: head office with no venue. Staff at every venue (venue roles only), recipes without the bar's prices, and (0033) stock counts and full purchasing
    // with prices at every venue; never the catalogue, venues, rename or the Super Admin's tools.
    describe("a User Admin", () => {
      const ua = () => as("useradmin");
      const fails = async (p: PromiseLike<{ error: { code?: string } | null }>) => expect((await p).error?.code).toBe(RLS);

      // Full access since 0043: has_role(_, 'admin') includes a User Admin, so it reads and writes what the Super Admin does. Accounts stay protected.
      it("has no venue of its own, but has_venue_role lets it act at every venue, as the Super Admin", async () => {
        expect((await db("useradmin").rpc("my_venue_id")).data).toBeNull();
        expect((await db("useradmin").rpc("my_role")).data).toBe("user_admin");
        for (const v of ["one", "two"] as const) expect((await db("useradmin").rpc("has_venue_role", { _venue: venueId[v], _roles: ["venue_manager"] })).data).toBe(true);
      });

      it("reads the whole bar, prices included, directly and through bar_state_for_editing; staff are still refused", async () => {
        const doc = (await db("useradmin").rpc("bar_state_for_editing")).data as any;
        expect(doc.menu).toEqual(TEST_PRICE_LIST);
        expect(doc.wines.find((w: { id: string }) => w.id === TEST_WINE.id).price).toBe(TEST_WINE.price);
        const { data, error } = await db("useradmin").from("bar_state").select("data").eq("id", 1).single();
        expect(error).toBeNull();
        expect((data as any).data.menu).toEqual(TEST_PRICE_LIST);
        for (const k of ["manager1", "bartender1", "viewer1"]) await fails(db(k).rpc("bar_state_for_editing"));
      });

      it("saves the bar with prices through save_bar_state, as the Super Admin; it's restored", async () => {
        const before = (await stateOf("bar_state", "id", 1))[0].data;
        const sent = { ...before, uaWrite: run, menu: [{ cocktailId: TEST_COCKTAIL.id, menu: "Classics", price: 12.34 }] };
        try {
          ok(await db("useradmin").rpc("save_bar_state", { _data: sent }));
          const after = (await stateOf("bar_state", "id", 1))[0].data;
          expect(after.uaWrite).toBe(run);
          expect(after.menu).toEqual(sent.menu);
        } finally {
          ok(await db("admin").rpc("save_bar_state", { _data: before }));
        }
        expect((await stateOf("bar_state", "id", 1))[0].data).toEqual(before);
      });

      it("uploads, reads and removes a photo in cocktail-images; a Bartender can't", async () => {
        const path = `cocktails/${TMP}${run}.webp`;
        const body = new Blob([new Uint8Array([82, 73, 70, 70])], { type: "image/webp" });
        expect((await db("bartender1").storage.from("cocktail-images").upload(`cocktails/${TMP}${run}-bar.webp`, body, { contentType: "image/webp" })).error).not.toBeNull();
        const up = await db("useradmin").storage.from("cocktail-images").upload(path, body, { contentType: "image/webp" });
        expect(up.error, up.error?.message).toBeNull();
        try {
          expect((await db("useradmin").storage.from("cocktail-images").createSignedUrl(path, 60)).error).toBeNull();
        } finally {
          const rm = await db("useradmin").storage.from("cocktail-images").remove([path]);
          expect(rm.error).toBeNull();
          expect(rm.data).toHaveLength(1);
        }
      });

      it("reads the library with reference prices and adds a definition with a price, as the Super Admin", async () => {
        const lib = await getIngredientsAs(await ua());
        expect(lib.some((i) => i.price !== null)).toBe(true);
        const libOrg = (await svc.from("organisations").select("id").eq("name", "Six by Nico").single()).data!.id;
        const r = await db("useradmin").rpc("add_ingredient_definition", { _org: libOrg, _name: `req ua priced ${run}`, _reference_price: 1 });
        ok(r);
        expect((await svc.from("ingredient_costs").select("reference_price").eq("ingredient_id", r.data as string).single()).data?.reference_price).toBe(1);
      });

      it("reads stock, costs, purchasing, requests and staff links at every venue, as the Super Admin", async () => {
        for (const t of ["venue_ingredients", "venue_ingredient_costs", "ingredient_costs", "stock_movements", "suppliers", "purchase_orders", "venue_request_lines", "venue_requests"]) {
          const { data, error } = await db("useradmin").from(t).select("*").limit(5);
          expect(error, t).toBeNull();
          expect(data!.length, t).toBeGreaterThan(0);
        }
        for (const v of ["one", "two"] as const) {
          const cat = await getCatalogueAs(await ua(), venueId[v]);
          expect(cat.find((r) => r.name === TEST_INGREDIENT.name)?.price, v).toBe(TEST_INGREDIENT.price);
        }
        expect((await getOrdersAs(await ua(), { kind: "all" })).length).toBeGreaterThan(0);
        // Reading staff links comes with full access (has_venue_role includes it); writing them stays the Super Admin's alone (is_super_admin).
        const { data: links, error: linkErr } = await db("useradmin").from("venue_members").select("user_id").limit(5);
        expect(linkErr).toBeNull();
        expect(links!.length).toBeGreaterThan(0);
      });

      it("edits catalogue prices and definitions like the Super Admin (restored), but still never writes staff links directly", async () => {
        const item = (await svc.from("venue_ingredients").select("id").eq("venue_id", venueId.one).limit(1).single()).data!.id;
        const cost = (await svc.from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", item).maybeSingle()).data?.price ?? null;
        const def = (await svc.from("venue_ingredients").select("ingredient_id, ingredients(abv)").eq("id", item).single()).data as any;
        try {
          ok(await db("useradmin").rpc("update_venue_ingredient", { _vi: item, _fields: { price: 1.23 } }));
          expect((await svc.from("venue_ingredient_costs").select("price").eq("venue_ingredient_id", item).single()).data?.price).toBe(1.23);
          ok(await db("useradmin").rpc("update_ingredient", { _id: def.ingredient_id, _fields: { abv: 1 } }));
        } finally {
          await svc.from("venue_ingredient_costs").update({ price: cost }).eq("venue_ingredient_id", item);
          await svc.from("ingredients").update({ abv: def.ingredients?.abv ?? null }).eq("id", def.ingredient_id);
        }
        // Staff links only through the server's staff rules (setStaffVenueAs), never written directly (0043 keeps that policy to the Super Admin).
        insertDenied(await db("useradmin").from("venue_members").insert({ user_id: ids.get("manager0"), venue_id: venueId.one }));
      });

      it("manages venues (0042): changes a venue's menus and its own menu edits, and they're restored", async () => {
        const [before] = await stateOf("venues", "id", venueId.one);
        const { data, error } = await db("useradmin").from("venues").update({ menus: [...before.menus, `ua menu ${run}`], menu_removed: [{ cocktailId: "x", menu: "Classics" }] }).eq("id", venueId.one).select("id");
        expect(error).toBeNull();
        expect(data).toHaveLength(1);
        await svc.from("venues").update({ menus: before.menus, menu_removed: before.menu_removed }).eq("id", venueId.one);
        expect((await stateOf("venues", "id", venueId.one))[0]).toEqual(before);
      });

      it("reads every venue's name for the Accounts page", async () => {
        const { data } = await db("useradmin").from("venues").select("name").in("name", [venueNames.one, venueNames.two]);
        expect(data).toHaveLength(2);
      });

      it("links venue staff to a venue and unlinks them through the staff rules, never head office accounts", async () => {
        const target = ids.get("manager0")!;
        try {
          expect(await setStaffVenueAs(await ua(), { id: target, venueId: venueId.one })).toEqual({ ok: true });
          expect((await svc.from("venue_members").select("venue_id").eq("user_id", target)).data).toEqual([{ venue_id: venueId.one }]);
        } finally {
          expect(await setStaffVenueAs(await ua(), { id: target, venueId: null })).toEqual({ ok: true });
        }
        expect((await svc.from("venue_members").select("venue_id").eq("user_id", target)).data).toEqual([]);
        await expect(setStaffVenueAs(await ua(), { id: ids.get("admin")!, venueId: venueId.one })).rejects.toThrow();
        await expect(setStaffVenueAs(await ua(), { id: ids.get("useradmin")!, venueId: venueId.one })).rejects.toThrow();
        await expect(setStaffVenueAs(await as("manager1"), { id: ids.get("bartender1")!, venueId: venueId.two })).rejects.toThrow("You can only manage staff at your own venue.");
      });

      it("lists every account", async () => {
        const rows = await listUsersAs(await ua());
        for (const a of testAccounts) expect(rows.find((r) => r.id === ids.get(a.key))?.role, a.key).toBe(a.role);
      });

      it.each(["one", "two"] as const)("creates, changes and removes a Bartender at Test %s, and invites one", async (v) => {
        const ctx = await ua();
        const email = tmpEmail();
        expect(await createStaffAs(ctx, staffInput(email, "bartender", { venueId: venueId[v] }))).toEqual({ emailed: false });
        const id = (await accountId(email))!;
        expect(await rolesOf(id)).toEqual(["bartender"]);
        expect(await venueOf(id)).toEqual([venueId[v]]);
        expect(await setStaffRoleAs(ctx, { id, role: "supervisor" })).toEqual({ ok: true });
        expect(await rolesOf(id)).toEqual(["supervisor"]);
        expect(await deleteUserAs(ctx, { id })).toEqual({ ok: true });
        expect(await accountId(email)).toBeUndefined();
        const invited = tmpEmail();
        const send = vi.spyOn(supabaseAdmin.auth.admin, "inviteUserByEmail").mockImplementation(async (to) => {
          const made = await svc.auth.admin.createUser({ email: to, password: pw(to), email_confirm: true, app_metadata: { created_by_admin: true } });
          if (made.error) throw new Error(made.error.message);
          return { data: { user: made.data.user }, error: null };
        });
        try {
          expect(await createStaffAs(ctx, staffInput(invited, "bartender", { venueId: venueId[v], invite: true }))).toEqual({ emailed: true });
        } finally {
          send.mockRestore();
        }
        const iid = (await accountId(invited))!;
        expect(await venueOf(iid)).toEqual([venueId[v]]);
        expect(await rolesOf(iid)).toEqual(["bartender"]);
      });

      it.each(["venue_manager", "supervisor"] as const)("can only invite a new %s by email: a password account is refused, an invite works", async (role) => {
        const ctx = await ua();
        const email = tmpEmail();
        await expect(createStaffAs(ctx, staffInput(email, role, { venueId: venueId.two }))).rejects.toThrow("User Admins can only invite Venue Managers and Supervisors by email.");
        expect(await accountId(email)).toBeUndefined();
        const send = vi.spyOn(supabaseAdmin.auth.admin, "inviteUserByEmail").mockImplementation(async (to) => {
          const made = await svc.auth.admin.createUser({ email: to, password: pw(to), email_confirm: true, app_metadata: { created_by_admin: true } });
          if (made.error) throw new Error(made.error.message);
          return { data: { user: made.data.user }, error: null };
        });
        try {
          expect(await createStaffAs(ctx, staffInput(email, role, { venueId: venueId.two, invite: true }))).toEqual({ emailed: true });
        } finally {
          send.mockRestore();
        }
        const id = (await accountId(email))!;
        expect(await rolesOf(id)).toEqual([role]);
        expect(await venueOf(id)).toEqual([venueId.two]);
      });

      it.each(["admin", "user_admin"] as const)("can't give %s, by role change or on a new account", async (role) => {
        const ctx = await ua();
        const email = tmpEmail();
        const target = await tmp("bartender", "one");
        await expect(setStaffRoleAs(ctx, { id: target.id, role })).rejects.toThrow(`You can't give the ${role} role.`);
        await expect(createStaffAs(ctx, staffInput(email, role))).rejects.toThrow(`You can't give the ${role} role.`);
        expect(await rolesOf(target.id)).toEqual(["bartender"]);
        expect(await accountId(email)).toBeUndefined();
      });

      it("can't change or remove a Super Admin, another User Admin or itself", async () => {
        const ctx = await ua();
        const peer = await tmp("user_admin", null);
        for (const id of [adminId(), peer.id]) {
          await expect(setStaffRoleAs(ctx, { id, role: "viewer" })).rejects.toThrow("You can't manage that account.");
          await expect(deleteUserAs(ctx, { id })).rejects.toThrow("You can't manage that account.");
        }
        await expect(setStaffRoleAs(ctx, { id: ids.get("useradmin")!, role: "viewer" })).rejects.toThrow("You can't change or remove your own account.");
        expect(await rolesOf(adminId())).toEqual(["admin"]);
        expect(await rolesOf(peer.id)).toEqual(["user_admin"]);
      });

      it("a Super Admin gives and removes User Admin; a new User Admin has no venue; a Venue Manager can't touch one", async () => {
        const admin = await as("admin");
        const email = tmpEmail();
        await createStaffAs(admin, staffInput(email, "user_admin", { venueId: venueId.one }));
        const id = (await accountId(email))!;
        expect(await rolesOf(id)).toEqual(["user_admin"]);
        expect(await venueOf(id)).toEqual([]);
        const t = await tmp("bartender", "two");
        await setStaffRoleAs(admin, { id: t.id, role: "user_admin" });
        expect(await rolesOf(t.id)).toEqual(["user_admin"]);
        expect(await venueOf(t.id)).toEqual([]);
        await expect(createStaffAs(await as("manager1"), staffInput(tmpEmail(), "user_admin", { invite: true }))).rejects.toThrow("You can't give the user_admin role.");
        await setStaffRoleAs(admin, { id: t.id, role: "viewer" });
        expect(await rolesOf(t.id)).toEqual(["viewer"]);
        expect(await deleteUserAs(admin, { id })).toEqual({ ok: true });
      });
    });

    describe("getVenueBar", () => {
      const walk = (v: unknown, visit: (k: string, x: unknown) => void) => {
        if (Array.isArray(v)) v.forEach((x) => walk(x, visit));
        else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) { visit(k, x); walk(x, visit); }
      };
      // price stays on ingredients and wines as null, which is what "unknown" means to the app; it must never hold a value.
      // Supplier names on recipe lines are meant for every role, so cocktails are checked for those separately.
      const noCosts = (body: Awaited<ReturnType<typeof venueBarFor>>) => {
        const json = JSON.stringify(body);
        for (const m of TEST_COST_MARKERS) expect(json).not.toContain(m);
        walk({ ...body, state: { ...body.state, cocktails: [] } }, (k, x) => {
          expect(k).not.toMatch(/supplier|itemcode/i);
          if (/price|cost/i.test(k)) expect(x, k).toBeNull();
        });
      };
      // An ingredient's supplier is the one its venue item is linked to (supplier_id), by name; the bar_state text is never read.
      const linkedSupplier = (v: TestVenue) => SEED_SUPPLIERS.find((x) => x.key === seedSupplierKey(v, TEST_INGREDIENT.name))!.name;
      const stockNames = (b: Awaited<ReturnType<typeof venueBarFor>>) => b.state!.venueStock!.rows.map((r) => r.name).sort();
      const qtyOf = (b: Awaited<ReturnType<typeof venueBarFor>>, name: string) => b.state!.venueStock!.rows.find((r) => r.name === name)?.qty;

      it.each([["manager1", "venue_manager"], ["supervisor1", "supervisor"]] as const)("%s gets prices, suppliers and item codes for their own venue only", async (k, role) => {
        const b = await venueBarFor(await as(k));
        expect(b.role).toBe(role);
        expect(b.venue).toEqual({ id: venueId.one, name: venueNames.one });
        expect(b.state!.ingredients.find((i) => i.name === TEST_INGREDIENT.name)?.price).toBe(9.99);
        expect(b.state!.wines.find((w) => w.id === TEST_WINE.id)?.price).toBe(33.33);
        const rows = b.state!.venueStock!.rows;
        expect(rows.find((r) => r.name === TEST_INGREDIENT.name)?.price).toBe(9.99);
        expect(rows.find((r) => r.name === TEST_ONE_ITEM.name)?.price).toBe(11.11); // on the venue's list, on no menu
        expect(b.state!.ingredients.find((i) => i.name === TEST_INGREDIENT.name)).toMatchObject({ supplier: linkedSupplier("one"), itemCode: TEST_INGREDIENT.itemCode });
        expect(b.state!.cocktails[0]?.ingredients[0]?.supplier).toBe(TEST_RECIPE_SUPPLIER);
        expect(JSON.stringify(rows)).not.toMatch(/supplier|itemcode/i);
        const json = JSON.stringify(b);
        for (const m of ["22.22", TEST_TWO_ITEM.name, TEST_TWO_WINE.name, TEST_TWO_ITEM.itemCode]) expect(json).not.toContain(m);
      });
      it.each([["bartender1", "bartender", "one"], ["viewer1", "viewer", "one"], ["bartender2", "bartender", "two"], ["viewer2", "viewer", "two"]] as const)("%s gets no price, supplier or item code anywhere", async (k, role, v) => {
        const b = await venueBarFor(await as(k));
        expect(b.role).toBe(role);
        expect(b.venue?.id).toBe(venueId[v]);
        expect(b.state!.cocktails.map((c) => c.id)).toEqual([TEST_COCKTAIL.id]);
        expect(b.state!.cocktails[0]?.ingredients[0]?.supplier).toBe(TEST_RECIPE_SUPPLIER);
        expect(JSON.stringify(b.state!.venueStock)).not.toMatch(/price/i);
        noCosts(b);
      });
      it("a Supervisor at Test Two gets prices, suppliers and item codes for Test Two only", async () => {
        const b = await venueBarFor(await as("supervisor2"));
        expect(b.role).toBe("supervisor");
        expect(b.venue).toEqual({ id: venueId.two, name: venueNames.two });
        const rows = b.state!.venueStock!.rows;
        expect(rows.find((r) => r.name === TEST_INGREDIENT.name)?.price).toBe(9.99);
        expect(rows.find((r) => r.name === TEST_TWO_ITEM.name)?.price).toBe(22.22);
        expect(b.state!.ingredients.find((i) => i.name === TEST_INGREDIENT.name)).toMatchObject({ supplier: linkedSupplier("two"), itemCode: TEST_INGREDIENT.itemCode });
        expect(JSON.stringify(rows)).not.toMatch(/supplier|itemcode/i);
        const json = JSON.stringify(b);
        for (const m of ["11.11", TEST_ONE_ITEM.name, TEST_ONE_ITEM.itemCode]) expect(json).not.toContain(m);
      });
      it.each(["manager1", "supervisor1", "bartender1", "viewer1"])("%s gets only Test One's stock", async (k) => {
        const b = await venueBarFor(await as(k));
        // The list is Test One's own inventory records: the seeded items plus whatever the inventory tests have added there, and never Test Two's.
        expect(stockNames(b)).toEqual(expect.arrayContaining([TEST_INGREDIENT.name, TEST_ONE_ITEM.name]));
        expect(stockNames(b)).not.toContain(TEST_TWO_ITEM.name);
        expect(qtyOf(b, TEST_INGREDIENT.name)).toBe(3);
        expect(b.state!).not.toHaveProperty("stock");
        expect(b.state!.wines.map((w) => w.id)).toEqual([TEST_WINE.id]);
      });
      it.each(["manager2", "supervisor2", "bartender2", "viewer2"])("%s gets only Test Two's stock", async (k) => {
        const b = await venueBarFor(await as(k));
        expect(stockNames(b)).toEqual(expect.arrayContaining([TEST_INGREDIENT.name, TEST_TWO_ITEM.name]));
        expect(stockNames(b)).not.toContain(TEST_ONE_ITEM.name);
        expect(qtyOf(b, TEST_INGREDIENT.name)).toBe(5);
        expect(b.state!).not.toHaveProperty("stock");
        expect(b.state!.wines.map((w) => w.id).sort()).toEqual([TEST_TWO_WINE.id, TEST_WINE.id].sort());
      });
      // "View as venue" (head office only): exactly what that venue's staff see, with the costs, for the Super Admin and (full access, 0043) the User Admin.
      it.each(["one", "two"] as const)("the User Admin views Test %s as its staff see it, with its costs", async (v) => {
        const b = await venueBarFor(await as("useradmin"), venueId[v]);
        expect(b.role).toBe("user_admin");
        expect(b.venue).toEqual({ id: venueId[v], name: venueNames[v] });
        expect(b.state!.cocktails.map((c) => c.id)).toEqual([TEST_COCKTAIL.id]);
        expect(stockNames(b)).toEqual(expect.arrayContaining([TEST_INGREDIENT.name, v === "one" ? TEST_ONE_ITEM.name : TEST_TWO_ITEM.name]));
        expect(stockNames(b)).not.toContain(v === "one" ? TEST_TWO_ITEM.name : TEST_ONE_ITEM.name);
        expect(b.state!.wines.map((w) => w.id).sort()).toEqual(v === "one" ? [TEST_WINE.id] : [TEST_TWO_WINE.id, TEST_WINE.id].sort());
        if (v === "two") expect(b.state!.venueStock!.rows.find((r) => r.name === TEST_TWO_ITEM.name)?.price).toBe(22.22);
      });
      it("the Super Admin views Test Two with its costs", async () => {
        const b = await venueBarFor(await as("admin"), venueId.two);
        expect(b.venue).toEqual({ id: venueId.two, name: venueNames.two });
        expect(b.state!.venueStock!.rows.find((r) => r.name === TEST_TWO_ITEM.name)?.price).toBe(22.22);
        expect(JSON.stringify(b)).not.toContain(TEST_ONE_ITEM.name);
      });
      it.each(["manager1", "bartender1", "viewer2"])("%s can't view another venue, or name its own", async (k) => {
        for (const v of ["one", "two"] as const) await expect(venueBarFor(await as(k), venueId[v])).rejects.toThrow("Only head office can choose a venue.");
      });
      it("head office can't view a venue that doesn't exist", async () => {
        await expect(venueBarFor(await as("useradmin"), crypto.randomUUID())).rejects.toThrow("That venue wasn't found. Choose another.");
      });
      it.each([["manager0", "venue_manager"], ["manager3", "venue_manager"], ["bartender3", "bartender"]] as const)("%s has no active venue, so gets nothing", async (k, role) => {
        expect(await venueBarFor(await as(k))).toEqual({ venue: null, state: null, role });
      });
    });

    describe("submitRequest", () => {
      const lines = [{ kind: "cocktail" as const, id: TEST_COCKTAIL.id, qty: 2 }];
      it("a Viewer is refused, and nothing is saved", async () => {
        const clientKey = `rbac-${run}-srv-viewer`;
        await expect(submitRequestAs(await as("viewer1"), { lines, notes: "", clientKey })).rejects.toThrow("Your role can't submit requests.");
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(0);
      });
      it.each(["manager0", "manager3", "bartender3"])("%s has no active venue and is refused", async (k) => {
        const clientKey = `rbac-${run}-srv-${k}`;
        await expect(submitRequestAs(await as(k), { lines, notes: "", clientKey })).rejects.toThrow("Your account isn't linked to an active venue. Ask the admin.");
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(0);
      });
      it("another venue's id in the payload is ignored: the request is saved against the caller's venue", async () => {
        const clientKey = `rbac-${run}-srv-venue`;
        const body = { lines, notes: "", clientKey, venueId: venueId.two, venue_id: venueId.two, user_id: ids.get("manager2") };
        const r = await submitRequestAs(await as("bartender1"), body);
        expect(r.duplicate).toBe(false);
        const [row] = await stateOf("venue_requests", "client_key", clientKey);
        expect(row).toMatchObject({ id: r.id, venue_id: venueId.one, venue_name: venueNames.one, user_id: ids.get("bartender1"), user_email: accountEmail("bartender1") });
        expect(row.items).toEqual([expect.objectContaining({ id: TEST_COCKTAIL.id, qty: 2 })]);
      });
      it("a retry with the same key returns the saved request, not a second one", async () => {
        const ctx = await as("supervisor1");
        const clientKey = `rbac-${run}-srv-retry`;
        const first = await submitRequestAs(ctx, { lines, notes: "", clientKey });
        expect(await submitRequestAs(ctx, { lines, notes: "", clientKey })).toEqual({ id: first.id, duplicate: true });
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(1);
      });
      it("each basket line becomes a request line, linked to the venue's item where it names one", async () => {
        const lineOf = async (clientKey: string) => {
          const [row] = await stateOf("venue_requests", "client_key", clientKey);
          const { data, error } = await service().from("venue_request_lines").select("kind, name, venue_ingredient_id, qty_requested, status, venue_id").eq("request_id", row.id);
          if (error) throw new Error(error.message);
          return { row, lines: data };
        };
        const itemId = async (v: TestVenue, name: string) => {
          const { data, error } = await service().from("venue_ingredients").select("id, ingredients!inner(name)").eq("venue_id", venueId[v]).eq("ingredients.name", name).single();
          if (error) throw new Error(error.message);
          return data.id as string;
        };
        const one = `rbac-${run}-srv-lines-one`;
        expect((await submitRequestAs(await as("bartender1"), { lines: [{ kind: "ingredient", id: TEST_INGREDIENT.name, qty: 2 }, ...lines], notes: "", clientKey: one })).duplicate).toBe(false);
        const a = await lineOf(one);
        expect(a.row.items.every((i: object) => !("item_name" in i))).toBe(true);
        expect(a.lines.sort((x, y) => x.kind.localeCompare(y.kind))).toEqual([
          { kind: "cocktail", name: TEST_COCKTAIL.name, venue_ingredient_id: null, qty_requested: 2, status: "pending", venue_id: venueId.one },
          { kind: "ingredient", name: TEST_INGREDIENT.name, venue_ingredient_id: await itemId("one", TEST_INGREDIENT.name), qty_requested: 2, status: "pending", venue_id: venueId.one },
        ]);
        const two = `rbac-${run}-srv-lines-two`;
        await submitRequestAs(await as("bartender2"), { lines: [{ kind: "wine", id: TEST_TWO_WINE.id, qty: 1 }], notes: "", clientKey: two });
        expect((await lineOf(two)).lines).toEqual([{ kind: "wine", name: `${TEST_TWO_WINE.name}, ${TEST_TWO_WINE.producer}`, venue_ingredient_id: await itemId("two", TEST_TWO_ITEM.name), qty_requested: 1, status: "pending", venue_id: venueId.two }]);
      });
      it("a Venue Manager reviews a line through the server; a Bartender, a Viewer and another venue's manager are refused", async () => {
        const clientKey = `rbac-${run}-srv-review`;
        const r = await submitRequestAs(await as("bartender1"), { lines: [{ kind: "ingredient", id: TEST_INGREDIENT.name, qty: 2 }], notes: "", clientKey });
        const { data, error } = await service().from("venue_request_lines").select("id").eq("request_id", r.id).single();
        if (error) throw new Error(error.message);
        for (const k of ["bartender1", "viewer1", "manager2"]) await expect(reviewRequestLineAs(await as(k), { lineId: data.id, approve: true })).rejects.toThrow("You can't do that at this venue.");
        await expect(reviewRequestLineAs(await as("manager1"), { lineId: data.id, approve: true, quantity: 1.5 })).rejects.toThrow("Quantities must be whole numbers above zero");
        await reviewRequestLineAs(await as("manager1"), { lineId: data.id, approve: true, quantity: 4 });
        const line = await service().from("venue_request_lines").select("status, qty_approved, reviewer_email").eq("id", data.id).single();
        expect(line.data).toEqual({ status: "approved", qty_approved: 4, reviewer_email: accountEmail("manager1") });
        expect((await stateOf("venue_requests", "id", r.id))[0].status).toBe("in_progress");
      });
      // Head office (0033): the basket for a venue it chooses, recorded under the sender, and reviews at any venue through the server.
      it.each([["admin", "one"], ["useradmin", "one"], ["admin", "two"], ["useradmin", "two"]] as const)("%s sends a basket for Test %s and reviews it", async (k, v) => {
        const clientKey = `rbac-${run}-srv-ho-${k}-${v}`;
        const item = v === "one" ? TEST_ONE_ITEM.name : TEST_TWO_ITEM.name;
        const r = await submitRequestAs(await as(k), { lines: [{ kind: "ingredient", id: item, qty: 2 }, { kind: "cocktail", id: TEST_COCKTAIL.id, qty: 1 }], notes: "", clientKey, venueId: venueId[v] });
        expect(r.duplicate).toBe(false);
        const [row] = await stateOf("venue_requests", "client_key", clientKey);
        expect(row).toMatchObject({ venue_id: venueId[v], venue_name: venueNames[v], user_id: ids.get(k), user_email: accountEmail(k) });
        const { data, error } = await service().from("venue_request_lines").select("id, kind, venue_ingredient_id").eq("request_id", r.id);
        if (error) throw new Error(error.message);
        const line = data.find((l) => l.kind === "ingredient")!;
        expect(line.venue_ingredient_id).not.toBeNull();
        await reviewRequestLineAs(await as(k), { lineId: line.id, approve: true, quantity: 3 });
        expect((await service().from("venue_request_lines").select("status, qty_approved, reviewer_email").eq("id", line.id).single()).data).toEqual({ status: "approved", qty_approved: 3, reviewer_email: accountEmail(k) });
      });
      it.each(["admin", "useradmin"])("%s must choose an active venue that holds the basket's items", async (k) => {
        const clientKey = `rbac-${run}-srv-ho-none-${k}`;
        await expect(submitRequestAs(await as(k), { lines, notes: "", clientKey })).rejects.toThrow("Choose the venue this request is for.");
        await expect(submitRequestAs(await as(k), { lines, notes: "", clientKey, venueId: venueId.three })).rejects.toThrow("That venue isn't active. Choose another.");
        await expect(submitRequestAs(await as(k), { lines: [{ kind: "ingredient", id: TEST_TWO_ITEM.name, qty: 1 }], notes: "", clientKey, venueId: venueId.one })).rejects.toThrow("An item in your basket is no longer available to your venue.");
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(0);
      });
      it("an item only another venue holds is refused", async () => {
        const clientKey = `rbac-${run}-srv-item`;
        await expect(submitRequestAs(await as("manager1"), { lines: [{ kind: "wine", id: TEST_TWO_WINE.id, qty: 1 }], notes: "", clientKey })).rejects.toThrow("A wine in your basket is no longer on your menu.");
        await expect(submitRequestAs(await as("manager1"), { lines: [{ kind: "ingredient", id: TEST_TWO_ITEM.name, qty: 1 }], notes: "", clientKey })).rejects.toThrow("An item in your basket is no longer available to your venue.");
        expect(await stateOf("venue_requests", "client_key", clientKey)).toHaveLength(0);
      });
    });

    describe("getPublicMenu", () => {
      const tokenOf = async (v: TestVenue) => (await stateOf("venues", "id", venueId[v]))[0].public_token as string;
      it("gives a test venue's drinks with their price list price and no costs or stock", async () => {
        const m = await publicMenu(await tokenOf("one"));
        expect(Object.keys(m!).sort()).toEqual(["currency", "drinks", "hasMoreToSip", "menuPrices", "sections", "venue"]);
        expect(m!.venue).toBe(venueNames.one);
        expect(m!.drinks.map((d) => [d.id, d.price])).toEqual([[TEST_COCKTAIL.id, TEST_PRICE_LIST[0]!.price]]);
        expect([m!.currency, m!.menuPrices]).toEqual([TEST_CURRENCY, {}]);
        const json = JSON.stringify(m);
        for (const s of [...PUBLIC_MENU_FORBIDDEN, TEST_ONE_ITEM.name, TEST_TWO_ITEM.name, TEST_WINE.name]) expect(json).not.toContain(s);
        expect(json).not.toMatch(/stock|qty|supplier|itemcode|cost/i);
      });
      it("gives nothing for an inactive venue or an unknown token", async () => {
        expect(await publicMenu(await tokenOf("three"))).toBeNull();
        expect(await publicMenu(crypto.randomUUID())).toBeNull();
      });
      it("More to Sip gives the venue's in-stock items by name and selling price only, never another venue's or a quantity", async () => {
        const m = await publicMoreToSip(await tokenOf("one"));
        expect(Object.keys(m!).sort()).toEqual(["currency", "groups", "venue"]);
        for (const g of m!.groups) for (const i of g.items) expect(Object.keys(i).sort()).toEqual(["menus", "name", "price"]);
        expect((await publicMenu(await tokenOf("one")))!.hasMoreToSip).toBe(m!.groups.length > 0);
        const json = JSON.stringify(m);
        for (const s of [...PUBLIC_MENU_FORBIDDEN, TEST_TWO_ITEM.name]) expect(json).not.toContain(s);
        expect(json).not.toMatch(/qty|min_qty|supplier|itemcode|cost/i);
        expect(await publicMoreToSip(await tokenOf("three"))).toBeNull();
        expect(await publicMoreToSip(crypto.randomUUID())).toBeNull();
      });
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
