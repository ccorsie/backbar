import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { BasketLine } from "./venue";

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
