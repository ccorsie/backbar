import { describe, expect, it } from "vitest";

import { stockValue } from "@/lib/stock";
import { byIngredient, CONFLICT_MESSAGE, DENIED_MESSAGE, holdersByName, holdingLabel, isConflict, isLow, mapInventoryError, menuIngredientNames, missingAction, missingFromCatalogue, parseScope, scopeParam, requestItemProblem, summarise, validateRequestStockItem, type OverviewRow } from "@/lib/inventory";

const ID = "3f2c1d4e-1111-4222-8333-444455556666";
const row = (o: Partial<OverviewRow> & { venueId: string; name: string }): OverviewRow => ({
  id: `${o.venueId}:${o.name}`, venueName: o.venueId.toUpperCase(), organisationId: "org1", organisationName: "Org 1", ingredientId: `${o.organisationId ?? "org1"}:${o.name}`,
  category: "Spirit", product: null, unit: "700ml", qty: null, minQty: null, ...o,
});

describe("parseScope", () => {
  it("reads all, org and venue, and round-trips", () => {
    expect(parseScope(undefined)).toEqual({ kind: "all" });
    expect(parseScope("")).toEqual({ kind: "all" });
    expect(parseScope("all")).toEqual({ kind: "all" });
    expect(parseScope(`org:${ID}`)).toEqual({ kind: "org", id: ID });
    expect(parseScope(`venue:${ID}`)).toEqual({ kind: "venue", id: ID });
    for (const s of [{ kind: "all" }, { kind: "org", id: ID }, { kind: "venue", id: ID }] as const) expect(parseScope(scopeParam(s))).toEqual(s);
  });
  it("keeps an old bare venue id working and treats anything else as all", () => {
    expect(parseScope(ID)).toEqual({ kind: "venue", id: ID });
    expect(parseScope("venue:not-an-id")).toEqual({ kind: "all" });
    expect(parseScope("org:")).toEqual({ kind: "all" });
    expect(parseScope("nonsense")).toEqual({ kind: "all" });
  });
});

describe("isLow", () => {
  it("is low only below a minimum that exists", () => {
    expect(isLow({ qty: 1, minQty: 2 })).toBe(true);
    expect(isLow({ qty: 2, minQty: 2 })).toBe(false);
    expect(isLow({ qty: 0, minQty: 2 })).toBe(true);
    expect(isLow({ qty: 0, minQty: null })).toBe(false);
    expect(isLow({ qty: null, minQty: 2 })).toBe(false); // Not counted is not low
    expect(isLow({ qty: 3, minQty: 0 })).toBe(false);
  });
});

describe("summarise", () => {
  const rows = [
    row({ venueId: "a", name: "Gin", qty: 5, minQty: 6 }),
    row({ venueId: "b", name: "Gin", qty: 0 }),
    row({ venueId: "c", name: "Gin", qty: null }),
    row({ venueId: "a", name: "Rum", qty: 2, unit: "1L" }),
  ];
  it("keeps Not counted apart from 0", () => {
    const t = summarise(rows);
    expect(t).toMatchObject({ items: 4, counted: 3, notCounted: 1, outOfStock: 1, low: 1 });
  });
  it("adds quantities only for matching units, and never counts Not counted as 0", () => {
    const t = summarise(rows);
    expect(t.quantities).toEqual([{ unit: "1L", qty: 2 }, { unit: "700ml", qty: 5 }]);
    expect(summarise([row({ venueId: "c", name: "Gin", qty: null })]).quantities).toEqual([]);
    expect(summarise([row({ venueId: "a", name: "A", qty: 1, unit: "700ml" }), row({ venueId: "a", name: "B", qty: 2, unit: " 700ML " })]).quantities).toEqual([{ unit: "700ml", qty: 3 }]);
    expect(summarise([row({ venueId: "a", name: "A", qty: 1, unit: null }), row({ venueId: "a", name: "B", qty: 2, unit: "" })]).quantities).toEqual([{ unit: null, qty: 3 }]);
  });
  it("values counted rows with a known price only, and says how many were left out", () => {
    const t = summarise([row({ venueId: "a", name: "A", qty: 2, price: 3 }), row({ venueId: "a", name: "B", qty: null, price: 100 }), row({ venueId: "a", name: "C", qty: 4 }), row({ venueId: "a", name: "D", qty: 0, price: 9 })]);
    expect(t.value).toBe(6);
    expect(t.unpriced).toBe(1);
    expect(summarise([row({ venueId: "a", name: "A", qty: 2 })]).value).toBeNull();
  });
  it("values packs by their count, the same as the Home page's sum", () => {
    const rows = [row({ venueId: "a", name: "Beer", qty: 1.5, unit: "12x330ml", price: 2 }), row({ venueId: "b", name: "Gin", qty: 2, unit: "700ml", price: 10 }), row({ venueId: "c", name: "Cola", qty: 1, unit: "24x330ml", price: 1 })];
    expect(summarise(rows).value).toBe(36 + 20 + 24);
    expect(summarise(rows).value).toBe(rows.reduce((t, r) => t + (stockValue({ qty: r.qty, unit: r.unit ?? undefined }, r.price) ?? 0), 0));
  });
  it("is empty for no rows", () => {
    expect(summarise([])).toEqual({ items: 0, counted: 0, notCounted: 0, outOfStock: 0, low: 0, quantities: [], value: null, unpriced: 0 });
  });
});

describe("byIngredient", () => {
  it("lists every venue holding an ingredient with its own quantity", () => {
    const [gin, rum] = byIngredient([
      row({ venueId: "a", name: "Gin", qty: 5, minQty: 6 }),
      row({ venueId: "b", name: "Gin", qty: null }),
      row({ venueId: "c", name: "Gin", qty: 0 }),
      row({ venueId: "a", name: "Rum", qty: 1 }),
    ]);
    expect(gin!.name).toBe("Gin");
    expect(gin!.venues.map((v) => [v.venueId, v.qty, v.low])).toEqual([["a", 5, true], ["b", null, false], ["c", 0, false]]);
    expect(gin!.totals).toMatchObject({ counted: 2, notCounted: 1, outOfStock: 1, quantities: [{ unit: "700ml", qty: 5 }] });
    expect(rum!.venues).toHaveLength(1);
  });
  it("under All Venues, combines the same exact name across organisations with each holding labelled", () => {
    const rows = [
      row({ venueId: "a", name: "Gin", qty: 1, organisationId: "o1", organisationName: "Six by Nico", ingredientId: "g1" }),
      row({ venueId: "z", name: "Gin", qty: 2, organisationId: "o2", organisationName: "Somewhere", ingredientId: "g2" }),
      row({ venueId: "z", name: "Gin 2", qty: 2, organisationId: "o2", organisationName: "Somewhere", ingredientId: "g3" }),
    ];
    const out = byIngredient(rows, { kind: "all" });
    expect(out.map((i) => i.name)).toEqual(["Gin", "Gin 2"]);
    expect(out[0]!.organisations.map((o) => o.name)).toEqual(["Six by Nico", "Somewhere"]);
    expect(out[0]!.venues.map((v) => [v.venueName, v.organisationName, v.qty])).toEqual([["A", "Six by Nico", 1], ["Z", "Somewhere", 2]]);
    expect(out[0]!.totals.quantities).toEqual([{ unit: "700ml", qty: 3 }]);
  });
  it("inside one organisation or venue scope, groups by definition and never merges organisations", () => {
    const rows = [
      row({ venueId: "a", name: "Gin", qty: 1, organisationId: "o1", organisationName: "Six by Nico", ingredientId: "g1" }),
      row({ venueId: "z", name: "Gin", qty: 2, organisationId: "o2", organisationName: "Somewhere", ingredientId: "g2" }),
    ];
    for (const scope of [undefined, { kind: "org", id: "o1" }, { kind: "venue", id: "a" }] as const) expect(byIngredient(rows, scope)).toHaveLength(2);
    // Names that differ in case are different names.
    expect(byIngredient([row({ venueId: "a", name: "Gin", qty: 1, ingredientId: "x" }), row({ venueId: "b", name: "gin", qty: 1, ingredientId: "y" })], { kind: "all" })).toHaveLength(2);
  });
  it("keeps different brands of one name apart by product label", () => {
    const [g] = byIngredient([row({ venueId: "a", name: "Gin", qty: 1, product: "Tanqueray" }), row({ venueId: "b", name: "Gin", qty: 2, product: "Gordon's" })]);
    expect(g!.venues.map((v) => v.product)).toEqual(["Tanqueray", "Gordon's"]);
  });
});

describe("validateRequestStockItem", () => {
  const base = { venueId: ID, quantity: 2 };
  it("needs a name for a new item", () => {
    expect(() => validateRequestStockItem({ ...base })).toThrow("Name must be 1 to 200 characters.");
    expect(() => validateRequestStockItem({ ...base, name: "  " })).toThrow("Name must be 1 to 200 characters.");
    expect(validateRequestStockItem({ ...base, name: "Gin" })).toMatchObject({ name: "Gin", quantity: 2, venueIngredientId: undefined });
  });
  it("accepts an empty or missing name for a quantity request on an existing item", () => {
    for (const d of [{ ...base, venueIngredientId: ID }, { ...base, venueIngredientId: ID, name: "" }, { ...base, venueIngredientId: ID, name: "Gin" }]) expect(validateRequestStockItem(d)).toMatchObject({ venueId: ID, venueIngredientId: ID, quantity: 2 });
    expect(validateRequestStockItem({ ...base, venueIngredientId: ID }).name).toBe("");
  });
  it("still refuses bad ids and quantities", () => {
    expect(() => validateRequestStockItem({ ...base, venueIngredientId: "nope" })).toThrow("Invalid item.");
    expect(() => validateRequestStockItem({ venueId: ID, name: "Gin", quantity: "2" })).toThrow("Quantity must be a number.");
    expect(() => validateRequestStockItem({ venueId: "x", name: "Gin", quantity: 2 })).toThrow("Invalid venue.");
  });
});

describe("error mapping", () => {
  it("maps database errors to clear messages", () => {
    expect(mapInventoryError({ code: "42501", message: "Not allowed" }).message).toBe(DENIED_MESSAGE);
    expect(DENIED_MESSAGE).toBe("You can't do that at this venue.");
    expect(mapInventoryError({ code: "22023", message: "Quantity must be a finite number, zero or more" }).message).toBe("Quantity must be a finite number, zero or more");
    const c = mapInventoryError({ code: "BB409", message: "Quantity changed by someone else" });
    expect(c.message).toBe(CONFLICT_MESSAGE);
    expect(isConflict(c)).toBe(true);
    expect(isConflict(new Error("other"))).toBe(false);
    expect(mapInventoryError({ code: "XX000", message: "boom" }).message).toBe("Something went wrong saving that. Try again.");
  });
});

describe("summarise price fallback (same as the single-venue table)", () => {
  it("uses the reference price where the venue has none, only for rows that carry costs", () => {
    const t = summarise([row({ venueId: "a", name: "A", qty: 2, price: 3, referencePrice: 99 }), row({ venueId: "a", name: "B", qty: 2, price: null, referencePrice: 5 }), row({ venueId: "a", name: "C", qty: 2 })]);
    expect(t.value).toBe(6 + 10);
    expect(t.unpriced).toBe(1);
  });
});

describe("requestItemProblem", () => {
  const base = { existing: false, direct: false, name: "Gin", quantity: "" };
  it("a request needs a quantity above 0", () => {
    expect(requestItemProblem(base)).toMatch(/quantity/i);
    expect(requestItemProblem({ ...base, quantity: "0" })).toMatch(/quantity/i);
    expect(requestItemProblem({ ...base, quantity: "3" })).toBe("");
  });
  it("an approver adding a new item may leave the quantity blank (Not counted), or give 0 or more", () => {
    expect(requestItemProblem({ ...base, direct: true })).toBe("");
    expect(requestItemProblem({ ...base, direct: true, quantity: "0" })).toBe("");
    expect(requestItemProblem({ ...base, direct: true, quantity: "-1" })).toMatch(/quantity/i);
    expect(requestItemProblem({ ...base, direct: true, quantity: "x" })).toMatch(/quantity/i);
  });
  it("a new item needs a name; a quantity change for an existing item always needs a quantity above 0", () => {
    expect(requestItemProblem({ ...base, name: " ", quantity: "1" })).toMatch(/name/i);
    expect(requestItemProblem({ existing: true, direct: false, name: "", quantity: "" })).toMatch(/quantity/i);
  });
});

describe("missingFromCatalogue (used on menus, not in the catalogue)", () => {
  const cocktails = [
    { name: "A", section: "Classics", ingredients: [{ name: "Gin" }, { name: "Lime  Juice" }, { name: "Mystery Bitters" }] },
    { name: "B", section: "Tiki", ingredients: [{ name: "Rum" }, { name: "gin" }] },
    { name: "C", ingredients: [{ name: "Vodka" }] },
  ] as never[];
  it("menuIngredientNames takes the recipes on the venue's menus (no section means Classics), once each by normalised name", () => {
    expect(menuIngredientNames(cocktails, ["Classics"]).sort()).toEqual(["Gin", "Lime Juice", "Mystery Bitters", "Vodka"]);
    expect(menuIngredientNames(cocktails, ["Tiki"]).sort()).toEqual(["Rum", "gin"]);
    expect(menuIngredientNames(cocktails).length).toBe(5);
  });
  it("lists menu ingredients with no active catalogue row, matched ignoring case and spacing", () => {
    const names = menuIngredientNames(cocktails, ["Classics"]);
    expect(missingFromCatalogue(names, [{ name: "gin" }, { name: " lime juice", removedAt: null }])).toEqual(["Mystery Bitters", "Vodka"]);
  });
  it("a removed row does not count as being in the catalogue", () => {
    expect(missingFromCatalogue(["Gin", "Rum"], [{ name: "Gin", removedAt: "2026-11-01T00:00:00Z" }, { name: "Rum", removedAt: null }])).toEqual(["Gin"]);
  });
  it("is empty when everything is held, and an empty catalogue lists everything once, sorted", () => {
    expect(missingFromCatalogue(["Gin"], [{ name: "Gin" }])).toEqual([]);
    expect(missingFromCatalogue(["Rum", "gin", "Gin", "rum "], [])).toEqual(["gin", "Rum"]);
  });
});

describe("holdersByName (the library cards under All Venues)", () => {
  it("is keyed by exact name like byIngredient, so names differing only by case or spacing don't collide", () => {
    const rows = [row({ venueId: "v1", name: "Gin", qty: 2 }), row({ venueId: "v2", name: "gin", organisationId: "org2", organisationName: "Org 2", qty: 5 }), row({ venueId: "v3", name: "Gin ", organisationId: "org2", organisationName: "Org 2" })];
    const m = holdersByName(rows);
    expect(m.get("Gin")!.map((v) => [v.venueId, v.qty])).toEqual([["v1", 2]]);
    expect(m.get("gin")!.map((v) => [v.venueId, v.organisationName])).toEqual([["v2", "Org 2"]]);
    expect(m.get("Gin ")!.map((v) => v.venueId)).toEqual(["v3"]);
    expect(m.size).toBe(3);
  });
  it("combines the same exact name across organisations, each holding keeping its brand", () => {
    const m = holdersByName([row({ venueId: "v1", name: "Gin" }), row({ venueId: "v2", name: "Gin", organisationId: "org2", organisationName: "Org 2" })]);
    expect(m.get("Gin")!.map((v) => v.organisationName).sort()).toEqual(["Org 1", "Org 2"]);
  });
});

describe("holdingLabel", () => {
  it("names the brand with the venue, without repeating a brand the venue name already starts with", () => {
    expect(holdingLabel({ venueName: "Leeds", organisationName: "Six by Nico" })).toBe("Six by Nico · Leeds");
    expect(holdingLabel({ venueName: "Six by Nico Leeds", organisationName: "Six by Nico" })).toBe("Six by Nico Leeds");
    expect(holdingLabel({ venueName: "six by nico leeds", organisationName: "Six by Nico" })).toBe("six by nico leeds");
    expect(holdingLabel({ venueName: "Beat 6", organisationName: "Beat 6" })).toBe("Beat 6");
  });
});

describe("missingAction (what the missing list offers)", () => {
  const removedGin = { id: "r1", name: "Gin", removedAt: "2026-11-01T00:00:00Z" };
  it("offers Restore to roles that can restore a removed item", () => {
    expect(missingAction("gin", [removedGin], { restore: true, approve: true })).toEqual({ kind: "restore", row: removedGin });
  });
  it("tells a Supervisor or other staff to ask a Venue Manager instead of offering Add for a removed item", () => {
    expect(missingAction(" Gin", [removedGin], { restore: false, approve: true })).toEqual({ kind: "removed" });
    expect(missingAction("Gin", [removedGin], { restore: false, approve: false })).toEqual({ kind: "removed" });
  });
  it("offers Add to approvers and Request to everyone else for an item never held", () => {
    expect(missingAction("Rum", [removedGin], { restore: true, approve: true })).toEqual({ kind: "add" });
    expect(missingAction("Rum", [removedGin], { restore: false, approve: true })).toEqual({ kind: "add" });
    expect(missingAction("Rum", [], { restore: false, approve: false })).toEqual({ kind: "request" });
  });
  it("an active row is not a removed one", () => {
    expect(missingAction("Gin", [{ id: "a", name: "Gin", removedAt: null }], { restore: false, approve: false })).toEqual({ kind: "request" });
  });
});
