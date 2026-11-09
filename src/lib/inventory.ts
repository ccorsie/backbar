import { menusOf, type Cocktail, type Ingredient } from "./cocktails";
import { stockValue } from "./stock";

// Pure inventory helpers, shared by the server layer and the pages. No database, no browser.

/** The organisation whose shared definitions and reference prices make up the admin recipe library. Found by name; a missing one is an error, never a guess. */
export const LIBRARY_ORGANISATION = "Six by Nico";
export const LIBRARY_MISSING_MESSAGE = `The ${LIBRARY_ORGANISATION} organisation isn't set up yet, so the ingredient library can't load. Run the inventory data move first.`;

/** One venue's holding of one ingredient, as the catalogue reads it. Cost fields are present only when the caller may see them. */
export type CatalogueRow = {
  id: string; venueId: string; ingredientId: string; name: string; category: string | null; abv: number | null; substitutes: string[]; ingredientBottleMl: number | null;
  product: string | null; bottleMl: number | null; unit: string | null; qty: number | null; minQty: number | null; parQty: number | null; countedAt: string | null; removedAt: string | null;
  /** Present only when the caller may see costs. supplierId is the linked supplier; supplier is its name, for display. */
  price?: number | null; supplierId?: string | null; supplier?: string | null; itemCode?: string | null; referencePrice?: number | null;
  /** The shared definition's More to Sip override (null = follow the category) and selling price (a menu price, not a cost). Missing = not read. */
  onMoreToSip?: boolean | null; sellPrice?: number | null;
  /** The menus (bar_state sections) this item is on for the More to Sip page's filters. Missing = not read. */
  sipMenus?: string[];
};
/** A shared definition in one organisation. referencePrice is present only when the caller may see costs. */
export type DefinitionRow = { id: string; name: string; category: string | null; abv: number | null; substitutes: string[]; bottleMl: number | null; referencePrice?: number | null; onMoreToSip?: boolean | null; sellPrice?: number | null; sipMenus?: string[] };

/** The admin library in the Ingredient shape recipes use: definitions and reference prices only, so a venue's own price never changes a drink's cost. */
export const libraryIngredients = (defs: readonly DefinitionRow[]): Ingredient[] =>
  defs.map((d) => ({ id: d.id, name: d.name, category: d.category || "Other", abv: d.abv, price: d.referencePrice ?? null, bottleMl: d.bottleMl, substitutes: d.substitutes, ...(d.onMoreToSip !== undefined ? { onMoreToSip: d.onMoreToSip, sellPrice: d.sellPrice ?? null, sipMenus: d.sipMenus ?? [] } : {}) }));

/** A venue's ingredients: its organisation's definitions, with the venue's own brand, size and costs where it holds the item. Prices (the venue's, else the reference) and suppliers and item codes only with costs. */
export function venueIngredients(defs: readonly DefinitionRow[], rows: readonly CatalogueRow[], opts: { costs?: boolean } = {}): Ingredient[] {
  const costs = opts.costs === true;
  const held = new Map(rows.filter((r) => !r.removedAt).map((r) => [r.ingredientId, r]));
  return defs.map((d) => {
    const r = held.get(d.id);
    const own = costs ? (r?.price ?? null) : null;
    const price = costs ? (own ?? d.referencePrice ?? r?.referencePrice ?? null) : null;
    // The size that goes with the price used: the venue's own when its own price is used, else the definition's.
    const bottleMl = own !== null ? (r?.bottleMl ?? d.bottleMl) : (d.bottleMl ?? r?.bottleMl ?? null);
    const i: Ingredient = { id: d.id, name: d.name, category: d.category || "Other", abv: d.abv, price, bottleMl, substitutes: d.substitutes };
    if (r?.product) i.product = r.product;
    if (costs && r?.supplier) i.supplier = r.supplier;
    if (costs && r?.itemCode) i.itemCode = r.itemCode;
    return i;
  });
}

/** Same matching as the database: ignore case and runs of spaces. */
export const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/** Recipe lines as the editor saves them: a name that differs from a library name only by case or spacing takes the library's spelling; names with no match are listed (once) to be created. */
export function resolveRecipeLines<T extends { name: string }>(lines: readonly T[], library: readonly { name: string }[]): { lines: T[]; missing: string[] } {
  const known = new Map(library.map((i) => [normName(i.name), i.name]));
  const missing = new Map<string, string>();
  const out = lines.map((l) => {
    const clean = l.name.trim().replace(/\s+/g, " ");
    const k = normName(clean);
    const name = known.get(k) ?? missing.get(k) ?? clean;
    if (!known.has(k) && !missing.has(k)) missing.set(k, clean);
    return { ...l, name };
  });
  return { lines: out, missing: [...missing.values()] };
}

/** How many recipes use this exact name (recipes link to ingredients by name). */
export const recipesUsing = (cocktails: readonly Cocktail[], name: string) => cocktails.filter((c) => c.ingredients.some((r) => r.name === name)).length;

/** The ingredient names on the recipes of a venue's menus (a recipe with no section is on Classics), one per normalised name with the first spelling kept. With no menus given, every recipe passed in counts. */
export function menuIngredientNames(cocktails: readonly Cocktail[], menus?: readonly string[]): string[] {
  const seen = new Map<string, string>();
  for (const c of cocktails) {
    if (menus && !menusOf(c).some((m) => menus.includes(m))) continue;
    for (const r of c.ingredients) { const k = normName(r.name); if (k && !seen.has(k)) seen.set(k, r.name.trim().replace(/\s+/g, " ")); }
  }
  return [...seen.values()];
}

/** "Used on your menus, not in your catalogue": the menu ingredient names with no active row in the venue's catalogue, matched by normalised name, in name order. */
export function missingFromCatalogue(menuNames: Iterable<string>, catalogue: readonly { name: string; removedAt?: string | null | undefined }[]): string[] {
  const held = new Set(catalogue.filter((r) => !r.removedAt).map((r) => normName(r.name)));
  const out = new Map<string, string>();
  for (const n of menuNames) { const k = normName(n); if (k && !held.has(k) && !out.has(k)) out.set(k, n.trim().replace(/\s+/g, " ")); }
  return [...out.values()].sort((a, b) => a.localeCompare(b));
}

export type VenueScope = { kind: "all" } | { kind: "org"; id: string } | { kind: "venue"; id: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `venue` search param: "all", "org:<id>" or "venue:<id>". A bare id is an old venue link and still works; anything unreadable means all. */
export function parseScope(value: string | undefined): VenueScope {
  const v = (value ?? "").trim();
  if (UUID.test(v)) return { kind: "venue", id: v };
  const m = /^(org|venue):(.*)$/.exec(v);
  if (m && UUID.test(m[2]!)) return { kind: m[1] as "org" | "venue", id: m[2]! };
  return { kind: "all" };
}
export const scopeParam = (s: VenueScope): string => (s.kind === "all" ? "all" : `${s.kind}:${s.id}`);

/** One venue's holding of one ingredient, as the overview reads it. qty null is Not counted; 0 is Out of stock. Cost fields are present only when the caller may see them. */
export type OverviewRow = {
  id: string; venueId: string; venueName: string; organisationId: string; organisationName: string;
  ingredientId: string; name: string; category: string | null; product: string | null; unit: string | null;
  qty: number | null; minQty: number | null; price?: number | null; referencePrice?: number | null;
};

/** Low means below a minimum that exists. Not counted is never low. */
export const isLow = (r: { qty: number | null; minQty: number | null }): boolean => r.qty !== null && r.minQty !== null && r.qty < r.minQty;

export type OverviewTotals = {
  items: number; counted: number; notCounted: number; outOfStock: number; low: number;
  /** Counted quantities added per unit. Not counted rows add nothing, and different units are never added together. */
  quantities: { unit: string | null; qty: number }[];
  /** Counted quantity (in packs) times price, over counted rows with a known price; null when none had one. */
  value: number | null;
  /** Counted rows left out of value because they have no price. */
  unpriced: number;
};

export function summarise(rows: readonly OverviewRow[]): OverviewTotals {
  const units = new Map<string, { unit: string | null; qty: number }>();
  let counted = 0, outOfStock = 0, low = 0, unpriced = 0, value = 0, valued = 0;
  for (const r of rows) {
    if (r.qty === null) continue;
    counted++;
    if (r.qty === 0) outOfStock++;
    if (isLow(r)) low++;
    const label = r.unit?.trim() || null;
    const key = label?.toLowerCase() ?? "";
    const u = units.get(key) ?? { unit: label, qty: 0 };
    u.qty += r.qty;
    units.set(key, u);
    // Stock is counted in packs ("12x330ml"), so value goes through stockValue, the same sum the Home page makes.
    const v = stockValue({ qty: r.qty, unit: r.unit ?? undefined }, r.price ?? r.referencePrice);
    if (v !== null) { value += v; valued++; } else unpriced++;
  }
  const quantities = [...units.values()].sort((a, b) => (a.unit === null ? 1 : b.unit === null ? -1 : a.unit.localeCompare(b.unit)));
  return { items: rows.length, counted, notCounted: rows.length - counted, outOfStock, low, quantities, value: valued ? value : null, unpriced };
}

export type IngredientHolding = {
  /** The definition id when grouped inside one organisation; the exact name when grouped across organisations. */
  key: string; name: string; category: string | null;
  organisations: { id: string; name: string }[];
  /** Every holding keeps its venue and organisation, so a brand is always labelled. */
  venues: { venueId: string; venueName: string; organisationId: string; organisationName: string; rowId: string; product: string | null; unit: string | null; qty: number | null; minQty: number | null; low: boolean }[];
  totals: OverviewTotals;
};

/** Groups rows by ingredient. Inside one organisation (a venue or organisation scope, or no scope) that is the shared definition. Under All Venues, ingredients combine across organisations when their names match exactly, each holding still labelled with its organisation and venue. */
export function byIngredient(rows: readonly OverviewRow[], scope?: VenueScope): IngredientHolding[] {
  const across = scope?.kind === "all";
  const groups = new Map<string, OverviewRow[]>();
  for (const r of rows) { const k = across ? r.name : r.ingredientId; groups.set(k, [...(groups.get(k) ?? []), r]); }
  return [...groups.entries()]
    .map(([key, g]) => ({
      key, name: g[0]!.name, category: g[0]!.category,
      organisations: [...new Map(g.map((r) => [r.organisationId, { id: r.organisationId, name: r.organisationName }])).values()].sort((a, b) => a.name.localeCompare(b.name)),
      venues: g.map((r) => ({ venueId: r.venueId, venueName: r.venueName, organisationId: r.organisationId, organisationName: r.organisationName, rowId: r.id, product: r.product, unit: r.unit, qty: r.qty, minQty: r.minQty, low: isLow(r) })),
      totals: summarise(g),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.organisations[0]!.name.localeCompare(b.organisations[0]!.name));
}

/** The venues holding each ingredient under All Venues, keyed by exact name the same way byIngredient groups, so names differing only by case or spacing never collide. */
export const holdersByName = (rows: readonly OverviewRow[]): Map<string, IngredientHolding["venues"]> => new Map(byIngredient(rows, { kind: "all" }).map((h) => [h.key, h.venues]));

/** A holding's chip label, naming the brand unless the venue name already starts with it. */
export const holdingLabel = (v: { venueName: string; organisationName: string }): string => (v.venueName.toLowerCase().startsWith(v.organisationName.toLowerCase()) ? v.venueName : `${v.organisationName} · ${v.venueName}`);

/** What the "Used on your menus" list offers for a name: Restore for a removed row (or a note to ask a Venue Manager, for roles that can't restore), else Add for approvers and Request for others. */
export function missingAction<R extends { name: string; removedAt?: string | null | undefined }>(name: string, catalogue: readonly R[], can: { restore: boolean; approve: boolean }): { kind: "restore"; row: R } | { kind: "removed" } | { kind: "add" } | { kind: "request" } {
  const gone = catalogue.find((r) => r.removedAt && normName(r.name) === normName(name));
  if (gone) return can.restore ? { kind: "restore", row: gone } : { kind: "removed" };
  return can.approve ? { kind: "add" } : { kind: "request" };
}

// Messages for write failures. The page detects a conflict by CONFLICT_MESSAGE (isConflict), since only the message survives a server function call.
export const DENIED_MESSAGE = "You can't do that at this venue.";
export const CONFLICT_MESSAGE = "Someone else changed this quantity. Refresh and try again.";
export const isConflict = (e: unknown): boolean => e instanceof Error && e.message === CONFLICT_MESSAGE;
/** BB409 from an order function (its version check). The order wrappers pass it to mapInventoryError, so the message follows the function called, never a guess. */
export const ORDER_CONFLICT_MESSAGE = "This order changed. Reload and try again.";

/** Turns a database error into the error a page shows: 42501 denied, 22023 the database's own message, BB409 a conflict (the stock message unless the caller names another, e.g. ORDER_CONFLICT_MESSAGE). Anything else gets a plain read or save message, and the original goes to the server log. */
export function mapInventoryError(error: { code?: string | undefined; message?: string | undefined }, kind: "read" | "save" = "save", conflict: string = CONFLICT_MESSAGE): Error {
  if (error.code === "42501") return new Error(DENIED_MESSAGE);
  if (error.code === "22023") return new Error(error.message || "That isn't allowed.");
  if (error.code === "BB409") return new Error(conflict);
  console.error(`[inventory ${kind}]`, error.code, error.message);
  return new Error(kind === "read" ? "Something went wrong loading that. Try again." : "Something went wrong saving that. Try again.");
}

// ---- Input validation shared by the server function wrappers (pure, so it can be tested) ----
export const id = (v: unknown, what = "item"): string => {
  if (typeof v !== "string" || !UUID.test(v)) throw new Error(`Invalid ${what}.`);
  return v;
};
export const text = (v: unknown, what: string, max = 200): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${what} must be 1 to ${max} characters.`);
  return v;
};
export const optText = (v: unknown, what: string, max = 200): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new Error(`${what} is too long.`);
  return v;
};
export const optNum = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a number.`);
  return v;
};
export const reqNum = (v: unknown, what: string): number => {
  const n = optNum(v, what);
  if (n === null) throw new Error(`${what} must be a number.`);
  return n;
};
export const item = (d: any, nameOptional = false) => ({ venueId: id(d?.venueId, "venue"), name: nameOptional && !(typeof d?.name === "string" && d.name.trim()) ? "" : text(d?.name, "Name"), category: optText(d?.category, "Category"), product: optText(d?.product, "Product"), unit: optText(d?.unit, "Unit", 50), note: optText(d?.note, "Note", 1000) });
/** A new item needs a name. A quantity request for an existing item (venueIngredientId) needs none; the database copies the item's own name. */
export function validateRequestStockItem(d: any) {
  const existing = d?.venueIngredientId ? id(d.venueIngredientId) : undefined;
  return { ...item(d, existing !== undefined), quantity: reqNum(d?.quantity, "Quantity"), venueIngredientId: existing };
}

/** What the request dialog still needs, or "" when it can be sent. A request needs a quantity above 0. An approver adding a new item (direct) may leave it blank, so the item starts Not counted, or give 0 or more. */
export function requestItemProblem(d: { existing: boolean; direct: boolean; name: string; quantity: string }): string {
  if (!d.existing && !d.name.trim()) return "Enter a name.";
  const q = d.quantity.trim();
  if (d.direct) return q === "" || (Number.isFinite(Number(q)) && Number(q) >= 0) ? "" : "Enter a quantity of 0 or more, or leave it blank.";
  return q !== "" && Number.isFinite(Number(q)) && Number(q) > 0 ? "" : "Enter a quantity above 0.";
}
