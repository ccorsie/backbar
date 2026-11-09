import { describe, expect, it } from "vitest";

import { assignableRoles, can, canManageRole, ROLES, roleLabel, type Action, type Role, hasFullAccess } from "@/lib/permissions";

type OldRole = Exclude<Role, "user_admin">;
const OLD_ROLES: OldRole[] = ["admin", "venue_manager", "supervisor", "bartender", "viewer"];

// The five roles that existed before User Admin, frozen: adding a role must not change what any of them can do.
type ComplianceAction = "seeAllCompliance" | "manageCompliance" | "completeCompliance" | "complianceTemplates" | "signOffChecklists" | "enableChecklists";
const table: Record<Exclude<Action, "editRecipes" | ComplianceAction | "anyVenue" | "seeNotifications">, Record<OldRole, boolean>> = {
  submitRequests: { admin: true, venue_manager: true, supervisor: true, bartender: true, viewer: false },
  seeCosts: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  manageStaff: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
  editBar: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  editStock: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  reviewRequests: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  reviewStockItems: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  seeStockPrices: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  editCatalogue: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
  placeOrders: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  manageSuppliers: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  editVenueSupplier: { admin: true, venue_manager: true, supervisor: false, bartender: false, viewer: false },
  manageVenues: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  // Classics requests (0044): Venue Managers and Supervisors ask for their own venue; head office decides. Bartenders and Viewers neither.
  requestClassics: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  reviewClassics: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
  // Bartenders' Favourites (0045): the same split.
  submitFavourites: { admin: true, venue_manager: true, supervisor: true, bartender: false, viewer: false },
  reviewFavourites: { admin: true, venue_manager: false, supervisor: false, bartender: false, viewer: false },
};

describe("permissions", () => {
  it("lists the roles in order, User Admin directly under Super Admin", () => {
    expect([...ROLES]).toEqual(["admin", "user_admin", "venue_manager", "supervisor", "bartender", "viewer"]);
  });

  it("labels admin as Super Admin and user_admin as User Admin", () => {
    expect(roleLabel.admin).toBe("Super Admin");
    expect(roleLabel.user_admin).toBe("User Admin");
    expect(roleLabel.viewer).toBe("Viewer");
    for (const r of ROLES) expect(roleLabel[r]).toBeTruthy();
  });

  for (const action of Object.keys(table) as (keyof typeof table)[]) {
    for (const role of OLD_ROLES) {
      it(`can(${role}, ${action}) is ${table[action][role]}`, () => {
        expect(can(role, action)).toBe(table[action][role]);
      });
    }
  }

  it("editRecipes is the Super Admin's and the User Admin's only", () => {
    expect(ROLES.filter((r) => can(r, "editRecipes"))).toEqual(["admin", "user_admin"]);
  });

  // Head office (6 Nov 2026): a User Admin also sends supply requests for any venue, counts stock, reviews request lines, and has full purchasing with prices,
  // but never the catalogue (prices, items), the bar's prices, item requests (they add catalogue items), or the Super Admin's own tools.
  it("a User Admin has full access (0043): every action the Super Admin has, and any added later", () => {
    const every = [...Object.keys(table), "editRecipes", "anyVenue", "seeAllCompliance", "manageCompliance", "completeCompliance", "complianceTemplates", "signOffChecklists", "enableChecklists", "seeNotifications"] as Action[];
    for (const a of every) expect(can("user_admin", a), a).toBe(true);
    expect(hasFullAccess("user_admin")).toBe(true);
    expect(hasFullAccess("admin")).toBe(true);
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as const) expect(hasFullAccess(r)).toBe(false);
    // A made-up future action, not on any list: full access still includes it.
    expect(can("user_admin", "someFutureAction" as Action)).toBe(true);
  });

  it("anyVenue (the venue dropdowns) is head office's only", () => {
    expect(ROLES.filter((r) => can(r, "anyVenue"))).toEqual(["admin", "user_admin"]);
  });

  // Compliance (Spec C): head office everywhere; Venue Managers and Supervisors manage their own venue's checks; every role completes them; templates are head office's.
  const compliance: Record<ComplianceAction, Role[]> = {
    seeAllCompliance: ["admin", "user_admin"],
    manageCompliance: ["admin", "user_admin", "venue_manager", "supervisor"],
    completeCompliance: ["admin", "user_admin", "venue_manager", "supervisor", "bartender", "viewer"],
    complianceTemplates: ["admin", "user_admin"],
    // Checklists (0036): managers sign off; head office and a Venue Manager turn a brand checklist on.
    signOffChecklists: ["admin", "user_admin", "venue_manager", "supervisor"],
    enableChecklists: ["admin", "user_admin", "venue_manager"],
  };
  for (const [action, roles] of Object.entries(compliance) as [ComplianceAction, Role[]][]) {
    it(`${action} is ${roles.join(", ")}`, () => expect(ROLES.filter((r) => can(r, action))).toEqual(roles));
  }

  // Notifications (Plan D): every role but Viewer gets the bell.
  it("seeNotifications is every role but Viewer", () => {
    expect(ROLES.filter((r) => can(r, "seeNotifications"))).toEqual(["admin", "user_admin", "venue_manager", "supervisor", "bartender"]);
  });

  it("pins the headline cases", () => {
    expect(can("viewer", "submitRequests")).toBe(false);
    expect(can("supervisor", "seeCosts")).toBe(true);
    expect(can("bartender", "seeCosts")).toBe(false);
    expect(can("venue_manager", "seeCosts")).toBe(true);
    expect(can("venue_manager", "editBar")).toBe(false);
    expect(can("user_admin", "seeCosts")).toBe(true);
    expect(can("user_admin", "editBar")).toBe(true);
  });

  it("limits assignable roles: only a Super Admin gives User Admin", () => {
    expect(assignableRoles("admin")).toEqual(["user_admin", "venue_manager", "supervisor", "bartender", "viewer"]);
    expect(assignableRoles("user_admin")).toEqual(["venue_manager", "supervisor", "bartender", "viewer"]);
    expect(assignableRoles("venue_manager")).toEqual(["supervisor", "bartender", "viewer"]);
    expect(assignableRoles("supervisor")).toEqual([]);
    expect(assignableRoles("bartender")).toEqual([]);
    expect(assignableRoles("viewer")).toEqual([]);
    for (const r of ROLES) expect(assignableRoles(r)).not.toContain("admin");
    expect(ROLES.filter((r) => assignableRoles(r).includes("user_admin"))).toEqual(["admin"]);
  });

  it("limits which roles can be managed", () => {
    expect(canManageRole("venue_manager", "venue_manager")).toBe(false);
    expect(canManageRole("venue_manager", "admin")).toBe(false);
    expect(canManageRole("venue_manager", "user_admin")).toBe(false);
    expect(canManageRole("venue_manager", "supervisor")).toBe(true);
    expect(canManageRole("venue_manager", "bartender")).toBe(true);
    expect(canManageRole("venue_manager", "viewer")).toBe(true);
    expect(canManageRole("admin", "venue_manager")).toBe(true);
    expect(canManageRole("admin", "user_admin")).toBe(true);
    expect(canManageRole("admin", "admin")).toBe(false);
    expect(canManageRole("user_admin", "admin")).toBe(false);
    expect(canManageRole("user_admin", "user_admin")).toBe(false);
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as Role[]) expect(canManageRole("user_admin", r)).toBe(true);
    expect(canManageRole("supervisor", "viewer")).toBe(false);
    expect(canManageRole("viewer", "viewer")).toBe(false);
  });
});
