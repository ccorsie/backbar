import { APERITIFS, sectionsAt, type Cocktail } from "./cocktails";

// One venue's own edits to what its menus list (venues.menu_removed / menu_added, migration 0040). Pure: no database, no browser.
// The bar's drinks list and every other venue are untouched: an edit only changes where a drink is listed at this one venue.

/** A drink on one of the venue's menus. */
export type MenuEdit = { cocktailId: string; menu: string };
export type VenueMenuEdits = { removed: MenuEdit[]; added: MenuEdit[] };
export const NO_EDITS: VenueMenuEdits = { removed: [], added: [] };

const same = (a: MenuEdit, b: MenuEdit) => a.cocktailId === b.cocktailId && a.menu === b.menu;

/** Reads the stored lists, dropping anything malformed and repeats, so a bad row can't break a menu. */
export function readEdits(removed: unknown, added: unknown): VenueMenuEdits {
  const list = (x: unknown): MenuEdit[] => {
    if (!Array.isArray(x)) return [];
    const out: MenuEdit[] = [];
    for (const e of x) {
      const id = (e as MenuEdit | null)?.cocktailId, menu = (e as MenuEdit | null)?.menu;
      if (typeof id === "string" && id.trim() && typeof menu === "string" && menu.trim() && !out.some((o) => same(o, { cocktailId: id, menu }))) out.push({ cocktailId: id, menu });
    }
    return out;
  };
  return { removed: list(removed), added: list(added) };
}

type Placed = Pick<Cocktail, "id" | "tags" | "section" | "menus" | "brands">;
export type MenuVenue = { menus: readonly string[]; organisationId?: string | null | undefined; edits?: VenueMenuEdits | undefined };

/** The menus a drink is listed under at this venue: where the bar's assignments put it (sectionsAt), less the menus removed here, plus the venue menus it
 *  was added to here. An addition only counts on a menu the venue has switched on, and it doesn't need the drink's restaurants to allow it (it was chosen
 *  for this venue). Never invents a menu: nothing outside venue.menus, except sectionsAt's own Aperitifs heading. */
export function placementsAt(c: Placed, v: MenuVenue): string[] {
  const edits = v.edits ?? NO_EDITS;
  const base = sectionsAt(c, { menus: [...v.menus], organisationId: v.organisationId }).filter((m) => !edits.removed.some((e) => same(e, { cocktailId: c.id, menu: m })));
  const extra = edits.added.filter((e) => e.cocktailId === c.id && v.menus.includes(e.menu) && !base.includes(e.menu)).map((e) => e.menu);
  return [...base, ...extra];
}

/** Whether the venue has edited this drink at all (so its venue copy's menus are rewritten to where it's listed here). */
export const editedHere = (id: string, edits: VenueMenuEdits | undefined) => !!edits && [...edits.removed, ...edits.added].some((e) => e.cocktailId === id);

/** The venue's copy of an edited drink: its menus are where it's listed at this venue (first one is its section), so every screen that groups by a
 *  drink's menus agrees with the QR menu. An unedited drink is returned as it is. */
export function venueCopy<T extends Placed>(c: T, v: MenuVenue): T {
  if (!editedHere(c.id, v.edits)) return c;
  const at = placementsAt(c, v).filter((m) => m !== APERITIFS);
  return at.length ? { ...c, section: at[0]!, menus: at } : c;
}

/** Take a drink off one of this venue's menus: undo an addition here, else record a removal. */
export function removeHere(edits: VenueMenuEdits, e: MenuEdit): VenueMenuEdits {
  if (edits.added.some((a) => same(a, e))) return { ...edits, added: edits.added.filter((a) => !same(a, e)) };
  return edits.removed.some((r) => same(r, e)) ? edits : { ...edits, removed: [...edits.removed, e] };
}

/** Put a drink on one of this venue's menus: undo a removal here; then, if it still isn't listed there (not on that menu in the bar's list, or limited to
 *  other restaurants), record an addition. */
export function addHere(edits: VenueMenuEdits, e: MenuEdit, c: Placed, v: MenuVenue): VenueMenuEdits {
  const next = edits.removed.some((r) => same(r, e)) ? { ...edits, removed: edits.removed.filter((r) => !same(r, e)) } : edits;
  if (placementsAt(c, { ...v, edits: next }).includes(e.menu)) return next;
  return { ...next, added: [...next.added, e] };
}
