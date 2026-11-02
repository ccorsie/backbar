import type { State } from "./store";

/** One line of a venue's stock list. qty null = on the list but not counted yet. min is the running-low level, set per item by the admin. */
export type StockEntry = { qty: number | null; unit?: string | undefined; min?: number | undefined };
/** A venue's stock list, keyed by ingredient name. asOf is null until the venue has been counted. */
export type StockCount = { venueId: string; asOf: string | null; items: Record<string, StockEntry> };
export type StockStatus = "in" | "low" | "out" | "uncounted";
export const STOCK_STATUSES: StockStatus[] = ["in", "low", "out", "uncounted"];
export const stockStatusLabel: Record<StockStatus, string> = { in: "In stock", low: "Running low", out: "Out of stock", uncounted: "Not counted" };

/** What a venue may see of its own list: no suppliers or item codes, and a price only when its role may see costs. */
export type StockRow = { name: string; product?: string | undefined; category: string; qty: number | null; unit?: string | undefined; min?: number | undefined; status: StockStatus; price?: number | null | undefined };
export type VenueStock = { asOf: string | null; rows: StockRow[] };

/** Without a minimum, an item can only be in or out of stock: nothing is flagged on a guess. */
export function stockStatus(qty: number | null, min?: number): StockStatus {
  if (qty == null) return "uncounted";
  if (qty <= 0) return "out";
  return min != null && qty < min ? "low" : "in";
}

/** Prices come from the full bar, so they show even for items no ticked menu uses. Only this venue's list is read. */
export function venueStock(s: State, venueId: string, opts: { costs?: boolean } = {}): VenueStock | null {
  const count = s.stock.find((c) => c.venueId === venueId);
  if (!count) return null;
  const rows = Object.entries(count.items).map(([name, e]): StockRow => {
    const i = s.ingredients.find((x) => x.name === name);
    const row: StockRow = { name, product: i?.product, category: i?.category ?? "Other", qty: e.qty, unit: e.unit, min: e.min, status: stockStatus(e.qty, e.min) };
    if (opts.costs) row.price = i?.price ?? null;
    return row;
  });
  return { asOf: count.asOf, rows: rows.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)) };
}

export const stockTotals = (rows: StockRow[]): Record<StockStatus, number> => {
  const t: Record<StockStatus, number> = { in: 0, low: 0, out: 0, uncounted: 0 };
  for (const r of rows) t[r.status]++;
  return t;
};

/** "24x330ml" holds 24 bottles. Stock is counted in these units; prices are per bottle. */
export const packCount = (unit?: string) => Number(unit?.match(/^(\d+)x/)?.[1] ?? 1);

/** Stock value of a line, or null when the price isn't known. */
export const stockValue = (e: Pick<StockEntry, "qty" | "unit">, price: number | null | undefined) => (price == null || e.qty == null ? null : e.qty * packCount(e.unit) * price);
