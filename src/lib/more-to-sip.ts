import { isInStock, stockStatus } from "./stock";

// More to Sip: drinks a guest orders as they are (beer, wine, soft drinks), on the QR menu while the venue has them. Pure: no database, no browser.

/** One venue holding, as the public menu reads it: the shared definition's tick and selling price, and the venue's own stock row. */
export type SipSource = {
  name: string; category: string | null; onMoreToSip: boolean; sellPrice: number | null;
  qty: number | null; minQty: number | null; removedAt: string | null;
};
/** What the guest sees: a name and a selling price (null = none set, not shown). Never a quantity, cost or supplier. */
export type SipItem = { name: string; price: number | null };
export type SipGroup = { category: string; items: SipItem[] };

/** "Wine / Red" as a heading: "Wine · Red". No category is "Other". */
export const sipCategory = (category: string | null) => (category?.trim() ? category.split("/").map((p) => p.trim()).filter(Boolean).join(" · ") : "Other");

/** The ticked items the venue has: on its list (not removed) and In stock or Running low, the same rule as Stock and Ingredients (isInStock).
 *  Not counted and Out of stock aren't listed. Grouped by category, categories and names in alphabetical order, one entry per name. */
export function moreToSip(rows: readonly SipSource[]): SipGroup[] {
  const groups = new Map<string, Map<string, SipItem>>();
  for (const r of rows) {
    if (!r.onMoreToSip || r.removedAt || !isInStock(stockStatus(r.qty, r.minQty ?? undefined))) continue;
    const cat = sipCategory(r.category);
    const items = groups.get(cat) ?? new Map<string, SipItem>();
    const key = r.name.trim().toLowerCase();
    if (!items.has(key)) items.set(key, { name: r.name.trim(), price: r.sellPrice ?? null });
    groups.set(cat, items);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });
  return [...groups].sort(([a], [b]) => byName(a, b)).map(([category, items]) => ({ category, items: [...items.values()].sort((a, b) => byName(a.name, b.name)) }));
}
