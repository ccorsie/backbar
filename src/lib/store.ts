import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { defaultCocktails, defaultIngredients, unitMl, type Cocktail, type Ingredient } from "./cocktails";

export type Collection = { id: string; name: string; cocktailIds: string[] };
export type MenuItem = { cocktailId: string; price: number };
export type State = {
  cocktails: Cocktail[];
  ingredients: Ingredient[];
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
};

const KEY = "backbar-state-v1";
export const initialState: State = {
  cocktails: defaultCocktails.map((c) => ({ ...c, section: "Classics" })),
  ingredients: defaultIngredients,
  shelf: ["Gin", "Campari", "Sweet Vermouth", "Lime Juice", "Simple Syrup", "Bourbon"],
  shopping: [],
  favs: [],
  ratings: {},
  notes: {},
  collections: [{ id: "party", name: "Party favourites", cocktailIds: ["margarita", "mojito", "aperol-spritz"] }],
  menu: [],
  menuName: "House Menu",
  currency: "£",
  sections: ["Classics"],
};

let state: State = initialState;
let canEdit = false;
let ready = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Fill in fields added in later versions so older saved data keeps working. */
export function normalize(raw: Partial<State>): State {
  const merged = { ...initialState, ...raw };
  const cocktails = merged.cocktails.map((c) => ({ ...c, section: c.section || "Classics" }));
  const sections = [...new Set([...(merged.sections ?? []), ...cocktails.map((c) => c.section!)])];
  return { ...merged, cocktails, sections: sections.length ? sections : ["Classics"] };
}

/** Load the shared bar from Lovable Cloud. The admin seeds it on first run. */
export type VenueInfo = { id: string; name: string } | null;
let venue: VenueInfo = null;
export async function loadBar(admin: boolean) {
  canEdit = admin;
  if (!admin) {
    const { getVenueBar } = await import("./venues.functions");
    try {
      const r = await getVenueBar();
      venue = r.venue;
      state = r.state ? normalize(r.state) : normalize({ cocktails: [], ingredients: [], shelf: [], sections: [], collections: [] });
    } catch (e) { toast.error("Couldn't open your venue", { description: (e as Error).message }); }
    ready = true; emit(); return;
  }
  const { data } = await supabase.from("bar_state").select("data").eq("id", 1).maybeSingle();
  const remote = (data?.data ?? {}) as Partial<State>;
  if (!remote.cocktails && admin) {
    let local: Partial<State> = {};
    try { local = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
    state = normalize(local);
    await supabase.from("bar_state").upsert({ id: 1, data: state as never, updated_at: new Date().toISOString() });
  } else {
    state = normalize(remote);
  }
  ready = true;
  emit();
}
export function useVenue() { return useSyncExternalStore(sub, () => venue, () => null); }
export function resetBar() { venue = null; state = initialState; canEdit = false; ready = false; emit(); }

export function setState(fn: (s: State) => Partial<State>) {
  if (!canEdit) { toast("Read-only access", { description: "Only the bar admin can make changes." }); return; }
  state = { ...state, ...fn(state) };
  emit();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const { error } = await supabase.from("bar_state").update({ data: state as never, updated_at: new Date().toISOString() }).eq("id", 1);
    if (error) toast.error("Couldn't save changes", { description: error.message });
  }, 600);
}

const sub = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useStore() {
  return useSyncExternalStore(sub, () => state, () => initialState);
}
export function useAccess() {
  return useSyncExternalStore(sub, () => (ready ? (canEdit ? "admin" : "viewer") : "loading"), () => "loading" as const);
}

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
    if (!ing || !ing.bottleMl) return sum;
    return sum + (ing.price / ing.bottleMl) * r.amount * unitMl[r.unit] * scale;
  }, 0);
}
export function abvOf(c: Cocktail, s: State) {
  let vol = 0, alc = 0;
  for (const r of c.ingredients) {
    const ml = r.amount * unitMl[r.unit];
    const ing = s.ingredients.find((x) => x.name === r.name);
    vol += ml;
    alc += ml * ((ing?.abv ?? 0) / 100);
  }
  const dilution = c.method === "Shake" ? 1.25 : c.method === "Stir" ? 1.2 : 1.1;
  return vol ? (alc / (vol * dilution)) * 100 : 0;
}
export function volumeOf(c: Cocktail) {
  return c.ingredients.reduce((s, r) => s + r.amount * unitMl[r.unit], 0);
}
export const BATCH_LITRES = [1, 5, 10] as const;
export type Serving = { kind: "servings"; n: number } | { kind: "batch"; litres: number };
/** How many times to multiply the recipe: servings as-is, or enough to fill a 1/5/10 L batch (undiluted). */
export function servingScale(c: Cocktail, s: Serving) {
  if (s.kind === "servings") return Math.max(1, s.n);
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
export const money = (n: number, s: State) => `${s.currency}${n.toFixed(2)}`;
export const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "cocktail";

export function toMarkdown(c: Cocktail) {
  return `# ${c.name}\n\n*${c.method} · ${c.glass}*\n\n${c.ingredients.map((r) => `- ${r.unit === "top" ? "Top" : r.amount + " " + r.unit} ${r.name}${r.optional ? " (optional)" : ""}`).join("\n")}\n\n${c.steps}${c.garnish ? `\n\nGarnish: ${c.garnish}` : ""}\n`;
}
