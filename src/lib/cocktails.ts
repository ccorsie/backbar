/** "tbc" = the source names the ingredient but not its measure. */
export type Unit = "ml" | "dash" | "pc" | "top" | "leaf" | "barspoon" | "slice" | "pinch" | "tbc";
export type RecipeIngredient = {
  name: string;
  amount: number;
  unit: Unit;
  optional?: boolean;
  /** Where the venue gets it, e.g. "Tan&ns Orders", "Site make". */
  supplier?: string;
  note?: string;
};
export type Cocktail = {
  id: string;
  name: string;
  glass: string;
  method: string;
  tags: string[];
  ingredients: RecipeIngredient[];
  steps: string;
  garnish?: string;
  custom?: boolean;
  /** The drink's first menu, kept for everything that shows one menu. Always menusOf(c)[0]. */
  section?: string | undefined;
  /** Every menu the drink is on. Missing = just section (drinks saved before menus could be several). */
  menus?: string[] | undefined;
  /** Organisation ids of the restaurants (brands) that may serve it. Missing = every restaurant, as before. */
  brands?: string[] | undefined;
  /** Storage path of the uploaded photo (private bucket). */
  image?: string | undefined;
  /** Short-lived signed link, added by the server for venue/customer views. */
  imageUrl?: string | undefined;
  /** Allergens as recorded in the source. Missing = not recorded; [] = recorded as none. */
  allergens?: string[];
  /** Where this spec came from (workbook sheet/row or menu page). */
  source?: string;
  /** What the source leaves out, shown to staff on the recipe page. */
  specNote?: string;
  /** Who created it and their title: Bartenders' Favourites drinks only (src/lib/favourites.ts), shown on the venue's QR menu. */
  creator?: { name: string; title: string } | undefined;
};

export const GLASSES = ["Highball", "Collins", "Coupe", "Rocks", "Martini", "Nick & Nora", "Wine", "Flute", "Hurricane", "Copper mug", "Tiki", "Shot", "Teacup and saucer"];
export type Ingredient = {
  /** The shared definition's id in the inventory records, when loaded from them. */
  id?: string | undefined;
  name: string;
  category: string;
  /** null = not known yet. Unknown values are shown as "—", never as zero. */
  abv: number | null;
  price: number | null; // per bottle
  bottleMl: number | null;
  substitutes?: string[];
  /** The stocked brand behind this ingredient, when it differs from the name. */
  product?: string | undefined;
  supplier?: string | undefined;
  itemCode?: string | undefined;
  /** The QR menu's More to Sip override (per brand): true on, false off, null follow the category. sellPrice: its selling price, null = none. */
  onMoreToSip?: boolean | null | undefined;
  sellPrice?: number | null | undefined;
  /** The menus this item is on for the More to Sip page's filters (per brand). */
  sipMenus?: string[] | undefined;
};

const i = (name: string, amount: number, unit: Unit = "ml", optional = false): RecipeIngredient => ({ name, amount, unit, optional });

export const defaultIngredients: Ingredient[] = [
  { name: "Gin", category: "Spirits / Gin", abv: 40, price: 28, bottleMl: 700 },
  { name: "Vodka", category: "Spirits / Vodka", abv: 40, price: 22, bottleMl: 700 },
  { name: "White Rum", category: "Spirits / Rum", abv: 40, price: 22, bottleMl: 700, substitutes: ["Aged Rum"] },
  { name: "Aged Rum", category: "Spirits / Rum", abv: 40, price: 32, bottleMl: 700 },
  { name: "Tequila", category: "Spirits / Agave", abv: 40, price: 30, bottleMl: 700, substitutes: ["Mezcal"] },
  { name: "Mezcal", category: "Spirits / Agave", abv: 42, price: 42, bottleMl: 700 },
  { name: "Bourbon", category: "Spirits / Whiskey", abv: 43, price: 30, bottleMl: 700, substitutes: ["Rye Whiskey"] },
  { name: "Rye Whiskey", category: "Spirits / Whiskey", abv: 45, price: 34, bottleMl: 700, substitutes: ["Bourbon"] },
  { name: "Scotch", category: "Spirits / Whiskey", abv: 40, price: 30, bottleMl: 700 },
  { name: "Cognac", category: "Spirits / Brandy", abv: 40, price: 38, bottleMl: 700 },
  { name: "Campari", category: "Liqueurs / Bitter", abv: 25, price: 20, bottleMl: 700 },
  { name: "Aperol", category: "Liqueurs / Bitter", abv: 11, price: 16, bottleMl: 700 },
  { name: "Triple Sec", category: "Liqueurs / Orange", abv: 40, price: 25, bottleMl: 700 },
  { name: "Coffee Liqueur", category: "Liqueurs / Other", abv: 20, price: 18, bottleMl: 700 },
  { name: "Maraschino", category: "Liqueurs / Other", abv: 32, price: 28, bottleMl: 500 },
  { name: "Green Chartreuse", category: "Liqueurs / Herbal", abv: 55, price: 55, bottleMl: 700 },
  { name: "Sweet Vermouth", category: "Wine / Fortified", abv: 16, price: 15, bottleMl: 750 },
  { name: "Dry Vermouth", category: "Wine / Fortified", abv: 17, price: 14, bottleMl: 750 },
  { name: "Prosecco", category: "Wine / Sparkling", abv: 11, price: 10, bottleMl: 750 },
  { name: "Angostura Bitters", category: "Bitters", abv: 44, price: 12, bottleMl: 200 },
  { name: "Orange Bitters", category: "Bitters", abv: 28, price: 10, bottleMl: 150 },
  { name: "Lime Juice", category: "Juices", abv: 0, price: 3, bottleMl: 250 },
  { name: "Lemon Juice", category: "Juices", abv: 0, price: 3, bottleMl: 250 },
  { name: "Grapefruit Juice", category: "Juices", abv: 0, price: 3, bottleMl: 1000 },
  { name: "Pineapple Juice", category: "Juices", abv: 0, price: 3, bottleMl: 1000 },
  { name: "Espresso", category: "Other", abv: 0, price: 0.5, bottleMl: 30 },
  { name: "Simple Syrup", category: "Syrups", abv: 0, price: 1, bottleMl: 500 },
  { name: "Honey Syrup", category: "Syrups", abv: 0, price: 3, bottleMl: 500 },
  { name: "Orgeat", category: "Syrups", abv: 0, price: 9, bottleMl: 700 },
  { name: "Soda Water", category: "Mixers", abv: 0, price: 1, bottleMl: 1000 },
  { name: "Ginger Beer", category: "Mixers", abv: 0, price: 2, bottleMl: 500 },
  { name: "Grapefruit Soda", category: "Mixers", abv: 0, price: 2, bottleMl: 500 },
  { name: "Tonic Water", category: "Mixers", abv: 0, price: 2, bottleMl: 500 },
  { name: "Mint", category: "Fresh", abv: 0, price: 2, bottleMl: 30 },
  { name: "Egg White", category: "Fresh", abv: 0, price: 0.3, bottleMl: 1 },
  { name: "Sugar Cube", category: "Other", abv: 0, price: 0.05, bottleMl: 1 },
];

export const defaultCocktails: Cocktail[] = [
  { id: "negroni", name: "Negroni", glass: "Rocks", method: "Stir", tags: ["bitter", "classic", "aperitif"], ingredients: [i("Gin", 30), i("Campari", 30), i("Sweet Vermouth", 30)], garnish: "Orange peel", steps: "Stir with ice, strain over a large cube." },
  { id: "old-fashioned", name: "Old Fashioned", glass: "Rocks", method: "Stir", tags: ["spirit-forward", "classic"], ingredients: [i("Bourbon", 60), i("Simple Syrup", 7.5), i("Angostura Bitters", 2, "dash"), i("Orange Bitters", 1, "dash", true)], garnish: "Orange peel", steps: "Stir with ice, strain over a large cube." },
  { id: "daiquiri", name: "Daiquiri", glass: "Coupe", method: "Shake", tags: ["sour", "classic"], ingredients: [i("White Rum", 60), i("Lime Juice", 22.5), i("Simple Syrup", 15)], steps: "Shake hard with ice, double strain into a chilled coupe." },
  { id: "margarita", name: "Margarita", glass: "Coupe", method: "Shake", tags: ["sour", "classic"], ingredients: [i("Tequila", 50), i("Triple Sec", 20), i("Lime Juice", 25)], garnish: "Salt rim", steps: "Shake with ice, strain into a salt-rimmed glass." },
  { id: "manhattan", name: "Manhattan", glass: "Coupe", method: "Stir", tags: ["spirit-forward", "classic"], ingredients: [i("Rye Whiskey", 60), i("Sweet Vermouth", 30), i("Angostura Bitters", 2, "dash")], garnish: "Cherry", steps: "Stir with ice, strain into a chilled coupe." },
  { id: "martini", name: "Dry Martini", glass: "Martini", method: "Stir", tags: ["spirit-forward", "classic"], ingredients: [i("Gin", 60), i("Dry Vermouth", 10), i("Orange Bitters", 1, "dash", true)], garnish: "Olive or lemon twist", steps: "Stir with ice, strain." },
  { id: "whiskey-sour", name: "Whiskey Sour", glass: "Rocks", method: "Shake", tags: ["sour"], ingredients: [i("Bourbon", 50), i("Lemon Juice", 25), i("Simple Syrup", 20), i("Egg White", 1, "pc", true)], steps: "Dry shake, then shake with ice. Strain over ice." },
  { id: "mojito", name: "Mojito", glass: "Highball", method: "Build", tags: ["refreshing", "summer"], ingredients: [i("White Rum", 50), i("Lime Juice", 25), i("Simple Syrup", 20), i("Mint", 8, "leaf"), i("Soda Water", 1, "top")], steps: "Muddle mint gently, add the rest, crushed ice, top with soda." },
  { id: "aperol-spritz", name: "Aperol Spritz", glass: "Wine", method: "Build", tags: ["refreshing", "bitter", "aperitif"], ingredients: [i("Aperol", 60), i("Prosecco", 90), i("Soda Water", 30)], garnish: "Orange slice", steps: "Build over ice." },
  { id: "gimlet", name: "Gimlet", glass: "Coupe", method: "Shake", tags: ["sour"], ingredients: [i("Gin", 60), i("Lime Juice", 20), i("Simple Syrup", 15)], steps: "Shake with ice, double strain." },
  { id: "boulevardier", name: "Boulevardier", glass: "Rocks", method: "Stir", tags: ["bitter", "spirit-forward"], ingredients: [i("Bourbon", 40), i("Campari", 30), i("Sweet Vermouth", 30)], steps: "Stir with ice, strain over a large cube." },
  { id: "paloma", name: "Paloma", glass: "Highball", method: "Build", tags: ["refreshing", "summer"], ingredients: [i("Tequila", 50), i("Lime Juice", 15), i("Grapefruit Soda", 1, "top")], steps: "Build over ice in a salt-rimmed glass." },
  { id: "espresso-martini", name: "Espresso Martini", glass: "Coupe", method: "Shake", tags: ["modern", "dessert"], ingredients: [i("Vodka", 50), i("Coffee Liqueur", 20), i("Espresso", 30), i("Simple Syrup", 10)], garnish: "3 coffee beans", steps: "Shake very hard with ice, double strain." },
  { id: "moscow-mule", name: "Moscow Mule", glass: "Mug", method: "Build", tags: ["refreshing"], ingredients: [i("Vodka", 50), i("Lime Juice", 15), i("Ginger Beer", 1, "top")], garnish: "Lime wheel", steps: "Build over ice." },
  { id: "sidecar", name: "Sidecar", glass: "Coupe", method: "Shake", tags: ["sour", "classic"], ingredients: [i("Cognac", 50), i("Triple Sec", 20), i("Lemon Juice", 20)], garnish: "Sugar rim", steps: "Shake with ice, strain." },
  { id: "tom-collins", name: "Tom Collins", glass: "Highball", method: "Build", tags: ["refreshing", "classic"], ingredients: [i("Gin", 50), i("Lemon Juice", 25), i("Simple Syrup", 15), i("Soda Water", 1, "top")], steps: "Shake first three, strain over ice, top with soda." },
  { id: "last-word", name: "Last Word", glass: "Coupe", method: "Shake", tags: ["sour", "classic", "herbal"], ingredients: [i("Gin", 22.5), i("Green Chartreuse", 22.5), i("Maraschino", 22.5), i("Lime Juice", 22.5)], steps: "Shake with ice, double strain." },
  { id: "penicillin", name: "Penicillin", glass: "Rocks", method: "Shake", tags: ["sour", "modern"], ingredients: [i("Scotch", 60), i("Lemon Juice", 22.5), i("Honey Syrup", 22.5)], garnish: "Candied ginger", steps: "Shake with ice, strain over a large cube." },
  { id: "mai-tai", name: "Mai Tai", glass: "Rocks", method: "Shake", tags: ["tiki", "summer"], ingredients: [i("Aged Rum", 60), i("Triple Sec", 15), i("Orgeat", 15), i("Lime Juice", 22.5)], garnish: "Mint sprig", steps: "Shake with crushed ice, dump into glass." },
  { id: "gin-tonic", name: "Gin & Tonic", glass: "Highball", method: "Build", tags: ["refreshing"], ingredients: [i("Gin", 50), i("Tonic Water", 1, "top")], garnish: "Lime wedge", steps: "Build over plenty of ice." },
  { id: "mezcal-negroni", name: "Mezcal Negroni", glass: "Rocks", method: "Stir", tags: ["bitter", "modern"], ingredients: [i("Mezcal", 30), i("Campari", 30), i("Sweet Vermouth", 30)], steps: "Stir with ice, strain over a large cube." },
  { id: "jungle-bird", name: "Jungle Bird", glass: "Rocks", method: "Shake", tags: ["tiki", "bitter"], ingredients: [i("Aged Rum", 45), i("Campari", 22.5), i("Pineapple Juice", 45), i("Lime Juice", 15), i("Simple Syrup", 15)], steps: "Shake with ice, strain over ice." },
  { id: "french-75", name: "French 75", glass: "Flute", method: "Shake", tags: ["sparkling", "classic"], ingredients: [i("Gin", 30), i("Lemon Juice", 15), i("Simple Syrup", 15), i("Prosecco", 1, "top")], steps: "Shake first three, strain into flute, top with sparkling wine." },
  { id: "sazerac-ish", name: "Rye Old Fashioned", glass: "Rocks", method: "Stir", tags: ["spirit-forward"], ingredients: [i("Rye Whiskey", 60), i("Sugar Cube", 1, "pc"), i("Angostura Bitters", 3, "dash")], steps: "Muddle sugar with bitters, add rye and ice, stir." },
];

// ml-equivalent of a unit, used for price, ABV and planner maths
export const unitMl: Record<Unit, number> = { ml: 1, dash: 0.8, top: 60, pc: 1, leaf: 0.1, barspoon: 5, slice: 0, pinch: 0, tbc: 0 };

const plural: Partial<Record<Unit, string>> = { dash: "dashes", pinch: "pinches", barspoon: "barspoons", slice: "slices", leaf: "leaves" };
export function fmtAmount(r: RecipeIngredient, scale = 1) {
  if (r.unit === "top") return "Top up";
  if (r.unit === "tbc") return "Amount TBC";
  const n = Math.round(r.amount * scale * 10) / 10;
  if (r.unit === "ml") return `${n} ml`;
  return `${n} ${n === 1 ? r.unit : plural[r.unit] ?? `${r.unit}s`}`;
}

/** A drink's course on a tasting menu, read only from its tags: "aperitif" or "cocktail <n>".
 *  null = the source gives no course, so none is invented. */
export function courseOf(c: Pick<Cocktail, "tags">): string | null {
  const tags = c.tags.map((t) => t.trim().toLowerCase());
  // An aperitif always opens the menu, even if it also carries a number.
  if (tags.includes("aperitif")) return "Aperitif";
  for (const tag of tags) {
    const n = /^cocktail\s+(\d+)$/.exec(tag);
    if (n) return `Cocktail ${Number(n[1])}`;
  }
  return null;
}

/** Aperitifs first, then the numbered courses in order, then drinks with no course. */
export function courseRank(course: string | null): number {
  if (course === "Aperitif") return 0;
  const n = course ? /^Cocktail (\d+)$/.exec(course) : null;
  return n ? Number(n[1]) : Number.MAX_SAFE_INTEGER;
}

const NON_ALC_TAGS = new Set(["non-alcoholic", "non-alc", "alcohol-free", "mocktail"]);
/** Tagged as non-alcoholic in the source. A drink isn't treated as one just because its ABV is unknown. */
export function isNonAlcoholic(c: Pick<Cocktail, "tags">): boolean {
  return c.tags.some((t) => NON_ALC_TAGS.has(t.trim().toLowerCase()));
}

const NON_ALC_SUFFIX = /\s*\(\s*(non[\s-]?alc(oholic)?|alcohol[\s-]?free|mocktail)\s*\)\s*$/i;
const baseName = (name: string) => name.replace(NON_ALC_SUFFIX, "").trim().toLowerCase();

/** Each non-alcoholic drink's matching drink on the same menu, keyed `${section}\u0000${id}` of the non-alcoholic one. It matches the drink of the same
 *  name without its "(Non-Alc)" suffix; failing that, the one alcoholic drink of the same numbered course when that course has exactly one of each.
 *  No match = no pairing (the drink stands on its own), so none is guessed. */
export function alternativePairs<T extends Pick<Cocktail, "id" | "name" | "tags"> & { section: string }>(drinks: readonly T[]): Map<string, string> {
  const out = new Map<string, string>();
  const bySection = new Map<string, T[]>();
  for (const d of drinks) bySection.set(d.section, [...(bySection.get(d.section) ?? []), d]);
  for (const [section, list] of bySection) {
    const alc = list.filter((d) => !isNonAlcoholic(d));
    const non = list.filter((d) => isNonAlcoholic(d));
    for (const n of non) {
      const named = alc.filter((a) => baseName(a.name) === baseName(n.name));
      let match = named.length === 1 ? named[0] : undefined;
      const course = courseOf(n);
      if (!match && named.length === 0 && course && course !== "Aperitif") {
        const sameAlc = alc.filter((a) => courseOf(a) === course);
        const sameNon = non.filter((x) => courseOf(x) === course);
        if (sameAlc.length === 1 && sameNon.length === 1) match = sameAlc[0];
      }
      if (match) out.set(`${section}\u0000${n.id}`, match.id);
    }
  }
  return out;
}

/** Menu order: by menu (in the order given), then course, then each alcoholic drink before its
 *  non-alcoholic version; otherwise the drinks keep the order they were given in. */
export function menuOrder<T extends Pick<Cocktail, "tags"> & { section?: string | undefined }>(drinks: T[], sections: string[] = []): T[] {
  const sec = (d: T) => { const i = sections.indexOf(d.section ?? ""); return i < 0 ? sections.length : i; };
  return drinks
    .map((d, i) => ({ d, i }))
    .sort((a, b) => sec(a.d) - sec(b.d) || courseRank(courseOf(a.d)) - courseRank(courseOf(b.d)) || Number(isNonAlcoholic(a.d)) - Number(isNonAlcoholic(b.d)) || a.i - b.i)
    .map((x) => x.d);
}

/** Where a drink shows on a customer menu when it isn't placed on one of the venue's menus (an aperitif chosen by restaurant). */
export const APERITIFS = "Aperitifs";
export type DrinkType = "aperitif" | "cocktail";

/** Every menu a drink is on, first one first. */
export function menusOf(c: Pick<Cocktail, "section" | "menus">): string[] {
  const list = (c.menus ?? []).map((m) => m.trim()).filter(Boolean);
  return list.length ? [...new Set(list)] : [c.section || "Classics"];
}

/** Aperitif or cocktail, from the "aperitif" tag. */
export const drinkType = (c: Pick<Cocktail, "tags">): DrinkType => (courseOf(c) === "Aperitif" ? "aperitif" : "cocktail");

/** The numbered course (the "cocktail <n>" tag), or null. */
export function courseNumber(c: Pick<Cocktail, "tags">): number | null {
  const m = /^Cocktail (\d+)$/.exec(courseOf(c) ?? "");
  return m ? Number(m[1]) : null;
}

const isCourseTag = (t: string) => /^(aperitif|cocktail\s+\d+)$/.test(t.trim().toLowerCase());
/** The tags with the type and course replaced: an aperitif has no numbered course. Other tags are kept in order. */
export function withType(tags: readonly string[], type: DrinkType, course: number | null): string[] {
  const rest = tags.filter((t) => !isCourseTag(t));
  if (type === "aperitif") return [...rest, "aperitif"];
  return course ? [...rest, `cocktail ${course}`] : rest;
}
/** The tags a person types: everything but the type and course, which have their own controls. */
export const otherTags = (tags: readonly string[]) => tags.filter((t) => !isCourseTag(t));

/** What decides whether a venue serves a drink. organisationId null/undefined = unknown, so a drink limited to some restaurants isn't served. */
export type ServingVenue = { menus: readonly string[]; organisationId?: string | null | undefined };

const brandAllows = (c: Pick<Cocktail, "brands">, v: ServingVenue) => !c.brands || (!!v.organisationId && c.brands.includes(v.organisationId));
/** A cocktail: on one of the venue's menus, at a restaurant it's open to. An aperitif chosen by restaurant (brands set) is served at
 *  every venue of those restaurants, whatever its menus; one with no restaurants chosen still goes by its menus, as before. */
export function servesAt(c: Pick<Cocktail, "tags" | "section" | "menus" | "brands">, v: ServingVenue): boolean {
  if (!brandAllows(c, v)) return false;
  if (drinkType(c) === "aperitif" && c.brands) return true;
  return menusOf(c).some((m) => v.menus.includes(m));
}

/** The menus a drink is listed under at a venue: those of its menus the venue has, or Aperitifs for an aperitif served by restaurant. */
export function sectionsAt(c: Pick<Cocktail, "tags" | "section" | "menus" | "brands">, v: ServingVenue): string[] {
  if (!servesAt(c, v)) return [];
  const on = menusOf(c).filter((m) => v.menus.includes(m));
  return on.length ? on : [APERITIFS];
}
