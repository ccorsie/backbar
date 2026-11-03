import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseScope } from "./inventory";

// Thin wrappers: validate the input, then hand the verified session to inventory.server.ts. Venue and role are never taken from the browser; a scope or venue id only asks, and the server limits everyone but Super Admin to their own venue.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (v: unknown, what = "item"): string => {
  if (typeof v !== "string" || !UUID.test(v)) throw new Error(`Invalid ${what}.`);
  return v;
};
const text = (v: unknown, what: string, max = 200): string => {
  if (typeof v !== "string" || !v.trim() || v.length > max) throw new Error(`${what} must be 1 to ${max} characters.`);
  return v;
};
const optText = (v: unknown, what: string, max = 200): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "string" || v.length > max) throw new Error(`${what} is too long.`);
  return v;
};
const optNum = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a number.`);
  return v;
};
const reqNum = (v: unknown, what: string): number => {
  const n = optNum(v, what);
  if (n === null) throw new Error(`${what} must be a number.`);
  return n;
};
const fieldMap = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length > 20) throw new Error("Invalid fields.");
  return v as Record<string, unknown>;
};
const scopeOf = (d: unknown) => parseScope(typeof (d as { scope?: unknown } | undefined)?.scope === "string" ? (d as { scope: string }).scope : undefined);
const item = (d: any) => ({ venueId: id(d?.venueId, "venue"), name: d?.name === undefined && d?.venueIngredientId ? "" : text(d?.name, "Name"), category: optText(d?.category, "Category"), product: optText(d?.product, "Product"), unit: optText(d?.unit, "Unit", 50), note: optText(d?.note, "Note", 1000) });
const server = () => import("./inventory.server");

// ---- Reads ----
export const getCatalogue = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getCatalogueAs(context, data.venueId));
/** scope is the `venue` search param: all, org:<id> or venue:<id>. */
export const getOverview = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { scope?: string }) => ({ scope: scopeOf(d) }))
  .handler(async ({ data, context }) => (await server()).getOverviewAs(context, data.scope));
export const getHistory = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string }) => ({ venueIngredientId: id(d?.venueIngredientId) }))
  .handler(async ({ data, context }) => (await server()).getHistoryAs(context, data.venueIngredientId));
export const getPendingRequests = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { scope?: string }) => ({ scope: scopeOf(d) }))
  .handler(async ({ data, context }) => (await server()).getPendingRequestsAs(context, data.scope));

// ---- Writes. Database errors come back as clear messages (see mapInventoryError). ----
export const adjustStock = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { venueIngredientId: string; qty: number; reason: "count" | "adjustment"; note?: string; expected?: number | null; checkExpected?: boolean }) => {
    if (d?.reason !== "count" && d?.reason !== "adjustment") throw new Error("Invalid reason.");
    return { venueIngredientId: id(d.venueIngredientId), qty: reqNum(d.qty, "Quantity"), reason: d.reason, note: optText(d.note, "Note", 1000) ?? undefined, expected: optNum(d.expected, "Expected quantity"), checkExpected: d.checkExpected === true };
  })
  .handler(async ({ data, context }) => (await server()).adjustStockAs(context, data));
export const setStockMinimum = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string; min: number | null }) => ({ venueIngredientId: id(d?.venueIngredientId), min: optNum(d?.min, "Minimum") }))
  .handler(async ({ data, context }) => (await server()).setMinimumAs(context, data));
export const updateVenueIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string; fields: Record<string, unknown> }) => ({ venueIngredientId: id(d?.venueIngredientId), fields: fieldMap(d?.fields) }))
  .handler(async ({ data, context }) => (await server()).updateVenueIngredientAs(context, data));
export const removeVenueIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string }) => ({ venueIngredientId: id(d?.venueIngredientId) }))
  .handler(async ({ data, context }) => (await server()).removeVenueIngredientAs(context, data));
export const restoreVenueIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string }) => ({ venueIngredientId: id(d?.venueIngredientId) }))
  .handler(async ({ data, context }) => (await server()).restoreVenueIngredientAs(context, data));
export const updateIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { ingredientId: string; fields: Record<string, unknown> }) => ({ ingredientId: id(d?.ingredientId, "ingredient"), fields: fieldMap(d?.fields) }))
  .handler(async ({ data, context }) => (await server()).updateIngredientAs(context, data));

type ItemInput = { venueId: string; name: string; category?: string | null; product?: string | null; unit?: string | null; note?: string | null };
/** A new item needs a name; an existing item's quantity request names the item instead (venueIngredientId). */
export const requestStockItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: ItemInput & { quantity: number; venueIngredientId?: string }) => {
    const existing = d?.venueIngredientId ? id(d.venueIngredientId) : undefined;
    return { ...item(d), quantity: reqNum(d.quantity, "Quantity"), venueIngredientId: existing };
  })
  .handler(async ({ data, context }) => (await server()).requestStockItemAs(context, data));
export const reviewStockItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { requestId: string; approve: boolean; reason?: string; quantity?: number }) => {
    if (typeof d?.approve !== "boolean") throw new Error("Invalid decision.");
    return { requestId: id(d.requestId, "request"), approve: d.approve, reason: optText(d.reason, "Reason", 1000) ?? undefined, quantity: optNum(d.quantity, "Quantity") ?? undefined };
  })
  .handler(async ({ data, context }) => (await server()).reviewStockItemAs(context, data));
export const addVenueIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: ItemInput & { quantity: number }) => ({ ...item(d), quantity: reqNum(d.quantity, "Quantity") }))
  .handler(async ({ data, context }) => (await server()).addVenueIngredientAs(context, data));
export const addVenueIngredientDirect = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: ItemInput & { quantity?: number | null }) => ({ ...item(d), quantity: optNum(d.quantity, "Quantity") }))
  .handler(async ({ data, context }) => (await server()).addVenueIngredientDirectAs(context, data));
export const addIngredientDefinition = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { organisationId: string; name: string; category?: string | null; abv?: number | null; bottleMl?: number | null; referencePrice?: number | null; substitutes?: string[] }) => {
    if (d?.substitutes !== undefined && (!Array.isArray(d.substitutes) || d.substitutes.length > 50 || d.substitutes.some((s) => typeof s !== "string" || s.length > 200))) throw new Error("Invalid substitutes.");
    return { organisationId: id(d?.organisationId, "organisation"), name: text(d?.name, "Name"), category: optText(d?.category, "Category"), abv: optNum(d?.abv, "ABV"), bottleMl: optNum(d?.bottleMl, "Bottle size"), referencePrice: optNum(d?.referencePrice, "Price"), substitutes: d?.substitutes };
  })
  .handler(async ({ data, context }) => (await server()).addIngredientDefinitionAs(context, data));
