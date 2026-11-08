import { describe, expect, it } from "vitest";
import { checkAssignments, restaurantsServing, venuesServing, type MenuVenue } from "@/lib/assignments";
import { APERITIFS, courseNumber, drinkType, menusOf, otherTags, sectionsAt, servesAt, withType, type Cocktail } from "@/lib/cocktails";
import { initialState, normalize } from "@/lib/store";
import { customerMenu, venueView } from "@/lib/venue";
import { menuIngredientNames } from "@/lib/inventory";

const drink = (p: Partial<Cocktail>): Cocktail => ({ id: "d", name: "D", glass: "Rocks", method: "Stir", tags: [], ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "", section: "Classics", ...p });
const SBN = "org-sbn", BEAT = "org-beat", SOME = "org-some";
const restaurants = [{ id: BEAT, name: "Beat 6" }, { id: SBN, name: "Six by Nico" }, { id: SOME, name: "Somewhere" }];
const venues: MenuVenue[] = [
  { id: "abz", name: "Six by Nico Aberdeen", organisationId: SBN, menus: ["Classics", "Guilty Pleasures"], active: true },
  { id: "bel", name: "Six by Nico Belfast", organisationId: SBN, menus: [], active: true },
  { id: "beat", name: "Beat 6", organisationId: BEAT, menus: [], active: true },
  { id: "sw", name: "Somewhere Byres Road", organisationId: SOME, menus: ["Classics"], active: true },
  { id: "off", name: "Somewhere Closed", organisationId: SOME, menus: ["Guilty Pleasures"], active: false },
];

describe("type and course tags", () => {
  it("reads the type and course from the existing tags", () => {
    expect(drinkType(drink({ tags: ["bitter", "aperitif"] }))).toBe("aperitif");
    expect(drinkType(drink({ tags: ["cocktail 3"] }))).toBe("cocktail");
    expect(courseNumber(drink({ tags: ["six-by-nico", "cocktail 3"] }))).toBe(3);
    expect(courseNumber(drink({ tags: ["aperitif"] }))).toBeNull();
  });
  it("switching type replaces only the type and course tags, keeping the others in order", () => {
    expect(withType(["six-by-nico", "non-alcoholic", "cocktail 2"], "aperitif", 2)).toEqual(["six-by-nico", "non-alcoholic", "aperitif"]);
    expect(withType(["bitter", "aperitif"], "cocktail", 4)).toEqual(["bitter", "cocktail 4"]);
    expect(withType(["bitter", "aperitif"], "cocktail", null)).toEqual(["bitter"]);
    expect(otherTags(["six-by-nico", "Cocktail 1", "aperitif"])).toEqual(["six-by-nico"]);
  });
});

describe("menus", () => {
  it("a drink saved before menus could be several is on its one section", () => {
    expect(menusOf(drink({ section: "Guilty Pleasures" }))).toEqual(["Guilty Pleasures"]);
    expect(menusOf(drink({ section: "", menus: undefined }))).toEqual(["Classics"]);
    expect(menusOf(drink({ menus: ["A", "B", "A"] }))).toEqual(["A", "B"]);
  });
  it("normalize keeps section as the first menu and lists every menu", () => {
    const s = normalize({ ...initialState, cocktails: [drink({ section: "Old", menus: ["New", "Second"] })] });
    expect(s.cocktails[0]!.section).toBe("New");
    expect(s.sections).toEqual(expect.arrayContaining(["New", "Second"]));
  });
  it("the ingredients used on a venue's menus count a drink on any of its menus", () => {
    expect(menuIngredientNames([drink({ menus: ["A", "B"] })], ["B"])).toEqual(["Gin"]);
  });
});

describe("who serves a drink", () => {
  const at = (c: Cocktail) => venuesServing(c, venues).map((v) => v.id);
  it("with nothing new set, exactly as before: every venue with its menu", () => {
    expect(at(drink({ section: "Classics" }))).toEqual(["abz", "sw"]);
    // An existing aperitif with no restaurants chosen still goes by its menu.
    expect(at(drink({ section: "Guilty Pleasures", tags: ["aperitif"] }))).toEqual(["abz"]);
  });
  it("a cocktail on two menus is served wherever either is on, and listed under each", () => {
    const c = drink({ section: "Classics", menus: ["Classics", "Guilty Pleasures"] });
    expect(at(c)).toEqual(["abz", "sw"]);
    expect(sectionsAt(c, venues[0]!)).toEqual(["Classics", "Guilty Pleasures"]);
  });
  it("a cocktail limited to restaurants needs both its menu and the restaurant", () => {
    expect(at(drink({ brands: [SBN] }))).toEqual(["abz"]);
    expect(at(drink({ brands: [BEAT] }))).toEqual([]);
    expect(at(drink({ brands: [] }))).toEqual([]);
  });
  it("an aperitif chosen by restaurant is served at every venue of it, whatever its menus, under Aperitifs", () => {
    const c = drink({ tags: ["aperitif"], section: "Guilty Pleasures", brands: [SBN] });
    expect(at(c)).toEqual(["abz", "bel"]);
    expect(sectionsAt(c, venues[0]!)).toEqual(["Guilty Pleasures"]);
    expect(sectionsAt(c, venues[1]!)).toEqual([APERITIFS]);
  });
  it("a drink limited to restaurants isn't served where the organisation is unknown", () => {
    expect(servesAt(drink({ brands: [SBN] }), { menus: ["Classics"] })).toBe(false);
    expect(servesAt(drink({}), { menus: ["Classics"] })).toBe(true);
  });
  it("restaurants serving it come from their active venues", () => {
    expect(restaurantsServing(drink({ section: "Guilty Pleasures" }), restaurants, venues).map((r) => r.name)).toEqual(["Six by Nico"]);
  });
});

describe("checks before saving", () => {
  it("a cocktail needs a menu, and a restaurant list can't be empty", () => {
    expect(checkAssignments(drink({ section: "", menus: [] }), restaurants, venues).errors).toEqual(["Choose at least one menu for this cocktail."]);
    expect(checkAssignments(drink({ brands: [] }), restaurants, venues).errors).toEqual(["Choose at least one restaurant, or All restaurants."]);
    expect(checkAssignments(drink({ tags: ["aperitif"], section: "", menus: [], brands: [] }), restaurants, venues).errors).toEqual(["Choose the restaurants that serve this aperitif."]);
  });
  it("an aperitif needs no menu", () => {
    expect(checkAssignments(drink({ tags: ["aperitif"], section: "", menus: [], brands: [SBN] }), restaurants, venues)).toEqual({ errors: [], warnings: [] });
  });
  it("warns, without refusing, when a chosen restaurant has no venue with the menu on", () => {
    const r = checkAssignments(drink({ section: "Guilty Pleasures", brands: [SBN, BEAT] }), restaurants, venues);
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual(["No Beat 6 venue has the Guilty Pleasures menu switched on, so it won't show there yet. Turn a menu on for a venue on the Venues page."]);
  });
  it("warns when no venue serves it at all, and about a restaurant that no longer exists", () => {
    expect(checkAssignments(drink({ section: "Nowhere" }), restaurants, venues).warnings).toEqual(["No active venue serves this drink yet: none has its menu switched on."]);
    expect(checkAssignments(drink({ brands: ["gone"] }), restaurants, venues).warnings).toEqual(["One chosen restaurant no longer exists. It's kept until you remove it."]);
  });
});

describe("venue and customer views", () => {
  const bar = normalize({
    ...initialState,
    cocktails: [
      drink({ id: "both", name: "Both", section: "Classics", menus: ["Classics", "Guilty Pleasures"] }),
      drink({ id: "sbn-only", name: "SBN only", section: "Classics", brands: [SBN] }),
      drink({ id: "ape", name: "Ape", tags: ["aperitif"], section: "Other", brands: [SBN] }),
    ],
    sections: ["Classics", "Guilty Pleasures", "Other"],
  });
  it("a venue only gets drinks its restaurant may serve", () => {
    const ids = (org: string) => venueView(bar, ["Classics"], { id: "v", name: "V" }, { organisationId: org }).cocktails.map((c) => c.id);
    expect(ids(SBN)).toEqual(["both", "sbn-only", "ape"]);
    expect(ids(SOME)).toEqual(["both"]);
  });
  it("the QR menu lists aperitifs first and a two-menu drink under each menu", () => {
    const m = customerMenu(bar, ["Classics", "Guilty Pleasures"], SBN);
    expect(m.sections).toEqual([APERITIFS, "Classics", "Guilty Pleasures"]);
    expect(m.drinks.map((d) => `${d.section}:${d.id}`)).toEqual([`${APERITIFS}:ape`, "Classics:both", "Classics:sbn-only", "Guilty Pleasures:both"]);
    expect(JSON.stringify(m)).not.toMatch(/brands|org-/);
  });
  it("shows the price list's prices: each drink's own price per menu, a flat menu's one price, nothing unset", () => {
    const priced = normalize({
      ...bar,
      menu: [
        { cocktailId: "both", menu: "Classics", price: 11 }, { cocktailId: "both", menu: "Guilty Pleasures", price: 13.5 },
        { cocktailId: "ape", menu: "Other", price: 7 },
        { menu: "Guilty Pleasures", flat: true, price: 45 }, { menu: "Classics", flat: true, price: 99 },
      ],
    });
    const m = customerMenu(priced, ["Classics", "Guilty Pleasures"], SBN);
    const price = (key: string) => m.drinks.find((d) => `${d.section}:${d.id}` === key)!.price;
    expect(price("Classics:both")).toBe(11);
    expect(price("Classics:sbn-only")).toBeNull();
    // Guilty Pleasures is one menu price, so its drinks show none of their own.
    expect(price("Guilty Pleasures:both")).toBeNull();
    // An aperitif on none of this venue's menus is priced from its own menu.
    expect(price(`${APERITIFS}:ape`)).toBe(7);
    // Classics is always priced per drink, whatever is stored.
    expect(m.menuPrices).toEqual({ "Guilty Pleasures": 45 });
    expect(m.currency).toBe(priced.currency);
  });
  it("an aperitif on one of the venue's menus is listed and priced in that menu, not a separate Aperitifs menu", () => {
    const placed = normalize({ ...bar, menu: [{ cocktailId: "ape", menu: "Other", price: 7 }] });
    const m = customerMenu(placed, ["Classics", "Other"], SBN);
    expect(m.sections).not.toContain(APERITIFS);
    expect(m.drinks.filter((d) => d.id === "ape").map((d) => [d.section, d.course, d.price])).toEqual([["Other", "Aperitif", 7]]);
  });
});

import { menuOrder } from "@/lib/cocktails";
describe("menu order", () => {
  const names = (xs: Cocktail[]) => menuOrder(xs, ["Classics"]).map((c) => c.name);
  it("aperitifs first, then numbered cocktails in ascending numerical order, then the rest", () => {
    const xs = [
      drink({ name: "Ten", tags: ["cocktail 10"] }), drink({ name: "None" }), drink({ name: "Two", tags: ["cocktail 2"] }),
      drink({ name: "Ape", tags: ["aperitif"] }), drink({ name: "One", tags: ["Cocktail 1"] }),
    ];
    expect(names(xs)).toEqual(["Ape", "One", "Two", "Ten", "None"]);
  });
  it("a drink tagged both aperitif and a number counts as an aperitif", () => {
    expect(names([drink({ name: "One", tags: ["cocktail 1"] }), drink({ name: "Both", tags: ["cocktail 1", "aperitif"] })])).toEqual(["Both", "One"]);
  });
});
