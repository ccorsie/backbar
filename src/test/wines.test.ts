import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { initialState, normalize, type State } from "@/lib/store";
import { customerMenu, snapshotBasket, venueView } from "@/lib/venue";
import { ALL_LOCATIONS, cheatSheet, courseGroups, isArchived, poursAt, readText, trainingOf, pouredSummary, wineCourses, wineLabel, wineLocations, wineAnchor, wineToMarkdown, type Wine } from "@/lib/wines";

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

const xmas = (JSON.parse(readFileSync("supabase/seed/six-by-nico-christmas-carol-wines.json", "utf8")) as { wines: Wine[] }).wines;
const XMAS = "A Christmas Carol";
const xfind = (name: string) => xmas.find((w) => w.name === name)!;

describe("Christmas Carol wine seed matches the 2026 training pack", () => {
  it("holds the eight wines, one per course pairing, with nothing invented", () => {
    expect(xmas).toHaveLength(8);
    expect(new Set(xmas.map((w) => w.id)).size).toBe(8);
    for (const w of xmas) {
      expect(w).toMatchObject({ section: XMAS, tags: ["six-by-nico"], abv: null, price: null, bottleMl: null });
      expect(w.pairings).toHaveLength(1);
    }
    expect(wineCourses(xmas).map((c) => c.course)).toEqual(["02", "03", "04", "05", "06"]);
  });
  it("splits courses 03 and 06 by site as the pack does, and pours the rest everywhere", () => {
    const north = ["Edinburgh", "Merchant City", "Aberdeen"];
    const mid = ["Birmingham", "Leeds", "Deansgate", "Bristol", "Cardiff"];
    const south = ["Canary Wharf", "Fitzrovia", "Oxford"];
    expect(xfind("White Zinfandel").pairings[0]!.locations).toEqual(north);
    expect(xfind("Zweigelt 'Haus & Hof'").pairings[0]!.locations).toEqual(mid);
    expect(xfind("Beaujolais AOP").pairings[0]!.locations).toEqual(south);
    expect(xfind("Lambrusco Dolce").pairings[0]!.locations).toEqual(north);
    expect(xfind("Brachetto d'Acqui 'Il Furetto'").pairings[0]!.locations).toEqual([...mid, ...south]);
    for (const n of ["Gavi DOCG 'Aureliana'", "Fiano 'Corridore'", "Murets de Mez"]) expect(xfind(n).pairings[0]!.locations).toEqual([ALL_LOCATIONS]);
  });
  it("gives the Zweigelt its own id, apart from the AMM Grüner Veltliner 'Haus & Hof'", () => {
    expect(xfind("Zweigelt 'Haus & Hof'").id).not.toBe(find("Grüner Veltliner 'Haus & Hof'", "Hannes Reeh").id);
    expect(xmas.some((w) => wines.some((a) => a.id === w.id))).toBe(false);
  });
});

describe("archived wines", () => {
  const stamp = "2026-11-17T00:00:00.000Z";
  const both: State = normalize({ ...initialState, wines: [...wines.map((w) => ({ ...w, archivedAt: stamp })), ...xmas], sections: ["Classics", "American Murder Mystery", XMAS] });
  it("isArchived reads the flag", () => {
    expect(isArchived({ archivedAt: stamp })).toBe(true);
    expect(isArchived({ archivedAt: null })).toBe(false);
    expect(isArchived({})).toBe(false);
  });
  it("stay in the bar's own list, and their menu stays in the menu list", () => {
    expect(both.wines).toHaveLength(19);
    expect(both.sections).toContain("American Murder Mystery");
  });
  it("leave every venue's view even with their menu switched on", () => {
    expect(venueView(both, ["American Murder Mystery"]).wines).toHaveLength(0);
    expect(venueView(both, ["American Murder Mystery", XMAS], { id: "v", name: "Six by Nico Leeds" }).wines.filter((w) => !w.elsewhere).map((w) => w.name).sort())
      .toEqual(["Brachetto d'Acqui 'Il Furetto'", "Fiano 'Corridore'", "Gavi DOCG 'Aureliana'", "Murets de Mez", "Zweigelt 'Haus & Hof'"]);
  });
  it("can't be requested from the basket", () => {
    const view = venueView(both, ["American Murder Mystery"]);
    expect(() => snapshotBasket(view, [{ kind: "wine", id: find("Cava", "Bocchoris").id, qty: 1 }])).toThrow(/no longer on your menu/);
  });
});

describe("Christmas Carol training details", () => {
  const training = (name: string) => xfind(name).pairings[0]!.training!;
  it("every wine has the summary, At table and all six details from its page", () => {
    for (const w of xmas) {
      const t = trainingOf(w.pairings[0]!);
      expect(t.summary, w.name).toBeTruthy();
      expect(t.atTable, w.name).toBeTruthy();
      expect(t.details.map((d) => d.label), w.name).toEqual(["Where", "Who", "Grape", "How it's made", "Taste", "Why it matches"]);
    }
  });
  it("keeps the pack's bullets and paragraphs", () => {
    expect(training("Fiano 'Corridore'").whyItMatches).toEqual([
      "The dish has three important elements for the pairing:",
      ["Ling brings delicate roasted fish flavour.", "Salted lemon brings acidity and citrus.", "Hazelnut espuma brings richness and texture."],
      "Fiano sits comfortably between these elements. Its freshness works with the lemon, while its texture gives enough weight for the roasted fish and hazelnut.",
    ]);
    expect(training("Zweigelt 'Haus & Hof'").whyItMatches).toHaveLength(2);
  });
  it("joins wrapped lines without bleeding across columns", () => {
    expect(training("Zweigelt 'Haus & Hof'").atTable).toMatch(/^This is a juicy Austrian red made from Zweigelt\. It's fresh and fruit-driven, with/);
    expect(training("Zweigelt 'Haus & Hof'").atTable).toMatch(/keep the rich chicken liver parfait balanced\.$/);
    expect(training("Gavi DOCG 'Aureliana'").where).toEqual(["Piemonte, Northern Italy"]);
    const all = JSON.stringify(xmas);
    expect(all).not.toMatch(/Where:|Who:|Grape:|At table:|COURSE \d|CHRISTMAS CAROL/);
  });
  it("drops only the stray citation fragments, and keeps figures in the text", () => {
    expect(JSON.stringify(xmas)).not.toMatch(/MMedici|Vvitecolte/);
    expect(training("Brachetto d'Acqui 'Il Furetto'").taste).toEqual(["Light, sweet and aromatic, with strawberry, fresh red fruit and pink-flower character. It is typically around 6% ABV."]);
    expect(xfind("Brachetto d'Acqui 'Il Furetto'").abv).toBeNull();
    expect(training("White Zinfandel").summary).toMatch(/^bright, fruity Californian rosé/);
  });
  it("a wine without training (AMM) shows nothing extra", () => {
    expect(trainingOf(find("Cava", "Bocchoris").pairings[0]!)).toEqual({ summary: undefined, atTable: undefined, details: [], any: false });
  });
  it("readText keeps only non-empty paragraphs and bullet lists", () => {
    expect(readText(" one ")).toEqual(["one"]);
    expect(readText(["a", "", ["b", " ", 3], [], 7, null])).toEqual(["a", ["b"]]);
    expect(readText({ x: 1 })).toEqual([]);
  });
});

describe("wines by course", () => {
  it("orders courses by number and puts the viewer's site first", () => {
    const g = courseGroups(xmas, "Leeds");
    expect(g.map((c) => c.course)).toEqual(["02", "03", "04", "05", "06"]);
    const c3 = g[1]!;
    expect(c3.dish).toBe("Chicken Liver Parfait, Cherry, Amaretto, Toasted Almond Crème & Chervil");
    expect(c3.entries.map((e) => [e.wine.name, e.here])).toEqual([["Zweigelt 'Haus & Hof'", true], ["White Zinfandel", false], ["Beaujolais AOP", false]]);
    expect(g[4]!.entries.map((e) => [e.wine.name, e.here])).toEqual([["Brachetto d'Acqui 'Il Furetto'", true], ["Lambrusco Dolce", false]]);
    expect(g[0]!.entries[0]!.here).toBe(true); // All locations
  });
  it("has no viewer's site for head office on the whole bar", () => {
    expect(courseGroups(xmas).flatMap((c) => c.entries.map((e) => e.here))).toEqual(Array(8).fill(null));
  });
});

describe("other sites' wines at a venue", () => {
  const bar2: State = normalize({ ...initialState, wines: xmas, sections: ["Classics", XMAS] });
  const leeds = venueView(bar2, [XMAS], { id: "v", name: "Six by Nico Leeds" });
  it("come marked elsewhere, the venue's own don't", () => {
    expect(leeds.wines).toHaveLength(8);
    expect(leeds.wines.filter((w) => w.elsewhere).map((w) => w.name).sort()).toEqual(["Beaujolais AOP", "Lambrusco Dolce", "White Zinfandel"]);
    expect(courseGroups(leeds.wines, "Leeds")[1]!.entries.map((e) => e.here)).toEqual([true, false, false]);
  });
  it("can't be requested from the basket", () => {
    expect(() => snapshotBasket(leeds, [{ kind: "wine", id: xfind("White Zinfandel").id, qty: 1 }])).toThrow(/no longer on your menu/);
    expect(snapshotBasket(leeds, [{ kind: "wine", id: xfind("Zweigelt 'Haus & Hof'").id, qty: 2 }])[0]).toMatchObject({ name: "Zweigelt 'Haus & Hof', Hannes Reeh", qty: 2 });
  });
  it("an elsewhere mark sent back in the bar is never trusted", () => {
    const marked = normalize({ ...initialState, wines: xmas.map((w) => ({ ...w, elsewhere: true })), sections: [XMAS] });
    expect(venueView(marked, [XMAS], { id: "v", name: "Six by Nico Leeds" }).wines.filter((w) => !w.elsewhere)).toHaveLength(5);
  });
  it("the guest QR menu carries no training text", () => {
    const json = JSON.stringify(customerMenu(bar2, [XMAS]));
    for (const w of xmas) {
      const t = w.pairings[0]!.training!;
      expect(json).not.toContain(t.atTable!.slice(0, 40));
      expect(json).not.toContain(t.summary!.slice(0, 40));
    }
    expect(json).not.toMatch(/sbn-wine|atTable|whyItMatches|training/);
  });
});

describe("Christmas Carol bottle photos and cheat sheet", () => {
  it("every wine has its own photo in storage's wines/ folder, and the file is in the seed", () => {
    for (const w of xmas) {
      expect(w.image, w.name).toBe(`wines/${w.id}.webp`);
      expect(existsSync(`supabase/seed/wine-images/${w.id}.webp`), w.name).toBe(true);
    }
    expect(new Set(xmas.map((w) => w.image)).size).toBe(8);
  });
  it("lists the cheat sheet in course order, the pack's order within a course, each jumping to its card", () => {
    const sheet = cheatSheet(xmas);
    expect(sheet.map((e) => [e.course, e.wine.name])).toEqual([
      ["02", "Gavi DOCG 'Aureliana'"], ["03", "White Zinfandel"], ["03", "Zweigelt 'Haus & Hof'"], ["03", "Beaujolais AOP"],
      ["04", "Fiano 'Corridore'"], ["05", "Murets de Mez"], ["06", "Lambrusco Dolce"], ["06", "Brachetto d'Acqui 'Il Furetto'"],
    ]);
    for (const e of sheet) {
      expect(e.anchor).toBe(wineAnchor(e.wine.id, e.course));
      expect(e.summary).toBe(e.wine.pairings[0]!.training!.summary);
    }
  });
  it("leaves out wines with no summary (AMM)", () => {
    expect(cheatSheet(wines)).toEqual([]);
  });
  it("the guest QR menu carries no wine photo or cheat sheet text", () => {
    const json = JSON.stringify(customerMenu(normalize({ ...initialState, wines: xmas, sections: ["Classics", XMAS] }), [XMAS]));
    expect(json).not.toMatch(/wines\/sbn-wine|wine-images/);
    for (const e of cheatSheet(xmas)) expect(json).not.toContain(e.summary.slice(0, 40));
  });
});
