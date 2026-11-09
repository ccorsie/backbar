import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { id } from "./inventory";

// Thin wrappers: the logic is in classics.server.ts. Venue and role always come from the session there, never from what the browser sends.

const note = (v: unknown): string | undefined => {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string" || v.length > 1000) throw new Error("Keep the note to 1000 characters.");
  return v;
};
const cocktailId = (v: unknown): string => {
  if (typeof v !== "string" || !v.trim() || v.length > 200) throw new Error("Invalid drink.");
  return v;
};

/** Classics requests the caller may see. venueId: head office narrowing to one venue; ignored for staff. */
export const getClassicsRequests = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { venueId?: string } | undefined) => ({ venueId: d?.venueId ? id(d.venueId, "venue") : undefined }))
  .handler(async ({ data, context }) => (await import("./classics.server")).listClassicsRequestsAs(context, data.venueId));

/** A Venue Manager or Supervisor asks for a drink on their own venue's Classics. */
export const requestClassics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { cocktailId: string; note?: string }) => ({ cocktailId: cocktailId(d?.cocktailId), note: note(d?.note) }))
  .handler(async ({ data, context }) => (await import("./classics.server")).requestClassicsAs(context, data));

/** Head office approves or rejects a Classics request. */
export const reviewClassics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { requestId: string; approve: boolean; note?: string }) => {
    if (typeof d?.approve !== "boolean") throw new Error("Choose approve or reject.");
    return { requestId: id(d.requestId, "request"), approve: d.approve, note: note(d.note) };
  })
  .handler(async ({ data, context }) => (await import("./classics.server")).reviewClassicsAs(context, data));
