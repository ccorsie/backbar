import { describe, expect, it } from "vitest";
import type { Cocktail } from "@/lib/cocktails";
import { initialState, normalize } from "@/lib/store";
import { customerMenu, venueView } from "@/lib/venue";
import { addHere, NO_EDITS, placementsAt, readEdits, removeHere, venueCopy, type MenuVenue } from "@/lib/venue-menu";

const drink = (p: Partial<Cocktail>): Cocktail => ({ id: "d", name: "D", glass: "Rocks", method: "Stir", tags: [], ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "", section: "Classics", ...p });
const SBN = "org-sbn", OTHER = "org-other";
const both = drink({ id: "both", name: "Both", menus: ["Classics", "Guilty Pleasures"] });
const gp = drink({ id: "gp", name: "GP only", section: "Guilty Pleasures" });
const other = drink({ id: "other", name: "Other menu", section: "Other" });
const limited = drink({ id: "limited", name: "Other brand only", section: "Classics", brands: [OTHER] });
const venue = (edits = NO_EDITS): MenuVenue => ({ menus: ["Classics", "Guilty Pleasures"], organisationId: SBN, edits });

describe("one venue's menu edits", () => {
  it("with no edits, a drink is where the bar's assignments put it", () => {
    expect(placementsAt(both, venue())).toEqual(["Classics", "Guilty Pleasures"]);
    expect(placementsAt(other, venue())).toEqual([]);
    expect(placementsAt(limited, venue())).toEqual([]);
  });

  it("removing takes a drink off one menu here only, and putting it back undoes that", () => {
    const e = removeHere(NO_EDITS, { cocktailId: "both", menu: "Classics" });
    expect(e).toEqual({ removed: [{ cocktailId: "both", menu: "Classics" }], added: [] });
    expect(placementsAt(both, venue(e))).toEqual(["Guilty Pleasures"]);
    expect(addHere(e, { cocktailId: "both", menu: "Classics" }, both, venue(e))).toEqual(NO_EDITS);
  });

  it("adding puts a drink from another menu (or limited to another restaurant) on one of this venue's menus, and removing it undoes that", () => {
    const e = addHere(NO_EDITS, { cocktailId: "other", menu: "Guilty Pleasures" }, other, venue());
    expect(placementsAt(other, venue(e))).toEqual(["Guilty Pleasures"]);
    const l = addHere(NO_EDITS, { cocktailId: "limited", menu: "Classics" }, limited, venue());
    expect(placementsAt(limited, venue(l))).toEqual(["Classics"]);
    expect(removeHere(e, { cocktailId: "other", menu: "Guilty Pleasures" })).toEqual(NO_EDITS);
  });

  it("adding a drink already listed there records nothing", () => {
    expect(addHere(NO_EDITS, { cocktailId: "both", menu: "Classics" }, both, venue())).toEqual(NO_EDITS);
  });

  it("an addition to a menu the venue has switched off lists nothing", () => {
    const e = { removed: [], added: [{ cocktailId: "other", menu: "Christmas" }] };
    expect(placementsAt(other, venue(e))).toEqual([]);
  });

  it("the venue's copy of an edited drink carries the menus it's on here; an unedited drink is untouched", () => {
    const e = removeHere(NO_EDITS, { cocktailId: "both", menu: "Classics" });
    expect(venueCopy(both, venue(e))).toMatchObject({ section: "Guilty Pleasures", menus: ["Guilty Pleasures"] });
    expect(venueCopy(gp, venue(e))).toBe(gp);
  });

  it("reads stored lists leniently: malformed entries and repeats are dropped", () => {
    expect(readEdits([{ cocktailId: "a", menu: "Classics" }, { cocktailId: "a", menu: "Classics" }, { cocktailId: "", menu: "x" }, "junk", { menu: "x" }], null))
      .toEqual({ removed: [{ cocktailId: "a", menu: "Classics" }], added: [] });
  });

  describe("on the QR menu and the venue's screens", () => {
    const bar = normalize({ ...initialState, cocktails: [both, gp, other, limited], sections: ["Classics", "Guilty Pleasures", "Other"] });
    const menus = ["Classics", "Guilty Pleasures"];
    const edits = { removed: [{ cocktailId: "gp", menu: "Guilty Pleasures" }, { cocktailId: "both", menu: "Classics" }], added: [{ cocktailId: "other", menu: "Classics" }] };
    const at = (m: ReturnType<typeof customerMenu>) => m.drinks.map((d) => `${d.section}:${d.id}`);

    it("this venue's QR menu shows its edits", () => {
      expect(at(customerMenu(bar, menus, SBN))).toEqual(["Classics:both", "Guilty Pleasures:both", "Guilty Pleasures:gp"]);
      expect(at(customerMenu(bar, menus, SBN, edits))).toEqual(["Classics:other", "Guilty Pleasures:both"]);
    });

    it("another venue with the same menus is unaffected, and the bar's drinks list is unchanged", () => {
      customerMenu(bar, menus, SBN, edits);
      expect(at(customerMenu(bar, menus, SBN))).toEqual(["Classics:both", "Guilty Pleasures:both", "Guilty Pleasures:gp"]);
      expect(bar.cocktails.map((c) => c.id)).toEqual(["both", "gp", "other", "limited"]);
      expect(bar.cocktails.find((c) => c.id === "both")!.menus).toEqual(["Classics", "Guilty Pleasures"]);
    });

    it("the venue's staff see the same drinks, with an edited drink under the menus it's on here", () => {
      const v = venueView(bar, menus, { id: "v", name: "V" }, { organisationId: SBN, edits });
      expect(v.cocktails.map((c) => [c.id, c.menus ?? [c.section]])).toEqual([["both", ["Guilty Pleasures"]], ["other", ["Classics"]]]);
    });

    it("an added drink has no price on that menu unless the price list has one there", () => {
      const priced = normalize({ ...bar, menu: [{ cocktailId: "other", menu: "Other", price: 9 }] });
      expect(customerMenu(priced, menus, SBN, edits).drinks.find((d) => d.id === "other")!.price).toBeNull();
      const there = normalize({ ...bar, menu: [{ cocktailId: "other", menu: "Classics", price: 12 }] });
      expect(customerMenu(there, menus, SBN, edits).drinks.find((d) => d.id === "other")!.price).toBe(12);
    });
  });
});
