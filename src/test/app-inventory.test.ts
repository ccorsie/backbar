import { describe, expect, it, vi } from "vitest";
import { libraryIngredients, mapInventoryError, recipesUsing, resolveRecipeLines, venueIngredients, type CatalogueRow, type DefinitionRow } from "@/lib/inventory";
import { costOf, fromDocument, initialState, normalize, toDocument, type State } from "@/lib/store";
import { venueStock, venueTotals } from "@/lib/stock";
import { customerMenu, venueRemoval, venueView } from "@/lib/venue";
import { STOCK_WINES, type Wine } from "@/lib/wines";

// The app now reads ingredients and stock from the inventory records (Plan B1 Task 5). These pin the pure mapping.
const def = (name: string, ref: number | null, extra: Partial<DefinitionRow> = {}): DefinitionRow => ({ id: `id-${name}`, name, category: "Spirit", abv: 40, substitutes: [], bottleMl: 700, referencePrice: ref, ...extra });
const row = (name: string, extra: Partial<CatalogueRow> = {}): CatalogueRow => ({
  id: `vi-${name}`, venueId: "v1", ingredientId: `id-${name}`, name, category: "Spirit", abv: 40, substitutes: [], ingredientBottleMl: 700,
  product: null, bottleMl: 700, unit: "700ml", qty: 3, minQty: null, parQty: null, countedAt: "2026-11-01T10:00:00Z", removedAt: null, ...extra,
});
const negroni = initialState.cocktails.find((c) => c.id === "negroni")!;
const defs = [def("Gin", 28), def("Campari", 20), def("Sweet Vermouth", 15, { bottleMl: 750, abv: 16 })];

describe("admin library", () => {
  it("uses the reference prices, so a venue price edit never changes a drink's cost", () => {
    const lib = libraryIngredients(defs);
    expect(lib.find((i) => i.name === "Gin")).toMatchObject({ id: "id-Gin", price: 28, bottleMl: 700, abv: 40, category: "Spirit" });
    const s: State = { ...initialState, ingredients: lib };
    expect(costOf(negroni, s)).toBeCloseTo(1.2 + 0.857 + 0.6, 2);
    // libraryIngredients reads definitions only; venue rows (with their own prices) are not an input at all.
    expect(costOf(negroni, { ...s, ingredients: libraryIngredients(defs) })).toBeCloseTo(costOf(negroni, s), 6);
  });
  it("keeps an unknown reference price unknown, and a missing category as Other", () => {
    expect(libraryIngredients([def("Mystery", null, { category: null, abv: null, bottleMl: null })])[0]).toMatchObject({ name: "Mystery", category: "Other", price: null, abv: null, bottleMl: null });
  });
});

describe("venue ingredients", () => {
  it("use the venue's price, then the reference price, for roles that see costs", () => {
    const rows = [row("Gin", { price: 30, supplier: "Tan&Ns", itemCode: "X-1", product: "Beefeater" }), row("Campari", { price: null })];
    const list = venueIngredients(defs, rows, { costs: true });
    expect(list.find((i) => i.name === "Gin")).toMatchObject({ price: 30, supplier: "Tan&Ns", itemCode: "X-1", product: "Beefeater" });
    expect(list.find((i) => i.name === "Campari")?.price).toBe(20);
    expect(list.find((i) => i.name === "Sweet Vermouth")?.price).toBe(15); // used on a menu, not held: the organisation's reference
  });
  it("give no price, supplier or item code without costs, but keep the brand", () => {
    const list = venueIngredients(defs, [row("Gin", { price: 30, supplier: "Tan&Ns", itemCode: "X-1", product: "Beefeater" })], { costs: false });
    expect(list.every((i) => i.price === null)).toBe(true);
    expect(JSON.stringify(list)).not.toMatch(/Tan&Ns|X-1|supplier|itemCode/);
    expect(list.find((i) => i.name === "Gin")?.product).toBe("Beefeater");
  });
  it("ignore removed items", () => {
    const list = venueIngredients(defs, [row("Gin", { price: 30, removedAt: "2026-11-02T00:00:00Z", product: "Gone" })], { costs: true });
    expect(list.find((i) => i.name === "Gin")).toMatchObject({ price: 28 });
    expect(list.find((i) => i.name === "Gin")?.product).toBeUndefined();
  });
});

describe("venue stock from the catalogue", () => {
  it("lists active items with status from the venue's own minimum, Not counted apart from 0", () => {
    const st = venueStock([row("Gin", { qty: 1, minQty: 2 }), row("Campari", { qty: 0 }), row("Rum", { qty: null, countedAt: null }), row("Gone", { removedAt: "2026-11-02T00:00:00Z" })], { costs: false })!;
    expect(st.rows.map((r) => [r.name, r.status]).sort()).toEqual([["Campari", "out"], ["Gin", "low"], ["Rum", "uncounted"]]);
    expect(st.asOf).toBe("2026-11-01");
    expect(JSON.stringify(st)).not.toMatch(/price|supplier|itemCode/);
  });
  it("prices for cost roles come from the venue price, then the reference", () => {
    const st = venueStock([row("Gin", { price: 30, referencePrice: 28 }), row("Campari", { price: null, referencePrice: 20 }), row("Rum", { price: null })], { costs: true })!;
    expect(Object.fromEntries(st.rows.map((r) => [r.name, r.price]))).toEqual({ Gin: 30, Campari: 20, Rum: null });
    expect(JSON.stringify(st)).not.toMatch(/supplier|itemCode/);
  });
  it("Home totals per venue keep Not counted apart from 0, from the overview rows", () => {
    const rows = [{ venueId: "a", qty: 0, minQty: null }, { venueId: "a", qty: 1, minQty: 2 }, { venueId: "a", qty: null, minQty: null }, { venueId: "b", qty: null, minQty: null }];
    expect(venueTotals(rows, "a")).toEqual({ totals: { in: 0, low: 1, out: 1, uncounted: 1 }, counted: true });
    expect(venueTotals(rows, "b")).toEqual({ totals: { in: 0, low: 0, out: 0, uncounted: 1 }, counted: false });
    expect(venueTotals(rows, "c")).toBeNull();
  });
  it("has no list when nothing is held, and no date when nothing is counted", () => {
    expect(venueStock([], { costs: true })).toBeNull();
    expect(venueStock([row("Gin", { qty: null, countedAt: null })], {})!.asOf).toBeNull();
  });
});

describe("stock wines and the venue view", () => {
  const stockWine = { id: "w1", name: "House Red", producer: "", region: "", country: "", tags: [], pairings: [], abv: null, price: 7, bottleMl: 750, section: STOCK_WINES, stockItem: "House Red" } as Wine;
  const bar: State = { ...initialState, wines: [stockWine] };
  const v = { id: "v1", name: "Six by Nico Aberdeen" };
  it("a stock wine shows only when its item is active at that venue", () => {
    expect(venueView(bar, [], v, { stock: venueStock([row("House Red")], {}) }).wines.map((w) => w.id)).toEqual(["w1"]);
    expect(venueView(bar, [], v, { stock: venueStock([row("House Red", { removedAt: "2026-11-02T00:00:00Z" }), row("Gin")], {}) }).wines).toEqual([]);
    expect(venueView(bar, [], v, { stock: null }).wines).toEqual([]);
    expect(venueView(bar, [], v).wines).toEqual([]);
  });
  it("passes the venue's stock through and never another list", () => {
    const stock = venueStock([row("House Red")], {});
    const view = venueView(bar, [], v, { stock });
    expect(view.venueStock).toEqual(stock);
    expect("stock" in view).toBe(false);
  });
  it("the customer menu carries no ingredient prices, stock or suppliers", () => {
    const m = customerMenu({ ...bar, ingredients: venueIngredients(defs, [row("Gin", { price: 30, supplier: "Tan&Ns" })], { costs: true }) }, ["Classics"]);
    expect(JSON.stringify(m)).not.toMatch(/cost|supplier|Tan&Ns|qty|stock|:30\b/i);
    expect(m.drinks.every((d) => d.price === null)).toBe(true);
  });
});

describe("bar_state document", () => {
  it("a save contains no ingredients or stock", () => {
    const doc = toDocument({ ...initialState, venueStock: { asOf: null, rows: [] } });
    expect(doc).not.toHaveProperty("ingredients");
    expect(doc).not.toHaveProperty("stock");
    expect(doc).not.toHaveProperty("venueStock");
    expect(doc.cocktails).toEqual(initialState.cocktails);
  });
  it("old saved data with ingredients and stock still loads, without using them", () => {
    const old = { cocktails: [negroni], ingredients: [{ name: "Gin", category: "Spirit", abv: 40, price: 99, bottleMl: 700 }], stock: [{ venueId: "v1", asOf: "2026-11-01", items: { Gin: { qty: 3 } } }], shelf: ["Gin"] };
    const s = fromDocument(old);
    expect(s.cocktails.map((c) => c.id)).toEqual(["negroni"]);
    expect(s.ingredients).toEqual([]);
    expect(s).not.toHaveProperty("stock");
    expect(s.shelf).toEqual(["Gin"]);
  });
  it("old saved data without them loads too", () => {
    const s = fromDocument({ cocktails: [negroni] });
    expect(s.ingredients).toEqual([]);
    expect(s.venueStock).toBeNull();
    expect(normalize({ cocktails: [] }).sections).toEqual(["Classics"]);
  });
});

describe("recipe editor names", () => {
  const lib = libraryIngredients([def("Gin", 28), def("Sweet Vermouth", 15)]);
  it("links a name differing only by case or spacing to the existing definition", () => {
    const r = resolveRecipeLines([{ name: " gin ", amount: 30 }, { name: "sweet  vermouth", amount: 30 }, { name: "Yuzu Sake", amount: 10 }, { name: "yuzu sake", amount: 5 }], lib);
    expect(r.lines.map((l) => l.name)).toEqual(["Gin", "Sweet Vermouth", "Yuzu Sake", "Yuzu Sake"]);
    expect(r.missing).toEqual(["Yuzu Sake"]);
  });
  it("counts the recipes a rename would change", () => {
    expect(recipesUsing(initialState.cocktails, "Campari")).toBe(initialState.cocktails.filter((c) => c.ingredients.some((r) => r.name === "Campari")).length);
    expect(recipesUsing(initialState.cocktails, "campari")).toBe(0);
  });
});

describe("venue removal", () => {
  it("archives a venue holding inventory, any request or any compliance check, and deletes only an empty one", () => {
    expect(venueRemoval({ requests: 0, stockRequests: 0, inventory: 0, compliance: 0 })).toBe("delete");
    expect(venueRemoval({ requests: 1, stockRequests: 0, inventory: 0, compliance: 0 })).toBe("archive");
    expect(venueRemoval({ requests: 0, stockRequests: 1, inventory: 0, compliance: 0 })).toBe("archive");
    expect(venueRemoval({ requests: 0, stockRequests: 0, inventory: 140, compliance: 0 })).toBe("archive");
    expect(venueRemoval({ requests: 0, stockRequests: 0, inventory: 0, compliance: 1 })).toBe("archive");
  });
});

describe("inventory error wording", () => {
  it("a failed read says reading, a failed write says saving, and the original goes to the server log", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(mapInventoryError({ code: "XX000", message: "boom" }, "read").message).toBe("Something went wrong loading that. Try again.");
    expect(mapInventoryError({ code: "XX000", message: "bang" }).message).toBe("Something went wrong saving that. Try again.");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("inventory"), "XX000", "boom");
    log.mockRestore();
  });
});
