import type { Cocktail, RecipeIngredient, Unit } from "./cocktails";
import { CLASSICS } from "./prices";
import type { State } from "./store";

// Bartenders' Favourites (migration 0045): a cocktail a venue's bartenders created, submitted by the Venue Manager or Supervisor for that venue's own
// menu and approved or rejected by head office. An approved one is served on that venue's Classics only: the server adds it to that venue's drinks
// (withFavourites) before venueView and customerMenu, so it never enters bar_state, the bar's cocktail list or any other venue. Pure.

export type FavouriteStatus = "pending" | "approved" | "rejected";
export const favouriteStatusLabel: Record<FavouriteStatus, string> = { pending: "Waiting for head office", approved: "Approved", rejected: "Rejected" };

export const FAVOURITE_UNITS: Unit[] = ["ml", "dash", "pc", "leaf", "top", "barspoon", "slice", "pinch", "tbc"];
export const FAVOURITE_METHODS = ["Shake", "Stir", "Build", "Blend", "Throw"];
export const FAVOURITE_TAG = "bartenders-favourite";

export type FavouriteRecipe = { glass: string; method: string; garnish: string; steps: string; ingredients: RecipeIngredient[] };
export type FavouriteInput = { name: string; createdBy: string; recipe: FavouriteRecipe; note?: string | undefined };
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
};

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
    createdBy: str(o["createdBy"], "Created by", 200, true),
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

/** The drink an approved favourite becomes at its own venue: on Classics, credited to its creators. Its id can't clash with the bar's. */
export function favouriteCocktail(f: Pick<Favourite, "id" | "name" | "createdBy" | "recipe">): Cocktail {
  return {
    id: `fav-${f.id}`, name: f.name, glass: f.recipe.glass, method: f.recipe.method, steps: f.recipe.steps, ingredients: f.recipe.ingredients,
    ...(f.recipe.garnish ? { garnish: f.recipe.garnish } : {}),
    tags: [FAVOURITE_TAG], section: CLASSICS, custom: true, source: `Bartenders' Favourite, created by ${f.createdBy}`,
  };
}

/** One venue's bar with its approved favourites added to the drinks list (pending and rejected ones never count). Only ever for that one venue. */
export function withFavourites<S extends Pick<State, "cocktails">>(s: S, favourites: readonly Pick<Favourite, "id" | "name" | "createdBy" | "recipe" | "status">[]): S {
  const approved = favourites.filter((f) => f.status === "approved").map(favouriteCocktail);
  return approved.length ? { ...s, cocktails: [...s.cocktails, ...approved] } : s;
}

/** Waiting ones first (oldest on top), then decided ones newest first. */
export function sortFavourites<T extends Pick<Favourite, "status" | "createdAt" | "reviewedAt">>(rows: readonly T[]): T[] {
  const pending = rows.filter((r) => r.status === "pending").sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const done = rows.filter((r) => r.status !== "pending").sort((a, b) => (b.reviewedAt ?? b.createdAt).localeCompare(a.reviewedAt ?? a.createdAt));
  return [...pending, ...done];
}

/** Every venue given, in name order, each with its own submissions (sortFavourites). A venue with none is still listed. */
export function byVenue<T extends Pick<Favourite, "venueId" | "status" | "createdAt" | "reviewedAt">>(venues: readonly { id: string; name: string }[], rows: readonly T[]) {
  return [...venues].sort((a, b) => a.name.localeCompare(b.name)).map((v) => ({ venue: v, rows: sortFavourites(rows.filter((r) => r.venueId === v.id)) }));
}
