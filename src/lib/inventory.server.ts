import { mapInventoryError, type OverviewRow, type VenueScope } from "./inventory";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

// The handler logic behind inventory.functions.ts, which stays a thin wrapper. Server only. Every read uses the caller's own client, so row-level security decides what comes back: costs are read from the cost tables through it and are simply absent for roles that may not see them. Writes call the security-definer database functions, which take the person and role from the session.

const PAGE = 1000; // PostgREST returns at most 1000 rows a request, so larger reads are paged.

async function fetchAll<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string | undefined; message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw mapInventoryError(error);
    out.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return out;
  }
}

/** Super Admin gets the scope asked for. Everyone else is limited to their own active venue whatever was sent (null when they have none). */
async function effectiveScope(ctx: AuthContext, scope: VenueScope): Promise<{ scope: VenueScope | null; role: Awaited<ReturnType<typeof myRole>> }> {
  const role = await myRole(ctx.supabase);
  if (role === "admin") return { scope, role };
  const { data: own, error } = await ctx.supabase.rpc("my_venue_id");
  if (error) throw mapInventoryError(error);
  return { scope: typeof own === "string" && own ? { kind: "venue", id: own } : null, role };
}

type Costs = { price: number | null } | null;
const num = (x: unknown): number | null => (x === null || x === undefined ? null : Number(x));

// ---- Reads ----

export type CatalogueRow = {
  id: string; venueId: string; ingredientId: string; name: string; category: string | null; abv: number | null; substitutes: string[]; ingredientBottleMl: number | null;
  product: string | null; bottleMl: number | null; unit: string | null; qty: number | null; minQty: number | null; countedAt: string | null; removedAt: string | null;
  /** Present only when the caller may see costs. */
  price?: number | null; supplier?: string | null; itemCode?: string | null; referencePrice?: number | null;
};

/** One venue's catalogue. Anyone but Super Admin gets their own venue's, whichever id they send. Removed items come back only for those who can restore them. */
export async function getCatalogueAs(ctx: AuthContext, venueId: string): Promise<CatalogueRow[]> {
  const { scope, role } = await effectiveScope(ctx, { kind: "venue", id: venueId });
  if (scope?.kind !== "venue") return [];
  const select = "id, venue_id, ingredient_id, product, bottle_ml, unit, qty, min_qty, counted_at, removed_at, venue_ingredient_costs(price, supplier, item_code), ingredients!inner(name, category, abv, substitutes, bottle_ml, ingredient_costs(reference_price))";
  const rows = await fetchAll<any>((from, to) => ctx.supabase.from("venue_ingredients").select(select).eq("venue_id", scope.id).order("id").range(from, to));
  const canRestore = role === "admin" || role === "venue_manager";
  return rows
    .filter((r) => canRestore || !r.removed_at)
    .map((r): CatalogueRow => {
      const c = r.venue_ingredient_costs, ref = r.ingredients.ingredient_costs;
      return {
        id: r.id, venueId: r.venue_id, ingredientId: r.ingredient_id, name: r.ingredients.name, category: r.ingredients.category, abv: num(r.ingredients.abv), substitutes: r.ingredients.substitutes ?? [], ingredientBottleMl: num(r.ingredients.bottle_ml),
        product: r.product, bottleMl: num(r.bottle_ml), unit: r.unit, qty: num(r.qty), minQty: num(r.min_qty), countedAt: r.counted_at, removedAt: r.removed_at,
        ...(c ? { price: num(c.price), supplier: c.supplier ?? null, itemCode: c.item_code ?? null } : {}),
        ...(ref ? { referencePrice: num(ref.reference_price) } : {}),
      };
    });
}

/** Active (not removed) holdings across the scope, one row per venue and ingredient, for the overview and its totals. */
export async function getOverviewAs(ctx: AuthContext, requested: VenueScope): Promise<{ scope: VenueScope; rows: OverviewRow[] }> {
  const { scope } = await effectiveScope(ctx, requested);
  if (!scope) return { scope: { kind: "all" }, rows: [] };
  const select = "id, venue_id, product, unit, qty, min_qty, ingredient_id, venue_ingredient_costs(price), venues!inner(name, deleted_at), ingredients!inner(name, category, organisation_id, organisations(name))";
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
      };
    }),
  };
}

export type Movement = { id: string; seq: number; venueId: string; qtyBefore: number | null; qtyAfter: number | null; reason: string; note: string | null; actorEmail: string; createdAt: string };

/** The newest 200 movements for one item, newest first. Another venue's item comes back empty (row-level security). */
export async function getHistoryAs(ctx: AuthContext, venueIngredientId: string): Promise<Movement[]> {
  const { data, error } = await ctx.supabase.from("stock_movements").select("id, seq, venue_id, qty_before, qty_after, reason, note, actor_email, created_at").eq("venue_ingredient_id", venueIngredientId).order("seq", { ascending: false }).limit(200);
  if (error) throw mapInventoryError(error);
  return (data as any[]).map((m) => ({ id: m.id, seq: Number(m.seq), venueId: m.venue_id, qtyBefore: num(m.qty_before), qtyAfter: num(m.qty_after), reason: m.reason, note: m.note, actorEmail: m.actor_email, createdAt: m.created_at }));
}

export type PendingRequest = {
  id: string; venueId: string; venueName: string; kind: "new" | "quantity"; name: string | null; category: string | null; product: string | null; unit: string | null; note: string | null;
  quantity: number; requesterEmail: string; venueIngredientId: string | null; createdAt: string;
};

/** Pending requests in scope (the caller's own venue unless Super Admin), oldest first. */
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
export const updateIngredientAs = (ctx: AuthContext, d: { ingredientId: string; fields: Record<string, unknown> }) => call<void>(ctx, "update_ingredient", { _id: d.ingredientId, _fields: d.fields });

export type NewItem = { venueId: string; name: string; category?: string | null | undefined; product?: string | null | undefined; unit?: string | null | undefined; note?: string | null | undefined };
const itemArgs = (d: NewItem) => ({ _venue: d.venueId, _name: d.name, _category: d.category ?? null, _product: d.product ?? null, _unit: d.unit ?? null, _note: d.note ?? null });

/** Asks for a new item (a quantity above 0 is required), or, with venueIngredientId, for an existing item's quantity. Returns the request id. */
export const requestStockItemAs = (ctx: AuthContext, d: NewItem & { quantity: number; venueIngredientId?: string | undefined }) =>
  call<string>(ctx, "request_stock_item", { ...itemArgs(d), _quantity: d.quantity, _venue_ingredient: d.venueIngredientId ?? null });
export const reviewStockItemAs = (ctx: AuthContext, d: { requestId: string; approve: boolean; reason?: string | undefined; quantity?: number | undefined }) =>
  call<void>(ctx, "review_stock_item", { _id: d.requestId, _approve: d.approve, _reason: d.reason ?? null, _quantity: d.quantity ?? null });
/** The approver-or-request path: acts at once for Venue Manager, Supervisor and Super Admin, else files a request. Returns the request id. */
export const addVenueIngredientAs = (ctx: AuthContext, d: NewItem & { quantity: number }) => call<string>(ctx, "add_venue_ingredient", { ...itemArgs(d), _quantity: d.quantity });
/** Direct add for Venue Manager, Supervisor (own venue) and Super Admin. quantity null adds it as Not counted. Returns the new venue item id. */
export const addVenueIngredientDirectAs = (ctx: AuthContext, d: NewItem & { quantity?: number | null | undefined }) => call<string>(ctx, "add_venue_ingredient_direct", { ...itemArgs(d), _quantity: d.quantity ?? null });
/** Super Admin only (the recipe editor): a shared definition held by no venue. Returns the ingredient id. */
export const addIngredientDefinitionAs = (ctx: AuthContext, d: { organisationId: string; name: string; category?: string | null | undefined; abv?: number | null | undefined; bottleMl?: number | null | undefined; referencePrice?: number | null | undefined; substitutes?: string[] | undefined }) =>
  call<string>(ctx, "add_ingredient_definition", { _org: d.organisationId, _name: d.name, _category: d.category ?? null, _abv: d.abv ?? null, _bottle_ml: d.bottleMl ?? null, _reference_price: d.referencePrice ?? null, _substitutes: d.substitutes ?? [] });
