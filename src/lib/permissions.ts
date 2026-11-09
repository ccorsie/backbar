/** In rank order. User Admin sits directly under Super Admin: a fixed rule here (assignable, canManageRole, display order), not a table, so no cycle is possible. */
export const ROLES = ["admin", "user_admin", "venue_manager", "supervisor", "bartender", "viewer"] as const;
export type Role = (typeof ROLES)[number];

export const roleLabel: Record<Role, string> = { admin: "Super Admin", user_admin: "User Admin", venue_manager: "Venue Manager", supervisor: "Supervisor", bartender: "Bartender", viewer: "Viewer" };

export type Action = "anyVenue" | "manageVenues" | "submitRequests" | "seeCosts" | "seeStockPrices" | "reviewStockItems" | "manageStaff" | "editBar" | "editRecipes" | "editStock" | "reviewRequests" | "editCatalogue" | "placeOrders" | "manageSuppliers" | "editVenueSupplier" | "seeAllCompliance" | "manageCompliance" | "completeCompliance" | "complianceTemplates" | "signOffChecklists" | "enableChecklists" | "seeNotifications" | "requestClassics" | "reviewClassics" | "submitFavourites" | "reviewFavourites";

const allowed: Record<Action, readonly Role[]> = {
  /** Head office (Super Admin, User Admin): no venue of their own, so stock, purchasing, requests, the basket and "View as venue" work through the venue dropdown, at every venue. */
  anyVenue: ["admin", "user_admin"],
  /** The Venues page: add, rename, deactivate, archive or delete venues, switch their menus on or off, each venue's Edit Menu and its staff links
   *  (through checkStaffChange). Every venue and every menu, now and in future. A User Admin still sees no prices there (seeCosts). */
  manageVenues: ["admin", "user_admin"],
  /** Send a supply request (the basket): staff for their own venue; head office for the venue they choose. */
  submitRequests: ["admin", "user_admin", "venue_manager", "supervisor", "bartender"],
  /** The bar's prices: recipe costs, wine prices, the price list and the library's reference prices. A User Admin never sees these (bar_state_for_editing). */
  seeCosts: ["admin", "venue_manager", "supervisor"],
  /** Prices on Stock, orders, deliveries and spend, and price changes in an item's history. */
  seeStockPrices: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** Accounts: a Super Admin and a User Admin at every venue, a Venue Manager at their own. */
  manageStaff: ["admin", "user_admin", "venue_manager"],
  editBar: ["admin"],
  /** Recipes, wines, menus, collections and their photos in bar_state, with no prices: a User Admin never sees or changes a price. */
  editRecipes: ["admin", "user_admin"],
  /** Change quantities and minimums directly. Everyone else asks through a request. */
  editStock: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** Approve, amend and reject supply request lines (the basket): head office at every venue, Venue Managers and Supervisors at their own. */
  reviewRequests: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** Add items to a venue's list and review item requests (new items, quantity changes), which add catalogue items: not a User Admin. */
  reviewStockItems: ["admin", "venue_manager", "supervisor"],
  /** Edit a venue ingredient (brand, size, unit, price, supplier, item code), remove and restore it. Prices are edited only by these two. */
  editCatalogue: ["admin", "venue_manager"],
  /** See orders, deliveries, spend and request lines; create, send, cancel and receive orders; edit par levels. Own venue, any venue for head office. */
  placeOrders: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** The brand supplier list: add, edit, archive. Venue Managers and Supervisors read it. */
  manageSuppliers: ["admin", "user_admin"],
  /** A venue's own account details with a supplier. Supervisors read them. */
  editVenueSupplier: ["admin", "user_admin", "venue_manager"],
  /** Compliance sheets at every venue (the venue dropdown). Everyone else sees their own venue's sheet only. */
  seeAllCompliance: ["admin", "user_admin"],
  /** Add, edit, archive and restore compliance checks: head office at any venue, Venue Managers and Supervisors at their own. */
  manageCompliance: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** Do a check (tick or reading, note, photo): every role, at its own venue (head office at any). */
  completeCompliance: ["admin", "user_admin", "venue_manager", "supervisor", "bartender", "viewer"],
  /** Brand compliance templates: create, edit, add to venues. */
  complianceTemplates: ["admin", "user_admin"],
  /** Manager sign-off on a checklist (0036): head office at any venue, Venue Managers and Supervisors at their own; never the person who signed it as staff. */
  signOffChecklists: ["admin", "user_admin", "venue_manager", "supervisor"],
  /** Turn a brand checklist template on at a venue: head office at any venue of the brand, a Venue Manager at their own. */
  enableChecklists: ["admin", "user_admin", "venue_manager"],
  /** The notifications bell (Plan D): every role but Viewer. What each role sees in it is decided by buildAlerts. */
  seeNotifications: ["admin", "user_admin", "venue_manager", "supervisor", "bartender"],
  /** Ask for a drink from the bar's cocktail list on their own venue's Classics menu (0044). Head office has no venue: it edits a venue's menu directly. */
  requestClassics: ["venue_manager", "supervisor"],
  /** Approve or reject Classics requests from every venue (0044): head office. */
  reviewClassics: ["admin", "user_admin"],
  /** Bartenders' Favourites (0045): submit a cocktail the venue's bartenders created, for their own venue's collection, and see their venue's. */
  submitFavourites: ["venue_manager", "supervisor"],
  /** Bartenders' Favourites at every venue: approve or reject submissions, add a cocktail straight to a venue's collection (0046), and edit or delete
   *  any venue's entry (0049). Head office. */
  reviewFavourites: ["admin", "user_admin"],
};

/** Full access: every page and action at every venue, prices included, and any action added later, since can() lets these through whatever its own
 *  list says. The Super Admin, and the User Admin since 0043 (9 Nov 2026), which the database matches (has_role(_, 'admin') includes it). Accounts are
 *  the exception: assignableRoles, canManageRole and checkStaffChange still tell the two apart, so a User Admin never changes a Super Admin or another
 *  User Admin. */
export const FULL_ACCESS: readonly Role[] = ["admin", "user_admin"];
export const hasFullAccess = (role: Role): boolean => FULL_ACCESS.includes(role);

export const can = (role: Role, action: Action): boolean => hasFullAccess(role) || allowed[action].includes(role);

const VENUE_ROLES: Role[] = ["venue_manager", "supervisor", "bartender", "viewer"];
const assignable: Record<Role, Role[]> = {
  admin: ["user_admin", ...VENUE_ROLES],
  user_admin: [...VENUE_ROLES],
  venue_manager: ["supervisor", "bartender", "viewer"],
  supervisor: [],
  bartender: [],
  viewer: [],
};

export const assignableRoles = (role: Role): Role[] => [...assignable[role]];

export const canManageRole = (actor: Role, target: Role): boolean => assignable[actor].includes(target);
