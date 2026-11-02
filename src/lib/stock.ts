import type { State } from "./store";

/** One line of a venue's stock list. min is the running-low level, set per item by the admin. */
export type StockEntry = { qty: number; unit?: string | undefined; min?: number | undefined };
/** A venue's stock list, keyed by ingredient name. */
export type StockCount = { venueId: string; asOf: string; items: Record<string, StockEntry> };
export type StockStatus = "in" | "low" | "out";
export const STOCK_STATUSES: StockStatus[] = ["in", "low", "out"];
export const stockStatusLabel: Record<StockStatus, string> = { in: "In stock", low: "Running low", out: "Out of stock" };

/** What a venue may see of its own list: no prices, suppliers or item codes. */
export type StockRow = { name: string; product?: string | undefined; category: string; qty: number; unit?: string | undefined; min?: number | undefined; status: StockStatus };
export type VenueStock = { asOf: string; rows: StockRow[] };

/** Without a minimum, an item can only be in or out of stock: nothing is flagged on a guess. */
export function stockStatus(qty: number, min?: number): StockStatus {
  if (qty <= 0) return "out";
  return min != null && qty < min ? "low" : "in";
}

export function venueStock(s: State, venueId: string): VenueStock | null {
  const count = s.stock.find((c) => c.venueId === venueId);
  if (!count) return null;
  const rows = Object.entries(count.items).map(([name, e]) => {
    const i = s.ingredients.find((x) => x.name === name);
    return { name, product: i?.product, category: i?.category ?? "Other", qty: e.qty, unit: e.unit, min: e.min, status: stockStatus(e.qty, e.min) };
  });
  return { asOf: count.asOf, rows: rows.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)) };
}

/** "24x330ml" holds 24 bottles. Stock is counted in these units; prices are per bottle. */
export const packCount = (unit?: string) => Number(unit?.match(/^(\d+)x/)?.[1] ?? 1);

/** Stock value of a line, or null when the price isn't known. */
export const stockValue = (e: Pick<StockEntry, "qty" | "unit">, price: number | null | undefined) => (price == null ? null : e.qty * packCount(e.unit) * price);
