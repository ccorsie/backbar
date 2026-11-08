import { describe, expect, it } from "vitest";
import { initialState } from "@/lib/store";
import { snapshotBasket, venueView } from "@/lib/venue";

const bar = { ...initialState, cocktails: [...initialState.cocktails, { ...initialState.cocktails[0]!, id: "secret", name: "Secret Sour", section: "Summer" }], sections: ["Classics", "Summer"] };

describe("venue access", () => {
  it("a venue only sees cocktails on its assigned menus", () => {
    const v = venueView(bar, ["Classics"]);
    expect(v.cocktails.some((c) => c.id === "secret")).toBe(false);
    expect(v.sections).toEqual(["Classics"]);
  });
  it("a venue with several menus sees all of them", () => {
    expect(venueView(bar, ["Classics", "Summer"]).cocktails.some((c) => c.id === "secret")).toBe(true);
  });
  it("items not on the venue's menus are refused", () => {
    expect(() => snapshotBasket(venueView(bar, ["Classics"]), [{ kind: "cocktail", id: "secret", qty: 1 }])).toThrow();
  });
  it("an empty basket can't be submitted", () => {
    expect(() => snapshotBasket(bar, [])).toThrow();
  });
  it("the saved request keeps the item name at the time of request", () => {
    const [item] = snapshotBasket(bar, [{ kind: "cocktail", id: "negroni", qty: 3 }]);
    expect(item).toMatchObject({ name: "Negroni", qty: 3 });
  });
});

describe("what a venue has comes from its own stock list", () => {
  const row = (name: string, qty: number | null, status: "in" | "low" | "out" | "uncounted") => ({ name, category: "Spirit", qty, status });
  const stock = { asOf: "2026-11-08", rows: [row("Gin", 3, "in"), row("Campari", 1, "low"), row("Sweet Vermouth", 0, "out"), row("Bourbon", null, "uncounted")] };
  const venue = { id: "v1", name: "Six by Nico Leeds" };
  it("in stock and running low count as had; out of stock and not counted don't", () => {
    expect(venueView({ ...bar, shelf: ["Sweet Vermouth", "Bourbon", "Lime Juice"] }, ["Classics"], venue, { stock }).shelf.sort()).toEqual(["Campari", "Gin"]);
  });
  it("a venue with no stock list has nothing, whatever the Super Admin's own shelf says", () => {
    expect(venueView(bar, ["Classics"], venue, { stock: null }).shelf).toEqual([]);
  });
  it("without a venue the shelf stays the bar's own", () => {
    expect(venueView({ ...bar, shelf: ["Gin"] }, ["Classics"]).shelf).toEqual(["Gin"]);
  });
});

import { customerMenu } from "@/lib/venue";
import { servingScale, volumeOf } from "@/lib/store";
describe("customer menu and batches", () => {
  it("the customer menu only lists the venue's menus, with no costs and no price the price list doesn't set", () => {
    const m = customerMenu(bar, ["Classics"]);
    expect(m.drinks.some((d) => d.id === "secret")).toBe(false);
    expect(JSON.stringify(m)).not.toMatch(/cost/i);
    expect(m.drinks.every((d) => d.price === null)).toBe(true);
  });
  it("a 1 L batch scales the recipe to 1000 ml", () => {
    const c = bar.cocktails[0]!;
    expect(volumeOf(c) * servingScale(c, { kind: "batch", litres: 1 })).toBeCloseTo(1000);
  });
  it("5 L and 10 L batches are 5x and 10x a 1 L batch", () => {
    const c = bar.cocktails[0]!;
    const one = servingScale(c, { kind: "batch", litres: 1 });
    expect(servingScale(c, { kind: "batch", litres: 5 })).toBeCloseTo(one * 5);
    expect(servingScale(c, { kind: "batch", litres: 10 })).toBeCloseTo(one * 10);
  });
  it("servings scale by the number chosen", () => {
    expect(servingScale(bar.cocktails[0]!, { kind: "servings", n: 4 })).toBe(4);
  });
});

import { requestItemName } from "@/lib/venue";
describe("request lines and the venue's list", () => {
  const wine = { id: "stock-red", name: "Red", producer: "Cellar", region: "", country: "", tags: [], pairings: [], section: "Stock wines", abv: null, price: null, bottleMl: 750, stockItem: "House Red 75cl" };
  const plain = { ...wine, id: "menu-white", stockItem: undefined };
  const s = { ...bar, wines: [wine, plain] };
  it("an ingredient line names its ingredient", () => {
    expect(requestItemName({ kind: "ingredient", id: "Gin", name: "Gin", qty: 1, detail: "Spirit" }, s)).toBe("Gin");
  });
  it("a wine line names the wine's stock item", () => {
    expect(requestItemName({ kind: "wine", id: "stock-red", name: "Red, Cellar", qty: 1, detail: "" }, s)).toBe("House Red 75cl");
  });
  it("a wine with no stock item, or one not in the view, names nothing", () => {
    expect(requestItemName({ kind: "wine", id: "menu-white", name: "Red, Cellar", qty: 1, detail: "" }, s)).toBeNull();
    expect(requestItemName({ kind: "wine", id: "gone", name: "Gone", qty: 1, detail: "" }, s)).toBeNull();
  });
  it("a cocktail line names nothing", () => {
    expect(requestItemName({ kind: "cocktail", id: "negroni", name: "Negroni", qty: 1, detail: "" }, s)).toBeNull();
  });
});
