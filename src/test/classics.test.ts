import { describe, expect, it } from "vitest";
import { classicsRequestBlock, onClassicsAt, sortClassicsRequests } from "@/lib/classics";
import type { Cocktail } from "@/lib/cocktails";
import { initialState, normalize, toDocument } from "@/lib/store";
import { customerMenu, venueRemoval, venueView } from "@/lib/venue";
import { addHere, NO_EDITS, type VenueMenuEdits } from "@/lib/venue-menu";

const drink = (p: Partial<Cocktail>): Cocktail => ({ id: "d", name: "D", glass: "Rocks", method: "Stir", tags: [], ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "", section: "Classics", ...p });
const negroni = drink({ id: "negroni", name: "Negroni", section: "Classics" });
const pancake = drink({ id: "pancake", name: "Blueberry Pancake", section: "Guilty Pleasures", brands: ["org-sbn"] });
const scrooge = drink({ id: "scrooge", name: "S-Pear Scrooge", section: "A Christmas Carol" });
const bar = normalize({ ...initialState, cocktails: [negroni, pancake, scrooge], sections: ["Classics", "Guilty Pleasures", "A Christmas Carol"] });
const venue = (edits: VenueMenuEdits = NO_EDITS) => ({ menus: ["Classics"], organisationId: "org-sbn", edits });

describe("asking for a drink on Classics", () => {
  it("only a drink not already listed on this venue's Classics, at a venue with Classics on, and not already asked for", () => {
    expect(classicsRequestBlock(scrooge, venue(), [])).toBeNull();
    expect(classicsRequestBlock(negroni, venue(), [])).toBe("Already on your Classics menu.");
    expect(classicsRequestBlock(scrooge, { ...venue(), menus: ["Guilty Pleasures"] }, [])).toMatch(/doesn't have the Classics menu switched on/);
    expect(classicsRequestBlock(scrooge, venue(), [{ cocktailId: "scrooge", status: "pending" }])).toMatch(/Already requested/);
    // A rejected request doesn't stop asking again.
    expect(classicsRequestBlock(scrooge, venue(), [{ cocktailId: "scrooge", status: "rejected" }])).toBeNull();
  });
  it("a drink taken off this venue's Classics can be asked for again", () => {
    const removed = { removed: [{ cocktailId: "negroni", menu: "Classics" }], added: [] };
    expect(onClassicsAt(negroni, venue(removed))).toBe(false);
    expect(classicsRequestBlock(negroni, venue(removed), [])).toBeNull();
  });
  it("lists pending requests first, oldest on top, then decided ones newest first", () => {
    const rows = [
      { id: "a", status: "approved" as const, createdAt: "2026-11-01", reviewedAt: "2026-11-02" },
      { id: "b", status: "pending" as const, createdAt: "2026-11-05", reviewedAt: null },
      { id: "c", status: "pending" as const, createdAt: "2026-11-03", reviewedAt: null },
      { id: "d", status: "rejected" as const, createdAt: "2026-11-01", reviewedAt: "2026-11-04" },
    ];
    expect(sortClassicsRequests(rows).map((r) => r.id)).toEqual(["c", "b", "d", "a"]);
  });
});

describe("approval changes that venue only", () => {
  // What review_classics_request writes: the same edit as Venues -> Edit Menu (addHere), on Classics.
  const approved = addHere(NO_EDITS, { cocktailId: "scrooge", menu: "Classics" }, scrooge, venue());
  it("the drink is on that venue's Classics and its QR menu", () => {
    expect(approved.added).toEqual([{ cocktailId: "scrooge", menu: "Classics" }]);
    const qr = customerMenu(bar, ["Classics"], "org-sbn", approved);
    expect(qr.drinks.filter((d) => d.section === "Classics").map((d) => d.name)).toEqual(expect.arrayContaining(["Negroni", "S-Pear Scrooge"]));
  });
  it("another venue's QR menu and the bar's own list are untouched", () => {
    expect(customerMenu(bar, ["Classics"], "org-sbn", NO_EDITS).drinks.map((d) => d.name)).not.toContain("S-Pear Scrooge");
    expect(bar.cocktails.find((c) => c.id === "scrooge")!.section).toBe("A Christmas Carol");
  });
});

describe("every venue's cocktail list is the bar's whole list", () => {
  const v = venueView(bar, ["Classics"], { id: "v1", name: "Six by Nico Aberdeen" }, { organisationId: "org-beat" });
  it("menus stay what the venue serves, and the library has every drink, live from the bar", () => {
    expect(v.cocktails.map((c) => c.id)).toEqual(["negroni"]);
    expect(v.library!.map((c) => c.id)).toEqual(["negroni", "pancake", "scrooge"]);
  });
  it("a drink the Super Admin adds is in every venue's list, and one deleted is gone from all of them", () => {
    const added = normalize({ ...bar, cocktails: [...bar.cocktails, drink({ id: "new", name: "New", section: "Guilty Pleasures" })] });
    const deleted = normalize({ ...bar, cocktails: bar.cocktails.filter((c) => c.id !== "scrooge") });
    for (const org of ["org-sbn", "org-beat"]) {
      expect(venueView(added, [], undefined, { organisationId: org }).library!.map((c) => c.id)).toContain("new");
      expect(venueView(deleted, ["Classics"], undefined, { organisationId: org }).library!.map((c) => c.id)).not.toContain("scrooge");
    }
  });
  it("the library carries no restaurant limits, and the QR menu never gets it", () => {
    expect(v.library!.some((c) => "brands" in c)).toBe(false);
    expect(JSON.stringify(customerMenu(bar, ["Classics"], "org-sbn"))).not.toMatch(/library|Pancake|Scrooge/);
  });
  it("the library is never saved into the bar", () => {
    expect(toDocument({ ...v, library: v.library })).not.toHaveProperty("library");
  });
});

describe("history is kept", () => {
  it("a venue with any Classics request is archived, not deleted", () => {
    expect(venueRemoval({ requests: 0, stockRequests: 0, inventory: 0, compliance: 0, classics: 1 })).toBe("archive");
    expect(venueRemoval({ requests: 0, stockRequests: 0, inventory: 0, compliance: 0, classics: 0 })).toBe("delete");
  });
  it("deleting a drink keeps its price list entries", () => {
    const priced = normalize({ ...bar, menu: [{ cocktailId: "scrooge", menu: "A Christmas Carol", price: 12 }] });
    const after = normalize({ ...priced, cocktails: priced.cocktails.filter((c) => c.id !== "scrooge") });
    expect(after.menu).toEqual([{ cocktailId: "scrooge", menu: "A Christmas Carol", price: 12 }]);
  });
});
