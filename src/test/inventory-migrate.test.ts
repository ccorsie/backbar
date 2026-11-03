import { describe, expect, it } from "vitest";
import { checkMigration, migrationSummary, orgForVenue, planMigration } from "@/lib/inventory-migrate";
import { itemName, liveShape, planAndRows, rowsFromPlan, venueIdFor } from "./inventory-migrate-fixture";

const defs = (plan: ReturnType<typeof planMigration>, org: string) => plan.ingredients.filter((i) => i.organisation === org);
const rowsOf = (plan: ReturnType<typeof planMigration>, venueId: string) => plan.venue_ingredients.filter((r) => r.venue_id === venueId);

describe("organisation for a venue", () => {
  it("maps brand names and refuses anything else", () => {
    expect(orgForVenue("Six by Nico Leeds")).toBe("Six by Nico");
    expect(orgForVenue("Somewhere Byres Road")).toBe("Somewhere");
    expect(orgForVenue("Beat 6")).toBe("Beat 6");
    for (const n of ["Test One", "Six by Nico", "Somewhere", "Beat 6 Leeds", "six by nico Leeds", "Six by NicoX"]) expect(orgForVenue(n)).toBeNull();
  });
});

describe("planMigration on live-shaped data", () => {
  const { state, venues } = liveShape();
  const plan = planMigration(state, venues);

  it("has no problems and three organisations", () => {
    expect(plan.errors).toEqual([]);
    expect(plan.organisations).toEqual(["Six by Nico", "Somewhere", "Beat 6"]);
    expect(plan.venue_orgs).toHaveLength(19);
  });
  it("gives Six by Nico 209 definitions and Somewhere and Beat 6 140 each", () => {
    expect(defs(plan, "Six by Nico")).toHaveLength(209);
    expect(defs(plan, "Somewhere")).toHaveLength(140);
    expect(defs(plan, "Beat 6")).toHaveLength(140);
  });
  it("copies reference price, size and strength exactly, and never invents values", () => {
    const d = defs(plan, "Six by Nico");
    expect(d[0]).toMatchObject({ name: itemName(0), abv: 40, bottle_ml: 700, reference_price: 87.37 });
    expect(d[205]).toMatchObject({ abv: null, bottle_ml: null, reference_price: null });
  });
  it("makes 19 lists of 140 rows, each carrying the item's brand, supplier, code, price and size", () => {
    expect(plan.venue_ingredients).toHaveLength(19 * 140);
    for (const v of venues) expect(rowsOf(plan, v.id)).toHaveLength(140);
    expect(rowsOf(plan, venueIdFor(2))[0]).toMatchObject({ product: "Brand 001", supplier: "Supplier 0", item_code: "TC-001", price: 87.37, bottle_ml: 700, unit: "70cl", min_qty: null });
  });
  it("keeps Aberdeen at 114 in stock, 26 out and 9959.74, and every other list not counted", () => {
    const ab = rowsOf(plan, venueIdFor(1));
    expect(ab.filter((r) => (r.qty ?? 0) > 0)).toHaveLength(114);
    expect(ab.filter((r) => r.qty === 0)).toHaveLength(26);
    expect(Math.round(ab.reduce((s, r) => s + (r.qty ?? 0) * (r.price ?? 0), 0) * 100)).toBe(995974);
    expect(ab.every((r) => r.counted_at === "2026-11-01")).toBe(true);
    for (let n = 2; n <= 19; n++) expect(rowsOf(plan, venueIdFor(n)).every((r) => r.qty === null && r.counted_at === null)).toBe(true);
  });
  it("drops substitutes that are not in the organisation and reports them", () => {
    expect(defs(plan, "Six by Nico")[0]!.substitutes).toEqual([itemName(1)]);
    expect(defs(plan, "Six by Nico")[4]!.substitutes).toEqual([itemName(150)]);
    expect(defs(plan, "Somewhere")[4]!.substitutes).toEqual([]);
    expect(defs(plan, "Beat 6")[0]!.substitutes).toEqual([itemName(1)]);
    expect(plan.dropped_substitutes.filter((d) => d.organisation === "Somewhere")).toEqual([{ organisation: "Somewhere", ingredient: itemName(4), substitute: itemName(150) }, { organisation: "Somewhere", ingredient: itemName(5), substitute: itemName(165) }]);
    expect(plan.dropped_substitutes.some((d) => d.organisation === "Six by Nico")).toBe(false);
  });
  it("on an empty database adds everything with one migrated movement per row", () => {
    const p = planMigration(state, venues, { organisations: [], venues: venues.map((v) => ({ ...v, deleted_at: null, organisation_id: null })), ingredients: [], venue_ingredients: [] });
    expect(p.summary).toMatchObject({ organisations: { add: 3 }, venues: { link: 19 }, ingredients: { add: 489 }, rows: { add: 2660 }, movements: 2660 });
  });
});

describe("planMigration on data that is already moved", () => {
  it("adds and changes nothing", () => {
    const { state, venues, rows } = planAndRows();
    const p = planMigration(state, venues, rows);
    expect(p.summary).toMatchObject({ organisations: { add: 0 }, venues: { link: 0, same: 19 }, ingredients: { add: 0, update: 0, skipped: 0, same: 489 }, rows: { add: 0, update: 0, skipped: 0, same: 2660 }, movements: 0 });
  });
  it("picks up a new ingredient and a changed field on rows not yet edited", () => {
    const { state, venues, rows } = planAndRows();
    state.ingredients.push({ name: "Brand New", category: "Spirit", abv: 40, price: 5, bottleMl: 700 });
    state.stock[1]!.items["Brand New"] = { qty: null, unit: "70cl" };
    state.ingredients[10]!.price = 99;
    state.stock[2]!.items[itemName(20)] = { qty: 7, unit: "70cl" };
    const p = planMigration(state, venues, rows);
    expect(p.summary.ingredients).toMatchObject({ add: 1, update: 3 }); // item 11's reference price, once per organisation
    expect(p.summary.rows).toMatchObject({ add: 1, update: 19 + 1 });
    expect(p.summary.movements).toBe(1 + 1); // the new row, and the changed quantity
  });
  it("leaves rows already edited in the new tables alone, and says so", () => {
    const { state, venues, rows } = planAndRows();
    rows.ingredients[10]!.edited = true;
    rows.venue_ingredients[0]!.edited = true;
    state.ingredients[10]!.price = 99;
    state.stock[0]!.items[itemName(0)] = { qty: 50, unit: "70cl" };
    state.ingredients[0]!.price = 1;
    const p = planMigration(state, venues, rows);
    expect(p.summary.ingredients.skipped).toBe(1);
    expect(p.summary.rows.skipped).toBe(1);
    expect(p.summary.movements).toBe(0);
  });
});

describe("planMigration refusals", () => {
  it("refuses a venue that fits no organisation", () => {
    const { state, venues } = liveShape();
    venues.push({ id: venueIdFor(99), name: "Pop-up Bar" });
    expect(planMigration(state, venues).errors.join("\n")).toContain("Pop-up Bar");
  });
  it("stops on names that collide once case and spaces are ignored, listing them", () => {
    const { state, venues } = liveShape();
    state.ingredients.push({ name: "  test   ITEM 001 ", category: "Spirit" });
    const e = planMigration(state, venues).errors.join("\n");
    expect(e).toContain("Test Item 001");
    expect(e).toContain("test   ITEM 001");
  });
  it("stops on a stock item with no ingredient, and on a list for an unknown venue", () => {
    const { state, venues } = liveShape();
    state.stock[3]!.items["Mystery"] = { qty: 1 };
    state.stock.push({ venueId: venueIdFor(500), asOf: null, items: {} });
    const e = planMigration(state, venues).errors.join("\n");
    expect(e).toContain("Mystery");
    expect(e).toContain(venueIdFor(500));
  });
  it("stops when a venue already belongs to another organisation", () => {
    const { state, venues, rows } = planAndRows();
    rows.venues[0]!.organisation_id = rows.organisations[1]!.id;
    expect(planMigration(state, venues, rows).errors.join("\n")).toContain("Six by Nico Aberdeen");
  });
  it("reports archived venues clearly, and still moves their lists", () => {
    const { state, venues } = liveShape();
    venues[4]!.deleted_at = "2026-10-01T00:00:00Z";
    const p = planMigration(state, venues);
    expect(p.errors).toEqual([]);
    expect(p.archived).toEqual(["Six by Nico Byres Road"]);
    expect(p.venue_ingredients).toHaveLength(19 * 140);
  });
});

describe("checkMigration", () => {
  it("finds no mismatch on faithful rows", () => {
    const { state, rows } = planAndRows();
    expect(checkMigration(state, rows)).toEqual([]);
  });
  it("reports a changed quantity, a changed price, a missing row, a wrong organisation and an extra definition", () => {
    const { state, rows } = planAndRows();
    rows.venue_ingredients[5]!.qty = 3;
    rows.venue_ingredients[6]!.price = 1;
    rows.venue_ingredients.splice(7, 1);
    rows.ingredients[0]!.reference_price = 2;
    rows.venues[1]!.organisation_id = rows.organisations[2]!.id;
    const m = checkMigration(state, rows).join("\n");
    expect(m).toContain("qty");
    expect(m).toContain("price");
    expect(m).toContain("missing");
    expect(m).toContain("reference_price");
    expect(m).toContain("Six by Nico Belfast");
  });
  it("reports Aberdeen's totals when they drift", () => {
    const { state, rows } = planAndRows();
    const ab = rows.venue_ingredients.filter((r) => r.venue_id === venueIdFor(1));
    ab[0]!.qty = 0;
    const m = checkMigration(state, rows).join("\n");
    expect(m).toContain("113 in stock");
    expect(m).toContain("27 out");
  });
  it("does not compare rows edited since, but still counts their movements", () => {
    const { state, rows } = planAndRows();
    rows.venue_ingredients[5]!.qty = 3;
    rows.venue_ingredients[5]!.edited = true;
    rows.venue_ingredients[5]!.migrated_movements = 1;
    const m = checkMigration(state, rows);
    expect(m.filter((x) => x.includes("qty"))).toEqual([]);
  });
  it("reports a row with no migrated movement", () => {
    const { state, rows } = planAndRows();
    rows.venue_ingredients[0]!.migrated_movements = 0;
    expect(checkMigration(state, rows).join("\n")).toContain("movement");
  });
});

it("rowsFromPlan is a faithful simulation (fixture sanity)", () => {
  const { state, venues } = liveShape();
  expect(rowsFromPlan(planMigration(state, venues), venues).venue_ingredients).toHaveLength(2660);
});

describe("migrationSummary (printed after --apply and --check)", () => {
  it("gives the figures to compare with the expected ones on live-shaped data", () => {
    const { rows } = planAndRows();
    const s = migrationSummary(rows);
    expect(s.organisations).toEqual(["Six by Nico", "Somewhere", "Beat 6"]);
    expect(s.venuesLinked).toBe(19);
    expect(s.venues).toBe(19);
    expect(s.definitions).toEqual({ "Six by Nico": 209, Somewhere: 140, "Beat 6": 140 });
    expect(s.rows).toBe(2660);
    expect(s.byStatus).toEqual({ inStock: 114, out: 26, notCounted: 2520 });
    expect(s.migratedMovements).toBe(2660);
    expect(s.countedVenues).toEqual([{ venue: "Six by Nico Aberdeen", rows: 140, inStock: 114, out: 26, notCounted: 0, valueRounded: 9959.74, valueExact: 9959.74 }]);
  });
  it("shows a value rounded per line and the exact sum, which can differ by pennies", () => {
    const { rows } = planAndRows();
    const aberdeen = rows.venues.find((v) => v.name === "Six by Nico Aberdeen")!.id;
    const lines = rows.venue_ingredients.filter((r) => r.venue_id === aberdeen).slice(0, 3).map((r) => ({ ...r, qty: 1, unit: "70cl", price: 0.333 }));
    const s = migrationSummary({ ...rows, venue_ingredients: lines });
    expect(s.countedVenues[0]).toMatchObject({ valueRounded: 0.99, valueExact: 0.999 });
  });
});
