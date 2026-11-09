import { isInStock, stockStatus } from "./stock";

// More to Sip: drinks a guest orders as they are (beer, wine, soft drinks), on the QR menu while the venue has them. Pure: no database, no browser.

/** One venue holding, as the public menu reads it: the shared definition's override and selling price, and the venue's own stock row.
 *  onMoreToSip: null = follow the category (every category but Syrups, customerFacingCategory), true = always listed, false = never. */
export type SipSource = {
  name: string; category: string | null; onMoreToSip: boolean | null; sellPrice: number | null;
  qty: number | null; minQty: number | null; removedAt: string | null;
};
/** What the guest sees: a name and a selling price (null = none set, not shown). Never a quantity, cost or supplier. */
export type SipItem = { name: string; price: number | null };
export type SipGroup = { category: string; items: SipItem[] };

/** Every category is listed except syrups ("Syrups", or a sub-category of it), which only go into drinks. Ignores case and spacing. Nothing else is guessed:
 *  an item that shouldn't be offered (bitters, foamer) is set to Never on the Ingredients page. */
export const SYRUPS = "Syrups";
export const customerFacingCategory = (category: string | null) => (category ?? "").split("/")[0]!.trim().toLowerCase() !== SYRUPS.toLowerCase();
/** On More to Sip: the override when set, else the category. */
export const isCustomerDrink = (r: Pick<SipSource, "onMoreToSip" | "category">) => r.onMoreToSip ?? customerFacingCategory(r.category);

/** "Wine / Red" as a heading: "Wine · Red". No category is "Other". */
export const sipCategory = (category: string | null) => (category?.trim() ? category.split("/").map((p) => p.trim()).filter(Boolean).join(" · ") : "Other");

/** The drinks the venue has (all but syrups, unless overridden): on its list (not removed) and In stock or Running low, the same rule as Stock and Ingredients (isInStock).
 *  Not counted and Out of stock aren't listed. Grouped by category, categories and names in alphabetical order, one entry per name. */
export function moreToSip(rows: readonly SipSource[]): SipGroup[] {
  const groups = new Map<string, Map<string, SipItem>>();
  for (const r of rows) {
    if (!isCustomerDrink(r) || r.removedAt || !isInStock(stockStatus(r.qty, r.minQty ?? undefined))) continue;
    const cat = sipCategory(r.category);
    const items = groups.get(cat) ?? new Map<string, SipItem>();
    const key = r.name.trim().toLowerCase();
    if (!items.has(key)) items.set(key, { name: r.name.trim(), price: r.sellPrice ?? null });
    groups.set(cat, items);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });
  return [...groups].sort(([a], [b]) => byName(a, b)).map(([category, items]) => ({ category, items: [...items.values()].sort((a, b) => byName(a.name, b.name)) }));
}
