import type { State } from "./store";
import { APERITIFS, courseOf, isNonAlcoholic, menuOrder, menusOf, sectionsAt, servesAt } from "./cocktails";
import { pricingOf, shownPrice } from "./prices";
import { can, ROLES, type Role } from "./permissions";
import { isInStock, type VenueStock } from "./stock";
import { poursAt, STOCK_WINES, wineLabel, wineOrigin } from "./wines";

export type BasketLine = { kind: "cocktail" | "ingredient" | "wine"; id: string; qty: number };
export type RequestItem = { kind: "cocktail" | "ingredient" | "wine"; id: string; name: string; qty: number; detail: string };
export const STATUSES = ["submitted", "in_progress", "fulfilled", "cancelled"] as const;
export type Status = (typeof STATUSES)[number];
export const statusLabel: Record<Status, string> = { submitted: "Submitted", in_progress: "In progress", fulfilled: "Fulfilled", cancelled: "Cancelled" };

/** The site a venue's name refers to, as used on the course wine list: "Six by Nico Leeds" -> "Leeds". */
export const venueLocation = (name: string) => name.replace(/^Six by Nico\s+/i, "");

/** The slice of the bar a venue may see: only cocktails on its menus, the ingredients they use,
 *  the wines poured at its site or held on its own stock list, and that stock list. Prices and ingredient suppliers and item codes only when opts.costs is true.
 *  s.ingredients and opts.stock come from the venue's own inventory records (see loadInventory); a stock wine shows only when its item is active on that list.
 *  Supplier names on recipe lines stay visible to every role. */
export function venueView(s: State, menus: string[], venue?: { id: string; name: string }, opts: { costs?: boolean; stock?: VenueStock | null; organisationId?: string | null | undefined } = {}): State {
  const costs = opts.costs === true;
  // Which drinks: servesAt (its menus and, when limited, its restaurants). A drink limited to some restaurants needs the venue's organisation.
  const cocktails = s.cocktails.filter((c) => servesAt(c, { menus, organisationId: opts.organisationId }));
  const used = new Set(cocktails.flatMap((c) => c.ingredients.map((r) => r.name)));
  const own = venue ? (opts.stock ?? null) : null;
  const held = new Set(own?.rows.map((r) => r.name) ?? []);
  const { stock: _legacy, ...base } = s as State & { stock?: unknown };
  return {
    ...base,
    cocktails,
    wines: s.wines.filter((w) => {
      if (w.section === STOCK_WINES) return !!w.stockItem && held.has(w.stockItem);
      return menus.includes(w.section || "Classics") && (!venue || poursAt(w, venueLocation(venue.name)));
    }).map((w) => ({ ...w, price: costs ? w.price : null })),
    ingredients: s.ingredients.filter((i) => used.has(i.name)).map((i) => {
      if (costs) return i;
      const { supplier: _s, itemCode: _c, ...rest } = i;
      return { ...rest, price: null };
    }),
    // A venue has what its own stock list says it has (the same status as the Stock page), never the Super Admin's own shelf.
    shelf: venue ? (own?.rows ?? []).filter((r) => isInStock(r.status)).map((r) => r.name) : s.shelf.filter((n) => used.has(n)),
    sections: s.sections.filter((x) => menus.includes(x)),
    venueStock: own ? { asOf: own.asOf, rows: own.rows.map((r) => { const { price, ...rest } = r; return costs ? r : rest; }) } : null, collections: [], menu: [], shopping: [], favs: [], ratings: {}, notes: {},
  };
}

/** A venue that holds inventory or has any request is archived (kept for history and the database's links), never deleted. */
export const venueRemoval = (held: { requests: number; stockRequests: number; inventory: number; compliance: number }): "archive" | "delete" =>
  held.requests || held.stockRequests || held.inventory || held.compliance ? "archive" : "delete";

/** The caller's role, read from the verified session. Anything unrecognised is treated as the least powerful role. */
export async function myRole(supabase: any): Promise<Role> {
  const { data } = await supabase.rpc("my_role");
  return (ROLES as readonly string[]).includes(data) ? (data as Role) : "viewer";
}

/** Only some roles may send supply requests; the server checks this, never the browser. */
export function assertCanSubmit(role: Role): void {
  if (!can(role, "submitRequests")) throw new Error("Your role can't submit requests.");
}

/** Turn a basket into a saved snapshot; anything not on the venue's menus is rejected. */
export function snapshotBasket(view: State, lines: BasketLine[]): RequestItem[] {
  if (!lines.length) throw new Error("Your basket is empty.");
  return lines.map((l) => {
    const qty = Math.floor(Number(l.qty));
    if (!(qty >= 1 && qty <= 999)) throw new Error("Quantities must be between 1 and 999.");
    if (l.kind === "cocktail") {
      const c = view.cocktails.find((x) => x.id === l.id);
      if (!c) throw new Error("A drink in your basket is no longer on your menu.");
      return { kind: "cocktail", id: c.id, name: c.name, qty, detail: `${c.section} · ${c.glass}` };
    }
    if (l.kind === "wine") {
      const w = view.wines.find((x) => x.id === l.id);
      if (!w) throw new Error("A wine in your basket is no longer on your menu.");
      return { kind: "wine", id: w.id, name: wineLabel(w), qty, detail: `${w.section} · ${wineOrigin(w)}` };
    }
    const i = view.ingredients.find((x) => x.name === l.id);
    if (i) return { kind: "ingredient", id: i.name, name: i.name, qty, detail: i.bottleMl ? `${i.category} · ${i.bottleMl}ml` : i.category };
    // Anything else active on the venue's own stock list (added from the Stock page), even if no recipe uses it.
    const r = view.venueStock?.rows.find((x) => x.name === l.id);
    if (!r) throw new Error("An item in your basket is no longer available to your venue.");
    return { kind: "ingredient", id: r.name, name: r.name, qty, detail: r.unit ? `${r.category} · ${r.unit}` : r.category };
  });
}

/** The venue item a request line is for, by name, for the database to match against the venue's list: an ingredient names itself, a wine its stock item, a cocktail nothing (it stays a note). */
export function requestItemName(line: RequestItem, s: State): string | null {
  if (line.kind === "ingredient") return line.name;
  if (line.kind === "wine") return s.wines.find((w) => w.id === line.id)?.stockItem ?? null;
  return null;
}

/** What a customer scanning a venue's QR code may see: names, glass, ingredients, photo and the selling price from the price list. No costs, ingredient or
 *  wine prices, suppliers or stock. course: from the drink's tags (courseOf), null when the source gives none. Drinks come in menu order (menuOrder).
 *  price: the drink's own price on that menu, null when the menu has one flat price or none is set (never shown as zero). */
export type CustomerDrink = { id: string; name: string; section: string; course: string | null; nonAlcoholic: boolean; glass: string; method: string; garnish: string; ingredients: string[]; price: number | null; image?: string | undefined; imageUrl?: string | undefined };
/** menuPrices: the flat price of each of the venue's menus priced as one menu, only once it is set. */
export type CustomerMenu = { sections: string[]; drinks: CustomerDrink[]; currency: string; menuPrices: Record<string, number> };
/** A drink on two of the venue's menus is listed under each, at that menu's price; an aperitif sits in its own menus (their Aperitifs course). Only an aperitif
 *  served by restaurant that is on none of the venue's menus goes under a separate Aperitifs heading, first, at its own price on the first of its menus. */
export function customerMenu(s: State, menus: string[], organisationId?: string | null): CustomerMenu {
  const v = venueView(s, menus, undefined, { organisationId });
  const placed = v.cocktails.flatMap((c) => sectionsAt(c, { menus, organisationId }).map((section) => ({ ...c, section })));
  const sections = placed.some((c) => c.section === APERITIFS) ? [APERITIFS, ...v.sections] : v.sections;
  const drinks = menuOrder(placed, sections);
  // The price list as the Price list page shows it (s.menu, normalised), so a price entered once there is the price here.
  // Each listed copy has its section replaced by where it's listed, so a drink's own menus come from the venue's view of it.
  const ownMenus = new Map(v.cocktails.map((c) => [c.id, menusOf(c)]));
  const priceAt = (id: string, section: string) => {
    const own = ownMenus.get(id) ?? [section];
    const menu = section === APERITIFS && !own.includes(APERITIFS) ? own[0]! : section;
    const p = shownPrice(s.menu, id, menu);
    return p.flat ? null : p.price;
  };
  const menuPrices: Record<string, number> = {};
  for (const m of sections) { const p = pricingOf(s.menu, m); if (p.flat && p.price != null) menuPrices[m] = p.price; }
  return {
    sections, currency: s.currency, menuPrices,
    drinks: drinks.map((c) => ({
      id: c.id, name: c.name, section: c.section, course: courseOf(c), nonAlcoholic: isNonAlcoholic(c), glass: c.glass, method: c.method, garnish: c.garnish ?? "",
      ingredients: c.ingredients.filter((r) => !r.optional).map((r) => r.name), price: priceAt(c.id, c.section), image: c.image,
    })),
  };
}
