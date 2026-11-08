import { APERITIFS, drinkType, menusOf, type Cocktail } from "./cocktails";

/** One price on the price list: a cocktail on one menu. The same cocktail may cost differently on each of its menus.
 *  menu missing = an entry saved before prices were per menu; normalizePriceList turns it into one per menu. */
export type MenuItem = { cocktailId: string; price: number; menu?: string };

type Placed = Pick<Cocktail, "tags" | "section" | "menus" | "brands">;

/** The menus a drink is priced on: its menus, or Aperitifs for an aperitif chosen by restaurant (it is listed there, as sectionsAt does). */
export function priceMenusOf(c: Placed): string[] {
  return drinkType(c) === "aperitif" && c.brands ? [APERITIFS] : menusOf(c);
}

/** Every entry gets a menu: an old menu-less entry becomes the same price on each of the drink's menus that has no price of its own.
 *  One entry per cocktail and menu (the first wins). An old entry for a cocktail that no longer exists is kept as it is. */
export function normalizePriceList(menu: readonly MenuItem[] | undefined, cocktails: readonly (Placed & { id: string })[]): MenuItem[] {
  const list = (menu ?? []).filter((m) => m && typeof m.cocktailId === "string" && typeof m.price === "number" && Number.isFinite(m.price));
  const out: MenuItem[] = [];
  const seen = new Set<string>();
  const add = (m: MenuItem) => {
    const k = `${m.cocktailId}\u0000${m.menu ?? ""}`;
    if (!seen.has(k)) { seen.add(k); out.push(m); }
  };
  for (const m of list) if (m.menu) add({ cocktailId: m.cocktailId, menu: m.menu, price: m.price });
  for (const m of list) {
    if (m.menu) continue;
    const c = cocktails.find((x) => x.id === m.cocktailId);
    if (!c) { add({ cocktailId: m.cocktailId, price: m.price }); continue; }
    for (const menu of priceMenusOf(c)) add({ cocktailId: m.cocktailId, menu, price: m.price });
  }
  return out;
}

/** The cocktail's price on a menu, or null when none is set (shown as "—", never as zero). */
export function priceOn(menu: readonly MenuItem[], cocktailId: string, menuName: string): number | null {
  return menu.find((m) => m.cocktailId === cocktailId && m.menu === menuName)?.price ?? null;
}

/** Set (or, with null, clear) one cocktail's price on one menu. Other entries keep their order. */
export function setPriceOn(menu: readonly MenuItem[], cocktailId: string, menuName: string, price: number | null): MenuItem[] {
  const at = menu.findIndex((m) => m.cocktailId === cocktailId && m.menu === menuName);
  if (price == null) return at < 0 ? [...menu] : menu.filter((_, i) => i !== at);
  if (at < 0) return [...menu, { cocktailId, menu: menuName, price }];
  return menu.map((m, i) => (i === at ? { ...m, price } : m));
}

/** Set a cocktail's prices on several menus at once (null clears that menu). Prices on menus not named are kept. */
export function setPrices(menu: readonly MenuItem[], cocktailId: string, prices: Record<string, number | null>): MenuItem[] {
  return Object.entries(prices).reduce<MenuItem[]>((list, [m, p]) => setPriceOn(list, cocktailId, m, p), [...menu]);
}

/** A typed price: "" = no price (null), a number of 0 or more rounded to pence, anything else undefined (not accepted). */
export function parsePrice(text: string): number | null | undefined {
  const t = text.trim().replace(/^[£$€¥]|^kr\s*/i, "");
  if (!t) return null;
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(t)) return undefined; // "12." while typing is 12
  return Math.round(Number(t) * 100) / 100;
}

/** How a price sits in an input: two decimals unless whole ("12", "12.50"), "" when none. */
export const priceInput = (p: number | null | undefined) => (p == null ? "" : Number.isInteger(p) ? String(p) : p.toFixed(2));

export type PriceRow<C> = { c: C; price: number | null };
export type PriceGroup<C> = { menu: string; rows: PriceRow<C>[] };

/** The price list by menu: each configured menu (in order) with every cocktail on it and its price there, then Aperitifs when an
 *  aperitif is listed by restaurant. orphans: prices for a menu the cocktail is no longer on (or a cocktail that's gone), kept, not lost. */
export function priceGroups<C extends Placed & { id: string }>(cocktails: readonly C[], sections: readonly string[], menu: readonly MenuItem[]) {
  const names = [...sections];
  if (cocktails.some((c) => priceMenusOf(c).includes(APERITIFS)) && !names.includes(APERITIFS)) names.push(APERITIFS);
  const groups: PriceGroup<C>[] = names.map((m) => ({
    menu: m,
    rows: cocktails.filter((c) => priceMenusOf(c).includes(m)).map((c) => ({ c, price: priceOn(menu, c.id, m) })),
  }));
  const orphans = menu.filter((m) => {
    const c = cocktails.find((x) => x.id === m.cocktailId);
    return !c || !m.menu || !priceMenusOf(c).includes(m.menu) || !names.includes(m.menu);
  });
  return { groups, orphans };
}
