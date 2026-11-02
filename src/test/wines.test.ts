import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialState, normalize, type State } from "@/lib/store";
import { customerMenu, snapshotBasket, venueView } from "@/lib/venue";
import { ALL_LOCATIONS, poursAt, pouredSummary, wineCourses, wineLabel, wineLocations, wineToMarkdown, type Wine } from "@/lib/wines";

const { wines } = JSON.parse(readFileSync("supabase/seed/six-by-nico-wines.json", "utf8")) as { wines: Wine[] };
const bar: State = normalize({ ...initialState, wines, sections: ["Classics", "American Murder Mystery", "Guilty Pleasures"] });
const find = (name: string, producer: string) => wines.find((w) => w.name === name && w.producer === producer)!;
const SITES = ["Aberdeen", "Birmingham", "Bristol", "Canary Wharf", "Cardiff", "Deansgate", "Edinburgh", "Fitzrovia", "Leeds", "Merchant City", "Oxford"];

describe("wine seed matches The Wines file", () => {
  it("holds every wine and course", () => {
    expect(wines).toHaveLength(11);
    expect(wineCourses(wines)).toEqual([
      { course: "02", dish: "Ox Cheek Croquette" }, { course: "03", dish: "Cuban Sandwich" },
      { course: "04", dish: "New England Clam Chowder" }, { course: "05", dish: "Chicken & Wild Mushroom Casserole" },
      { course: "06", dish: "Maple Apple Cobbler" },
    ]);
  });
  it("copies labels exactly, including accents and quotes", () => {
    const w = find("Passerina 'Farfalla'", "Diversitas");
    expect([w.region, w.country]).toEqual(["Abruzzo", "Italy"]);
    expect(wineLabel(find("Blanc", "Ca N'Estruc"))).toBe("Blanc, Ca N'Estruc");
    expect(find("Grüner Veltliner 'Haus & Hof'", "Hannes Reeh").region).toBe("Burgenland");
    expect(find("Grains de Plaisir", "Les Marmandais!").region).toBe("Marmande");
  });
  it("keeps a wine on two courses as one wine with both sets of locations", () => {
    const w = find("Grüner Veltliner 'Haus & Hof'", "Hannes Reeh");
    expect(w.pairings.map((p) => [p.course, p.locations])).toEqual([
      ["02", ["Birmingham", "Leeds", "Deansgate"]],
      ["04", ["Bristol", "Cardiff", "Canary Wharf", "Fitzrovia", "Oxford"]],
    ]);
  });
  it("every site gets exactly one wine per course", () => {
    expect(wineLocations(wines)).toEqual(SITES);
    for (const { course } of wineCourses(wines)) {
      const rows = wines.flatMap((w) => w.pairings.filter((p) => p.course === course));
      const named = rows.flatMap((p) => (p.locations.includes(ALL_LOCATIONS) ? SITES : p.locations));
      expect([...named].sort()).toEqual(SITES);
    }
  });
  it("never invents strength, price, size, notes or allergens", () => {
    for (const w of wines) {
      expect([w.abv, w.price, w.bottleMl]).toEqual([null, null, null]);
      expect(w.tasting).toBeUndefined();
      expect(w.allergens).toBeUndefined();
    }
  });
});

describe("wine helpers", () => {
  it("All locations counts for every site", () => {
    const garnacha = find("Garnacha Field Blend", "Raff");
    expect(poursAt(garnacha, "Leeds")).toBe(true);
    expect(pouredSummary(garnacha)).toBe(ALL_LOCATIONS);
  });
  it("named locations only count where listed", () => {
    const blanc = find("Blanc", "Ca N'Estruc");
    expect(poursAt(blanc, "Fitzrovia")).toBe(true);
    expect(poursAt(blanc, "Leeds")).toBe(false);
    expect(pouredSummary(blanc)).toBe("1 location");
  });
  it("exports the course and location detail", () => {
    expect(wineToMarkdown(find("Cava", "Bocchoris"))).toContain("- Course 02, Ox Cheek Croquette: Edinburgh, Merchant City");
  });
});

describe("wine access", () => {
  it("older saved data with no wines still loads", () => {
    expect(normalize({ cocktails: [] }).wines).toEqual([]);
  });
  it("normalize keeps a wine's menu in the menu list", () => {
    expect(normalize({ wines, sections: ["Classics"] }).sections).toContain("American Murder Mystery");
  });
  it("a venue only sees wines on its ticked menus", () => {
    expect(venueView(bar, ["American Murder Mystery"]).wines).toHaveLength(11);
    expect(venueView(bar, ["Guilty Pleasures"]).wines).toHaveLength(0);
  });
  it("the customer QR menu has no wines", () => {
    expect(JSON.stringify(customerMenu(bar, ["American Murder Mystery"]))).not.toMatch(/sbn-wine|Bocchoris/);
  });
  it("staff can request a wine, snapshotted with its label", () => {
    const view = venueView(bar, ["American Murder Mystery"]);
    const [item] = snapshotBasket(view, [{ kind: "wine", id: find("Cava", "Bocchoris").id, qty: 6 }]);
    expect(item).toMatchObject({ kind: "wine", name: "Cava, Bocchoris", qty: 6, detail: "American Murder Mystery · Cataluña, Spain" });
  });
  it("a wine off the venue's menus is rejected from the basket", () => {
    const view = venueView(bar, ["Guilty Pleasures"]);
    expect(() => snapshotBasket(view, [{ kind: "wine", id: find("Cava", "Bocchoris").id, qty: 1 }])).toThrow(/no longer on your menu/);
  });
});
