import { drinkType, menusOf, servesAt, type Cocktail } from "./cocktails";

// Where a drink belongs: its type, its menus and the restaurants (brands, i.e. organisations) that may serve it.
// Pure, so the recipe editor and the Cocktails filters share one set of rules with their tests.

export type Restaurant = { id: string; name: string };
export type MenuVenue = { id: string; name: string; organisationId: string | null; menus: string[]; active: boolean };
type Placement = Pick<Cocktail, "tags" | "section" | "menus" | "brands">;

/** The active venues that serve the drink today. */
export const venuesServing = (c: Placement, venues: readonly MenuVenue[]) =>
  venues.filter((v) => v.active && servesAt(c, { menus: v.menus, organisationId: v.organisationId }));

/** The restaurants with at least one active venue serving the drink, in the order given. */
export function restaurantsServing(c: Placement, restaurants: readonly Restaurant[], venues: readonly MenuVenue[]): Restaurant[] {
  const ids = new Set(venuesServing(c, venues).map((v) => v.organisationId));
  return restaurants.filter((r) => ids.has(r.id));
}

export type AssignmentCheck = { errors: string[]; warnings: string[] };
/** What stops a save (errors) and what the editor should know (warnings), for a drink as it would be saved. */
export function checkAssignments(c: Placement, restaurants: readonly Restaurant[], venues: readonly MenuVenue[]): AssignmentCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const aperitif = drinkType(c) === "aperitif";
  if (!aperitif && !(c.menus ?? []).filter(Boolean).length && !c.section) errors.push("Choose at least one menu for this cocktail.");
  if (c.brands && !c.brands.length) errors.push(aperitif ? "Choose the restaurants that serve this aperitif." : "Choose at least one restaurant, or All restaurants.");
  if (errors.length || !venues.length) return { errors, warnings };
  const name = new Map(restaurants.map((r) => [r.id, r.name]));
  const serving = new Set(venuesServing(c, venues).map((v) => v.organisationId));
  for (const id of c.brands ?? []) {
    if (!name.has(id)) warnings.push("One chosen restaurant no longer exists. It's kept until you remove it.");
    else if (!serving.has(id)) warnings.push(aperitif
      ? `${name.get(id)} has no active venue, so nobody there will see it yet.`
      : `No ${name.get(id)} venue has ${menusOf(c).length > 1 ? "any of these menus" : `the ${menusOf(c)[0]} menu`} switched on, so it won't show there yet. Turn a menu on for a venue on the Venues page.`);
  }
  if (!c.brands && !serving.size) warnings.push("No active venue serves this drink yet: none has its menu switched on.");
  return { errors, warnings };
}
