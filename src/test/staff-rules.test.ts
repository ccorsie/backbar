import { describe, expect, it } from "vitest";

import { ROLES, type Role } from "@/lib/permissions";
import { checkStaffChange, inviteRedirectBase, replaceRole, type Actor } from "@/lib/staff-rules";

const V1 = "11111111-1111-1111-1111-111111111111";
const V2 = "22222222-2222-2222-2222-222222222222";
const manager: Actor = { userId: "mgr", role: "venue_manager", venueId: V1 };
const admin: Actor = { userId: "adm", role: "admin", venueId: null };
const ok = (a: Actor, c: Parameters<typeof checkStaffChange>[1]) => expect(() => checkStaffChange(a, c)).not.toThrow();
const refused = (a: Actor, c: Parameters<typeof checkStaffChange>[1]) => expect(() => checkStaffChange(a, c)).toThrow(Error);

describe("checkStaffChange", () => {
  it.each(["supervisor", "bartender", "viewer"] as Role[])("always refuses %s", (role) => {
    const a: Actor = { userId: "u", role, venueId: V1 };
    refused(a, {});
    refused(a, { targetId: "t", targetRole: "viewer", targetVenueId: V1, newRole: "viewer" });
    refused(a, { newRole: "viewer", newVenueId: V1 });
  });
  it("refuses a Venue Manager with no venue (inactive or unassigned), for every kind of change", () => {
    const a: Actor = { ...manager, venueId: null };
    refused(a, {});
    refused(a, { newRole: "viewer" });
    refused(a, { targetId: "t", targetRole: "viewer", targetVenueId: null });
    refused(a, { targetId: "t", targetRole: "viewer", targetVenueId: null, newVenueId: null });
  });
  it("refuses an unknown actor role", () => refused({ userId: "u", role: "root" as Role, venueId: V1 }, {}));

  it("refuses a Venue Manager acting on a target at another venue, or at no venue", () => {
    refused(manager, { targetId: "t", targetRole: "bartender", targetVenueId: V2 });
    refused(manager, { targetId: "t", targetRole: "bartender", targetVenueId: null });
    refused(manager, { targetId: "t", targetRole: "bartender" });
  });
  it("refuses a Venue Manager assigning venue_manager or admin", () => {
    refused(manager, { newRole: "venue_manager" });
    refused(manager, { newRole: "admin" });
    refused(manager, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newRole: "venue_manager" });
    refused(manager, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newRole: "admin" });
  });
  it("refuses a Venue Manager targeting an admin, another venue_manager, or a target with unknown role", () => {
    refused(manager, { targetId: "t", targetRole: "admin", targetVenueId: V1 });
    refused(manager, { targetId: "t", targetRole: "venue_manager", targetVenueId: V1 });
    refused(manager, { targetId: "t", targetVenueId: V1 });
    refused(manager, { targetId: "t", targetRole: "none" as Role, targetVenueId: V1 });
  });
  it("refuses a Venue Manager targeting their own id, whatever else is claimed", () => {
    refused(manager, { targetId: "mgr", targetRole: "bartender", targetVenueId: V1 });
    refused(manager, { targetId: "mgr", targetRole: "bartender", targetVenueId: V1, newRole: "viewer" });
  });
  it("refuses the actor's own id in any letter case", () => {
    refused({ ...manager, userId: "abcdef01-0000-0000-0000-000000000000" }, { targetId: "ABCDEF01-0000-0000-0000-000000000000", targetRole: "bartender", targetVenueId: V1 });
    refused({ ...admin, userId: "abcdef01-0000-0000-0000-000000000000" }, { targetId: "ABCDEF01-0000-0000-0000-000000000000" });
  });
  it("refuses a Venue Manager moving anyone to a venue that is not their own", () => {
    refused(manager, { newVenueId: V2 });
    refused(manager, { newVenueId: null });
    refused(manager, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newVenueId: V2 });
  });
  it("allows a Venue Manager to manage staff at their own venue", () => {
    ok(manager, {});
    ok(manager, { newRole: "bartender", newVenueId: V1 });
    ok(manager, { newRole: "viewer" });
    for (const r of ["supervisor", "bartender", "viewer"] as Role[]) {
      ok(manager, { targetId: "t", targetRole: r, targetVenueId: V1 });
      ok(manager, { targetId: "t", targetRole: r, targetVenueId: V1, newRole: "supervisor" });
    }
  });

  it("allows a Super Admin to act on anyone but themselves, other Super Admins excepted", () => {
    ok(admin, {});
    ok(admin, { newRole: "venue_manager", newVenueId: V2 });
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as Role[]) ok(admin, { targetId: "t", targetRole: r, targetVenueId: V2, newRole: "viewer" });
    ok(admin, { targetId: "t", targetVenueId: null });
  });
  it("refuses a Super Admin acting on their own id", () => {
    refused(admin, { targetId: "adm" });
    refused(admin, { targetId: "adm", targetRole: "admin", newRole: "viewer" });
  });
  it("refuses a Super Admin deleting, changing or creating another Super Admin (no admin in assignableRoles)", () => {
    refused(admin, { targetId: "other", targetRole: "admin" });
    refused(admin, { targetId: "other", targetRole: "admin", newRole: "viewer" });
    refused(admin, { newRole: "admin" });
    refused(admin, { targetId: "t", targetRole: "viewer", newRole: "admin" });
  });
  it("only ever allows roles in the ROLES list", () => {
    for (const r of ROLES) if (r !== "admin" && r !== "user_admin" && r !== "venue_manager") refused({ userId: "u", role: r, venueId: V1 }, {});
  });

  it("a Super Admin may give, change and remove User Admin", () => {
    ok(admin, { newRole: "user_admin" });
    ok(admin, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newRole: "user_admin" });
    ok(admin, { targetId: "t", targetRole: "user_admin", targetVenueId: null, newRole: "viewer" });
    ok(admin, { targetId: "t", targetRole: "user_admin", targetVenueId: null });
  });
});

describe("checkStaffChange for a User Admin (head office, no venue)", () => {
  const ua: Actor = { userId: "ua", role: "user_admin", venueId: null };
  it("lists, invites and creates at any venue, giving only venue roles", () => {
    ok(ua, {});
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as Role[]) {
      ok(ua, { newRole: r, newVenueId: V1 });
      ok(ua, { newRole: r, newVenueId: V2 });
      ok(ua, { newRole: r });
    }
  });
  it("changes and removes venue staff at any venue", () => {
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as Role[]) {
      ok(ua, { targetId: "t", targetRole: r, targetVenueId: V1, newRole: "bartender" });
      ok(ua, { targetId: "t", targetRole: r, targetVenueId: V2 });
      ok(ua, { targetId: "t", targetRole: r, targetVenueId: null });
    }
  });
  it("never gives admin or user_admin", () => {
    refused(ua, { newRole: "admin" });
    refused(ua, { newRole: "user_admin" });
    refused(ua, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newRole: "admin" });
    refused(ua, { targetId: "t", targetRole: "bartender", targetVenueId: V1, newRole: "user_admin" });
  });
  it("never changes or removes a Super Admin, another User Admin, an account with no known role, or themselves", () => {
    refused(ua, { targetId: "t", targetRole: "admin", targetVenueId: null });
    refused(ua, { targetId: "t", targetRole: "admin", targetVenueId: V1, newRole: "viewer" });
    refused(ua, { targetId: "t", targetRole: "user_admin", targetVenueId: null });
    refused(ua, { targetId: "t", targetRole: "user_admin", targetVenueId: null, newRole: "viewer" });
    refused(ua, { targetId: "t", targetVenueId: V1 });
    refused(ua, { targetId: "UA", targetRole: "bartender", targetVenueId: V1 });
  });
  it("sets passwords only for Bartenders and Viewers; Venue Managers and Supervisors only by invite", () => {
    for (const r of ["bartender", "viewer"] as Role[]) ok(ua, { newRole: r, newVenueId: V1, passwordAccount: true });
    for (const r of ["venue_manager", "supervisor"] as Role[]) {
      expect(() => checkStaffChange(ua, { newRole: r, newVenueId: V1, passwordAccount: true })).toThrow("User Admins can only invite Venue Managers and Supervisors by email.");
      ok(ua, { newRole: r, newVenueId: V1, passwordAccount: false });
    }
    ok(admin, { newRole: "venue_manager", newVenueId: V1, passwordAccount: true });
  });
  it("a User Admin who somehow holds a venue is still head office", () => {
    ok({ ...ua, venueId: V1 }, { targetId: "t", targetRole: "bartender", targetVenueId: V2 });
  });
});

// A fake supabase client with an in-memory user_roles table that enforces unique (user_id, role) like the real one.
function fakeDb(initial: Role[], failDelete = false) {
  const rows: { user_id: string; role: Role }[] = initial.map((role) => ({ user_id: "u1", role }));
  const calls: string[] = [];
  const db = {
    from: (t: string) => {
      calls.push(`from:${t}`);
      return {
        delete: () => ({ eq: (_c: string, id: string) => ({ neq: async (_r: string, role: Role) => {
          calls.push(`delete:${id}:not-${role}`);
          if (failDelete) return { error: { message: "boom" } };
          for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.user_id === id && rows[i]!.role !== role) rows.splice(i, 1);
          return { error: null };
        } }) }),
        upsert: async (v: { user_id: string; role: Role }, o: { onConflict: string; ignoreDuplicates: boolean }) => {
          calls.push(`upsert:${JSON.stringify(v)}:${o.onConflict}:${o.ignoreDuplicates}`);
          if (!rows.some((r) => r.user_id === v.user_id && r.role === v.role)) rows.push(v);
          return { error: null };
        },
        update: () => { throw new Error("update would break unique (user_id, role) on duplicates"); },
        insert: () => { throw new Error("plain insert is not allowed"); },
      };
    },
  };
  return { db, calls, rows };
}

describe("replaceRole", () => {
  it("leaves the user with exactly one row holding the new role", async () => {
    const { db, rows } = fakeDb(["viewer"]);
    await replaceRole(db, "u1", "bartender");
    expect(rows).toEqual([{ user_id: "u1", role: "bartender" }]);
  });
  it("repairs duplicate rows: two rows become one, the wanted one", async () => {
    const { db, rows } = fakeDb(["venue_manager", "viewer"]);
    await replaceRole(db, "u1", "viewer");
    expect(rows).toEqual([{ user_id: "u1", role: "viewer" }]);
    const two = fakeDb(["venue_manager", "bartender"]);
    await replaceRole(two.db, "u1", "supervisor");
    expect(two.rows).toEqual([{ user_id: "u1", role: "supervisor" }]);
  });
  it("is idempotent when the row already matches", async () => {
    const { db, rows } = fakeDb(["bartender"]);
    await replaceRole(db, "u1", "bartender");
    expect(rows).toEqual([{ user_id: "u1", role: "bartender" }]);
  });
  it("creates the row when the user has none", async () => {
    const { db, rows } = fakeDb([]);
    await replaceRole(db, "u1", "viewer");
    expect(rows).toEqual([{ user_id: "u1", role: "viewer" }]);
  });
  it("throws on a database error and does not add the new role", async () => {
    const { db, calls, rows } = fakeDb(["viewer"], true);
    await expect(replaceRole(db, "u1", "bartender")).rejects.toThrow(/boom/);
    expect(calls.some((c) => c.startsWith("upsert"))).toBe(false);
    expect(rows).toEqual([{ user_id: "u1", role: "viewer" }]);
  });
  it("writes the user_admin role (who may give it is checkStaffChange's job)", async () => {
    const { db, rows } = fakeDb(["viewer"]);
    await replaceRole(db, "u1", "user_admin");
    expect(rows).toEqual([{ user_id: "u1", role: "user_admin" }]);
  });
  it("refuses to write the admin role or an unknown one", async () => {
    const { db, calls } = fakeDb(["viewer"]);
    await expect(replaceRole(db, "u1", "admin")).rejects.toThrow();
    await expect(replaceRole(db, "u1", "root" as Role)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});

describe("inviteRedirectBase", () => {
  it("keeps an origin on the list", () => {
    expect(inviteRedirectBase("https://backbar.uk")).toBe("https://backbar.uk");
    expect(inviteRedirectBase("https://camserver.tail7e9969.ts.net")).toBe("https://camserver.tail7e9969.ts.net");
    expect(inviteRedirectBase("https://my.site", "https://my.site/")).toBe("https://my.site");
  });
  it("uses the first entry for anything else", () => {
    for (const o of ["https://evil.example", "https://backbar.uk.evil.example", "http://backbar.uk", "https://backbar.uk/", ""]) expect(inviteRedirectBase(o)).toBe("https://backbar.uk");
    expect(inviteRedirectBase("https://evil.example", "https://my.site")).toBe("https://my.site");
  });
  it("SITE_URL replaces the default rather than adding to it", () => {
    expect(inviteRedirectBase("https://backbar.uk", "https://my.site")).toBe("https://my.site");
    expect(inviteRedirectBase("https://camserver.tail7e9969.ts.net", "https://my.site")).toBe("https://camserver.tail7e9969.ts.net");
  });
});

describe("Venues page staff links (setStaffVenueAs uses these rules)", () => {
  const ua: Actor = { userId: "ua", role: "user_admin", venueId: null };
  const sa: Actor = { userId: "sa", role: "admin", venueId: null };
  it("head office links venue staff to any venue, or unlinks them", () => {
    for (const actor of [sa, ua]) {
      ok(actor, { targetId: "b", targetRole: "bartender", targetVenueId: "v1", newVenueId: "v2" });
      ok(actor, { targetId: "m", targetRole: "venue_manager", targetVenueId: null, newVenueId: "v1" });
      ok(actor, { targetId: "b", targetRole: "bartender", targetVenueId: "v1", newVenueId: null });
    }
  });
  it("a User Admin never moves a Super Admin or another User Admin, and nobody moves their own account", () => {
    refused(ua, { targetId: "sa2", targetRole: "admin", targetVenueId: null, newVenueId: "v1" });
    refused(ua, { targetId: "ua2", targetRole: "user_admin", targetVenueId: null, newVenueId: "v1" });
    refused(ua, { targetId: "ua", targetRole: "user_admin", targetVenueId: null, newVenueId: "v1" });
    refused(sa, { targetId: "sa2", targetRole: "admin", targetVenueId: null, newVenueId: "v1" });
  });
  it("a Venue Manager still can't move anyone to another venue", () => {
    refused({ userId: "m", role: "venue_manager", venueId: "v1" }, { targetId: "b", targetRole: "bartender", targetVenueId: "v1", newVenueId: "v2" });
  });
});
