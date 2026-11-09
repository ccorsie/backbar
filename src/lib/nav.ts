import { can, roleLabel, type Role } from "@/lib/permissions";

/** Pages the top bar can link to. A union (not `string`) so `<Link to>` type-checks. */
export type NavTo = "/home" | "/cocktails" | "/wines" | "/ingredients" | "/collections" | "/planner" | "/menu" | "/calculators" | "/stock" | "/shopping" | "/requests" | "/basket" | "/orders" | "/suppliers" | "/venues" | "/users" | "/data" | "/compliance" | "/compliance/templates";
export type NavLink = { to: NavTo; label: string };
export type NavSection = { label: string; links: NavLink[] };

const L = (to: NavTo, label: string): NavLink => ({ to, label });

/** The signed-in staff member's venue and role, shown in the top bar. */
export const venueChipLabel = (venue: string | null | undefined, role: Role) => `${venue || "No venue"} · ${roleLabel[role]}`;

/** The top bar sections for a role. Sections with no links are omitted. Purchasing is for roles that can place orders (Supervisor and above). */
export function navSections(role: Role): NavSection[] {
  const purchasing: NavSection = { label: "Purchasing", links: can(role, "placeOrders") ? [L("/orders", "Orders"), L("/suppliers", "Suppliers")] : [] };
  // Compliance: every role's own section; brand templates for head office (Super Admin, User Admin).
  const compliance: NavSection = { label: "Compliance", links: [L("/compliance", "Checks"), ...(can(role, "complianceTemplates") ? [L("/compliance/templates", "Templates")] : [])] };
  // User Admin: head office. Recipes, stock counts, the basket and requests, purchasing, accounts and compliance at every venue.
  // Venues too (manageVenues): every venue and its menus. No bar prices (Price list, Planner), Ingredients (the catalogue) or Shopping.
  if (role === "user_admin") {
    return [
      { label: "Home", links: [L("/home", "Home")] },
      { label: "Bar", links: [L("/cocktails", "Cocktails"), L("/wines", "Wines"), L("/collections", "Collections")] },
      { label: "Stock & orders", links: [L("/stock", "Stock"), L("/basket", "Basket"), L("/requests", "Venue requests")] },
      purchasing,
      compliance,
      { label: "Admin", links: [L("/venues", "Venues"), L("/users", "Accounts"), L("/data", "Import / Export")] },
    ];
  }
  const sections: NavSection[] =
    role === "admin"
      ? [
          { label: "Bar", links: [L("/cocktails", "Cocktails"), L("/wines", "Wines"), L("/ingredients", "Ingredients"), L("/collections", "Collections"), L("/planner", "Planner"), L("/menu", "Price list"), L("/calculators", "Calculators")] },
          { label: "Stock & orders", links: [L("/stock", "Stock"), L("/shopping", "Shopping"), L("/basket", "Basket"), L("/requests", "Venue requests")] },
          purchasing,
          compliance,
          { label: "Admin", links: [L("/venues", "Venues"), L("/users", "Accounts"), L("/data", "Import / Export")] },
        ]
      : [
          { label: "Bar", links: [L("/cocktails", "Our menu"), L("/wines", "Wines"), L("/ingredients", "Ingredients"), L("/calculators", "Calculators")] },
          { label: "Stock & orders", links: [L("/stock", "Stock"), ...(role === "viewer" ? [] : [L("/basket", "Basket")]), L("/requests", "Requests")] },
          purchasing,
          compliance,
          { label: "Admin", links: role === "venue_manager" ? [L("/users", "Accounts")] : [] },
        ];
  return [{ label: "Home", links: [L("/home", "Home")] }, ...sections].filter((s) => s.links.length > 0);
}
