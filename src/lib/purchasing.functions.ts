import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { id, optNum, optText, parseScope } from "./inventory";
import { clientKey, expectedDateInput, validateOrderLines, validateReceiveLines, validateSupplierFields, validateVenueSupplierFields, version } from "./purchasing";

// Thin wrappers: validate the input, then hand the verified session to purchasing.server.ts. Venue and role are never taken from the browser; a scope or venue id only asks,
// the server limits everyone but the Super Admin to their own venue, and refuses every purchasing read for Bartenders and Viewers.

const scopeOf = (d: unknown) => parseScope(typeof (d as { scope?: unknown } | undefined)?.scope === "string" ? (d as { scope: string }).scope : undefined);
const optId = (v: unknown, what: string) => (v === undefined || v === null || v === "" ? undefined : id(v, what));
const server = () => import("./purchasing.server");
const orderVersion = (d: { orderId: string; version: number }) => ({ orderId: id(d?.orderId, "order"), version: version(d?.version) });

// ---- Reads ----
/** scope is the `venue` search param: all, org:<id> or venue:<id>. */
export const getOrders = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { scope?: string }) => ({ scope: scopeOf(d) }))
  .handler(async ({ data, context }) => (await server()).getOrdersAs(context, data.scope));
export const getOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { orderId: string }) => ({ orderId: id(d?.orderId, "order") }))
  .handler(async ({ data, context }) => (await server()).getOrderAs(context, data.orderId));
export const getSuggestions = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string; supplierId: string }) => ({ venueId: id(d?.venueId, "venue"), supplierId: id(d?.supplierId, "supplier") }))
  .handler(async ({ data, context }) => (await server()).getSuggestionsAs(context, data));
/** organisationId and venueId are for the Super Admin; staff always get their own organisation's suppliers and their own venue's item counts. */
export const getSuppliers = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { organisationId?: string; venueId?: string } | undefined) => ({ organisationId: optId(d?.organisationId, "organisation"), venueId: optId(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getSuppliersAs(context, data));
export const getVenueSuppliers = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getVenueSuppliersAs(context, data.venueId));
export const getOnOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getOnOrderAs(context, data.venueId));
export const getRequestLines = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { scope?: string }) => ({ scope: scopeOf(d) }))
  .handler(async ({ data, context }) => (await server()).getRequestLinesAs(context, data.scope));
export const getSpend = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { scope?: string }) => ({ scope: scopeOf(d) }))
  .handler(async ({ data, context }) => (await server()).getSpendAs(context, data.scope));

// ---- Suppliers, par and item links ----
export const saveSupplier = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { supplierId?: string | null; organisationId?: string | null; fields: Record<string, string | null> }) => ({ supplierId: optId(d?.supplierId, "supplier") ?? null, organisationId: optId(d?.organisationId, "organisation") ?? null, fields: validateSupplierFields(d?.fields) }))
  .handler(async ({ data, context }) => (await server()).saveSupplierAs(context, data));
export const archiveSupplier = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { supplierId: string; archived: boolean }) => {
    if (typeof d?.archived !== "boolean") throw new Error("Invalid choice.");
    return { supplierId: id(d.supplierId, "supplier"), archived: d.archived };
  })
  .handler(async ({ data, context }) => (await server()).archiveSupplierAs(context, data));
export const saveVenueSupplier = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId: string; supplierId: string; fields: Record<string, string | null> }) => ({ venueId: id(d?.venueId, "venue"), supplierId: id(d?.supplierId, "supplier"), fields: validateVenueSupplierFields(d?.fields) }))
  .handler(async ({ data, context }) => (await server()).saveVenueSupplierAs(context, data));
export const setStockPar = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { venueIngredientId: string; par: number | null }) => ({ venueIngredientId: id(d?.venueIngredientId), par: optNum(d?.par, "Par") }))
  .handler(async ({ data, context }) => (await server()).setStockParAs(context, data));
export const setItemSupplier = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { venueIngredientId: string; supplierId: string | null }) => ({ venueIngredientId: id(d?.venueIngredientId), supplierId: optId(d?.supplierId, "supplier") ?? null }))
  .handler(async ({ data, context }) => (await server()).setItemSupplierAs(context, data));

// ---- Orders and deliveries. A stale version comes back as "This order changed. Reload and try again." ----
export const createPurchaseOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId: string; supplierId: string; notes?: string | null }) => ({ venueId: id(d?.venueId, "venue"), supplierId: id(d?.supplierId, "supplier"), notes: optText(d?.notes, "Notes", 1000) }))
  .handler(async ({ data, context }) => (await server()).createPurchaseOrderAs(context, data));
export const setOrderLines = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { orderId: string; version: number; lines: { venueIngredientId: string; qty: number; requestLineIds?: string[] }[] }) => ({ ...orderVersion(d), lines: validateOrderLines(d?.lines) }))
  .handler(async ({ data, context }) => (await server()).setOrderLinesAs(context, data));
export const sendPurchaseOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { orderId: string; version: number; expectedDate?: string | null }) => ({ ...orderVersion(d), expectedDate: expectedDateInput(d?.expectedDate) }))
  .handler(async ({ data, context }) => (await server()).sendPurchaseOrderAs(context, data));
export const cancelPurchaseOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { orderId: string; version: number }) => orderVersion(d))
  .handler(async ({ data, context }) => (await server()).cancelPurchaseOrderAs(context, data));
export const closePurchaseOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth]).inputValidator((d: { orderId: string; version: number }) => orderVersion(d))
  .handler(async ({ data, context }) => (await server()).closePurchaseOrderAs(context, data));
export const receivePurchaseOrder = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { orderId: string; version: number; clientKey: string; note?: string | null; lines: { orderLineId: string; qty: number; price?: number | null }[] }) => ({ ...orderVersion(d), clientKey: clientKey(d?.clientKey), note: optText(d?.note, "Note", 1000), lines: validateReceiveLines(d?.lines) }))
  .handler(async ({ data, context }) => (await server()).receivePurchaseOrderAs(context, data));

// ---- Request lines (sending a request stays submitRequest in venues.functions.ts) ----
/** Venue Manager and Supervisor: approve, amend or reject one line of their venue's request. */
export const reviewRequestLine = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { lineId: string; approve: boolean; quantity?: number | null; reason?: string | null }) => {
    if (typeof d?.approve !== "boolean") throw new Error("Invalid decision.");
    return { lineId: id(d.lineId, "request line"), approve: d.approve, quantity: optNum(d.quantity, "Quantity"), reason: optText(d.reason, "Reason", 1000) };
  })
  .handler(async ({ data, context }) => (await server()).reviewRequestLineAs(context, data));
