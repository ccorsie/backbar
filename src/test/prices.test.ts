import { describe, expect, it } from "vitest";
import { normalizePriceList, parsePrice, priceGroups, priceInput, priceMenusOf, priceOn, pricingOf, setMenuPrice, setPriceOn, setPrices, setPricingMode, shownPrice, type MenuItem } from "@/lib/prices";

const drink = (id: string, menus: string[], extra: Record<string, unknown> = {}) => ({ id, name: id, tags: [] as string[], section: menus[0], menus, ...extra });
const neg = drink("negroni", ["Classics", "Seasonal"]);
const dai = drink("daiquiri", ["Classics"]);
const spritz = drink("spritz", ["Classics"], { tags: ["aperitif"], brands: ["org-1"] });

describe("price list per menu", () => {
  it("turns an old menu-less price into the same price on each of the drink's menus, keeping per-menu prices", () => {
    const old: MenuItem[] = [{ cocktailId: "negroni", menu: "Seasonal", price: 13 }, { cocktailId: "negroni", price: 11 }, { cocktailId: "daiquiri", price: 9 }];
    expect(normalizePriceList(old, [neg, dai])).toEqual([
      { cocktailId: "negroni", menu: "Seasonal", price: 13 },
      { cocktailId: "negroni", menu: "Classics", price: 11 },
      { cocktailId: "daiquiri", menu: "Classics", price: 9 },
    ]);
  });

  it("keeps an old price for a cocktail that is gone, drops duplicates and anything that isn't a price", () => {
    const raw = [{ cocktailId: "gone", price: 5 }, { cocktailId: "daiquiri", menu: "Classics", price: 9 }, { cocktailId: "daiquiri", menu: "Classics", price: 1 }, { cocktailId: "daiquiri", price: null }] as unknown as MenuItem[];
    expect(normalizePriceList(raw, [dai])).toEqual([{ cocktailId: "daiquiri", menu: "Classics", price: 9 }, { cocktailId: "gone", price: 5 }]);
    expect(normalizePriceList(undefined, [])).toEqual([]);
  });

  it("an aperitif, even one chosen by restaurant, is priced on the menus it was put on", () => {
    expect(priceMenusOf(spritz)).toEqual(["Classics"]);
    expect(priceMenusOf(neg)).toEqual(["Classics", "Seasonal"]);
  });

  it("moves a price saved under a separate Aperitifs menu onto the aperitif's own menu", () => {
    expect(normalizePriceList([{ cocktailId: "spritz", menu: "Aperitifs", price: 8 }], [spritz])).toEqual([{ cocktailId: "spritz", menu: "Classics", price: 8 }]);
  });

  it("sets, changes and clears one menu's price without touching the others", () => {
    let list: MenuItem[] = [];
    list = setPriceOn(list, "negroni", "Classics", 11);
    list = setPriceOn(list, "negroni", "Seasonal", 13.5);
    expect(priceOn(list, "negroni", "Classics")).toBe(11);
    expect(priceOn(list, "negroni", "Seasonal")).toBe(13.5);
    list = setPriceOn(list, "negroni", "Classics", 12);
    expect(list).toEqual([{ cocktailId: "negroni", menu: "Classics", price: 12 }, { cocktailId: "negroni", menu: "Seasonal", price: 13.5 }]);
    list = setPriceOn(list, "negroni", "Classics", null);
    expect(priceOn(list, "negroni", "Classics")).toBeNull();
    expect(setPrices(list, "negroni", { Classics: 10, Seasonal: null })).toEqual([{ cocktailId: "negroni", menu: "Classics", price: 10 }]);
  });

  it("groups every configured menu with each cocktail on it, aperitifs first, and its price there; prices off a drink's menus are orphans", () => {
    const list: MenuItem[] = [{ cocktailId: "negroni", menu: "Classics", price: 11 }, { cocktailId: "daiquiri", menu: "Seasonal", price: 8 }];
    const { groups, orphans } = priceGroups([neg, dai, spritz], ["Classics", "Seasonal", "Empty"], list);
    expect(groups.map((g) => [g.menu, g.rows.map((r) => [r.c.id, r.price, r.aperitif])])).toEqual([
      ["Classics", [["spritz", null, true], ["negroni", 11, false], ["daiquiri", null, false]]],
      ["Seasonal", [["negroni", null, false]]],
      ["Empty", []],
    ]);
    expect(orphans).toEqual([{ cocktailId: "daiquiri", menu: "Seasonal", price: 8 }]);
  });

  it("reads typed prices: blank is none, money to the penny, anything else refused", () => {
    expect(parsePrice("")).toBeNull();
    expect(parsePrice(" 12 ")).toBe(12);
    expect(parsePrice("£12.505")).toBe(12.51);
    expect(parsePrice(".5")).toBe(0.5);
    expect(parsePrice("0")).toBe(0);
    expect(parsePrice("12.")).toBe(12);
    for (const bad of ["-1", "abc", ".", "1e3", "1,5"]) expect(parsePrice(bad)).toBeUndefined();
    expect([priceInput(12), priceInput(12.5), priceInput(null)]).toEqual(["12", "12.50", ""]);
  });

  it("a menu can switch to one flat price and back; drink prices are kept, and Classics is always drink by drink", () => {
    let list: MenuItem[] = [{ cocktailId: "negroni", menu: "Seasonal", price: 13 }];
    expect(pricingOf(list, "Seasonal")).toEqual({ flat: false });
    list = setPricingMode(list, "Seasonal", true);
    expect(pricingOf(list, "Seasonal")).toEqual({ flat: true, price: null });
    list = setMenuPrice(list, "Seasonal", 45);
    expect(shownPrice(list, "negroni", "Seasonal")).toEqual({ flat: true, price: 45 });
    expect(priceGroups([neg], ["Seasonal"], list).groups[0]).toMatchObject({ flat: true, menuPrice: 45 });
    list = setPricingMode(list, "Seasonal", false);
    expect(shownPrice(list, "negroni", "Seasonal")).toEqual({ flat: false, price: 13 });
    expect(pricingOf(setPricingMode(list, "Seasonal", true), "Seasonal")).toEqual({ flat: true, price: 45 });
    expect(setPricingMode([], "Classics", true)).toEqual([]);
    expect(pricingOf([{ menu: "Classics", flat: true, price: 30 }], "Classics")).toEqual({ flat: false });
  });

  it("keeps menu pricing through a load, one per menu, and never invents a flat price", () => {
    const raw = [{ menu: "Seasonal", flat: true, price: 40 }, { menu: "Seasonal", flat: false, price: 1 }, { menu: "Late", flat: true, price: -2 }] as MenuItem[];
    expect(normalizePriceList(raw, [neg])).toEqual([{ menu: "Seasonal", flat: true, price: 40 }, { menu: "Late", flat: true, price: null }]);
    expect(priceOn(raw, "negroni", "Seasonal")).toBeNull();
  });
});
