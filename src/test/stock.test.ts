import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialState, normalize, type State } from "@/lib/store";
import { packCount, stockStatus, stockTotals, stockValue, venueStock, type StockRow, type StockStatus } from "@/lib/stock";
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
  it("counts bottles in a pack", () => {
    expect(packCount("24x330ml")).toBe(24);
    expect(packCount(undefined)).toBe(1);
    expect(stockValue({ qty: 1.5, unit: "12x330ml" }, 2)).toBe(36);
    expect(stockValue({ qty: 1 }, null)).toBeNull();
  });
});

describe("venue stock access", () => {
  const stockWine = { id: "w1", name: "House Red", producer: "", region: "", country: "", tags: [], pairings: [], abv: null, price: 7, bottleMl: 750, section: STOCK_WINES, stockItem: "House Red" } as Wine;
  const courseWine = { ...stockWine, id: "w2", name: "Course Red", section: "AMM", stockItem: undefined, pairings: [{ course: "02", dish: "Soup", locations: ["Leeds"] }] } as Wine;
  const bar: State = normalize({
    ...initialState,
    wines: [stockWine, courseWine],
    sections: ["Classics", "AMM"],
    ingredients: [...initialState.ingredients, { name: "House Red", category: "Wine / Red", abv: null, price: 7, bottleMl: 750, product: "Secret Label", supplier: "Tan&Ns", itemCode: "X-1" }],
    stock: [
      { venueId: "aberdeen", asOf: "2026-11-01", items: { Aperol: { qty: 16.5, unit: "1x70cl", min: 20 }, "House Red": { qty: 0, unit: "1x75cl" } } },
      { venueId: "leeds", asOf: "2026-11-01", items: { Campari: { qty: 3 } } },
    ],
  });
  const aberdeen = { id: "aberdeen", name: "Six by Nico Aberdeen" };
  const leeds = { id: "leeds", name: "Six by Nico Leeds" };

  it("a venue gets only its own stock list", () => {
    const v = venueView(bar, ["Classics"], aberdeen);
    expect(v.venueStock?.rows.map((r) => r.name).sort()).toEqual(["Aperol", "House Red"]);
    expect(v.stock).toEqual([]);
    expect(JSON.stringify(v.venueStock)).not.toMatch(/Campari/);
    expect(venueView(bar, ["Classics"], leeds).venueStock?.rows.map((r) => r.name)).toEqual(["Campari"]);
  });
  it("works out status from the venue's own minimum", () => {
    expect(venueStock(bar, "aberdeen")?.rows.map((r) => [r.name, r.status]).sort()).toEqual([["Aperol", "low"], ["House Red", "out"]]);
  });
  it("a venue with an item list but no count shows every item as not counted", () => {
    const listed = normalize({ ...bar, stock: [...bar.stock, { venueId: "cardiff", asOf: null, items: { Aperol: { qty: null, unit: "1x70cl" }, "House Red": { qty: null, unit: "1x75cl" } } }] });
    const v = venueView(listed, [], { id: "cardiff", name: "Six by Nico Cardiff" });
    expect(v.venueStock?.asOf).toBeNull();
    expect(v.venueStock?.rows.every((r) => r.status === "uncounted")).toBe(true);
    expect(v.wines.map((w) => w.name)).toEqual(["House Red"]);
  });
  it("a new venue with no list has none", () => {
    expect(venueView(bar, [], { id: "new", name: "Beat 6" }).venueStock).toBeNull();
  });
  it("venues never receive a price, supplier or item code", () => {
    const v = venueView(bar, ["Classics", "AMM"], aberdeen);
    expect(v.ingredients.every((i) => i.price === null)).toBe(true);
    expect(v.wines.every((w) => w.price === null)).toBe(true);
    expect(JSON.stringify({ ...v, cocktails: [] })).not.toMatch(/Tan&Ns|X-1/);
    expect(JSON.stringify(v.venueStock)).not.toMatch(/price|supplier|itemCode/);
  });
  it("a venue sees a stock wine only when it's on its own list", () => {
    expect(venueView(bar, [], aberdeen).wines.map((w) => w.name)).toEqual(["House Red"]);
    expect(venueView(bar, [], leeds).wines).toEqual([]);
  });
  it("a venue sees course wines poured at its own site, on a ticked menu", () => {
    expect(venueView(bar, ["AMM"], leeds).wines.map((w) => w.name)).toEqual(["Course Red"]);
    expect(venueView(bar, ["AMM"], aberdeen).wines.map((w) => w.name)).toEqual(["House Red"]);
    expect(venueView(bar, [], leeds).wines).toEqual([]);
  });
  it("staff can request a wine from their own stock list, but not another venue's", () => {
    const line = { kind: "wine" as const, id: "w1", qty: 1 };
    expect(snapshotBasket(venueView(bar, [], aberdeen), [line])[0]?.name).toBe("House Red");
    expect(() => snapshotBasket(venueView(bar, [], leeds), [line])).toThrow();
  });
  it("keeps prices, suppliers and item codes for roles that see costs, in the ingredients only", () => {
    const stocked = { ...bar, ingredients: bar.ingredients.map((i) => ({ ...i, supplier: "Tan&Ns", itemCode: "X-1" })) };
    const v = venueView(stocked, ["Classics", "AMM"], aberdeen, { costs: true });
    expect(v.ingredients[0]?.price).not.toBeNull();
    expect(v.wines.map((w) => w.price)).toEqual([7]);
    expect(v.ingredients[0]).toMatchObject({ supplier: "Tan&Ns", itemCode: "X-1" });
    expect(JSON.stringify(v.venueStock)).not.toMatch(/Tan&Ns|X-1/);
    const staff = venueView(stocked, ["Classics", "AMM"], aberdeen, { costs: false });
    expect(staff.ingredients.length).toBeGreaterThan(0);
    expect(staff.ingredients.every((i) => i.price === null)).toBe(true);
    expect(JSON.stringify({ ...staff, cocktails: [] })).not.toMatch(/Tan&Ns|X-1/);
  });
  it("costs show a price even for an item no ticked menu uses, without other venues' data", () => {
    const rows = venueView(bar, [], aberdeen, { costs: true }).venueStock!.rows;
    expect(rows.find((r) => r.name === "House Red")?.price).toBe(7);
    expect(venueStock(bar, "aberdeen", { costs: true })?.rows.find((r) => r.name === "Aperol")?.price).toBeTypeOf("number");
    for (const opts of [{ costs: true }, { costs: false }, undefined]) {
      expect(JSON.stringify(venueView(bar, [], aberdeen, opts).venueStock)).not.toMatch(/Campari/);
      expect(venueView(bar, [], aberdeen, opts).stock).toEqual([]);
    }
    expect(JSON.stringify(venueStock(bar, "aberdeen", { costs: false }))).not.toMatch(/price/);
  });
  it("counts rows in each of the four statuses", () => {
    const row = (status: StockStatus): StockRow => ({ name: status, category: "x", qty: null, status });
    expect(stockTotals([row("in"), row("in"), row("low"), row("out"), row("uncounted")])).toEqual({ in: 2, low: 1, out: 1, uncounted: 1 });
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
  it("older saved data with no stock still loads", () => {
    expect(normalize({ cocktails: [] }).stock).toEqual([]);
  });
  it("customers never receive stock", () => {
    expect(JSON.stringify(customerMenu(bar, ["Classics"]))).not.toMatch(/16\.5|Aperol.*min/);
  });
});
