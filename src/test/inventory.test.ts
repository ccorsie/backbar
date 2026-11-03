import { describe, expect, it } from "vitest";

import { byIngredient, CONFLICT_MESSAGE, DENIED_MESSAGE, isConflict, isLow, mapInventoryError, parseScope, scopeParam, summarise, type OverviewRow } from "@/lib/inventory";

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
  it("keeps the same name in different organisations as separate, labelled entries", () => {
    const out = byIngredient([
      row({ venueId: "a", name: "Gin", qty: 1, organisationId: "o1", organisationName: "Six by Nico" }),
      row({ venueId: "z", name: "Gin", qty: 2, organisationId: "o2", organisationName: "Somewhere" }),
    ]);
    expect(out.map((i) => [i.name, i.organisationName])).toEqual([["Gin", "Six by Nico"], ["Gin", "Somewhere"]]);
    expect(out.map((i) => i.venues.length)).toEqual([1, 1]);
  });
  it("keeps different brands of one name apart by product label", () => {
    const [g] = byIngredient([row({ venueId: "a", name: "Gin", qty: 1, product: "Tanqueray" }), row({ venueId: "b", name: "Gin", qty: 2, product: "Gordon's" })]);
    expect(g!.venues.map((v) => v.product)).toEqual(["Tanqueray", "Gordon's"]);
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
