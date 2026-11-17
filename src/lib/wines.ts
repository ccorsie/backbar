/** Training text copied from a menu's wine pack: each item is a paragraph, or a bullet list (string[]). */
export type WineText = (string | string[])[];
/** Staff training for one wine on one course (e.g. the Christmas Carol pack). Every field is optional; only what the pack gives is stored.
 *  Staff only: never on the QR menu or More to Sip. */
export type WineTraining = {
  /** The pack's one-line cheat sheet summary. */
  summary?: string | undefined;
  /** What to say at the table (the guest-facing script, without its quote marks). */
  atTable?: string | undefined;
  where?: WineText | undefined;
  who?: WineText | undefined;
  grape?: WineText | undefined;
  howMade?: WineText | undefined;
  taste?: WineText | undefined;
  whyItMatches?: WineText | undefined;
};
/** Where a wine is poured: one course of a tasting menu and the sites pouring it there. */
export type WinePairing = { course: string; dish: string; locations: string[]; training?: WineTraining | undefined };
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
  /** Set by venueView: on this venue's menus but poured at other sites, shown for reference only (not requestable). */
  elsewhere?: boolean | undefined;
  /** When the wine was archived (ISO time): kept in the bar for history, but off every venue's list and the basket. Missing or null = active. */
  archivedAt?: string | null | undefined;
};

export const ALL_LOCATIONS = "All locations";
/** Wines known only from a stock list. They aren't a menu: a venue sees them when they're on its own list. */
export const STOCK_WINES = "Stock wines";

/** An archived wine is kept (history, favourites, collections) but no longer poured anywhere. */
export const isArchived = (w: Pick<Wine, "archivedAt">) => !!w.archivedAt;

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

/** The detail sections of a wine's training, in the pack's order. */
export const TRAINING_DETAILS = [
  ["where", "Where"],
  ["who", "Who"],
  ["grape", "Grape"],
  ["howMade", "How it's made"],
  ["taste", "Taste"],
  ["whyItMatches", "Why it matches"],
] as const satisfies readonly (readonly [keyof WineTraining, string])[];

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** A stored text field, keeping only non-empty paragraphs and bullet lists (bar_state is hand-editable JSON, so anything else is dropped). */
export function readText(v: unknown): WineText {
  if (typeof v === "string") return str(v) ? [v.trim()] : [];
  if (!Array.isArray(v)) return [];
  return v.flatMap((x): WineText => {
    if (typeof x === "string") return str(x) ? [x.trim()] : [];
    if (Array.isArray(x)) { const items = x.map(str).filter((y): y is string => !!y); return items.length ? [items] : []; }
    return [];
  });
}

/** A pairing's training with empty fields left out: what the wine page shows. */
export function trainingOf(p: Pick<WinePairing, "training">) {
  const t = (p.training ?? {}) as Record<string, unknown>;
  const details = TRAINING_DETAILS.map(([key, label]) => ({ key, label, text: readText(t[key]) })).filter((d) => d.text.length > 0);
  const summary = str(t["summary"]), atTable = str(t["atTable"]);
  return { summary, atTable, details, any: !!(summary || atTable || details.length) };
}

/** Does this course's wine pour at the site? */
export const pairingAt = (p: Pick<WinePairing, "locations">, location: string) => p.locations.includes(ALL_LOCATIONS) || p.locations.includes(location);

export type CourseEntry = { wine: Wine; pairing: WinePairing; here: boolean | null };
/** Wines grouped by course (number order), each course's wines with the viewer's site first. here: null when there's no site to compare
 *  (head office on the whole bar), else whether this course's wine pours there. Within a group the list's own order is kept. */
export function courseGroups(wines: Wine[], location?: string | null) {
  const groups = new Map<string, { course: string; dish: string; entries: CourseEntry[] }>();
  for (const wine of wines) for (const pairing of wine.pairings) {
    const g = groups.get(pairing.course) ?? { course: pairing.course, dish: pairing.dish, entries: [] };
    g.entries.push({ wine, pairing, here: location ? pairingAt(pairing, location) && !wine.elsewhere : null });
    groups.set(pairing.course, g);
  }
  return [...groups.values()]
    .sort((a, b) => a.course.localeCompare(b.course, undefined, { numeric: true }))
    .map((g) => ({ ...g, entries: g.entries.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => Number(b.here === true) - Number(a.here === true) || i - j).map(([e]) => e) }));
}

/** The page anchor of a wine's card on one course, for the cheat sheet's jump links. */
export const wineAnchor = (wineId: string, course: string) => `wine-${wineId}-${course}`;

/** A menu's Quick Wine Cheat Sheet: each wine once, at its first course, in course order and the list's own order within a course (the pack's),
 *  with the summary stored on that pairing. Wines without a summary aren't listed. */
export function cheatSheet(wines: Wine[]) {
  const seen = new Set<string>();
  return courseGroups(wines).flatMap((g) =>
    g.entries.flatMap(({ wine, pairing }) => {
      const summary = trainingOf(pairing).summary;
      if (!summary || seen.has(wine.id)) return [];
      seen.add(wine.id);
      return [{ wine, course: g.course, summary, anchor: wineAnchor(wine.id, g.course) }];
    }),
  );
}
