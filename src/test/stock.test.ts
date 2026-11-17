import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialState, normalize, type State } from "@/lib/store";
import { isInStock, packCount, stockStatus, stockTotals, stockValue, venueStock, type StockRow, type StockStatus } from "@/lib/stock";
import type { CatalogueRow } from "@/lib/inventory";
import { assertCanSubmit, customerMenu, snapshotBasket, venueLocation, venueView } from "@/lib/venue";
import { STOCK_WINES, type Wine } from "@/lib/wines";

type Item = { rows: number[]; product: string; updates: string | null; category: string; price: number; bottleMl: number | null; abv: number | null; itemCode: string | null; qty: number | null; unit: string | null; wine?: { name: string; producer: string; region: string; country: string; section: string } };
const seed = JSON.parse(readFileSync("supabase/seed/six-by-nico-stock-aberdeen.json", "utf8")) as { location: string; asOf: string; items: Item[] };
const find = (product: string) => seed.items.find((i) => i.product === product)!;

describe("Aberdeen stock seed matches the workbook", () => {
  it("covers all 153 stock rows once, as 140 items", () => {
    const rows = seed.items.flatMap((i) => i.rows);
    expect(rows).toHaveLength(153);
    expect(new Set(rows).size).toBe(153);
    expect(seed.items).toHaveLength(140);
    expect(rows).not.toContain(7); // Cook Book
  });
  it("has no duplicate products or duplicate updates", () => {
    const names = seed.items.map((i) => i.product.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
    const updates = seed.items.flatMap((i) => (i.updates ? [i.updates] : []));
    expect(new Set(updates).size).toBe(updates.length);
  });
  it("is dated from the sheet", () => {
    expect([seed.location, seed.asOf]).toEqual(["Aberdeen", "2026-11-01"]);
  });
  it("keeps the price from the counted row when an item repeats", () => {
    expect([find("Campari").price, find("Campari").qty]).toEqual([18.86, 11.4]);
    expect(find("JJ Whitley London Dry Gin").price).toBe(14.85);
    expect(find("Martini Bianco Extra Dry L'Aperitivo 15%").price).toBe(11.49);
  });
  it("turns pack prices into per-bottle prices and agrees with loose rows", () => {
    expect(find("Fevertree Lemonade").price).toBeCloseTo(0.86, 4);
    expect(find("Schweppes Soda Water").price).toBeCloseTo(2.26, 4);
    expect(find("Aspalls Cider")).toMatchObject({ price: 1.89, bottleMl: 330, unit: "12x330ml", qty: 1.4 });
  });
  it("treats a blank count as out of stock", () => {
    expect(find("Sailor Jerry").qty).toBe(0);
  });
  it("uses the owner's sizes where the sheet has none", () => {
    expect(find("St. Germain Elderflower").bottleMl).toBe(700);
    expect(find("Three Cents Fig Leaf Soda").bottleMl).toBe(200);
    expect(seed.items.every((i) => i.bottleMl)).toBe(true);
  });
  it("adds up to the stock value printed on the sheet", () => {
    const total = seed.items.reduce((t, i) => t + (stockValue({ qty: i.qty ?? 0, unit: i.unit ?? undefined }, i.price) ?? 0), 0);
    expect(total).toBeCloseTo(9959.739, 0);
  });
  it("uses the owner's house picks for general ingredients", () => {
    expect(find("JJ Whitley London Dry Gin").updates).toBe("Gin");
    expect(find("Coke").updates).toBe("Cola");
    expect(find("Tequila Blanco").updates).toBeNull();
  });
  it("only takes strength from the item name", () => {
    expect(find("Sierra Tequila Silver 38%").abv).toBe(38);
    expect(find("Non-Alcoholic Red 0%").abv).toBe(0);
    expect(find("Beefeater").abv).toBeNull();
  });
  it("drops a product name typed into the item code column", () => {
    expect(find("Riviera Green Melon Liqueur 15%").itemCode).toBeNull();
  });
  it("splits Circus wines into producer and origin", () => {
    expect(find("Malbec, Conejo Negro").wine).toMatchObject({ name: "Malbec", producer: "Conejo Negro", region: "Mendoza", country: "Argentina" });
    expect(seed.items.filter((i) => i.wine)).toHaveLength(36);
  });
});

describe("stock status", () => {
  it("is out at zero, low below the minimum, otherwise in", () => {
    expect(stockStatus(0, 5)).toBe("out");
    expect(stockStatus(2, 5)).toBe("low");
    expect(stockStatus(5, 5)).toBe("in");
  });
  it("keeps an uncounted item apart from out of stock", () => {
    expect(stockStatus(null)).toBe("uncounted");
    expect(stockStatus(null, 5)).toBe("uncounted");
    expect(stockValue({ qty: null, unit: "24x330ml" }, 2)).toBeNull();
  });
  it("never flags low without a minimum", () => {
    expect(stockStatus(0.1)).toBe("in");
  });
  it("has it while in stock or running low, never when out or not counted", () => {
    expect((["in", "low", "out", "uncounted"] as StockStatus[]).map(isInStock)).toEqual([true, true, false, false]);
  });
  it("counts bottles in a pack", () => {
    expect(packCount("24x330ml")).toBe(24);
    expect(packCount(undefined)).toBe(1);
    expect(stockValue({ qty: 1.5, unit: "12x330ml" }, 2)).toBe(36);
    expect(stockValue({ qty: 1 }, null)).toBeNull();
  });
});

describe("venue stock access", () => {
  // Each venue's list now comes from its own inventory records (catalogue rows), read by the server for that venue only.
  const stockWine = { id: "w1", name: "House Red", producer: "", region: "", country: "", tags: [], pairings: [], abv: null, price: 7, bottleMl: 750, section: STOCK_WINES, stockItem: "House Red" } as Wine;
  const courseWine = { ...stockWine, id: "w2", name: "Course Red", section: "AMM", stockItem: undefined, pairings: [{ course: "02", dish: "Soup", locations: ["Leeds"] }] } as Wine;
  const bar: State = normalize({
    ...initialState,
    wines: [stockWine, courseWine],
    sections: ["Classics", "AMM"],
    ingredients: [...initialState.ingredients, { name: "House Red", category: "Wine / Red", abv: null, price: 7, bottleMl: 750, product: "Secret Label", supplier: "Tan&Ns", itemCode: "X-1" }],
  });
  const row = (venueId: string, name: string, extra: Partial<CatalogueRow> = {}): CatalogueRow => ({
    id: `${venueId}-${name}`, venueId, ingredientId: name, name, category: "Other", abv: null, substitutes: [], ingredientBottleMl: null,
    product: null, bottleMl: null, unit: null, qty: null, minQty: null, parQty: null, countedAt: null, removedAt: null, ...extra,
  });
  const catalogue = {
    aberdeen: [row("aberdeen", "Aperol", { qty: 16.5, unit: "1x70cl", minQty: 20, countedAt: "2026-11-01T09:00:00Z", price: 16, supplier: "Tan&Ns", itemCode: "X-2" }), row("aberdeen", "House Red", { qty: 0, unit: "1x75cl", countedAt: "2026-11-01T09:00:00Z", price: 7, supplier: "Tan&Ns", itemCode: "X-1" })],
    leeds: [row("leeds", "Campari", { qty: 3, countedAt: "2026-11-01T09:00:00Z" })],
  };
  const aberdeen = { id: "aberdeen", name: "Six by Nico Aberdeen" };
  const leeds = { id: "leeds", name: "Six by Nico Leeds" };
  const view = (v: { id: string; name: string }, menus: string[], costs = false) => venueView(bar, menus, v, { costs, stock: venueStock(catalogue[v.id as keyof typeof catalogue] ?? [], { costs }) });

  it("a venue gets only its own stock list", () => {
    const v = view(aberdeen, ["Classics"]);
    expect(v.venueStock?.rows.map((r) => r.name).sort()).toEqual(["Aperol", "House Red"]);
    expect(v).not.toHaveProperty("stock");
    expect(JSON.stringify(v.venueStock)).not.toMatch(/Campari/);
    expect(view(leeds, ["Classics"]).venueStock?.rows.map((r) => r.name)).toEqual(["Campari"]);
  });
  it("works out status from the venue's own minimum", () => {
    expect(venueStock(catalogue.aberdeen)?.rows.map((r) => [r.name, r.status]).sort()).toEqual([["Aperol", "low"], ["House Red", "out"]]);
  });
  it("a venue with an item list but no count shows every item as not counted", () => {
    const v = venueView(bar, [], { id: "cardiff", name: "Six by Nico Cardiff" }, { stock: venueStock([row("cardiff", "Aperol", { unit: "1x70cl" }), row("cardiff", "House Red", { unit: "1x75cl" })]) });
    expect(v.venueStock?.asOf).toBeNull();
    expect(v.venueStock?.rows.every((r) => r.status === "uncounted")).toBe(true);
    expect(v.wines.map((w) => w.name)).toEqual(["House Red"]);
  });
  it("a new venue with no list has none", () => {
    expect(view({ id: "new", name: "Beat 6" }, []).venueStock).toBeNull();
  });
  it("venues never receive a price, supplier or item code", () => {
    const v = venueView(bar, ["Classics", "AMM"], aberdeen, { stock: venueStock(catalogue.aberdeen, { costs: true }) });
    expect(v.ingredients.every((i) => i.price === null)).toBe(true);
    expect(v.wines.every((w) => w.price === null)).toBe(true);
    expect(JSON.stringify({ ...v, cocktails: [] })).not.toMatch(/Tan&Ns|X-1/);
    expect(JSON.stringify(v.venueStock)).not.toMatch(/price|supplier|itemCode/);
  });
  it("a venue sees a stock wine only when it's on its own list", () => {
    expect(view(aberdeen, []).wines.map((w) => w.name)).toEqual(["House Red"]);
    expect(view(leeds, []).wines).toEqual([]);
  });
  it("a venue sees course wines poured at its own site, on a ticked menu, and other sites' marked elsewhere", () => {
    expect(view(leeds, ["AMM"]).wines.map((w) => [w.name, !!w.elsewhere])).toEqual([["Course Red", false]]);
    expect(view(aberdeen, ["AMM"]).wines.map((w) => [w.name, !!w.elsewhere])).toEqual([["House Red", false], ["Course Red", true]]);
    expect(view(leeds, []).wines).toEqual([]);
  });
  it("staff can request a wine from their own stock list, but not another venue's", () => {
    const line = { kind: "wine" as const, id: "w1", qty: 1 };
    expect(snapshotBasket(view(aberdeen, []), [line])[0]?.name).toBe("House Red");
    expect(() => snapshotBasket(view(leeds, []), [line])).toThrow();
  });
  it("staff can request any item on their own stock list, even one no recipe uses", () => {
    const line = { kind: "ingredient" as const, id: "Aperol", qty: 2 };
    expect(view(aberdeen, []).ingredients.map((i) => i.name)).not.toContain("Aperol");
    expect(snapshotBasket(view(aberdeen, []), [line])).toEqual([{ kind: "ingredient", id: "Aperol", name: "Aperol", qty: 2, detail: "Other · 1x70cl" }]);
    expect(() => snapshotBasket(view(leeds, []), [line])).toThrow();
  });
  it("keeps prices, suppliers and item codes for roles that see costs, in the ingredients only", () => {
    const stocked = { ...bar, ingredients: bar.ingredients.map((i) => ({ ...i, supplier: "Tan&Ns", itemCode: "X-1" })) };
    const v = venueView(stocked, ["Classics", "AMM"], aberdeen, { costs: true, stock: venueStock(catalogue.aberdeen, { costs: true }) });
    expect(v.ingredients[0]?.price).not.toBeNull();
    expect(v.wines.filter((w) => !w.elsewhere).map((w) => w.price)).toEqual([7]);
    expect(v.ingredients[0]).toMatchObject({ supplier: "Tan&Ns", itemCode: "X-1" });
    expect(JSON.stringify(v.venueStock)).not.toMatch(/Tan&Ns|X-1/);
    const staff = venueView(stocked, ["Classics", "AMM"], aberdeen, { costs: false, stock: venueStock(catalogue.aberdeen, { costs: false }) });
    expect(staff.ingredients.length).toBeGreaterThan(0);
    expect(staff.ingredients.every((i) => i.price === null)).toBe(true);
    expect(JSON.stringify({ ...staff, cocktails: [] })).not.toMatch(/Tan&Ns|X-1/);
  });
  it("costs show a price even for an item no ticked menu uses, without other venues' data", () => {
    const rows = view(aberdeen, [], true).venueStock!.rows;
    expect(rows.find((r) => r.name === "House Red")?.price).toBe(7);
    expect(venueStock(catalogue.aberdeen, { costs: true })?.rows.find((r) => r.name === "Aperol")?.price).toBeTypeOf("number");
    for (const costs of [true, false]) expect(JSON.stringify(view(aberdeen, [], costs).venueStock)).not.toMatch(/Campari/);
    expect(JSON.stringify(venueStock(catalogue.aberdeen, { costs: false }))).not.toMatch(/price/);
  });
  it("counts rows in each of the four statuses", () => {
    const r = (status: StockStatus): StockRow => ({ name: status, category: "x", qty: null, status });
    expect(stockTotals([r("in"), r("in"), r("low"), r("out"), r("uncounted")])).toEqual({ in: 2, low: 1, out: 1, uncounted: 1 });
    expect(stockTotals([])).toEqual({ in: 0, low: 0, out: 0, uncounted: 0 });
  });
  it("rejects a request from a role that can't submit", () => {
    expect(() => assertCanSubmit("viewer")).toThrow("Your role can't submit requests.");
    for (const r of ["admin", "venue_manager", "supervisor", "bartender"] as const) expect(() => assertCanSubmit(r)).not.toThrow();
  });
  it("matches a venue name to its site", () => {
    expect(venueLocation("Six by Nico Merchant City")).toBe("Merchant City");
    expect(venueLocation("Beat 6")).toBe("Beat 6");
  });
  it("stock wines don't become a menu venues can tick", () => {
    expect(bar.sections).not.toContain(STOCK_WINES);
  });
  it("older saved data with a stock list still loads, without it", () => {
    expect(normalize({ cocktails: [], stock: [{ venueId: "x", asOf: null, items: {} }] } as never)).not.toHaveProperty("stock");
  });
  it("customers never receive stock", () => {
    expect(JSON.stringify(customerMenu(bar, ["Classics"]))).not.toMatch(/16\.5|Aperol.*min/);
  });
});
