import { describe, expect, it } from "vitest";
import { initialState, missingFor, costOf } from "@/lib/store";

const negroni = initialState.cocktails.find((c) => c.id === "negroni")!;
const oldFashioned = initialState.cocktails.find((c) => c.id === "old-fashioned")!;

describe("bar rules", () => {
  it("a cocktail is makeable when every required ingredient is on the shelf", () => {
    expect(missingFor(negroni, { ...initialState, shelf: ["Gin", "Campari", "Sweet Vermouth"] })).toEqual([]);
  });
  it("optional ingredients never count as missing", () => {
    expect(missingFor(oldFashioned, { ...initialState, shelf: ["Bourbon", "Simple Syrup", "Angostura Bitters"] })).toEqual([]);
  });
  it("a substitute on the shelf covers the ingredient", () => {
    expect(missingFor(oldFashioned, { ...initialState, shelf: ["Rye Whiskey", "Simple Syrup", "Angostura Bitters"] })).toEqual([]);
  });
  it("cost comes from bottle price per ml", () => {
    // 30ml gin @28/700 + 30ml campari @20/700 + 30ml vermouth @15/750
    expect(costOf(negroni, initialState)).toBeCloseTo(1.2 + 0.857 + 0.6, 2);
  });
});

import { normalize } from "@/lib/store";
describe("menus", () => {
  it("recipes without a menu are put in Classics", () => {
    const s = normalize({ cocktails: [{ ...negroni, section: undefined }] } as never);
    expect(s.cocktails[0]!.section).toBe("Classics");
    expect(s.sections).toContain("Classics");
  });
});
