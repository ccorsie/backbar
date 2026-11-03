export const ROLES = ["admin", "venue_manager", "supervisor", "bartender", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const roleLabel: Record<Role, string> = { admin: "Super Admin", venue_manager: "Venue Manager", supervisor: "Supervisor", bartender: "Bartender", viewer: "Viewer" };

export type Action = "submitRequests" | "seeCosts" | "manageStaff" | "editBar" | "editStock" | "reviewRequests" | "editCatalogue" | "placeOrders" | "manageSuppliers" | "editVenueSupplier";

const allowed: Record<Action, readonly Role[]> = {
  submitRequests: ["admin", "venue_manager", "supervisor", "bartender"],
  seeCosts: ["admin", "venue_manager", "supervisor"],
  manageStaff: ["admin", "venue_manager"],
  editBar: ["admin"],
  /** Change quantities and minimums directly. Everyone else asks through a request. */
  editStock: ["admin", "venue_manager", "supervisor"],
  /** Approve, amend and reject stock requests. */
  reviewRequests: ["admin", "venue_manager", "supervisor"],
  /** Edit a venue ingredient (brand, size, unit, price, supplier, item code), remove and restore it. Prices are edited only by these two. */
  editCatalogue: ["admin", "venue_manager"],
  /** See orders, deliveries, spend and request lines; create, send, cancel and receive orders; edit par levels. Own venue, any venue for Super Admin. */
  placeOrders: ["admin", "venue_manager", "supervisor"],
  /** The brand supplier list: add, edit, archive. Venue Managers and Supervisors read it. */
  manageSuppliers: ["admin"],
  /** A venue's own account details with a supplier. Supervisors read them. */
  editVenueSupplier: ["admin", "venue_manager"],
};

export const can = (role: Role, action: Action): boolean => allowed[action].includes(role);

const assignable: Record<Role, Role[]> = {
  admin: ["venue_manager", "supervisor", "bartender", "viewer"],
  venue_manager: ["supervisor", "bartender", "viewer"],
  supervisor: [],
  bartender: [],
  viewer: [],
};

export const assignableRoles = (role: Role): Role[] => [...assignable[role]];

export const canManageRole = (actor: Role, target: Role): boolean => assignable[actor].includes(target);
