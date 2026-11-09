import type { Ingredient } from "./cocktails";
import { DENIED_MESSAGE, LIBRARY_MISSING_MESSAGE, LIBRARY_ORGANISATION, libraryIngredients, mapInventoryError, normName, venueIngredients, type CatalogueRow, type DefinitionRow, type OverviewRow, type VenueScope } from "./inventory";
import { can, hasFullAccess, type Role } from "./permissions";
import { venueStock, type VenueStock } from "./stock";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

export type { CatalogueRow } from "./inventory";

// The handler logic behind inventory.functions.ts, which stays a thin wrapper. Server only. Every read uses the caller's own client, so row-level security decides what comes back: costs are read from the cost tables through it and are simply absent for roles that may not see them. Writes call the security-definer database functions, which take the person and role from the session.

const PAGE = 1000; // PostgREST returns at most 1000 rows a request, so larger reads are paged.

export async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string | undefined; message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw mapInventoryError(error, "read");
    out.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return out;
  }
}

/** Head office (Super Admin, User Admin: anyVenue) gets the scope asked for. Everyone else is limited to their own active venue whatever was sent (null when they have none). */
export async function effectiveScope(ctx: AuthContext, scope: VenueScope): Promise<{ scope: VenueScope | null; role: Awaited<ReturnType<typeof myRole>> }> {
  const role = await myRole(ctx.supabase);
  if (can(role, "anyVenue")) return { scope, role };
  const { data: own, error } = await ctx.supabase.rpc("my_venue_id");
  if (error) throw mapInventoryError(error, "read");
  return { scope: typeof own === "string" && own ? { kind: "venue", id: own } : null, role };
}

type Costs = { price: number | null } | null;
/** A numeric column as a number; null stays null (unknown), never 0. */
export const num = (x: unknown): number | null => (x === null || x === undefined ? null : Number(x));
/** The More to Sip override: true or false as set, null (follow the category) otherwise. */
const sipOverride = (x: unknown): boolean | null => (typeof x === "boolean" ? x : null);

// ---- Reads ----

/** One venue's catalogue. Anyone but head office (Super Admin, User Admin) gets their own venue's, whichever id they send. Costs come back as row-level security allows (head office: every venue). Removed items come back only for those who can restore them or add items (Supervisors, so the page tells them to ask rather than offering Add). */
export async function getCatalogueAs(ctx: AuthContext, venueId: string): Promise<CatalogueRow[]> {
  const { scope, role } = await effectiveScope(ctx, { kind: "venue", id: venueId });
  if (scope?.kind !== "venue") return [];
  const seesRemoved = hasFullAccess(role) || role === "venue_manager" || role === "supervisor";
  // A selling price is one of the bar's prices: only for roles that see them (seeCosts; never a User Admin, as with the price list).
  const prices = can(role, "seeCosts");
  return (await readCatalogue(ctx.supabase, scope.id)).filter((r) => seesRemoved || !r.removedAt).map((r) => (prices ? r : { ...r, sellPrice: null }));
}

/** Every row a venue holds, removed ones included, through the given client (so row-level security decides, including which costs come back). */
async function readCatalogue(supabase: any, venueId: string): Promise<CatalogueRow[]> {
  const select = "id, venue_id, ingredient_id, product, bottle_ml, unit, qty, min_qty, par_qty, counted_at, removed_at, venue_ingredient_costs(price, item_code, supplier_id, suppliers(name)), ingredients!inner(name, category, abv, substitutes, bottle_ml, on_more_to_sip, sell_price, sip_menus, ingredient_costs(reference_price))";
  const rows = await fetchAll<any>((from, to) => supabase.from("venue_ingredients").select(select).eq("venue_id", venueId).order("id").range(from, to));
  return rows
    .map((r): CatalogueRow => {
      const c = r.venue_ingredient_costs, ref = r.ingredients.ingredient_costs;
      return {
        id: r.id, venueId: r.venue_id, ingredientId: r.ingredient_id, name: r.ingredients.name, category: r.ingredients.category, abv: num(r.ingredients.abv), substitutes: r.ingredients.substitutes ?? [], ingredientBottleMl: num(r.ingredients.bottle_ml),
        product: r.product, bottleMl: num(r.bottle_ml), unit: r.unit, qty: num(r.qty), minQty: num(r.min_qty), parQty: num(r.par_qty), countedAt: r.counted_at, removedAt: r.removed_at,
        // The supplier is the linked one (supplier_id); its name comes through the suppliers relation, for display.
        ...(c ? { price: num(c.price), supplierId: c.supplier_id ?? null, supplier: c.suppliers?.name ?? null, itemCode: c.item_code ?? null } : {}),
        ...(ref ? { referencePrice: num(ref.reference_price) } : {}),
        onMoreToSip: sipOverride(r.ingredients.on_more_to_sip), sellPrice: num(r.ingredients.sell_price), sipMenus: r.ingredients.sip_menus ?? [],
      };
    });
}

/** An organisation's shared definitions through the given client; reference prices come back only where row-level security allows them. */
async function readDefinitions(supabase: any, organisationId: string): Promise<DefinitionRow[]> {
  const rows = await fetchAll<any>((from, to) => supabase.from("ingredients").select("id, name, category, abv, substitutes, bottle_ml, on_more_to_sip, sell_price, sip_menus, ingredient_costs(reference_price)").eq("organisation_id", organisationId).order("id").range(from, to));
  return rows.map((d) => ({ id: d.id, name: d.name, category: d.category, abv: num(d.abv), substitutes: d.substitutes ?? [], bottleMl: num(d.bottle_ml), onMoreToSip: sipOverride(d.on_more_to_sip), sellPrice: num(d.sell_price), sipMenus: d.sip_menus ?? [], ...(d.ingredient_costs ? { referencePrice: num(d.ingredient_costs.reference_price) } : {}) }));
}

/** The recipe library's organisation (Six by Nico), found by name. Fails clearly when it isn't there rather than guessing. */
export async function findLibraryOrganisation(supabase: any): Promise<string> {
  const { data, error } = await supabase.from("organisations").select("id").eq("name", LIBRARY_ORGANISATION).maybeSingle();
  if (error) throw mapInventoryError(error, "read");
  if (!data?.id) throw new Error(LIBRARY_MISSING_MESSAGE);
  return data.id as string;
}

/** Ingredients in the shape recipes use, plus the venue's stock list, read through the caller's own client.
 *  Super Admin with no venue: the Six by Nico library at reference prices (no stock list). A venue: its organisation's definitions with its own brand and costs, and its active list.
 *  Prices (the venue's, else the reference) only for roles that may see costs. */
export async function loadInventory(supabase: any, role: Role, venueId: string | null): Promise<{ ingredients: Ingredient[]; stock: VenueStock | null }> {
  // Head office (Super Admin, User Admin) with no venue: the library. The database lets a User Admin read reference prices (0033, for Stock), so they are stripped here: no seeCosts.
  if (!venueId) {
    if (!can(role, "editRecipes")) return { ingredients: [], stock: null };
    const library = libraryIngredients(await readDefinitions(supabase, await findLibraryOrganisation(supabase)));
    // No seeCosts (a User Admin): no reference price and no selling price either, like the price list.
    return { ingredients: can(role, "seeCosts") ? library : library.map((i) => ({ ...i, price: null, ...(i.sellPrice !== undefined ? { sellPrice: null } : {}) })), stock: null };
  }
  const { data: v, error } = await supabase.from("venues").select("organisation_id").eq("id", venueId).maybeSingle();
  if (error) throw mapInventoryError(error, "read");
  if (!v?.organisation_id) return { ingredients: [], stock: null };
  const costs = can(role, "seeCosts");
  const [defs, rows] = await Promise.all([readDefinitions(supabase, v.organisation_id), readCatalogue(supabase, venueId)]);
  const active = rows.filter((r) => !r.removedAt);
  return { ingredients: venueIngredients(defs, active, { costs }), stock: venueStock(active, { costs }) };
}
/** loadInventory's ingredients only. */
export const loadIngredients = async (supabase: any, role: Role, venueId: string | null) => (await loadInventory(supabase, role, venueId)).ingredients;

/** The caller's ingredients, with role and venue from the session: the library for Super Admin, their own venue's for staff, nothing without an active venue. */
export async function getIngredientsAs(ctx: AuthContext): Promise<Ingredient[]> {
  const role = await myRole(ctx.supabase);
  if (can(role, "editRecipes")) return loadIngredients(ctx.supabase, role, null);
  const { data: own, error } = await ctx.supabase.rpc("my_venue_id");
  if (error) throw mapInventoryError(error, "read");
  return typeof own === "string" && own ? loadIngredients(ctx.supabase, role, own) : [];
}

/** Active (not removed) holdings across the scope, one row per venue and ingredient, for the overview and its totals. */
export async function getOverviewAs(ctx: AuthContext, requested: VenueScope): Promise<{ scope: VenueScope; rows: OverviewRow[] }> {
  const { scope } = await effectiveScope(ctx, requested);
  if (!scope) return { scope: { kind: "all" }, rows: [] };
  const select = "id, venue_id, product, unit, qty, min_qty, ingredient_id, venue_ingredient_costs(price), venues!inner(name, deleted_at), ingredients!inner(name, category, organisation_id, organisations(name), ingredient_costs(reference_price))";
  const rows = await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("venue_ingredients").select(select).is("removed_at", null).is("venues.deleted_at", null);
    if (scope.kind === "venue") q = q.eq("venue_id", scope.id);
    if (scope.kind === "org") q = q.eq("ingredients.organisation_id", scope.id);
    return q.order("id").range(from, to);
  });
  return {
    scope,
    rows: rows.map((r): OverviewRow => {
      const c = r.venue_ingredient_costs as Costs;
      return {
        id: r.id, venueId: r.venue_id, venueName: r.venues.name, organisationId: r.ingredients.organisation_id, organisationName: r.ingredients.organisations?.name ?? "", ingredientId: r.ingredient_id,
        name: r.ingredients.name, category: r.ingredients.category, product: r.product, unit: r.unit, qty: num(r.qty), minQty: num(r.min_qty),
        ...(c ? { price: num(c.price) } : {}),
        ...(r.ingredients.ingredient_costs ? { referencePrice: num(r.ingredients.ingredient_costs.reference_price) } : {}),
      };
    }),
  };
}

export type Movement = { id: string; seq: number; venueId: string; qtyBefore: number | null; qtyAfter: number | null; reason: string; note: string | null; actorEmail: string; createdAt: string };

/** The newest 200 movements for one item, newest first. Another venue's item comes back empty (row-level security). Price changes (old and new price in the note) only go to roles that
 *  see stock prices: row-level security hides them from Bartenders and Viewers (0025), and this filter says so again on the server (Ruling 32). */
export async function getHistoryAs(ctx: AuthContext, venueIngredientId: string): Promise<Movement[]> {
  let q = ctx.supabase.from("stock_movements").select("id, seq, venue_id, qty_before, qty_after, reason, note, actor_email, created_at").eq("venue_ingredient_id", venueIngredientId);
  if (!can(await myRole(ctx.supabase), "seeStockPrices")) q = q.neq("reason", "price");
  const { data, error } = await q.order("seq", { ascending: false }).limit(200);
  if (error) throw mapInventoryError(error, "read");
  return (data as any[]).map((m) => ({ id: m.id, seq: Number(m.seq), venueId: m.venue_id, qtyBefore: num(m.qty_before), qtyAfter: num(m.qty_after), reason: m.reason, note: m.note, actorEmail: m.actor_email, createdAt: m.created_at }));
}

export type PendingRequest = {
  id: string; venueId: string; venueName: string; kind: "new" | "quantity"; name: string | null; category: string | null; product: string | null; unit: string | null; note: string | null;
  quantity: number; requesterEmail: string; venueIngredientId: string | null; createdAt: string;
};

/** Pending requests in scope (the caller's own venue unless head office), oldest first. */
export async function getPendingRequestsAs(ctx: AuthContext, requested: VenueScope): Promise<PendingRequest[]> {
  const { scope } = await effectiveScope(ctx, requested);
  if (!scope) return [];
  const rows = await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("stock_item_requests").select("id, venue_id, kind, name, category, product, unit, note, quantity, requester_email, venue_ingredient_id, created_at, venues!inner(name, organisation_id, deleted_at)").eq("status", "pending").is("venues.deleted_at", null);
    if (scope.kind === "venue") q = q.eq("venue_id", scope.id);
    if (scope.kind === "org") q = q.eq("venues.organisation_id", scope.id);
    return q.order("created_at").order("id").range(from, to);
  });
  return rows.map((r) => ({ id: r.id, venueId: r.venue_id, venueName: r.venues.name, kind: r.kind, name: r.name, category: r.category, product: r.product, unit: r.unit, note: r.note, quantity: Number(r.quantity), requesterEmail: r.requester_email, venueIngredientId: r.venue_ingredient_id, createdAt: r.created_at }));
}

// ---- Writes: each calls one database function and maps its errors (42501 denied, 22023 the database's message, BB409 a conflict). ----

async function call<T = unknown>(ctx: AuthContext, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw mapInventoryError(error);
  return data as T;
}

/** Sets a counted quantity. With checkExpected, refuses (a conflict) when the quantity is no longer `expected` (null = Not counted). */
export const adjustStockAs = (ctx: AuthContext, d: { venueIngredientId: string; qty: number; reason: "count" | "adjustment"; note?: string | undefined; expected?: number | null | undefined; checkExpected?: boolean | undefined }) =>
  call<number>(ctx, "adjust_stock", { _vi: d.venueIngredientId, _qty: d.qty, _reason: d.reason, _note: d.note ?? null, _expected: d.expected ?? null, _check_expected: d.checkExpected ?? false });
export const setMinimumAs = (ctx: AuthContext, d: { venueIngredientId: string; min: number | null }) => call<void>(ctx, "set_stock_minimum", { _vi: d.venueIngredientId, _min: d.min });
export const updateVenueIngredientAs = (ctx: AuthContext, d: { venueIngredientId: string; fields: Record<string, unknown> }) => call<void>(ctx, "update_venue_ingredient", { _vi: d.venueIngredientId, _fields: d.fields });
export const removeVenueIngredientAs = (ctx: AuthContext, d: { venueIngredientId: string }) => call<void>(ctx, "remove_venue_ingredient", { _vi: d.venueIngredientId });
export const restoreVenueIngredientAs = (ctx: AuthContext, d: { venueIngredientId: string }) => call<void>(ctx, "restore_venue_ingredient", { _vi: d.venueIngredientId });
/** Edits a shared definition. Never its name: recipes link by name, so a rename goes through renameIngredientAs. */
export const updateIngredientAs = async (ctx: AuthContext, d: { ingredientId: string; fields: Record<string, unknown> }) => {
  if ("name" in d.fields) throw new Error("Rename an ingredient with Rename, so recipes that use it change too.");
  return call<void>(ctx, "update_ingredient", { _id: d.ingredientId, _fields: d.fields });
};
/** Super Admin only (the database checks): a shared definition's More to Sip override for its brand (true on, false off, null follow the category) and its selling price (null = none). */
export const setMoreToSipAs = (ctx: AuthContext, d: { ingredientId: string; on: boolean | null; price: number | null }) => call<void>(ctx, "set_more_to_sip", { _id: d.ingredientId, _on: d.on, _price: d.price });
/** Super Admin only (the database checks): the menus a shared definition is on for the More to Sip page's filters, per brand. */
export const setMoreToSipMenusAs = (ctx: AuthContext, d: { ingredientId: string; menus: string[] }) => call<void>(ctx, "set_more_to_sip_menus", { _id: d.ingredientId, _menus: d.menus });
/** Super Admin only. Renames a shared definition and the same-named one in every other organisation, and every recipe line, stock wine link, shelf and shopping entry using the old name, in one database transaction; refused as a whole if the new name exists in any of those organisations. Returns how many recipes changed. */
export const renameIngredientAs = (ctx: AuthContext, d: { ingredientId: string; name: string }) => call<number>(ctx, "rename_ingredient", { _id: d.ingredientId, _name: d.name });

export type NewItem = { venueId: string; name: string; category?: string | null | undefined; product?: string | null | undefined; unit?: string | null | undefined; note?: string | null | undefined };
const itemArgs = (d: NewItem) => ({ _venue: d.venueId, _name: d.name, _category: d.category ?? null, _product: d.product ?? null, _unit: d.unit ?? null, _note: d.note ?? null });

/** Asks for a new item (a quantity above 0 is required), or, with venueIngredientId, for an existing item's quantity. Returns the request id. */
export const requestStockItemAs = (ctx: AuthContext, d: NewItem & { quantity: number; venueIngredientId?: string | undefined }) =>
  call<string>(ctx, "request_stock_item", { ...itemArgs(d), _quantity: d.quantity, _venue_ingredient: d.venueIngredientId ?? null });
export const reviewStockItemAs = (ctx: AuthContext, d: { requestId: string; approve: boolean; reason?: string | undefined; quantity?: number | undefined }) =>
  call<void>(ctx, "review_stock_item", { _id: d.requestId, _approve: d.approve, _reason: d.reason ?? null, _quantity: d.quantity ?? null });
/** The approver-or-request path: acts at once for Venue Manager, Supervisor and Super Admin, else files a request. The venue row is read back through the request the database returns: approved with its venueIngredientId, or pending with none. */
export async function addVenueIngredientAs(ctx: AuthContext, d: NewItem & { quantity: number }): Promise<{ requestId: string; status: "pending" | "approved" | "rejected"; venueIngredientId: string | null }> {
  const requestId = await call<string>(ctx, "add_venue_ingredient", { ...itemArgs(d), _quantity: d.quantity });
  const { data, error } = await ctx.supabase.from("stock_item_requests").select("status, venue_ingredient_id").eq("id", requestId).single();
  if (error) throw mapInventoryError(error, "read");
  return { requestId, status: data.status, venueIngredientId: data.venue_ingredient_id ?? null };
}
/** Direct add for Venue Manager, Supervisor (own venue) and Super Admin. quantity null adds it as Not counted. Returns the new venue item id. */
export const addVenueIngredientDirectAs = (ctx: AuthContext, d: NewItem & { quantity?: number | null | undefined }) => call<string>(ctx, "add_venue_ingredient_direct", { ...itemArgs(d), _quantity: d.quantity ?? null });
/** Super Admin only (the recipe editor): a shared definition held by no venue. Returns the ingredient id. */
export const addIngredientDefinitionAs = (ctx: AuthContext, d: { organisationId: string; name: string; category?: string | null | undefined; abv?: number | null | undefined; bottleMl?: number | null | undefined; referencePrice?: number | null | undefined; substitutes?: string[] | undefined }) =>
  call<string>(ctx, "add_ingredient_definition", { _org: d.organisationId, _name: d.name, _category: d.category ?? null, _abv: d.abv ?? null, _bottle_ml: d.bottleMl ?? null, _reference_price: d.referencePrice ?? null, _substitutes: d.substitutes ?? [] });

// ---- The Super Admin's recipe library (Six by Nico's shared definitions) ----

/** recipeEditor: the recipe editor's names-only path, open to a User Admin too. Everything else here (bulk import with prices) is Super Admin only. */
async function libraryFor(ctx: AuthContext, recipeEditor = false) {
  const role = await myRole(ctx.supabase);
  if (!hasFullAccess(role) && !(recipeEditor && can(role, "editRecipes"))) throw new Error(DENIED_MESSAGE);
  const org = await findLibraryOrganisation(ctx.supabase);
  return { org, known: new Map((await readDefinitions(ctx.supabase, org)).map((d) => [normName(d.name), d])) };
}

/** The recipe editor's path: each name not yet in the library (ignoring case and spacing) becomes a Six by Nico definition, held by no venue, with nothing invented (no price). Super Admin and User Admin. Returns the names created. */
export async function addLibraryIngredientsAs(ctx: AuthContext, d: { names: string[] }): Promise<string[]> {
  const { org, known } = await libraryFor(ctx, true);
  const created: string[] = [];
  for (const raw of d.names) {
    const name = raw.trim().replace(/\s+/g, " ");
    if (!name || known.has(normName(name))) continue;
    await addIngredientDefinitionAs(ctx, { organisationId: org, name, category: "Other" });
    known.set(normName(name), { id: "", name, category: "Other", abv: null, substitutes: [], bottleMl: null });
    created.push(name);
  }
  return created;
}

export type LibraryRow = { name: string; category: string; abv: number | null; price: number | null; bottleMl: number | null; substitutes?: string[] | undefined };
/** Bulk import (CSV or a JSON backup's ingredients) into the Six by Nico library: an existing name (ignoring case and spacing) has its category, strength, size and reference price set from the row, a new name is added. Venue catalogues and stock are never touched. */
export async function importLibraryAs(ctx: AuthContext, d: { rows: LibraryRow[] }): Promise<{ added: number; updated: number }> {
  const { org, known } = await libraryFor(ctx);
  let added = 0, updated = 0;
  for (const r of d.rows) {
    const name = r.name.trim().replace(/\s+/g, " ");
    if (!name) continue;
    const cur = known.get(normName(name));
    if (cur?.id) {
      await updateIngredientAs(ctx, { ingredientId: cur.id, fields: { category: r.category, abv: r.abv, bottle_ml: r.bottleMl, reference_price: r.price, ...(r.substitutes ? { substitutes: r.substitutes } : {}) } });
      updated++;
    } else if (!cur) {
      const id = await addIngredientDefinitionAs(ctx, { organisationId: org, name, category: r.category, abv: r.abv, bottleMl: r.bottleMl, referencePrice: r.price, substitutes: r.substitutes ?? [] });
      known.set(normName(name), { id, name, category: r.category, abv: r.abv, substitutes: [], bottleMl: r.bottleMl });
      added++;
    }
  }
  return { added, updated };
}

/** Super Admin: the organisations whose definition a rename would change (every one holding the same name, ignoring case and spacing), for the warning. */
export async function renameImpactAs(ctx: AuthContext, d: { ingredientId: string }): Promise<string[]> {
  const { data, error } = await ctx.supabase.rpc("rename_ingredient_impact", { _id: d.ingredientId });
  if (error) throw mapInventoryError(error, "read");
  return (data as { organisation: string }[]).map((r) => r.organisation);
}
