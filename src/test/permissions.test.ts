import { describe, expect, it } from "vitest";

import { assignableRoles, can, canManageRole, ROLES, roleLabel, type Action, type Role } from "@/lib/permissions";

const table: Record<Action, Record<Role, boolean>> = {
  submitRequests: { admin: true, venue_manager: true, supervisor: true, bartender: true, viewer: false },
  seeCosts: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  manageStaff: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
  editBar: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  editStock: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  reviewRequests: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  editCatalogue: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
  placeOrders: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  manageSuppliers: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  editVenueSupplier: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
};

describe("permissions", () => {
  it("lists the five roles in order", () => {
    expect([...ROLES]).toEqual(["admin", "venue_manager", "supervisor", "bartender", "viewer"]);
  });

  it("labels admin as Super Admin", () => {
    expect(roleLabel.admin).toBe("Super Admin");
    expect(roleLabel.viewer).toBe("Viewer");
    for (const r of ROLES) expect(roleLabel[r]).toBeTruthy();
  });

  for (const action of Object.keys(table) as Action[]) {
    for (const role of ROLES) {
      it(`can(${role}, ${action}) is ${table[action][role]}`, () => {
        expect(can(role, action)).toBe(table[action][role]);
      });
    }
  }

  it("pins the headline cases", () => {
    expect(can("viewer", "submitRequests")).toBe(false);
    expect(can("supervisor", "seeCosts")).toBe(true);
    expect(can("bartender", "seeCosts")).toBe(false);
    expect(can("venue_manager", "seeCosts")).toBe(true);
    expect(can("venue_manager", "editBar")).toBe(false);
  });

  it("limits assignable roles", () => {
    expect(assignableRoles("admin")).toEqual(["venue_manager", "supervisor", "bartender", "viewer"]);
    expect(assignableRoles("venue_manager")).toEqual(["supervisor", "bartender", "viewer"]);
    expect(assignableRoles("supervisor")).toEqual([]);
    expect(assignableRoles("bartender")).toEqual([]);
    expect(assignableRoles("viewer")).toEqual([]);
  });

  it("limits which roles can be managed", () => {
    expect(canManageRole("venue_manager", "venue_manager")).toBe(false);
    expect(canManageRole("venue_manager", "admin")).toBe(false);
    expect(canManageRole("venue_manager", "supervisor")).toBe(true);
    expect(canManageRole("venue_manager", "bartender")).toBe(true);
    expect(canManageRole("venue_manager", "viewer")).toBe(true);
    expect(canManageRole("admin", "venue_manager")).toBe(true);
    expect(canManageRole("admin", "admin")).toBe(false);
    expect(canManageRole("supervisor", "viewer")).toBe(false);
    expect(canManageRole("viewer", "viewer")).toBe(false);
  });
});
