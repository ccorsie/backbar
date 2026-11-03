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
  /** Counted quantity times price, over counted rows with a known price; null when none had one. */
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
    if (typeof r.price === "number") { value += r.qty * r.price; valued++; } else unpriced++;
  }
  const quantities = [...units.values()].sort((a, b) => (a.unit === null ? 1 : b.unit === null ? -1 : a.unit.localeCompare(b.unit)));
  return { items: rows.length, counted, notCounted: rows.length - counted, outOfStock, low, quantities, value: valued ? value : null, unpriced };
}

export type IngredientHolding = {
  ingredientId: string; name: string; category: string | null; organisationId: string; organisationName: string;
  venues: { venueId: string; venueName: string; rowId: string; product: string | null; unit: string | null; qty: number | null; minQty: number | null; low: boolean }[];
  totals: OverviewTotals;
};

/** Groups rows by shared ingredient definition. A definition belongs to one organisation, so the same name in two organisations stays two labelled entries. */
export function byIngredient(rows: readonly OverviewRow[]): IngredientHolding[] {
  const groups = new Map<string, OverviewRow[]>();
  for (const r of rows) groups.set(r.ingredientId, [...(groups.get(r.ingredientId) ?? []), r]);
  return [...groups.values()]
    .map((g) => ({
      ingredientId: g[0]!.ingredientId, name: g[0]!.name, category: g[0]!.category, organisationId: g[0]!.organisationId, organisationName: g[0]!.organisationName,
      venues: g.map((r) => ({ venueId: r.venueId, venueName: r.venueName, rowId: r.id, product: r.product, unit: r.unit, qty: r.qty, minQty: r.minQty, low: isLow(r) })),
      totals: summarise(g),
    }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.organisationName.localeCompare(b.organisationName));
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
