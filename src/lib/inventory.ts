import { stockValue } from "./stock";

// Pure inventory helpers, shared by the server layer and the pages. No database, no browser.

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
  qty: number | null; minQty: number | null; price?: number | null;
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
    const v = stockValue({ qty: r.qty, unit: r.unit ?? undefined }, r.price);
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

// Messages for write failures. The page detects a conflict by CONFLICT_MESSAGE (isConflict), since only the message survives a server function call.
export const DENIED_MESSAGE = "You can't do that at this venue.";
export const CONFLICT_MESSAGE = "Someone else changed this quantity. Refresh and try again.";
export const isConflict = (e: unknown): boolean => e instanceof Error && e.message === CONFLICT_MESSAGE;

/** Turns a database error into the error a page shows: 42501 denied, 22023 the database's own message, BB409 a conflict. */
export function mapInventoryError(error: { code?: string | undefined; message?: string | undefined }): Error {
  if (error.code === "42501") return new Error(DENIED_MESSAGE);
  if (error.code === "22023") return new Error(error.message || "That isn't allowed.");
  if (error.code === "BB409") return new Error(CONFLICT_MESSAGE);
  return new Error("Something went wrong saving that. Try again.");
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
