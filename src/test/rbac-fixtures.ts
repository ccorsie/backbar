import { createHash } from "node:crypto";

import type { Role } from "@/lib/permissions";

// Shared by scripts/seed-rbac-test.ts and the role integration tests. Made-up accounts only; passwords are derived from RBAC_TEST_PASSWORD_SEED, never stored.
// Allowlist, not a denylist: the only project these tests and the seed may touch is back-bar-test.
export const TEST_PROJECT_REF = "xyujoujlldsmnoavutep";
export const isTestProjectUrl = (url: string) => {
  try {
    return new URL(url).hostname.toLowerCase() === `${TEST_PROJECT_REF}.supabase.co`;
  } catch {
    return false;
  }
};
// "three" is deactivated: its staff must behave as if they had no venue.
export const venueNames = { one: "Test One", two: "Test Two", three: "Test Three (inactive)" } as const;
export type TestVenue = keyof typeof venueNames;
export type TestAccount = { key: string; email: string; role: Role; venue: TestVenue | null };

const staffRoles: Role[] = ["venue_manager", "supervisor", "bartender", "viewer"];
const prefix: Record<Role, string> = { admin: "admin", user_admin: "useradmin", venue_manager: "manager", supervisor: "supervisor", bartender: "bartender", viewer: "viewer" };

export const testAccounts: TestAccount[] = [
  { key: "admin", email: "admin@backbar-test.invalid", role: "admin", venue: null },
  // Head office: no venue, every venue's staff and the recipes, never a price.
  { key: "useradmin", email: "useradmin@backbar-test.invalid", role: "user_admin", venue: null },
  ...(["one", "two"] as const).flatMap((venue, n) =>
    staffRoles.map((role): TestAccount => ({ key: `${prefix[role]}${n + 1}`, email: `${prefix[role]}${n + 1}@backbar-test.invalid`, role, venue })),
  ),
  // A Venue Manager with no venue, and two accounts at the inactive venue.
  { key: "manager0", email: "manager0@backbar-test.invalid", role: "venue_manager", venue: null },
  { key: "manager3", email: "manager3@backbar-test.invalid", role: "venue_manager", venue: "three" },
  { key: "bartender3", email: "bartender3@backbar-test.invalid", role: "bartender", venue: "three" },
];
export const accountByKey = (key: string) => {
  const a = testAccounts.find((x) => x.key === key);
  if (!a) throw new Error(`Unknown test account ${key}`);
  return a;
};

export const testPassword = (seed: string, email: string) => `${createHash("sha256").update(`${seed}:${email}`).digest("hex").slice(0, 24)}Aa1!`;

// Made-up bar data with distinctive prices, suppliers and codes, so a leak is detectable in any response. Both venues tick TEST_MENU.
export const TEST_MENU = "Test Menu";
export const TEST_INGREDIENT = { name: "Test Gin (made up)", category: "Spirit", abv: 40, price: 9.99, bottleMl: 700, supplier: "Test Supplier", itemCode: "TST-001" };
/** On Test One's stock list only, and on no menu. */
export const TEST_ONE_ITEM = { name: "Test Vodka One", category: "Spirit", abv: 40, price: 11.11, bottleMl: 700, supplier: "Test Supplier", itemCode: "TST-002" };
/** On Test Two's stock list only, and on no menu. */
export const TEST_TWO_ITEM = { name: "Test Red Two", category: "Wine", abv: 13, price: 22.22, bottleMl: 750, supplier: "Test Supplier", itemCode: "TST-003" };
/** A supplier named on a recipe line: visible to every role, unlike an ingredient's supplier. */
export const TEST_RECIPE_SUPPLIER = "Recipe Line Maker";
export const TEST_COCKTAIL = { id: "test-sour", name: "Test Sour", glass: "Coupe", method: "Shake", tags: [], ingredients: [{ name: TEST_INGREDIENT.name, amount: 50, unit: "ml", optional: false, supplier: TEST_RECIPE_SUPPLIER }], steps: "Shake.", section: TEST_MENU };
export const TEST_WINE = { id: "test-white", name: "Test White", producer: "Test Cellars", region: "Testshire", country: "UK", tags: [], pairings: [{ course: "One", dish: "Test", locations: ["All locations"] }], section: TEST_MENU, abv: 12, price: 33.33, bottleMl: 750 };
/** A stock wine: visible only to the venue holding TEST_TWO_ITEM. */
export const TEST_TWO_WINE = { id: "test-red-two", name: "Test Red", producer: "Test Cellars", region: "Testshire", country: "UK", tags: [], pairings: [], section: "Stock wines", abv: 13, price: 22.22, bottleMl: 750, stockItem: TEST_TWO_ITEM.name };
/** The Super Admin's price list, currency and its name: a User Admin never reads the list and can't change any of the three. */
export const TEST_PRICE_LIST = [{ cocktailId: TEST_COCKTAIL.id, price: 44.44 }];
export const TEST_CURRENCY = "£";
export const TEST_MENU_NAME = "Test Price List";
/** Every cost, ingredient supplier and item code in the seeded bar. None may reach a role without seeCosts, or a customer. */
export const TEST_COST_MARKERS = ["9.99", "11.11", "22.22", "33.33", "44.44", "Test Supplier", "TST-"];
/** The cost markers less the price list's selling price (44.44), which the public QR menu now shows. Costs, ingredient and wine prices never reach it. */
export const PUBLIC_MENU_FORBIDDEN = TEST_COST_MARKERS.filter((m) => m !== "44.44");
export const testBarState = (venues: Record<TestVenue, string>) => ({
  menu: TEST_PRICE_LIST,
  currency: TEST_CURRENCY,
  menuName: TEST_MENU_NAME,
  ingredients: [TEST_INGREDIENT, TEST_ONE_ITEM, TEST_TWO_ITEM],
  cocktails: [TEST_COCKTAIL],
  wines: [TEST_WINE, TEST_TWO_WINE],
  sections: [TEST_MENU],
  stock: [
    { venueId: venues.one, asOf: "2026-01-01", items: { [TEST_INGREDIENT.name]: { qty: 3, unit: "700ml", min: 1 }, [TEST_ONE_ITEM.name]: { qty: 2, unit: "700ml" } } },
    { venueId: venues.two, asOf: "2026-01-02", items: { [TEST_INGREDIENT.name]: { qty: 5, unit: "700ml", min: 1 }, [TEST_TWO_ITEM.name]: { qty: 4, unit: "750ml" } } },
    { venueId: venues.three, asOf: "2026-01-03", items: { [TEST_ONE_ITEM.name]: { qty: 7, unit: "700ml" } } },
  ],
});

// Two organisations for the inventory tests: Test One and the inactive Test Three share Org A, Test Two is alone in Org B.
export const orgNames = { a: "Test Org A", b: "Test Org B" } as const;
export type TestOrg = keyof typeof orgNames;
export const venueOrg: Record<TestVenue, TestOrg> = { one: "a", two: "b", three: "a" };
export type SeedIngredient = { org: TestOrg; name: string; category: string; abv: number; refPrice: number };
export type SeedHolding = { venue: TestVenue; ingredient: string; qty: number | null; min: number | null; unit: string; price: number; itemCode: string };
export const SEED_INGREDIENTS: SeedIngredient[] = [
  { org: "a", name: "Inv Gin", category: "Spirit", abv: 40, refPrice: 5.55 },
  { org: "a", name: "Inv Rum", category: "Spirit", abv: 37.5, refPrice: 4.44 },
  { org: "a", name: "Inv Counter", category: "Spirit", abv: 40, refPrice: 3.33 },
  { org: "a", name: "Inv Low", category: "Spirit", abv: 40, refPrice: 2.22 },
  { org: "b", name: "Inv Tequila", category: "Spirit", abv: 38, refPrice: 6.66 },
];
export const SEED_HOLDINGS: SeedHolding[] = [
  { venue: "one", ingredient: "Inv Gin", qty: 5, min: 2, unit: "700ml", price: 7.77, itemCode: "INV-001" },
  { venue: "one", ingredient: "Inv Rum", qty: null, min: null, unit: "700ml", price: 1.23, itemCode: "INV-004" },
  { venue: "one", ingredient: "Inv Counter", qty: 0, min: null, unit: "700ml", price: 2.34, itemCode: "INV-005" },
  { venue: "one", ingredient: "Inv Low", qty: 1, min: 3, unit: "700ml", price: 3.21, itemCode: "INV-006" },
  { venue: "three", ingredient: "Inv Gin", qty: 9, min: null, unit: "700ml", price: 8.88, itemCode: "INV-003" },
  { venue: "two", ingredient: "Inv Tequila", qty: 4, min: null, unit: "700ml", price: 9.19, itemCode: "INV-002" },
];
/** The app reads ingredients and stock from the inventory records, so the bar's made-up items are held there too, with the same figures as the old bar_state copy. TEST_ONE_ITEM has no price at Test One, so cost roles there get its reference price. */
export type AppHolding = { venue: TestVenue; item: typeof TEST_INGREDIENT; qty: number; min: number | null; unit: string; price: number | null };
export const APP_HOLDINGS: AppHolding[] = [
  { venue: "one", item: TEST_INGREDIENT, qty: 3, min: 1, unit: "700ml", price: TEST_INGREDIENT.price },
  { venue: "one", item: TEST_ONE_ITEM, qty: 2, min: null, unit: "700ml", price: null },
  { venue: "two", item: TEST_INGREDIENT, qty: 5, min: 1, unit: "700ml", price: TEST_INGREDIENT.price },
  { venue: "two", item: TEST_TWO_ITEM, qty: 4, min: null, unit: "750ml", price: TEST_TWO_ITEM.price },
  { venue: "three", item: TEST_ONE_ITEM, qty: 7, min: null, unit: "700ml", price: TEST_ONE_ITEM.price },
];
export const APP_ITEM_NAMES: string[] = [TEST_INGREDIENT.name, TEST_ONE_ITEM.name, TEST_TWO_ITEM.name];
/** Text markers for the suppliers seeded items are linked to, and their item codes (prices are checked by column name, since numbers can appear inside timestamps). None may reach Bartender or Viewer.
 *  Seeded items have no free-text supplier: their supplier_id link is their only supplier, as after the purchasing move. */
export const INVENTORY_COST_MARKERS = ["Pur Supplier", "INV-00"];

// Purchasing (Plan B2): made-up suppliers per organisation, Test One's account details with one of them, and which supplier each seeded item comes from.
export type SeedSupplier = { key: string; org: TestOrg; name: string; phone: string; email: string };
export const SEED_SUPPLIERS: SeedSupplier[] = [
  { key: "a1", org: "a", name: "Pur Supplier A", phone: "000 0001", email: "pur-a@backbar-test.invalid" },
  { key: "a2", org: "a", name: "Pur Supplier A Two", phone: "000 0002", email: "pur-a2@backbar-test.invalid" },
  { key: "b1", org: "b", name: "Pur Supplier B", phone: "000 0003", email: "pur-b@backbar-test.invalid" },
];
export const SEED_VENUE_SUPPLIERS = [{ venue: "one" as TestVenue, supplier: "a1", account_number: "PUR-ACC-001", contact: "Pur Contact", order_cutoff: "Tue 12:00", delivery_days: "Wed, Fri", notes: null as string | null }];
/** Inv Counter comes from Org A's second supplier; every other seeded item from its organisation's first. */
export const seedSupplierKey = (venue: TestVenue, ingredient: string) => (venueOrg[venue] === "b" ? "b1" : ingredient === "Inv Counter" ? "a2" : "a1");
/** Supplier names and account details. None may reach Bartender or Viewer. */
export const PURCHASING_MARKERS = ["Pur Supplier", "PUR-ACC", "Pur Contact"];

// Notifications (Plan D, Task 4): alert rows at Test One only, never Test Two. The low item is Inv Low in SEED_HOLDINGS (counted, qty 1 below minimum 3).
// The others are made by the seed with the service key: a daily check never done, a daily reading check with a failed reading today, an order sent with an expected date
// in the past (send refuses past dates, so only the service key can make one) and a pending request line on the seed request. All safe to re-run.
export const NTF_SEED = {
  overdueCheck: "ntf seed overdue check",
  failedCheck: "ntf seed failed reading",
  lateOrderNotes: "ntf seed late order",
  lateOrderDate: "2026-01-05",
  pendingLine: "ntf seed waiting request",
  lowItem: "Inv Low",
};
