import { planMigration, type DbRows, type MigrationPlan, type MigState, type MigVenue } from "@/lib/inventory-migrate";

// Made-up data in the shape of the live document: 209 ingredients, 19 venues (16 Six by Nico, 2 Somewhere, Beat 6), 19 stock lists of the same 140 items, only the first counted. No real names or prices.
export const SBN_SITES = ["Aberdeen", "Belfast", "Birmingham", "Bristol", "Byres Road", "Canary Wharf", "Cardiff", "Deansgate", "Dublin", "Edinburgh", "Fitzrovia", "Leeds", "Manchester", "Merchant City", "Oxford", "Queensferry"];
export const venueIdFor = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const pad = (n: number) => String(n).padStart(3, "0");
export const itemName = (i: number) => `Test Item ${pad(i + 1)}`;

export function liveShape(): { state: MigState; venues: MigVenue[] } {
  const names = [...SBN_SITES.map((s) => `Six by Nico ${s}`), "Somewhere Byres Road", "Somewhere Queensferry", "Beat 6"];
  const venues: MigVenue[] = names.map((name, n) => ({ id: venueIdFor(n + 1), name, deleted_at: null }));
  // 114 in-stock items on Aberdeen's list are priced so that they total exactly 9959.74 (995974 pence = 114 x 8736 + 70).
  const ingredients = Array.from({ length: 209 }, (_, i) => {
    const base = { name: itemName(i), category: i % 3 === 0 ? "Spirit" : i % 3 === 1 ? "Mixer" : "Wine", product: `Brand ${pad(i + 1)}`, supplier: `Supplier ${i % 5}`, itemCode: `TC-${pad(i + 1)}` } as MigState["ingredients"][number];
    if (i < 114) return { ...base, abv: 40, price: (8736 + (i < 70 ? 1 : 0)) / 100, bottleMl: 700 };
    if (i < 200) return { ...base, abv: i % 2 ? 12.5 : null, price: 10 + (i % 7), bottleMl: 750 };
    return { ...base, abv: null, price: null, bottleMl: null };
  });
  ingredients[0]!.substitutes = [itemName(1)]; // both on the lists
  ingredients[2]!.substitutes = [itemName(3)];
  ingredients[4]!.substitutes = [itemName(150)]; // not on any list: dropped outside Six by Nico
  ingredients[5]!.substitutes = [itemName(5 + 160)];
  const stock = venues.map((v, n) => ({
    venueId: v.id,
    asOf: n === 0 ? "2026-11-01" : null,
    items: Object.fromEntries(Array.from({ length: 140 }, (_, i) => [itemName(i), n === 0 ? (i < 114 ? { qty: 1, unit: "70cl" } : { qty: 0, unit: "70cl" }) : { qty: null, unit: "70cl" }])),
  }));
  return { state: { ingredients, stock }, venues };
}

/** Plays the plan into rows as the database function would on an empty database, so tests can re-plan against "already moved" data. */
export function rowsFromPlan(plan: MigrationPlan, venues: MigVenue[]): DbRows {
  const orgs = plan.organisations.map((name, n) => ({ id: `org-${n}`, name }));
  const orgId = (name: string) => orgs.find((o) => o.name === name)!.id;
  const venueOrg = new Map(plan.venue_orgs.map((v) => [v.venue_id, v.organisation]));
  const ingredients = plan.ingredients.map((i, n) => ({ id: `ing-${n}`, organisation_id: orgId(i.organisation), name: i.name, category: i.category, abv: i.abv, substitutes: [...i.substitutes], bottle_ml: i.bottle_ml, reference_price: i.reference_price, edited: false }));
  const ingId = (org: string, name: string) => ingredients.find((i) => i.organisation_id === orgId(org) && i.name === name)!.id;
  return {
    organisations: orgs,
    venues: venues.map((v) => ({ id: v.id, name: v.name, deleted_at: v.deleted_at ?? null, organisation_id: venueOrg.has(v.id) ? orgId(venueOrg.get(v.id)!) : null })),
    ingredients,
    venue_ingredients: plan.venue_ingredients.map((r, n) => ({ id: `vi-${n}`, venue_id: r.venue_id, ingredient_id: ingId(r.organisation, r.name), product: r.product, bottle_ml: r.bottle_ml, unit: r.unit, qty: r.qty, min_qty: r.min_qty, counted_at: r.counted_at, price: r.price, supplier: r.supplier, item_code: r.item_code, edited: false, migrated_movements: 1 })),
  };
}

export const planAndRows = () => {
  const { state, venues } = liveShape();
  const plan = planMigration(state, venues);
  return { state, venues, plan, rows: rowsFromPlan(plan, venues) };
};
