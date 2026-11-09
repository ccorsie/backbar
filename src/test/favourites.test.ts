import { describe, expect, it } from "vitest";
import type { Cocktail } from "@/lib/cocktails";
import { byVenue, cleanFavourite, favouriteCocktail, readRecipe, withFavourites, type Favourite } from "@/lib/favourites";
import { initialState, normalize } from "@/lib/store";
import { customerMenu, venueView } from "@/lib/venue";

const recipe = { glass: "Coupe", method: "Shake", garnish: "Lemon twist", steps: "Shake hard", ingredients: [{ name: "Gin", amount: 50, unit: "ml" as const }, { name: "Lime Juice", amount: 20, unit: "ml" as const }] };
const fav = (p: Partial<Favourite>): Favourite => ({
  id: "f1", venueId: "abz", venueName: "Six by Nico Aberdeen", name: "Bramble Twist", createdBy: "Sam", recipe, note: null, status: "approved",
  requesterEmail: "m@sbn.test", requesterRole: "venue_manager", createdAt: "2026-11-09T10:00:00Z", reviewerEmail: "hq@sbn.test", reviewedAt: "2026-11-09T11:00:00Z", reviewNote: null, ...p,
});
const negroni: Cocktail = { id: "negroni", name: "Negroni", glass: "Rocks", method: "Stir", tags: [], ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "", section: "Classics" };
const bar = normalize({ ...initialState, cocktails: [negroni], sections: ["Classics"] });

describe("submitting", () => {
  it("tidies the form and drops blank ingredient rows", () => {
    const c = cleanFavourite({ name: "  Bramble   Twist ", createdBy: " Sam ", note: "", recipe: { ...recipe, ingredients: [...recipe.ingredients, { name: " ", amount: 5, unit: "ml" }, { name: "Soda", amount: 99, unit: "top" }] } });
    expect(c.name).toBe("Bramble Twist");
    expect(c.createdBy).toBe("Sam");
    expect(c.recipe.ingredients).toEqual([...recipe.ingredients, { name: "Soda", amount: 0, unit: "top" }]);
    expect(c).not.toHaveProperty("note");
  });
  it("needs a name, a creator and an ingredient, and sane amounts and units", () => {
    expect(() => cleanFavourite({ name: "", createdBy: "Sam", recipe })).toThrow("Cocktail name is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "", recipe })).toThrow("Created by is needed.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", recipe: { ...recipe, ingredients: [] } })).toThrow("Add at least one ingredient.");
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", recipe: { ...recipe, ingredients: [{ name: "Gin", amount: -1, unit: "ml" }] } })).toThrow(/amount/);
    expect(() => cleanFavourite({ name: "X", createdBy: "Sam", recipe: { ...recipe, ingredients: [{ name: "Gin", amount: 1, unit: "gallon" }] } })).toThrow(/unit/);
    expect(() => cleanFavourite({ name: "x".repeat(201), createdBy: "Sam", recipe })).toThrow(/200/);
  });
  it("reads a damaged stored recipe without breaking", () => {
    expect(readRecipe(null)).toEqual({ glass: "", method: "", garnish: "", steps: "", ingredients: [] });
    expect(readRecipe({ ingredients: [{ name: "Gin", amount: "x", unit: "weird" }, { amount: 3 }] }).ingredients).toEqual([{ name: "Gin", amount: 0, unit: "tbc" }]);
  });
});

describe("an approved favourite is on its own venue's Classics only", () => {
  it("becomes a Classics drink credited to its creator, with an id that can't clash", () => {
    expect(favouriteCocktail(fav({}))).toMatchObject({ id: "fav-f1", name: "Bramble Twist", section: "Classics", garnish: "Lemon twist", source: "Bartenders' Favourite, created by Sam" });
  });
  it("only approved ones join the venue's drinks", () => {
    const s = withFavourites(bar, [fav({}), fav({ id: "f2", name: "Waiting", status: "pending" }), fav({ id: "f3", name: "No", status: "rejected" })]);
    expect(s.cocktails.map((c) => c.name)).toEqual(["Negroni", "Bramble Twist"]);
    expect(bar.cocktails.map((c) => c.name)).toEqual(["Negroni"]);
  });
  it("its venue's staff view and QR menu list it on Classics; another venue's don't", () => {
    const own = withFavourites(bar, [fav({})]);
    expect(venueView(own, ["Classics"], undefined, { organisationId: "org-sbn" }).cocktails.map((c) => c.id)).toContain("fav-f1");
    expect(customerMenu(own, ["Classics"], "org-sbn").drinks.find((d) => d.id === "fav-f1")?.section).toBe("Classics");
    expect(customerMenu(bar, ["Classics"], "org-sbn").drinks.map((d) => d.id)).not.toContain("fav-f1");
  });
  it("needs Classics switched on at the venue to show", () => {
    expect(customerMenu(withFavourites(bar, [fav({})]), ["Guilty Pleasures"], "org-sbn").drinks).toEqual([]);
  });
});

describe("the review page groups by venue", () => {
  it("lists every venue in name order, each with its own submissions, waiting first", () => {
    const venues = [{ id: "two", name: "Somewhere Byres Road" }, { id: "abz", name: "Six by Nico Aberdeen" }];
    const rows = [fav({ id: "a", status: "approved" }), fav({ id: "b", status: "pending", createdAt: "2026-11-09T12:00:00Z", reviewedAt: null }), fav({ id: "c", venueId: "x" })];
    expect(byVenue(venues, rows).map((g) => [g.venue.name, g.rows.map((r) => r.id)])).toEqual([["Six by Nico Aberdeen", ["b", "a"]], ["Somewhere Byres Road", []]]);
  });
});
