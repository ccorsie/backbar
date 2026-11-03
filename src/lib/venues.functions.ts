import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BasketLine } from "./venue";
import { id, optNum, optText, text } from "./inventory";

/** Public customer menu behind a venue's QR code. Only active, non-deleted venues; only safe fields. */
export const getPublicMenu = createServerFn({ method: "GET" })
  .inputValidator((d: { token: string }) => {
    if (!/^[0-9a-f-]{36}$/i.test(d?.token ?? "")) throw new Error("Menu not found");
    return d;
  })
  .handler(async ({ data }) => (await import("./venues.server")).publicMenu(data.token));

/** Venue users get only their own menus, worked out on the server. */
export const getVenueBar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./venues.server")).venueBarFor(context));

export const submitRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { lines: BasketLine[]; notes: string; clientKey: string }) => {
    if (!Array.isArray(d.lines) || d.lines.length > 200) throw new Error("Invalid basket.");
    if (typeof d.notes !== "string" || d.notes.length > 2000) throw new Error("Notes are too long.");
    if (!/^[\w-]{8,64}$/.test(d.clientKey)) throw new Error("Invalid request.");
    return d;
  })
  .handler(async ({ data, context }) => (await import("./venues.server")).submitRequestAs(context, data));

/** Venue Manager and Supervisor: approve, amend or reject one line of their venue's request. */
export const reviewRequestLine = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { lineId: string; approve: boolean; quantity?: number | null; reason?: string | null }) => {
    if (typeof d?.approve !== "boolean") throw new Error("Invalid decision.");
    return { lineId: id(d.lineId, "request line"), approve: d.approve, quantity: optNum(d.quantity, "Quantity"), reason: optText(d.reason, "Reason", 1000) };
  })
  .handler(async ({ data, context }) => (await import("./venues.server")).reviewRequestLineAs(context, data));

/** Super Admin: organisations for the Add venue form. */
export const listOrganisations = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./venues.server")).listOrganisationsAs(context));

/** Super Admin: archive a venue that holds inventory or requests, else delete it. */
export const removeVenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId: string }) => ({ venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await import("./venues.server")).removeVenueAs(context, data));

/** Super Admin: add a venue; it must name an existing organisation. */
export const addVenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { name: string; organisationId: string }) => ({ name: text(d?.name, "Venue name"), organisationId: id(d?.organisationId, "organisation") }))
  .handler(async ({ data, context }) => (await import("./venues.server")).addVenueAs(context, data));
