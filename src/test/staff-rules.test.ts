import { describe, expect, it } from "vitest";

import { ROLES, type Role } from "@/lib/permissions";
import { checkStaffChange, replaceRole, type Actor } from "@/lib/staff-rules";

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
    for (const r of ROLES) if (r !== "admin" && r !== "venue_manager") refused({ userId: "u", role: r, venueId: V1 }, {});
  });
});

// A fake supabase client recording writes to user_roles.
function fakeDb(existing: number, failUpdate = false) {
  const calls: string[] = [];
  const db = {
    from: (t: string) => {
      calls.push(`from:${t}`);
      return {
        update: (v: unknown) => ({ eq: (c: string, id: string) => ({ select: async () => (calls.push(`update:${JSON.stringify(v)}:${c}=${id}`), failUpdate ? { data: null, error: { message: "boom" } } : { data: Array.from({ length: existing }, () => ({ user_id: id })), error: null }) }) }),
        insert: async (v: unknown) => (calls.push(`insert:${JSON.stringify(v)}`), { error: null }),
        delete: () => (calls.push("delete"), {}),
        upsert: () => (calls.push("upsert"), {}),
      };
    },
  };
  return { db, calls };
}

describe("replaceRole", () => {
  it("updates the user's single role row and never inserts a second one", async () => {
    const { db, calls } = fakeDb(1);
    await replaceRole(db, "u1", "bartender");
    expect(calls).toEqual(["from:user_roles", 'update:{"role":"bartender"}:user_id=u1']);
  });
  it("inserts only when the user has no role row at all", async () => {
    const { db, calls } = fakeDb(0);
    await replaceRole(db, "u1", "viewer");
    expect(calls.filter((c) => c.startsWith("insert"))).toEqual(['insert:{"user_id":"u1","role":"viewer"}']);
  });
  it("throws on a database error and writes nothing else", async () => {
    const { db, calls } = fakeDb(1, true);
    await expect(replaceRole(db, "u1", "viewer")).rejects.toThrow(/boom/);
    expect(calls.some((c) => c.startsWith("insert"))).toBe(false);
  });
  it("refuses to write the admin role or an unknown one", async () => {
    const { db, calls } = fakeDb(1);
    await expect(replaceRole(db, "u1", "admin")).rejects.toThrow();
    await expect(replaceRole(db, "u1", "root" as Role)).rejects.toThrow();
    expect(calls).toEqual([]);
  });
});
