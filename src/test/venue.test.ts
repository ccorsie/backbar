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

import { customerMenu } from "@/lib/venue";
import { servingScale, volumeOf } from "@/lib/store";
describe("customer menu and batches", () => {
  it("the customer menu only lists the venue's menus and has no prices", () => {
    const m = customerMenu(bar, ["Classics"]);
    expect(m.drinks.some((d) => d.id === "secret")).toBe(false);
    expect(JSON.stringify(m)).not.toMatch(/price|cost/i);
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
