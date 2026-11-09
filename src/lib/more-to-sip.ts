import { isInStock, stockStatus } from "./stock";

// More to Sip: drinks a guest orders as they are (beer, wine, soft drinks), on the QR menu while the venue has them. Pure: no database, no browser.

/** One venue holding, as the public menu reads it: the shared definition's override and selling price, and the venue's own stock row.
 *  onMoreToSip: null = follow the category (every category but Syrups, customerFacingCategory), true = always listed, false = never. */
export type SipSource = {
  name: string; category: string | null; onMoreToSip: boolean | null; sellPrice: number | null;
  /** The menus the item is on (ingredients.sip_menus); empty = on none, so only under All. */
  sipMenus?: readonly string[] | undefined;
  /** The shared definition's id, which one venue's own edits name (VenueSipEdits). */
  ingredientId?: string | undefined;
  qty: number | null; minQty: number | null; removedAt: string | null;
};
/** What the guest sees: a name, a selling price (null = none set, not shown) and which of this venue's menus it's on (for the filters). Never a quantity,
 *  cost or supplier. */
export type SipItem = { name: string; price: number | null; menus: string[] };
export type SipGroup = { category: string; items: SipItem[] };

/** Every category is listed except syrups ("Syrups", or a sub-category of it), which only go into drinks. Ignores case and spacing. Nothing else is guessed:
 *  an item that shouldn't be offered (bitters, foamer) is set to Never on the Ingredients page. */
export const SYRUPS = "Syrups";
export const customerFacingCategory = (category: string | null) => (category ?? "").split("/")[0]!.trim().toLowerCase() !== SYRUPS.toLowerCase();
/** On More to Sip: the override when set, else the category. */
export const isCustomerDrink = (r: Pick<SipSource, "onMoreToSip" | "category">) => r.onMoreToSip ?? customerFacingCategory(r.category);

/** One venue's own edits to its More to Sip list (venues.sip_removed / sip_added, migration 0041), by ingredient id: removed takes an item off here
 *  although the brand's rule lists it; added lists it here although the rule doesn't. Neither touches the stock list, the brand or other venues. */
export type VenueSipEdits = { removed: string[]; added: string[] };
export const NO_SIP_EDITS: VenueSipEdits = { removed: [], added: [] };
/** Reads the stored lists leniently: anything but strings, and repeats, are dropped. */
export function readSipEdits(removed: unknown, added: unknown): VenueSipEdits {
  const list = (x: unknown) => (Array.isArray(x) ? [...new Set(x.filter((v): v is string => typeof v === "string" && !!v.trim()))] : []);
  return { removed: list(removed), added: list(added) };
}
/** Listed at this venue: its own edit when it has one, else the brand's rule (isCustomerDrink). */
export function listedHere(r: Pick<SipSource, "onMoreToSip" | "category" | "ingredientId">, edits: VenueSipEdits = NO_SIP_EDITS): boolean {
  const id = r.ingredientId;
  if (id && edits.removed.includes(id)) return false;
  if (id && edits.added.includes(id)) return true;
  return isCustomerDrink(r);
}
/** Take an item off this venue's More to Sip: undo an addition here; record a removal only if the brand's rule would still list it. */
export function sipRemoveHere(edits: VenueSipEdits, r: Pick<SipSource, "onMoreToSip" | "category"> & { ingredientId: string }): VenueSipEdits {
  const added = edits.added.filter((x) => x !== r.ingredientId);
  const removed = isCustomerDrink(r) && !edits.removed.includes(r.ingredientId) ? [...edits.removed, r.ingredientId] : edits.removed;
  return { removed, added };
}
/** Put an item on this venue's More to Sip: undo a removal here; record an addition only if the brand's rule wouldn't list it. */
export function sipAddHere(edits: VenueSipEdits, r: Pick<SipSource, "onMoreToSip" | "category"> & { ingredientId: string }): VenueSipEdits {
  const removed = edits.removed.filter((x) => x !== r.ingredientId);
  const added = !isCustomerDrink(r) && !edits.added.includes(r.ingredientId) ? [...edits.added, r.ingredientId] : edits.added;
  return { removed, added };
}
/** The items the venue's Edit Menu offers: what it has in stock now (the Stock page's rule, never Not counted or Out of stock), syrups left out unless
 *  they're listed anyway, one per ingredient, in category then name order, each saying whether it's listed here. */
export function sipEditorItems<T extends SipSource & { ingredientId: string }>(rows: readonly T[], edits: VenueSipEdits = NO_SIP_EDITS): (T & { listed: boolean })[] {
  const seen = new Set<string>();
  return rows
    .filter((r) => !r.removedAt && isInStock(stockStatus(r.qty, r.minQty ?? undefined)))
    .map((r) => ({ ...r, listed: listedHere(r, edits) }))
    .filter((r) => (customerFacingCategory(r.category) || r.listed) && !seen.has(r.ingredientId) && !!seen.add(r.ingredientId))
    .sort((a, b) => sipCategory(a.category).localeCompare(sipCategory(b.category)) || a.name.localeCompare(b.name));
}

/** "Wine / Red" as a heading: "Wine · Red". No category is "Other". */
export const sipCategory = (category: string | null) => (category?.trim() ? category.split("/").map((p) => p.trim()).filter(Boolean).join(" · ") : "Other");

/** The drinks the venue has (all but syrups, unless overridden for the brand or edited at this venue): on its list (not removed) and In stock or Running low, the same rule as Stock and Ingredients (isInStock).
 *  Not counted and Out of stock aren't listed. Grouped by category, categories and names in alphabetical order, one entry per name. */
export function moreToSip(rows: readonly SipSource[], venueMenus: readonly string[] = [], edits: VenueSipEdits = NO_SIP_EDITS): SipGroup[] {
  const groups = new Map<string, Map<string, SipItem>>();
  for (const r of rows) {
    if (!listedHere(r, edits) || r.removedAt || !isInStock(stockStatus(r.qty, r.minQty ?? undefined))) continue;
    const cat = sipCategory(r.category);
    const items = groups.get(cat) ?? new Map<string, SipItem>();
    const key = r.name.trim().toLowerCase();
    // Only the venue's own menus, in its order, matched ignoring case and spacing: a menu it doesn't have never becomes a filter.
    const on = new Set((r.sipMenus ?? []).map((m) => m.trim().toLowerCase()));
    const menus = venueMenus.filter((m) => on.has(m.trim().toLowerCase()));
    const had = items.get(key);
    if (!had) items.set(key, { name: r.name.trim(), price: r.sellPrice ?? null, menus });
    else had.menus = venueMenus.filter((m) => had.menus.includes(m) || menus.includes(m));
    groups.set(cat, items);
  }
  const byName = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });
  return [...groups].sort(([a], [b]) => byName(a, b)).map(([category, items]) => ({ category, items: [...items.values()].sort((a, b) => byName(a.name, b.name)) }));
}

/** The menu filters after All: the venue's menus (in its order) with at least one listed item. A menu with none gets no filter. */
export const sipMenuFilters = (groups: readonly SipGroup[], venueMenus: readonly string[]) =>
  venueMenus.filter((m) => groups.some((g) => g.items.some((i) => i.menus.includes(m))));

/** The groups under one filter: "" (All) is every item; a menu is the items on it, empty categories dropped. */
export const sipFilter = (groups: readonly SipGroup[], menu: string): SipGroup[] =>
  !menu ? [...groups] : groups.map((g) => ({ ...g, items: g.items.filter((i) => i.menus.includes(menu)) })).filter((g) => g.items.length);
