import { describe, expect, it } from "vitest";
import { customerFacingCategory, isCustomerDrink, moreToSip, sipCategory, sipFilter, sipMenuFilters, type SipSource } from "@/lib/more-to-sip";

const row = (name: string, o: Partial<SipSource> = {}): SipSource =>
  ({ name, category: "Beer & Cider", onMoreToSip: null, sellPrice: null, qty: 5, minQty: null, removedAt: null, ...o });

describe("More to Sip", () => {
  it("lists customer drinks the venue has: In stock or Running low, the Stock page's rule", () => {
    const g = moreToSip([row("Peroni", { qty: 12 }), row("Asahi", { qty: 1, minQty: 6 })]);
    expect(g).toEqual([{ category: "Beer & Cider", items: [{ name: "Asahi", price: null, menus: [] }, { name: "Peroni", price: null, menus: [] }] }]);
  });
  it("leaves out Out of stock, Not counted, removed, syrups and items set to Never", () => {
    expect(moreToSip([
      row("Out", { qty: 0 }), row("Uncounted", { qty: null }), row("Removed", { removedAt: "2026-11-08T10:00:00Z" }), row("Orgeat", { category: "Syrups" }), row("Never beer", { onMoreToSip: false }),
    ])).toEqual([]);
  });
  it("uses the selling price when one is set, never a guess", () => {
    const g = moreToSip([row("Peroni", { sellPrice: 5.5 }), row("Asahi")]);
    expect(g[0]!.items).toEqual([{ name: "Asahi", price: null, menus: [] }, { name: "Peroni", price: 5.5, menus: [] }]);
  });
  it("groups by category in name order and gives nothing but names and prices", () => {
    const g = moreToSip([row("Diet Coke", { category: "Mixers" }), row("Pinotage", { category: "Wine / Red" }), row("Peroni"), row("Water", { category: null })]);
    expect(g.map((x) => x.category)).toEqual(["Beer & Cider", "Mixers", "Other", "Wine · Red"]);
    expect(JSON.stringify(g)).not.toMatch(/qty|min|5/);
  });
  it("lists every in-stock item automatically except syrups, with no tick needed", () => {
    const g = moreToSip([
      row("Peroni"), row("Pinotage", { category: "Wine / Red" }), row("Diet Coke", { category: "Mixers" }), row("Beefeater", { category: "Spirits / Gin" }),
      row("Orgeat", { category: "Syrups" }), row("Peach syrup", { category: "syrups" }), row("Mint", { category: null }),
    ]);
    expect(g.flatMap((x) => x.items.map((i) => i.name))).toEqual(["Peroni", "Diet Coke", "Mint", "Beefeater", "Pinotage"]);
  });
  it("the override wins over the category both ways", () => {
    expect(isCustomerDrink({ onMoreToSip: true, category: "Syrups" })).toBe(true);
    expect(isCustomerDrink({ onMoreToSip: false, category: "Bitters" })).toBe(false);
    expect(isCustomerDrink({ onMoreToSip: null, category: "Syrups" })).toBe(false);
    expect(moreToSip([row("Orgeat", { category: "Syrups", onMoreToSip: true }), row("Foamer", { category: "Other", onMoreToSip: false })]).flatMap((x) => x.items.map((i) => i.name))).toEqual(["Orgeat"]);
  });
  it("matches syrups ignoring case and spacing, sub-categories included", () => {
    expect(customerFacingCategory(" syrups ")).toBe(false);
    expect(customerFacingCategory("Syrups / Fruit")).toBe(false);
    expect(customerFacingCategory("Mixers")).toBe(true);
    expect(customerFacingCategory(null)).toBe(true);
  });
  it("lists a name once", () => {
    expect(moreToSip([row("Peroni"), row("peroni ")])[0]!.items).toHaveLength(1);
  });
  it("turns a sub-category into a heading", () => {
    expect(sipCategory("Wine / Sparkling")).toBe("Wine · Sparkling");
    expect(sipCategory("  ")).toBe("Other");
  });
  describe("menu filters", () => {
    const venueMenus = ["Classics", "American Murder Mystery", "Guilty Pleasures"];
    const g = moreToSip([
      row("Peroni", { sipMenus: ["Guilty Pleasures", "classics "] }), row("Asahi"), row("Pinotage", { category: "Wine / Red", sipMenus: ["Guilty Pleasures", "Not here"] }),
      row("Out beer", { qty: 0, sipMenus: ["American Murder Mystery"] }),
    ], venueMenus);
    it("each item carries only this venue's menus it's assigned to, in the venue's order, matched ignoring case and spacing", () => {
      expect(g.flatMap((x) => x.items.map((i) => [i.name, i.menus]))).toEqual([["Asahi", []], ["Peroni", ["Classics", "Guilty Pleasures"]], ["Pinotage", ["Guilty Pleasures"]]]);
    });
    it("a filter for each venue menu with a listed item, none for an empty one or one the venue doesn't have", () => {
      expect(sipMenuFilters(g, venueMenus)).toEqual(["Classics", "Guilty Pleasures"]);
      expect(sipMenuFilters(moreToSip([row("Asahi")], venueMenus), venueMenus)).toEqual([]);
    });
    it("All is every item; a menu is only its items, with empty categories dropped", () => {
      expect(sipFilter(g, "")).toEqual(g);
      expect(sipFilter(g, "Classics").flatMap((x) => x.items.map((i) => i.name))).toEqual(["Peroni"]);
      expect(sipFilter(g, "Classics").map((x) => x.category)).toEqual(["Beer & Cider"]);
      expect(sipFilter(g, "Guilty Pleasures").flatMap((x) => x.items.map((i) => i.name))).toEqual(["Peroni", "Pinotage"]);
    });
    it("a name listed twice keeps the menus of both", () => {
      const twice = moreToSip([row("Peroni", { sipMenus: ["Classics"] }), row("peroni", { sipMenus: ["Guilty Pleasures"] })], venueMenus);
      expect(twice[0]!.items).toEqual([{ name: "Peroni", price: null, menus: ["Classics", "Guilty Pleasures"] }]);
    });
  });
});
