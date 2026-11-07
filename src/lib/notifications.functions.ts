import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { id } from "./inventory";

// Thin wrappers: validate the input, then hand the verified session to notifications.server.ts. Venue and role are never taken from the browser:
// a venue id only asks (head office may narrow to one venue), and everyone else always gets their own venue. The test hook in the server function is not exposed here.

const server = () => import("./notifications.server");

export const getNotifications = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId?: string | null } | undefined) => ({ venueId: d?.venueId === undefined || d.venueId === null || d.venueId === "" ? undefined : id(d.venueId, "venue") }))
  .handler(async ({ data, context }) => (await server()).getNotificationsAs(context, data.venueId));
export const markNotificationsSeen = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator((d: { keys: string[] }) => {
    if (!Array.isArray(d?.keys) || d.keys.length > 500 || d.keys.some((k) => typeof k !== "string" || k.length === 0 || k.length > 200)) throw new Error("Invalid notifications.");
    return { keys: d.keys };
  })
  .handler(async ({ data, context }) => (await server()).markNotificationsSeenAs(context, data.keys));
