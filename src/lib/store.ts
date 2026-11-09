import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { menusOf, unitMl, type Cocktail, type Ingredient } from "./cocktails";
import { initialState } from "./initial-state";
import { announceBarChange } from "./live";
import type { VenueStock } from "./stock";
import { STOCK_WINES, type Wine } from "./wines";

export type Collection = { id: string; name: string; cocktailIds: string[] };
import { formatMoney, normalizePriceList, type MenuItem } from "./prices";
export type { MenuItem };
export type State = {
  cocktails: Cocktail[];
  wines: Wine[];
  /** Loaded from the inventory records, never saved in bar_state: the Six by Nico library (reference prices) for the Super Admin, the venue's own for staff. */
  ingredients: Ingredient[];
  /** The signed-in venue's own list, filled in by the server from the inventory records. */
  venueStock: VenueStock | null;
  shelf: string[];
  shopping: string[];
  favs: string[];
  ratings: Record<string, number>;
  notes: Record<string, string>;
  collections: Collection[];
  menu: MenuItem[];
  menuName: string;
  currency: string;
  sections: string[];
  /** A venue's view only: the bar's whole cocktail list (no prices, no restaurant limits), read live from bar_state, so a drink the Super Admin adds or
   *  deletes is in or out of every venue's list at once. cocktails stays what the venue's menus list. Never saved (toDocument drops it). */
  library?: Cocktail[] | undefined;
};

const KEY = "backbar-state-v1";
export { initialState };

let state: State = initialState;
let canEdit = false;
/** An editor who may not see prices (User Admin). */
let priceFree = false;
let ready = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingSave = false;
/** True while an admin edit is waiting to be saved; live reloads wait for it. */
export const hasPendingSave = () => pendingSave;

/** Fill in fields added in later versions so older saved data keeps working. */
export function normalize(raw: Partial<State>): State {
  const merged = { ...initialState, ...raw };
  // A drink on several menus keeps its first as section, so anything showing one menu still works.
  const cocktails = merged.cocktails.map((c) => ({ ...c, section: c.menus?.length ? menusOf(c)[0] : c.section || "Classics" }));
  const wines = (merged.wines ?? []).map((w) => ({ ...w, section: w.section || "Classics" }));
  const sections = [...new Set([...(merged.sections ?? []), ...cocktails.flatMap((c) => menusOf(c)), ...wines.map((w) => w.section!).filter((x) => x !== STOCK_WINES)])];
  // Prices are per menu: an old menu-less price becomes that price on each of the drink's menus.
  const menu = normalizePriceList(merged.menu, cocktails);
  const { stock: _old, ...rest } = { ...merged, cocktails, wines, menu, sections: sections.length ? sections : ["Classics"] } as State & { stock?: unknown };
  return rest;
}

/** The bar as stored in bar_state. Ingredients and stock live in the inventory records now, so an old document's copies are ignored (not used, not shown) and ingredients start empty until the loader fills them. */
export function fromDocument(raw: Record<string, unknown>): State {
  const { ingredients: _i, stock: _s, venueStock: _v, ...rest } = raw;
  return { ...normalize(rest as Partial<State>), ingredients: [], venueStock: null };
}
/** What a save writes to bar_state: everything but ingredients and stock. (save_bar_state also strips them server-side and keeps the old document's own copies.) */
export function toDocument(s: State): Omit<State, "ingredients" | "venueStock" | "library"> {
  const { ingredients: _i, venueStock: _v, library: _l, ...doc } = s as State & { stock?: unknown };
  delete (doc as { stock?: unknown }).stock;
  return doc;
}

/** Load the shared bar from the backend. The admin seeds it on first run. */
export type VenueInfo = { id: string; name: string } | null;
let venue: VenueInfo = null;
/** The Super Admin's ingredient library, from the inventory records (Six by Nico's definitions and reference prices). */
export async function refreshIngredients() {
  const { getIngredients } = await import("./inventory.functions");
  try {
    const ingredients = await getIngredients();
    state = { ...state, ingredients };
    emit();
  } catch (e) { toast.error("Couldn't load ingredients", { description: (e as Error).message }); }
}
/** edit: the caller may edit recipes (can(role, "editRecipes")). priceFree: they may not see prices (no seeCosts), so the bar comes from
 *  bar_state_for_editing, which leaves out wine prices and the price list; save_bar_state keeps the stored ones whatever such a caller sends. */
export async function loadBar(edit: boolean, opts: { priceFree?: boolean } = {}) {
  canEdit = edit;
  priceFree = edit && opts.priceFree === true;
  if (!edit) {
    const { getVenueBar } = await import("./venues.functions");
    try {
      const r = await getVenueBar();
      venue = r.venue;
      // No venue yet: show nothing (not an empty default "Classics" menu).
      state = r.state ? normalize(r.state) : { ...normalize({ cocktails: [], ingredients: [], shelf: [], collections: [] }), sections: [] };
    } catch (e) { toast.error("Couldn't open your venue", { description: (e as Error).message }); }
    ready = true; emit(); return;
  }
  const read = priceFree
    ? await supabase.rpc("bar_state_for_editing").then((r) => ({ doc: r.data as unknown, error: r.error }))
    : await supabase.from("bar_state").select("data").eq("id", 1).maybeSingle().then((r) => ({ doc: r.data?.data as unknown, error: r.error }));
  if (read.error) {
    // Nothing may be saved from a bar that never loaded: on a first load the page turns read-only (never seeded over the real bar). A failed reload keeps what is open.
    toast.error("Couldn't open the bar", { description: `${read.error.message}. Reload the page to try again.` });
    if (!ready) { canEdit = false; priceFree = false; ready = true; emit(); }
    return;
  }
  const remote = (read.doc ?? {}) as Record<string, unknown>;
  // Only the Super Admin seeds an empty bar on first run.
  if (!remote["cocktails"] && !priceFree) {
    let local: Record<string, unknown> = {};
    try { local = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
    state = fromDocument(local);
    await supabase.rpc("save_bar_state", { _data: toDocument(state) as never });
  } else {
    // A reload keeps the library already loaded; a first load starts empty (never the built-in defaults) until the inventory records arrive.
    state = { ...fromDocument(remote), ingredients: ready ? state.ingredients : [] };
  }
  await refreshIngredients();
  ready = true;
  emit();
}
export function useVenue() { return useSyncExternalStore(sub, () => venue, () => null); }
export function resetBar() { venue = null; state = initialState; canEdit = false; priceFree = false; ready = false; emit(); }

export function setState(fn: (s: State) => Partial<State>) {
  if (!canEdit) { toast("Read-only access", { description: "Only the bar admin can make changes." }); return; }
  state = { ...state, ...fn(state) };
  emit();
  clearTimeout(saveTimer);
  pendingSave = true;
  saveTimer = setTimeout(() => void writeBar(), 600);
}

async function writeBar(): Promise<boolean> {
  // Never ingredients or stock: they live in the inventory records.
  const { error } = await supabase.rpc("save_bar_state", { _data: toDocument(state) as never });
  pendingSave = false;
  if (error) { toast.error("Couldn't save changes", { description: error.message }); return false; }
  void announceBarChange();
  return true;
}
/** Saves a waiting edit now instead of after the usual short delay, so a page can say whether it was saved. True when nothing is waiting. */
export async function saveNow(): Promise<boolean> {
  if (!pendingSave) return true;
  clearTimeout(saveTimer);
  return writeBar();
}

const sub = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useStore() {
  return useSyncExternalStore(sub, () => state, () => initialState);
}
/** "admin": the Super Admin. "editor": edits recipes but never sees prices (User Admin). "viewer": venue staff. Anything only the Super Admin may do checks for "admin". */
export type Access = "admin" | "editor" | "viewer" | "loading";
export function useAccess(): Access {
  return useSyncExternalStore(sub, (): Access => (ready ? (canEdit ? (priceFree ? "editor" : "admin") : "viewer") : "loading"), () => "loading" as const);
}
/** Recipes, wines, menus and their photos may be edited. */
export const editsRecipes = (a: Access) => a === "admin" || a === "editor";

export const toggleIn = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);

/* ---------- derived helpers ---------- */
export function hasIngredient(name: string, s: State) {
  if (s.shelf.includes(name)) return true;
  const ing = s.ingredients.find((x) => x.name === name);
  return !!ing?.substitutes?.some((sub) => s.shelf.includes(sub));
}
export function missingFor(c: Cocktail, s: State) {
  return c.ingredients.filter((r) => !r.optional && !hasIngredient(r.name, s)).map((r) => r.name);
}
export function costOf(c: Cocktail, s: State, scale = 1) {
  return c.ingredients.reduce((sum, r) => {
    const ing = s.ingredients.find((x) => x.name === r.name);
    if (!ing || !ing.bottleMl || ing.price == null) return sum;
    return sum + (ing.price / ing.bottleMl) * r.amount * unitMl[r.unit] * scale;
  }, 0);
}
/** True only when every required line has a measure and a priced, sized ingredient. */
export function costKnown(c: Cocktail, s: State) {
  return c.ingredients.every((r) => {
    if (r.optional) return true;
    if (r.unit === "tbc") return false;
    const ing = s.ingredients.find((x) => x.name === r.name);
    return !!ing && ing.price != null && !!ing.bottleMl;
  });
}
/** Estimated strength, or null when a measure or an ingredient's ABV is unknown. */
export function abvOf(c: Cocktail, s: State): number | null {
  let vol = 0, alc = 0;
  for (const r of c.ingredients) {
    const ing = s.ingredients.find((x) => x.name === r.name);
    if (r.unit === "tbc" || ing?.abv == null) return null;
    const ml = r.amount * unitMl[r.unit];
    vol += ml;
    alc += ml * (ing.abv / 100);
  }
  const dilution = c.method === "Shake" ? 1.25 : c.method === "Stir" ? 1.2 : 1.1;
  return vol ? (alc / (vol * dilution)) * 100 : 0;
}
export const hasTbc = (c: Cocktail) => c.ingredients.some((r) => r.unit === "tbc");
export function volumeOf(c: Cocktail) {
  return c.ingredients.reduce((s, r) => s + r.amount * unitMl[r.unit], 0);
}
export const BATCH_LITRES = [1, 5, 10] as const;
export type Serving = { kind: "servings"; n: number } | { kind: "batch"; litres: number };
/** How many times to multiply the recipe: servings as-is, or enough to fill a 1/5/10 L batch (undiluted). */
export function servingScale(c: Cocktail, s: Serving) {
  if (s.kind === "servings") return Math.max(1, s.n);
  if (hasTbc(c)) return 0;
  const vol = volumeOf(c);
  return vol ? (s.litres * 1000) / vol : 0;
}
export function recommendations(s: State) {
  const counts: Record<string, string[]> = {};
  for (const c of s.cocktails) {
    const m = missingFor(c, s);
    if (m.length === 1) (counts[m[0]!] ??= []).push(c.name);
  }
  return Object.entries(counts).sort((a, b) => b[1].length - a[1].length);
}
export const money = (n: number | null | undefined, s: State) => formatMoney(n, s.currency);
export const pct = (n: number | null, digits = 0) => (n == null ? "—" : `${n.toFixed(digits)}%`);
export const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "cocktail";

export function toMarkdown(c: Cocktail) {
  return `# ${c.name}\n\n*${c.method} · ${c.glass}*\n\n${c.ingredients.map((r) => `- ${r.unit === "top" ? "Top" : r.unit === "tbc" ? "TBC" : r.amount + " " + r.unit} ${r.name}${r.optional ? " (optional)" : ""}`).join("\n")}\n\n${c.steps}${c.garnish ? `\n\nGarnish: ${c.garnish}` : ""}\n`;
}
