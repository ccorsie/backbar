import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { id, item, optNum, optText, parseScope, reqNum, text, validateRequestStockItem } from "./inventory";

// Thin wrappers: validate the input, then hand the verified session to inventory.server.ts. Venue and role are never taken from the browser; a scope or venue id only asks, and the server limits everyone but Super Admin to their own venue.

const fieldMap = (v: unknown): Record<string, unknown> => {
  if (!v || typeof v !== "object" || Array.isArray(v) || Object.keys(v).length > 20) throw new Error("Invalid fields.");
  return v as Record<string, unknown>;
};
const scopeOf = (d: unknown) => parseScope(typeof (d as { scope?: unknown } | undefined)?.scope === "string" ? (d as { scope: string }).scope : undefined);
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
export const setMoreToSip = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { ingredientId: string; on: boolean | null; price: number | null }) => {
    if (typeof d?.on !== "boolean" && d?.on !== null) throw new Error("Invalid More to Sip choice.");
    const price = optNum(d.price, "Selling price");
    if (price !== null && (price < 0 || price >= 100000)) throw new Error("The selling price must be 0 or more.");
    return { ingredientId: id(d.ingredientId, "ingredient"), on: d.on, price };
  })
  .handler(async ({ data, context }) => (await server()).setMoreToSipAs(context, data));
export const setMoreToSipMenus = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { ingredientId: string; menus: string[] }) => {
    if (!Array.isArray(d?.menus) || d.menus.length > 50 || d.menus.some((m) => typeof m !== "string" || m.length > 200)) throw new Error("Invalid menus.");
    return { ingredientId: id(d.ingredientId, "ingredient"), menus: d.menus };
  })
  .handler(async ({ data, context }) => (await server()).setMoreToSipMenusAs(context, data));

type ItemInput = { venueId: string; name: string; category?: string | null; product?: string | null; unit?: string | null; note?: string | null };
export const requestStockItem = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: ItemInput & { quantity: number; venueIngredientId?: string }) => validateRequestStockItem(d))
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

// ---- The app's ingredients and the Super Admin's recipe library ----
/** The caller's ingredients in the shape recipes use: the Six by Nico library for Super Admin, their own venue's for staff. Role and venue come from the session. */
export const getIngredients = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).getIngredientsAs(context));
export const addLibraryIngredients = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { names: string[] }) => {
    if (!Array.isArray(d?.names) || d.names.length > 100) throw new Error("Invalid names.");
    return { names: d.names.map((n) => text(n, "Name")) };
  })
  .handler(async ({ data, context }) => (await server()).addLibraryIngredientsAs(context, data));
export const renameIngredient = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { ingredientId: string; name: string }) => ({ ingredientId: id(d?.ingredientId, "ingredient"), name: text(d?.name, "Name") }))
  .handler(async ({ data, context }) => (await server()).renameIngredientAs(context, data));
export const importLibrary = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { rows: { name: string; category: string; abv: number | null; price: number | null; bottleMl: number | null; substitutes?: string[] }[] }) => {
    if (!Array.isArray(d?.rows) || d.rows.length > 2000) throw new Error("Invalid ingredients.");
    return {
      rows: d.rows.map((r) => {
        if (r?.substitutes !== undefined && (!Array.isArray(r.substitutes) || r.substitutes.length > 50 || r.substitutes.some((s) => typeof s !== "string" || s.length > 200))) throw new Error("Invalid substitutes.");
        return { name: text(r?.name, "Name"), category: optText(r?.category, "Category") ?? "Other", abv: optNum(r?.abv, "ABV"), price: optNum(r?.price, "Price"), bottleMl: optNum(r?.bottleMl, "Bottle size"), substitutes: r?.substitutes };
      }),
    };
  })
  .handler(async ({ data, context }) => (await server()).importLibraryAs(context, data));
export const renameImpact = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { ingredientId: string }) => ({ ingredientId: id(d?.ingredientId, "ingredient") }))
  .handler(async ({ data, context }) => (await server()).renameImpactAs(context, data));
