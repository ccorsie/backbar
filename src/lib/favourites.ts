import type { Cocktail, RecipeIngredient, Unit } from "./cocktails";
import type { State } from "./store";

// Bartenders' Favourites (migrations 0045, 0046): one venue's own collection of cocktails. A Venue Manager or Supervisor submits one their bartenders
// created and head office approves or rejects it; head office can also add one straight to a venue (added directly, approved at once). The approved
// ones are listed in that venue's own Bartenders' Favourites section (FAVOURITES_MENU) on its staff screens and QR menu: the server adds them to that
// venue's drinks and menus (withFavourites, favouriteMenus) before venueView and customerMenu, so they never enter bar_state, the bar's cocktail list
// or any other venue. Pure.

/** removed: deleted from the venue's collection by head office (0049); the record stays as history. */
export type FavouriteStatus = "pending" | "approved" | "rejected" | "removed";
export const favouriteStatusLabel: Record<FavouriteStatus, string> = { pending: "Waiting for head office", approved: "Approved", rejected: "Rejected", removed: "Deleted" };

export const FAVOURITE_UNITS: Unit[] = ["ml", "dash", "pc", "leaf", "top", "barspoon", "slice", "pinch", "tbc"];
export const FAVOURITE_METHODS = ["Shake", "Stir", "Build", "Blend", "Throw"];
export const FAVOURITE_TAG = "bartenders-favourite";
/** The section a venue's favourites are listed under, after its own menus. Not one of the bar's menus: it exists only at a venue with favourites. */
export const FAVOURITES_MENU = "Bartenders' Favourites";

export type FavouriteRecipe = { glass: string; method: string; garnish: string; steps: string; ingredients: RecipeIngredient[] };
/** Suggested creator titles; any other title up to 100 characters can be typed. */
export const CREATOR_TITLES = ["Bartender", "Head Bartender", "Senior Bartender", "Bar Supervisor", "Bar Manager"];

/** createdBy and createdByTitle: the bartender who created it and their title, both required (0047). */
export type FavouriteInput = { name: string; createdBy: string; createdByTitle: string; recipe: FavouriteRecipe; note?: string | undefined };
export type Favourite = Omit<FavouriteInput, "note"> & {
  id: string;
  venueId: string;
  venueName: string;
  note: string | null;
  status: FavouriteStatus;
  requesterEmail: string;
  requesterRole: string;
  createdAt: string;
  reviewerEmail: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  /** Added straight to the venue by head office (0046), not submitted by the venue. */
  addedDirectly: boolean;
  /** This entry's own photo (0048), in the venue's own folder; null for none. */
  photoPath: string | null;
  /** Last edited by head office (0049), when it has been. */
  updatedAt: string | null;
  updaterEmail: string | null;
  /** Deleted from the venue's collection by head office (0049): status removed. */
  removedAt: string | null;
  removerEmail: string | null;
};

/** Where a venue's Bartenders' Favourites photos are stored: its own folder, so one venue's photo never belongs to another's entry. */
export const favouritePhotoFolder = (venueId: string) => `favourites/${venueId}`;
/** A photo path the database accepts for this venue (favourite_path_venue in 0048). */
export const isFavouritePhotoPath = (path: string, venueId?: string) =>
  /^favourites\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[A-Za-z0-9_-]{1,100}\.webp$/.test(path) && (!venueId || path.split("/")[1] === venueId);

const str = (v: unknown, what: string, max: number, required: boolean): string => {
  if (v === undefined || v === null) v = "";
  if (typeof v !== "string") throw new Error(`${what} must be text.`);
  const t = v.trim().replace(/\s+/g, " ");
  if (required && !t) throw new Error(`${what} is needed.`);
  if (t.length > max) throw new Error(`${what} must be at most ${max} characters.`);
  return t;
};

/** Checks and tidies a submission the browser sent: the server runs this before the database checks again. Blank ingredient rows are dropped. */
export function cleanFavourite(d: unknown): FavouriteInput {
  const o = (d ?? {}) as Record<string, unknown>;
  const r = (o["recipe"] ?? {}) as Record<string, unknown>;
  const rows = Array.isArray(r["ingredients"]) ? (r["ingredients"] as unknown[]) : [];
  const ingredients: RecipeIngredient[] = [];
  for (const row of rows) {
    const x = (row ?? {}) as Record<string, unknown>;
    const name = str(x["name"], "An ingredient name", 200, false);
    if (!name) continue;
    const unit = x["unit"] as Unit;
    if (!FAVOURITE_UNITS.includes(unit)) throw new Error(`Choose a unit for ${name}.`);
    const amount = unit === "tbc" || unit === "top" ? 0 : Number(x["amount"]);
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000) throw new Error(`Give ${name} an amount from 0 to 10000.`);
    ingredients.push({ name, amount, unit });
  }
  if (!ingredients.length) throw new Error("Add at least one ingredient.");
  if (ingredients.length > 30) throw new Error("A cocktail can have at most 30 ingredients.");
  const method = str(r["method"], "Method", 50, false);
  const note = str(o["note"], "Note", 1000, false);
  return {
    name: str(o["name"], "Cocktail name", 200, true),
    createdBy: str(o["createdBy"], "The name of the bartender who created it", 200, true),
    createdByTitle: str(o["createdByTitle"], "Their title", 100, true),
    recipe: { glass: str(r["glass"], "Glass", 100, false), method, garnish: str(r["garnish"], "Garnish", 200, false), steps: str(r["steps"], "Steps", 2000, false), ingredients },
    ...(note ? { note } : {}),
  };
}

/** Reads a stored recipe leniently: anything malformed becomes empty rather than breaking a menu. */
export function readRecipe(v: unknown): FavouriteRecipe {
  const r = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string) : "");
  const ingredients = (Array.isArray(r["ingredients"]) ? r["ingredients"] : []).flatMap((x): RecipeIngredient[] => {
    const i = (x ?? {}) as Record<string, unknown>;
    return typeof i["name"] === "string" && i["name"] ? [{ name: i["name"], amount: Number(i["amount"]) || 0, unit: (FAVOURITE_UNITS.includes(i["unit"] as Unit) ? i["unit"] : "tbc") as Unit }] : [];
  });
  return { glass: s("glass"), method: s("method"), garnish: s("garnish"), steps: s("steps"), ingredients };
}

/** "Created by Sam · Head Bartender": the attribution shown with a Bartenders' Favourites drink. */
export const creatorLine = (c: { name: string; title: string }) => `Created by ${c.name}${c.title ? ` · ${c.title}` : ""}`;

/** The drink an approved favourite becomes at its own venue: in its Bartenders' Favourites section, credited to its creator and their title (creator,
 *  which only these drinks carry). Its id can't clash with the bar's. */
export function favouriteCocktail(f: Pick<Favourite, "id" | "name" | "createdBy" | "createdByTitle" | "recipe"> & { photoPath?: string | null | undefined }): Cocktail {
  const creator = { name: f.createdBy, title: f.createdByTitle };
  return {
    id: `fav-${f.id}`, name: f.name, glass: f.recipe.glass, method: f.recipe.method, steps: f.recipe.steps, ingredients: f.recipe.ingredients,
    ...(f.recipe.garnish ? { garnish: f.recipe.garnish } : {}),
    // Its own photo: the server swaps the path for a signed link (signImages) for the venue's screens and QR menu.
    ...(f.photoPath ? { image: f.photoPath } : {}),
    tags: [FAVOURITE_TAG], section: FAVOURITES_MENU, custom: true, creator, source: `Bartenders' Favourite. ${creatorLine(creator)}`,
  };
}

type Listed = Pick<Favourite, "id" | "name" | "createdBy" | "createdByTitle" | "recipe" | "status"> & { photoPath?: string | null | undefined };
/** One venue's bar with its approved favourites added to the drinks list and the Bartenders' Favourites section added after its menus (pending and
 *  rejected ones never count). Only ever for that one venue. */
export function withFavourites<S extends Pick<State, "cocktails" | "sections">>(s: S, favourites: readonly Listed[]): S {
  const approved = favourites.filter((f) => f.status === "approved").map(favouriteCocktail);
  if (!approved.length) return s;
  return { ...s, cocktails: [...s.cocktails, ...approved], sections: s.sections.includes(FAVOURITES_MENU) ? s.sections : [...s.sections, FAVOURITES_MENU] };
}
/** The venue's menus plus its Bartenders' Favourites section, when it has any approved favourite: what venueView and customerMenu list for it. */
export const favouriteMenus = (menus: readonly string[], favourites: readonly Listed[]): string[] =>
  favourites.some((f) => f.status === "approved") && !menus.includes(FAVOURITES_MENU) ? [...menus, FAVOURITES_MENU] : [...menus];

/** Waiting ones first (oldest on top), then decided ones newest first, then deleted ones (newest deletion first). */
export function sortFavourites<T extends Pick<Favourite, "status" | "createdAt" | "reviewedAt"> & { removedAt?: string | null }>(rows: readonly T[]): T[] {
  const pending = rows.filter((r) => r.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const done = rows.filter((r) => r.status === "approved" || r.status === "rejected").sort((a, b) => (b.reviewedAt ?? b.createdAt).localeCompare(a.reviewedAt ?? a.createdAt));
  const removed = rows.filter((r) => r.status === "removed").sort((a, b) => (b.removedAt ?? "").localeCompare(a.removedAt ?? ""));
  return [...pending, ...done, ...removed];
}

/** Every venue given, in name order, each with its own submissions (sortFavourites). A venue with none is still listed. */
export function byVenue<T extends Pick<Favourite, "venueId" | "status" | "createdAt" | "reviewedAt">>(venues: readonly { id: string; name: string }[], rows: readonly T[]) {
  return [...venues].sort((a, b) => a.name.localeCompare(b.name)).map((v) => ({ venue: v, rows: sortFavourites(rows.filter((r) => r.venueId === v.id)) }));
}
