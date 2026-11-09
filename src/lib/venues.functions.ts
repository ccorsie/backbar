import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BasketLine } from "./venue";
import { id, text } from "./inventory";

/** Public customer menu behind a venue's QR code. Only active, non-deleted venues; only safe fields. */
export const getPublicMenu = createServerFn({ method: "GET" })
  .inputValidator((d: { token: string }) => {
    if (!/^[0-9a-f-]{36}$/i.test(d?.token ?? "")) throw new Error("Menu not found");
    return d;
  })
  .handler(async ({ data }) => (await import("./venues.server")).publicMenu(data.token));
/** The More to Sip page behind a QR code: the same token rule as getPublicMenu. */
export const getPublicMoreToSip = createServerFn({ method: "GET" })
  .inputValidator((d: { token: string }) => {
    if (!/^[0-9a-f-]{36}$/i.test(d?.token ?? "")) throw new Error("Menu not found");
    return d;
  })
  .handler(async ({ data }) => (await import("./venues.server")).publicMoreToSip(data.token));

/** Venue users get only their own menus, worked out on the server. venueId: head office only ("View as venue", the basket); anyone else naming one is refused. */
export const getVenueBar = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId?: string } | undefined) => ({ venueId: d?.venueId === undefined || d?.venueId === null || d?.venueId === "" ? undefined : id(d.venueId, "venue") }))
  .handler(async ({ data, context }) => (await import("./venues.server")).venueBarFor(context, data.venueId));

export const submitRequest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { lines: BasketLine[]; notes: string; clientKey: string; venueId?: string }) => {
    if (!Array.isArray(d.lines) || d.lines.length > 200) throw new Error("Invalid basket.");
    if (typeof d.notes !== "string" || d.notes.length > 2000) throw new Error("Notes are too long.");
    if (!/^[\w-]{8,64}$/.test(d.clientKey)) throw new Error("Invalid request.");
    // venueId: head office's chosen venue. The server ignores it for staff, who always send for their own venue.
    return { lines: d.lines, notes: d.notes, clientKey: d.clientKey, venueId: d.venueId === undefined || d.venueId === "" ? undefined : id(d.venueId, "venue") };
  })
  .handler(async ({ data, context }) => (await import("./venues.server")).submitRequestAs(context, data));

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
