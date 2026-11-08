import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fmtAmount, type Cocktail, type Ingredient } from "@/lib/cocktails";
import { abvOf, costKnown, costOf, initialState, money, normalize, servingScale, type State } from "@/lib/store";
import { customerMenu, venueView } from "@/lib/venue";

type Seed = { venue: { name: string; menus: string[] }; sections: string[]; cocktails: Cocktail[]; ingredients: Ingredient[] };
const seed = JSON.parse(readFileSync("supabase/seed/six-by-nico.json", "utf8")) as Seed;
const bar: State = normalize({
  ...initialState,
  cocktails: [...initialState.cocktails, ...seed.cocktails],
  ingredients: [...initialState.ingredients, ...seed.ingredients],
  sections: [...initialState.sections, ...seed.sections],
});
const find = (name: string) => bar.cocktails.find((c) => c.name === name)!;

describe("unknown values stay unknown", () => {
  it("a measure that isn't in the source shows as TBC, not a number", () => {
    expect(fmtAmount({ name: "Bourbon", amount: 0, unit: "tbc" })).toBe("Amount TBC");
  });
  it("cost and strength are unknown when an ingredient has no price or ABV", () => {
    const pancake = find("Blueberry Pancake");
    expect(costKnown(pancake, bar)).toBe(false);
    expect(abvOf(pancake, bar)).toBeNull();
    expect(money(null, bar)).toBe("—");
  });
  it("classic recipes still cost out exactly as before", () => {
    const negroni = find("Negroni");
    expect(costKnown(negroni, bar)).toBe(true);
    expect(costOf(negroni, bar)).toBeCloseTo(1.2 + 0.857 + 0.6, 2);
  });
  it("no batch size is offered for a recipe with TBC measures", () => {
    expect(servingScale(find("S-Pear Scrooge"), { kind: "batch", litres: 1 })).toBe(0);
  });
});

describe("Six by Nico seed matches the source", () => {
  it("has the three menus assigned to the venue", () => {
    expect(seed.venue).toEqual({ name: "Six by Nico", menus: ["American Murder Mystery", "Guilty Pleasures", "A Christmas Carol"] });
  });
  it("keeps every drink in the source and no others", () => {
    const by = (s: string) => seed.cocktails.filter((c) => c.section === s).map((c) => c.name);
    expect(by("American Murder Mystery")).toHaveLength(13);
    expect(by("Guilty Pleasures")).toHaveLength(12);
    expect(by("A Christmas Carol")).toEqual([
      "Fezziwig's Fig Punch", "Very Merry Cherry & Almond Sour", "S-Pear Scrooge",
      "Mrs Cratchit's Christmas Pudding Float", "Baileys Espresso Martini",
    ]);
  });
  it("copies specs exactly, e.g. Chip N Dip", () => {
    const c = find("Chip N Dip");
    expect(c.ingredients.map((r) => [r.name, r.amount, r.unit, r.supplier])).toEqual([
      ["Tequila", 35, "ml", "Tan&ns Orders"], ["Lime Juice", 20, "ml", "Site"], ["Agave syrup", 15, "ml", "Site"],
      ["Coriander", 6, "leaf", "Site"], ["Red chilli", 3, "slice", "Site"],
    ]);
    expect(c.allergens).toEqual(["Sulphites"]);
    expect([c.glass, c.garnish, c.method]).toEqual(["Rocks", "Tortilla chip", "Shake"]);
  });
  it("never invents prices, sizes or strengths for new ingredients", () => {
    for (const i of seed.ingredients) expect([i.price, i.bottleMl, i.abv]).toEqual([null, null, null]);
  });
  it("every recipe line points at a known ingredient", () => {
    const names = new Set(bar.ingredients.map((i) => i.name));
    for (const c of seed.cocktails) for (const r of c.ingredients) expect(names.has(r.name)).toBe(true);
  });
  it("Christmas drinks carry ingredients only, flagged as an incomplete spec", () => {
    for (const c of seed.cocktails.filter((x) => x.section === "A Christmas Carol")) {
      expect(c.ingredients.every((r) => r.unit === "tbc")).toBe(true);
      expect(c.specNote).toMatch(/Measures/);
    }
  });
});

describe("Six by Nico access", () => {
  it("the venue sees its own menus and not the classics", () => {
    const v = venueView(bar, seed.venue.menus);
    expect(v.cocktails).toHaveLength(30);
    expect(v.cocktails.some((c) => c.section === "Classics")).toBe(false);
  });
  it("the customer QR menu exposes no suppliers, costs or internal notes, and no price the price list doesn't set", () => {
    const m = customerMenu(bar, seed.venue.menus);
    expect(JSON.stringify(m)).not.toMatch(/supplier|Tan&ns|cost|specNote|source/i);
    expect(m.drinks.every((d) => d.price === null)).toBe(true);
    expect(m.menuPrices).toEqual({});
    expect(m.drinks.some((d) => "method" in d)).toBe(false);
  });
});

import { courseOf, isNonAlcoholic, menuOrder } from "@/lib/cocktails";
describe("courses and non-alcoholic drinks", () => {
  it("courses come only from the tags, never invented", () => {
    expect(courseOf(find("Negroni"))).toBe("Aperitif");
    expect(courseOf(find("Strawberry Milkshake"))).toBe("Aperitif");
    expect(courseOf(find("Chip N Dip"))).toBe("Cocktail 4");
    expect(courseOf(find("Apple Cider Spritz"))).toBeNull();
    expect(courseOf(find("S-Pear Scrooge"))).toBeNull();
  });
  it("only drinks tagged non-alcoholic count as non-alcoholic", () => {
    expect(isNonAlcoholic(find("Chip N Dip (Non-Alc)"))).toBe(true);
    expect(isNonAlcoholic(find("Chip N Dip"))).toBe(false);
    expect(seed.cocktails.filter(isNonAlcoholic)).toHaveLength(10);
  });
  it("the customer menu runs aperitifs first, then courses in order, alcoholic before non-alcoholic", () => {
    const gp = customerMenu(bar, ["Guilty Pleasures"]).drinks;
    expect(gp.map((d) => d.name)).toEqual([
      "Blueberry Pancake", "Strawberry Milkshake",
      "Cold Pizza", "Cold Pizza (Non-Alc)", "Cherry Cola", "Cherry Cola (Non-Alc)", "Fanta Limon", "Fanta Limon (Non-Alc)",
      "Chip N Dip", "Chip N Dip (Non-Alc)", "Banana Bread Espresso Martini", "Banana Bread Espresso Martini (Non-Alc)",
    ]);
    expect(gp.filter((d) => d.nonAlcoholic)).toHaveLength(5);
  });
  it("every non-alcoholic drink is paired with its matching drink on the same menu", () => {
    const all = customerMenu(bar, seed.venue.menus).drinks;
    const name = (section: string, id: string | null) => all.find((d) => d.section === section && d.id === id)?.name;
    const non = all.filter((d) => d.nonAlcoholic);
    expect(non).toHaveLength(10);
    for (const d of non) expect(`${name(d.section, d.alternativeFor)} (Non-Alc)`).toBe(d.name);
    expect(all.filter((d) => d.hasAlternative).map((d) => d.name).sort()).toEqual(non.map((d) => d.name.replace(" (Non-Alc)", "")).sort());
  });
  it("drinks with no course go after the courses, and menus keep their order", () => {
    const all = customerMenu(bar, seed.venue.menus).drinks;
    const amm = all.filter((d) => d.section === "American Murder Mystery");
    expect(amm.slice(-3).map((d) => [d.name, d.course])).toEqual([["Apple Cider Spritz", null], ["$5 Milkshake", null], ["Blueberry Pancake", null]]);
    expect([...new Set(all.map((d) => d.section))]).toEqual(seed.venue.menus);
  });
  it("menuOrder keeps the given order among equals", () => {
    const xs = [{ tags: ["b"], section: "A" }, { tags: ["a"], section: "A" }];
    expect(menuOrder(xs, ["A"])).toEqual(xs);
  });
});
