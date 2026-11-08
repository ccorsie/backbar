import type { CatalogueRow } from "./inventory";

/** One line of a stock count. qty null = on the list but not counted yet. min is the running-low level. */
export type StockEntry = { qty: number | null; unit?: string | undefined; min?: number | undefined };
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

/** The one rule for "the venue has it" (recipes it can make, Ingredients' In stock filter): in stock or running low. Out of stock and not counted don't count. */
export const isInStock = (status: StockStatus) => status === "in" || status === "low";

/** A venue's stock list, from its own active catalogue rows (inventory records). Null when it holds nothing. asOf is the latest count date, null until something is counted.
 *  With costs, each row's price is the venue's own, falling back to the reference price. Rows never carry suppliers or item codes. */
export function venueStock(catalogue: readonly CatalogueRow[], opts: { costs?: boolean } = {}): VenueStock | null {
  const active = catalogue.filter((r) => !r.removedAt);
  if (!active.length) return null;
  const rows = active.map((r): StockRow => {
    const row: StockRow = { name: r.name, category: r.category || "Other", qty: r.qty, status: stockStatus(r.qty, r.minQty ?? undefined) };
    if (r.product) row.product = r.product;
    if (r.unit) row.unit = r.unit;
    if (r.minQty !== null) row.min = r.minQty;
    if (opts.costs) row.price = r.price ?? r.referencePrice ?? null;
    return row;
  });
  const counted = active.map((r) => r.countedAt).filter((d): d is string => !!d).sort();
  return { asOf: counted.length ? counted[counted.length - 1]!.slice(0, 10) : null, rows: rows.sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name)) };
}

export const stockTotals = (rows: StockRow[]): Record<StockStatus, number> => {
  const t: Record<StockStatus, number> = { in: 0, low: 0, out: 0, uncounted: 0 };
  for (const r of rows) t[r.status]++;
  return t;
};

/** One venue's four status counts from overview rows (Home). Null when the venue holds nothing; counted is false while nothing there has been counted. */
export function venueTotals(rows: readonly { venueId: string; qty: number | null; minQty: number | null }[], venueId: string): { totals: Record<StockStatus, number>; counted: boolean } | null {
  const mine = rows.filter((r) => r.venueId === venueId);
  if (!mine.length) return null;
  return { totals: stockTotals(mine.map((r) => ({ name: "", category: "", qty: r.qty, status: stockStatus(r.qty, r.minQty ?? undefined) }))), counted: mine.some((r) => r.qty !== null) };
}

/** "24x330ml" holds 24 bottles. Stock is counted in these units; prices are per bottle. */
export const packCount = (unit?: string) => Number(unit?.match(/^(\d+)x/)?.[1] ?? 1);

/** Stock value of a line, or null when the price isn't known. */
export const stockValue = (e: Pick<StockEntry, "qty" | "unit">, price: number | null | undefined) => (price == null || e.qty == null ? null : e.qty * packCount(e.unit) * price);
