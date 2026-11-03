import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { normalize, type State } from "./store";
import { can } from "./permissions";
import type { AuthContext } from "./users.server";
import { assertCanSubmit, customerMenu, myRole, snapshotBasket, venueView, type BasketLine } from "./venue";

// The handler logic behind venues.functions.ts, which stays a thin wrapper. Server only.

async function myVenue(supabase: any) {
  const { data: id } = await supabase.rpc("my_venue_id");
  if (!id) return null;
  const { data } = await supabase.from("venues").select("id, name, menus").eq("id", id).maybeSingle();
  return data as { id: string; name: string; menus: string[] } | null;
}
async function loadState(): Promise<State> {
  const { data } = await supabaseAdmin.from("bar_state").select("data").eq("id", 1).maybeSingle();
  return normalize((data?.data ?? {}) as Partial<State>);
}

/** Swap private photo paths for signed links (valid a day) so venues and customers can load them. */
async function signImages<T extends { image?: string | undefined; imageUrl?: string | undefined }>(items: T[]): Promise<T[]> {
  const paths = [...new Set(items.map((i) => i.image).filter(Boolean))] as string[];
  if (!paths.length) return items;
  const { data } = await supabaseAdmin.storage.from("cocktail-images").createSignedUrls(paths, 60 * 60 * 24);
  const map = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  return items.map((i) => ({ ...i, image: undefined, imageUrl: i.image ? map.get(i.image) : undefined }) as T);
}

/** Public customer menu behind a venue's QR code. Only active, non-deleted venues; only safe fields. */
export async function publicMenu(token: string) {
  const { data: v } = await supabaseAdmin.from("venues").select("name, menus, active, deleted_at").eq("public_token", token).maybeSingle();
  if (!v || !v.active || v.deleted_at) return null;
  const m = customerMenu(await loadState(), v.menus);
  return { venue: v.name, sections: m.sections, drinks: await signImages(m.drinks) };
}

/** Venue users get only their own menus, worked out on the server. */
export async function venueBarFor(ctx: AuthContext) {
  const role = await myRole(ctx.supabase);
  const venue = await myVenue(ctx.supabase);
  if (!venue) return { venue: null, state: null, role };
  return { venue: { id: venue.id, name: venue.name }, role, state: await (async () => { const v = venueView(await loadState(), venue.menus, venue, { costs: can(role, "seeCosts") }); return JSON.parse(JSON.stringify({ ...v, cocktails: await signImages(v.cocktails), wines: await signImages(v.wines) })) as State; })() };
}

export async function submitRequestAs(ctx: AuthContext, data: { lines: BasketLine[]; notes: string; clientKey: string }) {
  assertCanSubmit(await myRole(ctx.supabase));
  const venue = await myVenue(ctx.supabase);
  if (!venue) throw new Error("Your account isn't linked to an active venue. Ask the admin.");
  const items = snapshotBasket(venueView(await loadState(), venue.menus, venue), data.lines);
  const email = (ctx.claims as { email?: string }).email ?? "";
  const { data: row, error } = await ctx.supabase.from("venue_requests").insert({
    venue_id: venue.id, venue_name: venue.name, user_id: ctx.userId, user_email: email,
    notes: data.notes.trim(), items: items as never, client_key: data.clientKey,
  }).select("id").single();
  if (error?.code === "23505") {
    // Same basket sent twice (double tap / retry): return the one already saved.
    const { data: existing } = await ctx.supabase.from("venue_requests").select("id").eq("client_key", data.clientKey).single();
    return { id: existing!.id as string, duplicate: true };
  }
  if (error) throw new Error(error.message);
  return { id: row.id as string, duplicate: false };
}
