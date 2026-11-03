import { packCount } from "./stock";

// Pure planning and checking for the one-off move of ingredients and stock lists out of the bar_state document into the inventory tables (migrations 0010 to 0013). No database access here: scripts/migrate-inventory.ts reads, calls the migrate_inventory function (0014) with the plan, and reads back to check.

export type MigIngredient = { name: string; category?: string | undefined; abv?: number | null | undefined; price?: number | null | undefined; bottleMl?: number | null | undefined; substitutes?: string[] | undefined; product?: string | undefined; supplier?: string | undefined; itemCode?: string | undefined };
export type MigStockList = { venueId: string; asOf: string | null; items: Record<string, { qty: number | null; unit?: string | undefined; min?: number | undefined }> };
/** The part of the bar_state document that moves. */
export type MigState = { ingredients: MigIngredient[]; stock: MigStockList[] };
export type MigVenue = { id: string; name: string; deleted_at?: string | null | undefined };

export const ORG_ORDER = ["Six by Nico", "Somewhere", "Beat 6"] as const;
/** Six by Nico and Somewhere venues are named "<brand> <site>"; Beat 6 is a single venue. Anything else is refused, never guessed. */
export function orgForVenue(name: string): string | null {
  if (/^Six by Nico \S/.test(name)) return "Six by Nico";
  if (/^Somewhere \S/.test(name)) return "Somewhere";
  if (name === "Beat 6") return "Beat 6";
  return null;
}

/** The same matching as the unique index on ingredients: ignore case and runs of spaces. */
export const normName = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();

export type PlanIngredient = { organisation: string; name: string; category: string | null; abv: number | null; substitutes: string[]; bottle_ml: number | null; reference_price: number | null };
export type PlanRow = { venue_id: string; organisation: string; name: string; product: string | null; bottle_ml: number | null; unit: string | null; qty: number | null; min_qty: number | null; counted_at: string | null; price: number | null; supplier: string | null; item_code: string | null };
type Tally = { add: number; update: number; same: number; skipped: number };
export type MigrationPlan = {
  organisations: string[];
  venue_orgs: { venue_id: string; venue: string; organisation: string }[];
  ingredients: PlanIngredient[];
  venue_ingredients: PlanRow[];
  dropped_substitutes: { organisation: string; ingredient: string; substitute: string }[];
  /** Archived venues: still linked to their organisation, and their lists still moved. Listed so the person running it sees them. */
  archived: string[];
  /** Venues with an organisation but no stock list. */
  without_list: string[];
  /** Anything in here stops the run before a write. */
  errors: string[];
  /** Only filled when existing rows were given. */
  summary: { organisations: { add: number }; venues: { link: number; same: number }; ingredients: Tally; rows: Tally; movements: number };
};

/** What is in the database now. `edited` marks rows changed through the app since the move (they are never overwritten); migrated_movements counts a row's 'migrated' history. */
export type DbRows = {
  organisations: { id: string; name: string }[];
  venues: { id: string; name: string; deleted_at: string | null; organisation_id: string | null }[];
  ingredients: { id: string; organisation_id: string; name: string; category: string | null; abv: number | null; substitutes: string[]; bottle_ml: number | null; reference_price: number | null; edited: boolean }[];
  venue_ingredients: { id: string; venue_id: string; ingredient_id: string; product: string | null; bottle_ml: number | null; unit: string | null; qty: number | null; min_qty: number | null; counted_at: string | null; price: number | null; supplier: string | null; item_code: string | null; edited: boolean; migrated_movements: number }[];
};

const nn = <T>(v: T | null | undefined): T | null => (v === undefined ? null : v);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const sameNum = (a: unknown, b: unknown) => num(a) === num(b);
const sameTime = (a: string | null, b: string | null) => (a === null || b === null ? a === b : new Date(a).getTime() === new Date(b).getTime());
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function planMigration(state: MigState, venues: MigVenue[], existing?: DbRows): MigrationPlan {
  const errors: string[] = [];
  const venueById = new Map(venues.map((v) => [v.id, v]));
  const venueOrg = new Map<string, string>();
  const venue_orgs: MigrationPlan["venue_orgs"] = [];
  for (const v of venues) {
    const org = orgForVenue(v.name);
    if (!org) errors.push(`Venue "${v.name}" does not fit Six by Nico, Somewhere or Beat 6.`);
    else {
      venueOrg.set(v.id, org);
      venue_orgs.push({ venue_id: v.id, venue: v.name, organisation: org });
    }
  }
  const organisations = ORG_ORDER.filter((o) => [...venueOrg.values()].includes(o));
  const archived = venues.filter((v) => v.deleted_at).map((v) => v.name);

  // Definitions: collisions under the unique normalisation stop the run.
  const defByNorm = new Map<string, MigIngredient>();
  const collisions = new Map<string, string[]>();
  for (const i of state.ingredients) {
    const k = normName(i.name);
    if (!k) errors.push("An ingredient has an empty name.");
    const seen = collisions.get(k) ?? [];
    seen.push(i.name);
    collisions.set(k, seen);
    if (!defByNorm.has(k)) defByNorm.set(k, i);
  }
  for (const [k, names] of collisions) if (names.length > 1) errors.push(`Name collision "${k}": ${names.map((n) => `"${n}"`).join(", ")}.`);

  // Which definitions each organisation gets: Six by Nico all of them, the others the items on their venues' lists.
  const listsByVenue = new Map<string, MigStockList>();
  for (const l of state.stock) {
    if (!venueById.has(l.venueId)) errors.push(`A stock list belongs to venue ${l.venueId}, which does not exist.`);
    if (listsByVenue.has(l.venueId)) errors.push(`Venue ${l.venueId} has two stock lists.`);
    listsByVenue.set(l.venueId, l);
    const norms = new Map<string, string[]>();
    for (const name of Object.keys(l.items)) {
      if (!defByNorm.has(normName(name))) errors.push(`Stock item "${name}" on ${venueById.get(l.venueId)?.name ?? l.venueId} has no ingredient.`);
      norms.set(normName(name), [...(norms.get(normName(name)) ?? []), name]);
    }
    for (const [k, names] of norms) if (names.length > 1) errors.push(`Name collision "${k}" on one stock list of ${venueById.get(l.venueId)?.name ?? l.venueId}: ${names.map((n) => `"${n}"`).join(", ")}.`);
  }
  const orgNames = new Map<string, Set<string>>(organisations.map((o) => [o, new Set<string>()]));
  for (const [vid, org] of venueOrg) {
    const set = orgNames.get(org)!;
    if (org === "Six by Nico") for (const k of defByNorm.keys()) set.add(k);
    else for (const name of Object.keys(listsByVenue.get(vid)?.items ?? {})) set.add(normName(name));
  }

  const dropped_substitutes: MigrationPlan["dropped_substitutes"] = [];
  const ingredients: PlanIngredient[] = [];
  for (const org of organisations) {
    const set = orgNames.get(org)!;
    for (const i of state.ingredients) {
      if (!set.has(normName(i.name))) continue;
      const substitutes: string[] = [];
      for (const s of i.substitutes ?? []) {
        const target = defByNorm.get(normName(s));
        if (target && set.has(normName(s))) substitutes.push(target.name);
        else dropped_substitutes.push({ organisation: org, ingredient: i.name, substitute: s });
      }
      ingredients.push({ organisation: org, name: i.name, category: nn(i.category), abv: nn(i.abv), substitutes, bottle_ml: nn(i.bottleMl), reference_price: nn(i.price) });
    }
  }

  const venue_ingredients: PlanRow[] = [];
  const without_list: string[] = [];
  for (const [vid, org] of venueOrg) {
    const list = listsByVenue.get(vid);
    if (!list) {
      without_list.push(venueById.get(vid)!.name);
      continue;
    }
    for (const [name, e] of Object.entries(list.items)) {
      const def = defByNorm.get(normName(name));
      if (!def) continue;
      venue_ingredients.push({ venue_id: vid, organisation: org, name: def.name, product: nn(def.product), bottle_ml: nn(def.bottleMl), unit: nn(e.unit), qty: nn(e.qty), min_qty: nn(e.min), counted_at: e.qty === null || e.qty === undefined ? null : nn(list.asOf), price: nn(def.price), supplier: nn(def.supplier), item_code: nn(def.itemCode) });
    }
  }

  const plan: MigrationPlan = { organisations, venue_orgs, ingredients, venue_ingredients, dropped_substitutes, archived, without_list, errors, summary: { organisations: { add: 0 }, venues: { link: 0, same: 0 }, ingredients: { add: 0, update: 0, same: 0, skipped: 0 }, rows: { add: 0, update: 0, same: 0, skipped: 0 }, movements: 0 } };
  if (existing && !errors.length) classify(plan, existing);
  return plan;
}

/** Fills plan.summary by comparing with the database, the same way migrate_inventory decides. Adds nothing for data that is already moved. */
function classify(plan: MigrationPlan, db: DbRows) {
  const s = plan.summary;
  const orgId = new Map(db.organisations.map((o) => [o.name, o.id]));
  s.organisations.add = plan.organisations.filter((o) => !orgId.has(o)).length;
  const dbVenue = new Map(db.venues.map((v) => [v.id, v]));
  for (const v of plan.venue_orgs) {
    const cur = dbVenue.get(v.venue_id)?.organisation_id ?? null;
    if (cur === null) s.venues.link++;
    else if (cur === orgId.get(v.organisation)) s.venues.same++;
    else plan.errors.push(`Venue "${v.venue}" already belongs to a different organisation.`);
  }
  const ingKey = (org: string, name: string) => `${orgId.get(org) ?? "?"}|${normName(name)}`;
  const dbIng = new Map(db.ingredients.map((i) => [`${i.organisation_id}|${normName(i.name)}`, i]));
  for (const i of plan.ingredients) {
    const cur = dbIng.get(ingKey(i.organisation, i.name));
    if (!cur) s.ingredients.add++;
    else if (cur.edited) s.ingredients.skipped++;
    else if (cur.name !== i.name || cur.category !== i.category || !sameNum(cur.abv, i.abv) || !sameNum(cur.bottle_ml, i.bottle_ml) || !sameNum(cur.reference_price, i.reference_price) || !sameList(cur.substitutes, i.substitutes)) s.ingredients.update++;
    else s.ingredients.same++;
  }
  const dbRow = new Map(db.venue_ingredients.map((r) => [`${r.venue_id}|${r.ingredient_id}`, r]));
  for (const r of plan.venue_ingredients) {
    const ing = dbIng.get(ingKey(r.organisation, r.name));
    const cur = ing ? dbRow.get(`${r.venue_id}|${ing.id}`) : undefined;
    if (!cur) {
      s.rows.add++;
      s.movements++;
    } else if (cur.edited) s.rows.skipped++;
    else if (cur.product !== r.product || cur.unit !== r.unit || !sameNum(cur.bottle_ml, r.bottle_ml) || !sameNum(cur.qty, r.qty) || !sameNum(cur.min_qty, r.min_qty) || !sameTime(cur.counted_at, r.counted_at) || !sameNum(cur.price, r.price) || cur.supplier !== r.supplier || cur.item_code !== r.item_code) {
      s.rows.update++;
      if (!sameNum(cur.qty, r.qty) || !sameNum(cur.min_qty, r.min_qty)) s.movements++;
    } else s.rows.same++;
  }
}

type Totals = { inStock: number; out: number; uncounted: number; valuePence: number };
const total = (items: { qty: number | null; unit: string | null; price: number | null }[]): Totals => {
  const t: Totals = { inStock: 0, out: 0, uncounted: 0, valuePence: 0 };
  for (const e of items) {
    if (e.qty === null) t.uncounted++;
    else if (e.qty <= 0) t.out++;
    else t.inStock++;
    if (e.qty !== null && e.price !== null) t.valuePence += Math.round(e.qty * packCount(e.unit ?? undefined) * e.price * 100);
  }
  return t;
};
const describeTotals = (t: Totals) => `${t.inStock} in stock, ${t.out} out, ${t.uncounted} not counted, value £${(t.valuePence / 100).toFixed(2)}`;

/**
 * Compares the database with the document, value by value, and returns every mismatch (empty means it all matches). The expected rows are the plan for the same document, so
 * organisation links, definitions, venue rows, per-list counts and values, and a 'migrated' movement for every row are all checked. Rows edited through the app since the move
 * are not compared field by field (the app owns them now) but are still counted and must still have their history.
 */
export function checkMigration(state: MigState, rows: DbRows): string[] {
  const plan = planMigration(state, rows.venues);
  if (plan.errors.length) return plan.errors;
  const out: string[] = [];
  const orgName = new Map(rows.organisations.map((o) => [o.id, o.name]));
  const orgId = new Map(rows.organisations.map((o) => [o.name, o.id]));
  const vname = new Map(rows.venues.map((v) => [v.id, v.name]));
  for (const v of plan.venue_orgs) {
    const cur = rows.venues.find((x) => x.id === v.venue_id)?.organisation_id;
    if (cur !== orgId.get(v.organisation)) out.push(`${v.venue}: organisation is ${cur ? orgName.get(cur) ?? cur : "not set"}, expected ${v.organisation}.`);
  }
  const dbIng = new Map(rows.ingredients.map((i) => [`${orgName.get(i.organisation_id)}|${normName(i.name)}`, i]));
  for (const o of plan.organisations) {
    const want = plan.ingredients.filter((i) => i.organisation === o).length;
    const have = rows.ingredients.filter((i) => orgName.get(i.organisation_id) === o).length;
    if (have !== want) out.push(`${o}: ${have} definitions, expected ${want}.`);
  }
  for (const i of plan.ingredients) {
    const cur = dbIng.get(`${i.organisation}|${normName(i.name)}`);
    if (!cur) {
      out.push(`${i.organisation}: ingredient "${i.name}" is missing.`);
      continue;
    }
    if (cur.edited) continue;
    const at = (f: string) => `${i.organisation} ingredient "${i.name}" ${f}`;
    if (cur.name !== i.name) out.push(`${at("name")}: stored "${cur.name}".`);
    if (cur.category !== i.category) out.push(`${at("category")}: stored ${JSON.stringify(cur.category)}, expected ${JSON.stringify(i.category)}.`);
    if (!sameNum(cur.abv, i.abv)) out.push(`${at("abv")}: stored ${cur.abv}, expected ${i.abv}.`);
    if (!sameNum(cur.bottle_ml, i.bottle_ml)) out.push(`${at("bottle_ml")}: stored ${cur.bottle_ml}, expected ${i.bottle_ml}.`);
    if (!sameNum(cur.reference_price, i.reference_price)) out.push(`${at("reference_price")}: stored ${cur.reference_price}, expected ${i.reference_price}.`);
    if (!sameList(cur.substitutes, i.substitutes)) out.push(`${at("substitutes")}: stored ${JSON.stringify(cur.substitutes)}, expected ${JSON.stringify(i.substitutes)}.`);
  }
  const dbRow = new Map(rows.venue_ingredients.map((r) => [`${r.venue_id}|${r.ingredient_id}`, r]));
  for (const r of plan.venue_ingredients) {
    const ing = dbIng.get(`${r.organisation}|${normName(r.name)}`);
    const cur = ing ? dbRow.get(`${r.venue_id}|${ing.id}`) : undefined;
    const at = (f: string) => `${vname.get(r.venue_id)} "${r.name}" ${f}`;
    if (!cur) {
      out.push(`${vname.get(r.venue_id)}: "${r.name}" is missing.`);
      continue;
    }
    if (cur.migrated_movements < 1) out.push(`${at("")}has no migrated movement.`);
    if (cur.edited) continue;
    if (!sameNum(cur.qty, r.qty)) out.push(`${at("qty")}: stored ${cur.qty}, expected ${r.qty}.`);
    if (!sameNum(cur.min_qty, r.min_qty)) out.push(`${at("min_qty")}: stored ${cur.min_qty}, expected ${r.min_qty}.`);
    if (cur.unit !== r.unit) out.push(`${at("unit")}: stored ${JSON.stringify(cur.unit)}, expected ${JSON.stringify(r.unit)}.`);
    if (!sameNum(cur.bottle_ml, r.bottle_ml)) out.push(`${at("bottle_ml")}: stored ${cur.bottle_ml}, expected ${r.bottle_ml}.`);
    if (!sameTime(cur.counted_at, r.counted_at)) out.push(`${at("counted_at")}: stored ${cur.counted_at}, expected ${r.counted_at}.`);
    if (cur.product !== r.product) out.push(`${at("product")}: stored ${JSON.stringify(cur.product)}, expected ${JSON.stringify(r.product)}.`);
    if (!sameNum(cur.price, r.price)) out.push(`${at("price")}: stored ${cur.price}, expected ${r.price}.`);
    if (cur.supplier !== r.supplier) out.push(`${at("supplier")}: stored ${JSON.stringify(cur.supplier)}, expected ${JSON.stringify(r.supplier)}.`);
    if (cur.item_code !== r.item_code) out.push(`${at("item_code")}: stored ${JSON.stringify(cur.item_code)}, expected ${JSON.stringify(r.item_code)}.`);
  }
  // Per list: number of items, and counts and value against the document.
  for (const v of plan.venue_orgs) {
    const want = plan.venue_ingredients.filter((r) => r.venue_id === v.venue_id);
    const have = rows.venue_ingredients.filter((r) => r.venue_id === v.venue_id);
    if (!want.length && !have.length) continue;
    if (have.length !== want.length) out.push(`${v.venue}: ${have.length} items, expected ${want.length}.`);
    const expected = total(want);
    const actual = total(have.map((r) => ({ qty: num(r.qty), unit: r.unit, price: num(r.price) })));
    if (describeTotals(expected) !== describeTotals(actual) && !have.some((r) => r.edited)) out.push(`${v.venue}: ${describeTotals(actual)}; expected ${describeTotals(expected)}.`);
  }
  return out;
}

export type MigrationSummary = {
  organisations: string[]; venues: number; venuesLinked: number; definitions: Record<string, number>; rows: number;
  byStatus: { inStock: number; out: number; notCounted: number }; migratedMovements: number;
  /** Each venue with at least one counted row: value rounded to the penny per line (as the match check does), and the exact sum (as a sheet without rounding would). */
  countedVenues: { venue: string; rows: number; inStock: number; out: number; notCounted: number; valueRounded: number; valueExact: number }[];
};

/** The figures the script prints after --apply or --check, so the operator can compare them with the expected ones (organisations, links, definitions, rows, statuses, movements, values). */
export function migrationSummary(rows: DbRows): MigrationSummary {
  const orgName = new Map(rows.organisations.map((o) => [o.id, o.name]));
  const definitions: Record<string, number> = {};
  for (const o of rows.organisations) definitions[o.name] = 0;
  for (const i of rows.ingredients) { const n = orgName.get(i.organisation_id); if (n) definitions[n] = (definitions[n] ?? 0) + 1; }
  const list = rows.venue_ingredients.map((r) => ({ ...r, qty: num(r.qty), price: num(r.price) }));
  const t = total(list);
  const countedVenues = rows.venues.flatMap((v) => {
    const have = list.filter((r) => r.venue_id === v.id);
    if (!have.some((r) => r.qty !== null)) return [];
    const vt = total(have);
    const exact = have.reduce((s, r) => s + (r.qty !== null && r.price !== null ? r.qty * packCount(r.unit ?? undefined) * r.price : 0), 0);
    return [{ venue: v.name, rows: have.length, inStock: vt.inStock, out: vt.out, notCounted: vt.uncounted, valueRounded: vt.valuePence / 100, valueExact: Math.round(exact * 1e6) / 1e6 }];
  });
  return {
    organisations: rows.organisations.map((o) => o.name), venues: rows.venues.length, venuesLinked: rows.venues.filter((v) => v.organisation_id !== null).length, definitions, rows: list.length,
    byStatus: { inStock: t.inStock, out: t.out, notCounted: t.uncounted }, migratedMovements: list.reduce((s, r) => s + r.migrated_movements, 0), countedVenues,
  };
}
