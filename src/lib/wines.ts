/** Where a wine is poured: one course of a tasting menu and the sites pouring it there. */
export type WinePairing = { course: string; dish: string; locations: string[] };
export type Wine = {
  id: string;
  name: string;
  producer: string;
  region: string;
  country: string;
  tags: string[];
  pairings: WinePairing[];
  section?: string;
  /** null = not known yet. Unknown values are shown as "—", never as zero. */
  abv: number | null;
  price: number | null; // per bottle
  bottleMl: number | null;
  tasting?: string | undefined;
  custom?: boolean;
  /** Storage path of the uploaded photo (private bucket). */
  image?: string | undefined;
  /** Short-lived signed link, added by the server for venue views. */
  imageUrl?: string | undefined;
  /** Allergens as recorded in the source. Missing = not recorded; [] = recorded as none. */
  allergens?: string[] | undefined;
  /** Where these details came from. */
  source?: string | undefined;
  /** The ingredient that holds this wine's stock count. */
  stockItem?: string | undefined;
};

export const ALL_LOCATIONS = "All locations";
/** Wines known only from a stock list. They aren't a menu: a venue sees them when they're on its own list. */
export const STOCK_WINES = "Stock wines";

export const wineOrigin = (w: Pick<Wine, "region" | "country">) => [w.region, w.country].filter(Boolean).join(", ");

/** "Blanc, Ca N'Estruc" style label, as printed on the wine list. */
export const wineLabel = (w: Pick<Wine, "name" | "producer">) => [w.name, w.producer].filter(Boolean).join(", ");

export function poursAt(w: Wine, location: string) {
  return w.pairings.some((p) => p.locations.includes(ALL_LOCATIONS) || p.locations.includes(location));
}

/** Every named site across the list, without the "All locations" shorthand. */
export function wineLocations(wines: Wine[]) {
  return [...new Set(wines.flatMap((w) => w.pairings.flatMap((p) => p.locations)))].filter((l) => l !== ALL_LOCATIONS).sort();
}

export function wineCourses(wines: Wine[]) {
  const seen = new Map<string, string>();
  for (const w of wines) for (const p of w.pairings) seen.set(p.course, p.dish);
  return [...seen].map(([course, dish]) => ({ course, dish })).sort((a, b) => a.course.localeCompare(b.course));
}

/** Short "where is it poured" line for a wine card. */
export function pouredSummary(w: Wine) {
  if (w.pairings.some((p) => p.locations.includes(ALL_LOCATIONS))) return ALL_LOCATIONS;
  const n = new Set(w.pairings.flatMap((p) => p.locations)).size;
  return `${n} location${n === 1 ? "" : "s"}`;
}

export function wineToMarkdown(w: Wine) {
  const pairings = w.pairings.map((p) => `- Course ${p.course}, ${p.dish}: ${p.locations.join(", ")}`).join("\n");
  return `# ${wineLabel(w)}\n\n*${wineOrigin(w)}*\n\n${pairings}${w.tasting ? `\n\n${w.tasting}` : ""}\n`;
}
