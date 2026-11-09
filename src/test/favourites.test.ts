import { describe, expect, it } from "vitest";
import type { Cocktail } from "@/lib/cocktails";
import { byVenue, cleanFavourite, favouriteCocktail, favouriteMenus, favouritePhotoFolder, FAVOURITES_MENU, isFavouritePhotoPath, readRecipe, withFavourites, type Favourite } from "@/lib/favourites";
import { initialState, normalize } from "@/lib/store";
import { customerMenu, venueView } from "@/lib/venue";

const recipe = { glass: "Coupe", method: "Shake", garnish: "Lemon twist", steps: "Shake hard", ingredients: [{ name: "Gin", amount: 50, unit: "ml" as const }, { name: "Lime Juice", amount: 20, unit: "ml" as const }] };
const fav = (p: Partial<Favourite>): Favourite => ({
  id: "f1", venueId: "abz", venueName: "Six by Nico Aberdeen", name: "Bramble Twist", createdBy: "Sam", createdByTitle: "Head Bartender", recipe, note: null, status: "approved",
  requesterEmail: "m@sbn.test", requesterRole: "venue_manager", createdAt: "2026-11-09T10:00:00Z", reviewerEmail: "hq@sbn.test", reviewedAt: "2026-11-09T11:00:00Z", reviewNote: null, addedDirectly: false, photoPath: null, updatedAt: null, updaterEmail: null, removedAt: null, removerEmail: null, ...p,
});
const negroni: Cocktail = { id: "negroni", name: "Negroni", glass: "Rocks", method: "Stir", tags: [], ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "", section: "Classics" };
const bar = normalize({ ...initialState, cocktails: [negroni], sections: ["Classics"] });

describe("submitting", () => {
  it("tidies the form and drops blank ingredient rows", () => {
    const c = cleanFavourite({ name: "  Bramble   Twist ", createdBy: " Sam ", createdByTitle: " Head  Bartender ", note: "", recipe: { ...recipe, ingredients: [...recipe.ingredients, { name: " ", amount: 5, unit: "ml" }, { name: "Soda", amount: 99, unit: "top" }] } });
    expect(c.name).toBe("Bramble Twist");
    expect(c.createdBy).toBe("Sam");
    expect(c.createdByTitle).toBe("Head Bartender");
    expect(c.recipe.ingredients).toEqual([...recipe.ingredients, { name: "Soda", amount: 0, unit: "top" }]);
    expect(c).not.toHaveProperty("note");
  });
  it("needs a name, a creator name and title, and an ingredient, and sane amounts and units", () => {
    const t = { createdByTitle: "Bartender" };
    expect(() => cleanFavourite({ name: "", createdBy: "Sam", ...t, recipe })).toThrow("Cocktail name is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "", ...t, recipe })).toThrow("The name of the bartender who created it is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", recipe })).toThrow("Their title is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", createdByTitle: "   ", recipe })).toThrow("Their title is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", createdByTitle: "x".repeat(101), recipe })).toThrow(/100/);
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", ...t, recipe: { ...recipe, ingredients: [] } })).toThrow("Add at least one ingredient.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", ...t, recipe: { ...recipe, ingredients: [{ name: "Gin", amount: -1, unit: "ml" }] } })).toThrow(/amount/);
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", ...t, recipe: { ...recipe, ingredients: [{ name: "Gin", amount: 1, unit: "gallon" }] } })).toThrow(/unit/);
    expect(() => cleanFavourite({ name: "x".repeat(201), createdBy: "Sam", ...t, recipe })).toThrow(/200/);
  });
  it("reads a damaged stored recipe without breaking", () => {
    expect(readRecipe(null)).toEqual({ glass: "", method: "", garnish: "", steps: "", ingredients: [] });
    expect(readRecipe({ ingredients: [{ name: "Gin", amount: "x", unit: "weird" }, { amount: 3 }] }).ingredients).toEqual([{ name: "Gin", amount: 0, unit: "tbc" }]);
  });
});

describe("a venue's favourites are its own Bartenders' Favourites section", () => {
  // What venues.server.ts does for one venue: its favourites join its drinks and its menus (withFavourites, favouriteMenus).
  const at = (favs: Favourite[], menus: string[]) => customerMenu(withFavourites(bar, favs), favouriteMenus(menus, favs), "org-sbn");
  it("becomes a drink in that section, credited to its creator, with an id that can't clash", () => {
    expect(favouriteCocktail(fav({}))).toMatchObject({ id: "fav-f1", name: "Bramble Twist", section: FAVOURITES_MENU, garnish: "Lemon twist", creator: { name: "Sam", title: "Head Bartender" }, source: "Bartenders' Favourite. Created by Sam · Head Bartender" });
  });
  it("a deleted entry is out of the venue's drinks and QR menu", () => {
    const s = withFavourites(bar, [fav({ status: "removed", removedAt: "2026-11-09T12:00:00Z" })]);
    expect(s).toBe(bar);
    expect(favouriteMenus(["Classics"], [fav({ status: "removed" })])).toEqual(["Classics"]);
  });
  it("only approved ones join the venue's drinks, and the section only exists once there is one", () => {
    const s = withFavourites(bar, [fav({}), fav({ id: "f2", name: "Waiting", status: "pending" }), fav({ id: "f3", name: "No", status: "rejected" })]);
    expect(s.cocktails.map((c) => c.name)).toEqual(["Negroni", "Bramble Twist"]);
    expect(s.sections).toEqual(["Classics", FAVOURITES_MENU]);
    expect(withFavourites(bar, [fav({ status: "pending" })])).toBe(bar);
    expect(favouriteMenus(["Classics"], [fav({ status: "rejected" })])).toEqual(["Classics"]);
    expect(bar.cocktails.map((c) => c.name)).toEqual(["Negroni"]);
  });
  it("the QR menu lists it in its own section after the venue's menus; another venue's QR menu doesn't", () => {
    const m = at([fav({}), fav({ id: "f9", name: "Added By HQ", addedDirectly: true })], ["Classics"]);
    expect(m.sections).toEqual(["Classics", FAVOURITES_MENU]);
    expect(m.drinks.filter((d) => d.section === FAVOURITES_MENU).map((d) => d.name)).toEqual(["Bramble Twist", "Added By HQ"]);
    expect(m.drinks.filter((d) => d.section === "Classics").map((d) => d.name)).toEqual(["Negroni"]);
    // The attribution goes with the favourites only.
    expect(m.drinks.map((d) => d.creator)).toEqual([null, { name: "Sam", title: "Head Bartender" }, { name: "Sam", title: "Head Bartender" }]);
    expect(customerMenu(bar, ["Classics"], "org-sbn").drinks.map((d) => d.id)).not.toContain("fav-f1");
  });
  it("shows whichever menus the venue has switched on, even none", () => {
    expect(at([fav({})], []).drinks.map((d) => [d.section, d.name])).toEqual([[FAVOURITES_MENU, "Bramble Twist"]]);
  });
  it("its staff screens list it too, under the same section", () => {
    const v = venueView(withFavourites(bar, [fav({})]), favouriteMenus(["Classics"], [fav({})]), undefined, { organisationId: "org-sbn" });
    expect(v.cocktails.find((c) => c.id === "fav-f1")?.section).toBe(FAVOURITES_MENU);
    expect(v.sections).toEqual(["Classics", FAVOURITES_MENU]);
  });
});

describe("each venue's entry has its own photo", () => {
  const ABZ = "11111111-1111-4111-8111-111111111111", SW = "22222222-2222-4222-8222-222222222222";
  const photo = `favourites/${ABZ}/3f2b6c1e-0a4d-4c8e-9b7a-5d6e7f8a9b0c.webp`;
  it("is stored in that venue's own folder, and only a path there is accepted for it", () => {
    expect(favouritePhotoFolder(ABZ)).toBe(`favourites/${ABZ}`);
    expect(isFavouritePhotoPath(photo, ABZ)).toBe(true);
    expect(isFavouritePhotoPath(photo, SW)).toBe(false);
    expect(isFavouritePhotoPath(`cocktails/abc.webp`)).toBe(false);
    expect(isFavouritePhotoPath(`favourites/${ABZ}/../x.webp`)).toBe(false);
    expect(isFavouritePhotoPath(`favourites/${ABZ}/x.png`)).toBe(false);
  });
  it("goes with the drink to that venue's QR menu; the same cocktail at another venue keeps its own (or none)", () => {
    const withPhoto = customerMenu(withFavourites(bar, [fav({ photoPath: photo })]), favouriteMenus(["Classics"], [fav({})]), "org-sbn");
    expect(withPhoto.drinks.find((d) => d.id === "fav-f1")?.image).toBe(photo);
    const otherVenue = customerMenu(withFavourites(bar, [fav({ id: "f7", venueId: "sw" })]), favouriteMenus(["Classics"], [fav({})]), "org-sbn");
    expect(otherVenue.drinks.find((d) => d.name === "Bramble Twist")?.image).toBeUndefined();
  });
  it("a drink with no photo has none", () => {
    expect(favouriteCocktail(fav({}))).not.toHaveProperty("image");
  });
});

describe("the review page groups by venue", () => {
  it("lists every venue in name order, each with its own submissions, waiting first", () => {
    const venues = [{ id: "two", name: "Somewhere Byres Road" }, { id: "abz", name: "Six by Nico Aberdeen" }];
    const rows = [fav({ id: "a", status: "approved" }), fav({ id: "b", status: "pending", createdAt: "2026-11-09T12:00:00Z", reviewedAt: null }), fav({ id: "c", venueId: "x" })];
    expect(byVenue(venues, rows).map((g) => [g.venue.name, g.rows.map((r) => r.id)])).toEqual([["Six by Nico Aberdeen", ["b", "a"]], ["Somewhere Byres Road", []]]);
    // Deleted ones go last.
    const withDeleted = [...rows, fav({ id: "d", status: "removed", removedAt: "2026-11-09T13:00:00Z" })];
    expect(byVenue(venues, withDeleted)[0]!.rows.map((r) => r.id)).toEqual(["b", "a", "d"]);
  });
});
