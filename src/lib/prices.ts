import { APERITIFS, drinkType, menuOrder, menusOf, type Cocktail } from "./cocktails";

/** A cocktail's own price on one menu. The same cocktail may cost differently on each of its menus.
 *  menu missing = an entry saved before prices were per menu; normalizePriceList turns it into one per menu. */
export type DrinkPrice = { cocktailId: string; price: number; menu?: string };
/** How a whole menu is priced. flat: one price for the whole menu instead of each drink's own (the drinks' own prices are kept for
 *  switching back). price null = the flat price isn't set yet. Kept in the price list so it is as private as the prices are. */
export type MenuPrice = { menu: string; flat: boolean; price: number | null };
/** The price list (bar_state `menu`): drink prices and menu pricing, one of each per cocktail and menu / per menu. */
export type MenuItem = DrinkPrice | MenuPrice;

/** The Classics menu is always priced drink by drink. */
export const CLASSICS = "Classics";
export const canPriceFlat = (menu: string) => menu !== CLASSICS;

export const isMenuPrice = (m: MenuItem): m is MenuPrice => typeof (m as MenuPrice).flat === "boolean" && !("cocktailId" in m);
export const isDrinkPrice = (m: MenuItem): m is DrinkPrice => !isMenuPrice(m);
const drinkPrices = (list: readonly MenuItem[]) => list.filter(isDrinkPrice);

type Placed = Pick<Cocktail, "tags" | "section" | "menus" | "brands">;

/** The menus a drink is priced on: the menus it was put on. An aperitif is priced on its own menus too, in their Aperitifs section. */
export function priceMenusOf(c: Placed): string[] {
  return menusOf(c);
}

const okPrice = (p: unknown): p is number => typeof p === "number" && Number.isFinite(p) && p >= 0;

/** Every drink price gets a menu: an old menu-less one (or one saved under a separate Aperitifs menu the drink isn't on) becomes the same price on each of
 *  the drink's menus that has no price of its own. One entry per cocktail and menu, one pricing per menu (the first wins). An old entry for a cocktail
 *  that no longer exists is kept as it is. */
export function normalizePriceList(menu: readonly MenuItem[] | undefined, cocktails: readonly (Placed & { id: string })[]): MenuItem[] {
  const raw = Array.isArray(menu) ? menu.filter((m) => m && typeof m === "object") : [];
  const out: MenuItem[] = [];
  const seen = new Set<string>();
  const add = (k: string, m: MenuItem) => { if (!seen.has(k)) { seen.add(k); out.push(m); } };
  for (const m of raw) {
    if (isMenuPrice(m) && typeof m.menu === "string" && m.menu) add(`menu\u0000${m.menu}`, { menu: m.menu, flat: m.flat, price: okPrice(m.price) ? m.price : null });
  }
  const drinks = raw.filter((m): m is DrinkPrice => !isMenuPrice(m) && typeof (m as DrinkPrice).cocktailId === "string" && okPrice((m as DrinkPrice).price));
  const misplaced = (m: DrinkPrice, c: (Placed & { id: string }) | undefined) => !m.menu || (m.menu === APERITIFS && !!c && !priceMenusOf(c).includes(APERITIFS));
  const key = (id: string, menu?: string) => `drink\u0000${id}\u0000${menu ?? ""}`;
  for (const m of drinks) {
    const c = cocktails.find((x) => x.id === m.cocktailId);
    if (!misplaced(m, c)) add(key(m.cocktailId, m.menu), { cocktailId: m.cocktailId, menu: m.menu!, price: m.price });
  }
  for (const m of drinks) {
    const c = cocktails.find((x) => x.id === m.cocktailId);
    if (!misplaced(m, c)) continue;
    if (!c) { add(key(m.cocktailId), { cocktailId: m.cocktailId, price: m.price }); continue; }
    for (const menu of priceMenusOf(c)) add(key(m.cocktailId, menu), { cocktailId: m.cocktailId, menu, price: m.price });
  }
  return out;
}

/** How a menu is priced. Classics is always drink by drink, whatever is stored. */
export function pricingOf(list: readonly MenuItem[], menu: string): { flat: false } | { flat: true; price: number | null } {
  const p = list.find((m): m is MenuPrice => isMenuPrice(m) && m.menu === menu);
  return p?.flat && canPriceFlat(menu) ? { flat: true, price: p.price } : { flat: false };
}

/** Switch a menu between one flat price and each drink's own price. A flat price already set is kept for switching back; drink prices are never touched. */
export function setPricingMode(list: readonly MenuItem[], menu: string, flat: boolean): MenuItem[] {
  if (flat && !canPriceFlat(menu)) return [...list];
  const at = list.findIndex((m) => isMenuPrice(m) && m.menu === menu);
  if (at < 0) return flat ? [...list, { menu, flat: true, price: null }] : [...list];
  return list.map((m, i) => (i === at ? { ...(m as MenuPrice), flat } : m));
}

/** Set (or, with null, clear) a menu's flat price. */
export function setMenuPrice(list: readonly MenuItem[], menu: string, price: number | null): MenuItem[] {
  const at = list.findIndex((m) => isMenuPrice(m) && m.menu === menu);
  if (at < 0) return [...list, { menu, flat: true, price }];
  return list.map((m, i) => (i === at ? { ...(m as MenuPrice), price } : m));
}

/** The cocktail's own price on a menu, or null when none is set (shown as "—", never as zero). */
export function priceOn(menu: readonly MenuItem[], cocktailId: string, menuName: string): number | null {
  return drinkPrices(menu).find((m) => m.cocktailId === cocktailId && m.menu === menuName)?.price ?? null;
}

/** What the cocktail costs on a menu as the guest sees it: the menu's flat price, or the drink's own. */
export function shownPrice(menu: readonly MenuItem[], cocktailId: string, menuName: string): { flat: boolean; price: number | null } {
  const p = pricingOf(menu, menuName);
  return p.flat ? { flat: true, price: p.price } : { flat: false, price: priceOn(menu, cocktailId, menuName) };
}

/** Set (or, with null, clear) one cocktail's price on one menu. Other entries keep their order. */
export function setPriceOn(menu: readonly MenuItem[], cocktailId: string, menuName: string, price: number | null): MenuItem[] {
  const at = menu.findIndex((m) => isDrinkPrice(m) && m.cocktailId === cocktailId && m.menu === menuName);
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

/** A price as the app shows it everywhere (the price list, the editor, the QR menu): the currency then two decimals, "—" when there is none, never zero. */
export const formatMoney = (n: number | null | undefined, currency: string) => (n == null ? "—" : `${currency}${n.toFixed(2)}`);

/** How a price sits in an input: two decimals unless whole ("12", "12.50"), "" when none. */
export const priceInput = (p: number | null | undefined) => (p == null ? "" : Number.isInteger(p) ? String(p) : p.toFixed(2));

export type PriceRow<C> = { c: C; price: number | null; aperitif: boolean };
export type PriceGroup<C> = { menu: string; flat: boolean; menuPrice: number | null; rows: PriceRow<C>[] };

/** The price list by menu: each configured menu (in order) with its pricing and every cocktail on it, aperitifs first (its Aperitifs section),
 *  then by course, with the drink's own price there. orphans: drink prices for a menu the cocktail is no longer on (or a cocktail that's gone), kept, not lost. */
export function priceGroups<C extends Placed & { id: string }>(cocktails: readonly C[], sections: readonly string[], menu: readonly MenuItem[]) {
  const groups: PriceGroup<C>[] = sections.map((m) => {
    const p = pricingOf(menu, m);
    const on = cocktails.filter((c) => priceMenusOf(c).includes(m));
    return {
      menu: m, flat: p.flat, menuPrice: p.flat ? p.price : null,
      rows: menuOrder(on.map((c) => ({ c, tags: c.tags })), []).map(({ c }) => ({ c, price: priceOn(menu, c.id, m), aperitif: drinkType(c) === "aperitif" })),
    };
  });
  const orphans = drinkPrices(menu).filter((m) => {
    const c = cocktails.find((x) => x.id === m.cocktailId);
    return !c || !m.menu || !priceMenusOf(c).includes(m.menu) || !sections.includes(m.menu);
  });
  return { groups, orphans };
}
