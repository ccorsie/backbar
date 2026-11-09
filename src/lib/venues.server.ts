import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { fromDocument, type State } from "./store";
import { loadInventory, num } from "./inventory.server";
import { moreToSip, readSipEdits, type SipGroup, type VenueSipEdits } from "./more-to-sip";
import { readEdits } from "./venue-menu";
import { favouriteMenus, readRecipe, withFavourites, type Favourite } from "./favourites";
import { id, mapInventoryError, text } from "./inventory";
import { can, type Role } from "./permissions";
import type { AuthContext } from "./users.server";
import { assertCanSubmit, customerMenu, myRole, requestItemName, snapshotBasket, venueRemoval, venueView, type BasketLine } from "./venue";

// The handler logic behind venues.functions.ts, which stays a thin wrapper. Server only.

/** organisation_id decides which drinks limited to some restaurants (Cocktail.brands) the venue serves. */
type Venue = { id: string; name: string; menus: string[]; organisation_id: string | null; menu_removed?: unknown; menu_added?: unknown };
/** The venue's own menu edits (Venues → Edit), read leniently: a malformed row lists nothing extra and hides nothing. */
export const editsOf = (v: { menu_removed?: unknown; menu_added?: unknown }) => readEdits(v.menu_removed, v.menu_added);

export async function myVenue(supabase: any) {
  const { data: id } = await supabase.rpc("my_venue_id");
  if (!id) return null;
  const { data } = await supabase.from("venues").select("id, name, menus, organisation_id, menu_removed, menu_added").eq("id", id).maybeSingle();
  return data as Venue | null;
}
/** Recipes, menus and wines from bar_state. Its old ingredients and stock, if still there, are ignored. */
export async function loadState(): Promise<State> {
  const { data } = await supabaseAdmin.from("bar_state").select("data").eq("id", 1).maybeSingle();
  return fromDocument((data?.data ?? {}) as Record<string, unknown>);
}
/** A venue's approved Bartenders' Favourites (0045), read with the service key because the QR menu has no session; only that venue's, approved only.
 *  A failed read gives none, so the menu still loads without them. */
export async function approvedFavourites(venueId: string): Promise<Pick<Favourite, "id" | "name" | "createdBy" | "createdByTitle" | "recipe" | "status" | "photoPath">[]> {
  const { data, error } = await (supabaseAdmin as any).from("venue_cocktail_submissions").select("id, name, created_by, created_by_title, recipe, photo_path").eq("venue_id", venueId).eq("status", "approved").order("reviewed_at").limit(200);
  if (error) { console.error("Bartenders' Favourites read failed", error.message); return []; }
  return (data as { id: string; name: string; created_by: string; created_by_title: string | null; recipe: unknown; photo_path: string | null }[])
    .map((r) => ({ id: r.id, name: r.name, createdBy: r.created_by, createdByTitle: r.created_by_title ?? "", recipe: readRecipe(r.recipe), status: "approved" as const, photoPath: r.photo_path }));
}

/** A venue's view: bar_state for recipes, and its own inventory records (read through the caller's client, so row-level security decides costs) for ingredients and stock. */
async function viewFor(ctx: AuthContext, role: Role, venue: Venue, costs: boolean): Promise<State> {
  const [bar, inv, favs] = await Promise.all([loadState(), loadInventory(ctx.supabase, role, venue.id), approvedFavourites(venue.id)]);
  // This venue's own approved Bartenders' Favourites join its drinks here only, in their own section after its menus, never the bar's list.
  const s = withFavourites(bar, favs);
  return venueView({ ...s, ingredients: inv.ingredients }, favouriteMenus(venue.menus, favs), venue, { costs, stock: inv.stock, organisationId: venue.organisation_id, edits: editsOf(venue) });
}

/** Swap private photo paths for signed links (valid a day) so venues and customers can load them. */
async function signImages<T extends { image?: string | undefined; imageUrl?: string | undefined }>(items: T[]): Promise<T[]> {
  const paths = [...new Set(items.map((i) => i.image).filter(Boolean))] as string[];
  if (!paths.length) return items;
  const { data } = await supabaseAdmin.storage.from("cocktail-images").createSignedUrls(paths, 60 * 60 * 24);
  const map = new Map((data ?? []).map((d) => [d.path, d.signedUrl]));
  return items.map((i) => ({ ...i, image: undefined, imageUrl: i.image ? map.get(i.image) : undefined }) as T);
}

/** The venue behind a QR token: only an active, non-deleted one. */
async function publicVenue(token: string) {
  const { data: v } = await supabaseAdmin.from("venues").select("id, name, menus, organisation_id, active, deleted_at, menu_removed, menu_added, sip_removed, sip_added").eq("public_token", token).maybeSingle();
  return !v || !v.active || v.deleted_at ? null : v;
}

/** Public customer menu behind a venue's QR code. Only active, non-deleted venues; only safe fields: the selling prices from the price list (each drink's,
 *  or a flat menu's), never costs, ingredient or wine prices, suppliers or stock quantities. hasMoreToSip: the More to Sip page has something to list. */
export async function publicMenu(token: string) {
  const v = await publicVenue(token);
  if (!v) return null;
  const [bar, sip, favs] = await Promise.all([loadState(), venueMoreToSip(v.id, [], readSipEdits(v.sip_removed, v.sip_added)), approvedFavourites(v.id)]);
  const m = customerMenu(withFavourites(bar, favs), favouriteMenus(v.menus, favs), v.organisation_id, editsOf(v));
  return { venue: v.name, sections: m.sections, currency: m.currency, menuPrices: m.menuPrices, drinks: await signImages(m.drinks), hasMoreToSip: sip.length > 0 };
}

/** The public More to Sip page behind the same token: what the venue has in stock now (moreToSip) by section, names and selling prices only. */
export async function publicMoreToSip(token: string) {
  const v = await publicVenue(token);
  if (!v) return null;
  const [s, groups] = await Promise.all([loadState(), venueMoreToSip(v.id, [], readSipEdits(v.sip_removed, v.sip_added))]);
  return { venue: v.name, currency: s.currency, groups };
}

/** A venue's More to Sip list from its own active stock rows and the shared definitions' category, override and selling price (moreToSip decides). Never the
 *  cost tables. A failed read gives an empty list, so the cocktail menu still loads. */
async function venueMoreToSip(venueId: string, venueMenus: readonly string[] = [], edits?: VenueSipEdits): Promise<SipGroup[]> {
  const select = "ingredient_id, qty, min_qty, removed_at, ingredients!inner(name, category, on_more_to_sip, sell_price, sip_menus)";
  const { data, error } = await (supabaseAdmin as any).from("venue_ingredients").select(select).eq("venue_id", venueId).is("removed_at", null).gt("qty", 0).limit(1000);
  if (error) { console.error("More to Sip read failed", error.message); return []; }
  return moreToSip((data as any[]).map((r) => ({
    name: r.ingredients.name, category: r.ingredients.category, onMoreToSip: typeof r.ingredients.on_more_to_sip === "boolean" ? r.ingredients.on_more_to_sip : null, sellPrice: num(r.ingredients.sell_price),
    sipMenus: Array.isArray(r.ingredients.sip_menus) ? r.ingredients.sip_menus : [], ingredientId: r.ingredient_id, qty: num(r.qty), minQty: num(r.min_qty), removedAt: r.removed_at,
  })), venueMenus, edits);
}

/** Head office (anyVenue) only: a venue it names, if it exists and isn't deleted. Staff never get another venue this way. */
async function chosenVenue(ctx: AuthContext, role: Role, venueId: string) {
  if (!can(role, "anyVenue")) throw new Error("Only head office can choose a venue.");
  const { data, error } = await ctx.supabase.from("venues").select("id, name, menus, organisation_id, active, menu_removed, menu_added").eq("id", venueId).is("deleted_at", null).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("That venue wasn't found. Choose another.");
  return data as Venue & { active: boolean };
}

/** Venue users get only their own menus, worked out on the server. Head office may name a venue (venueId) to see exactly what that venue's staff see
 *  ("View as venue"): the same venueView, with prices only for roles that see the bar's prices. */
export async function venueBarFor(ctx: AuthContext, venueId?: string) {
  const role = await myRole(ctx.supabase);
  const venue = venueId ? await chosenVenue(ctx, role, venueId) : await myVenue(ctx.supabase);
  if (!venue) return { venue: null, state: null, role };
  return { venue: { id: venue.id, name: venue.name }, role, state: await (async () => { const v = await viewFor(ctx, role, venue, can(role, "seeCosts")); return JSON.parse(JSON.stringify({ ...v, cocktails: await signImages(v.cocktails), library: await signImages(v.library ?? []), wines: await signImages(v.wines) })) as State; })() };
}

/** Sends a basket. Staff: always their own venue (any venueId sent is ignored). Head office has no venue, so it names the one the request is for (venueId), which must be
 *  active; the request is recorded under the sender and goes through the same approval flow. The database checks both again (submit_venue_request's _venue). */
export async function submitRequestAs(ctx: AuthContext, data: { lines: BasketLine[]; notes: string; clientKey: string; venueId?: string | undefined }) {
  const role = await myRole(ctx.supabase);
  assertCanSubmit(role);
  const headOffice = can(role, "anyVenue");
  if (headOffice && !data.venueId) throw new Error("Choose the venue this request is for.");
  const venue = headOffice ? await chosenVenue(ctx, role, data.venueId!) : await myVenue(ctx.supabase);
  if (!venue) throw new Error("Your account isn't linked to an active venue. Ask the admin.");
  if ("active" in venue && !venue.active) throw new Error("That venue isn't active. Choose another.");
  const view = await viewFor(ctx, role, venue, false);
  const items = snapshotBasket(view, data.lines).map((i) => ({ ...i, item_name: requestItemName(i, view) }));
  // Same basket sent twice (double tap / retry): return the one already saved. The database function does the same, so a retry racing this check still saves one request.
  const { data: existing, error: e1 } = await ctx.supabase.from("venue_requests").select("id").eq("client_key", data.clientKey).eq("user_id", ctx.userId).maybeSingle();
  if (e1) throw new Error(e1.message);
  if (existing) return { id: existing.id as string, duplicate: true };
  // The user and their email come from the session inside the function, never from here; so does the venue, except head office's chosen one.
  const { data: saved, error } = await ctx.supabase.rpc("submit_venue_request", { _items: items, _notes: data.notes, _client_key: data.clientKey, ...(headOffice ? { _venue: venue.id } : {}) });
  if (error) throw mapInventoryError(error);
  return { id: saved as string, duplicate: false };
}

/** Head office (manageVenues: Super Admin, User Admin), checked from the session. */
async function assertManagesVenues(ctx: AuthContext) {
  if (!can(await myRole(ctx.supabase), "manageVenues")) throw new Error("Only head office can manage venues.");
}

/** Head office: every organisation, for the Add venue form. */
export async function listOrganisationsAs(ctx: AuthContext): Promise<{ id: string; name: string }[]> {
  await assertManagesVenues(ctx);
  const { data, error } = await ctx.supabase.from("organisations").select("id, name").order("name");
  if (error) throw new Error(error.message);
  return data;
}

/** Head office: removes a venue. One holding inventory, any request or any compliance check is archived (hidden, QR switched off, history and the database's links kept), and its staff are unlinked only once that has succeeded. An empty venue is deleted, which unlinks its staff with it. */
export async function removeVenueAs(ctx: AuthContext, d: { venueId: string }): Promise<"archived" | "deleted"> {
  await assertManagesVenues(ctx);
  // Counted with the service key, after the role check: what decides archive or delete must be every row, whatever the caller's own read policies show.
  const count = async (table: string) => {
    const { count: n, error } = await (supabaseAdmin as any).from(table).select("id", { count: "exact", head: true }).eq("venue_id", d.venueId);
    if (error) throw new Error(`Couldn't check the venue's ${table.replace(/_/g, " ")}: ${error.message}`);
    return n ?? 0;
  };
  // Compliance checks (archived ones too) keep their entries' venue, so a venue with any is archived like one holding stock.
  // Classics requests (0044) and Bartenders' Favourites (0045) are history too: a venue with any is archived, so they keep their venue.
  const [requests, stockRequests, inventory, compliance, classicsRequests, favourites] = await Promise.all([count("venue_requests"), count("stock_item_requests"), count("venue_ingredients"), count("compliance_checks"), count("classics_requests"), count("venue_cocktail_submissions")]);
  if (venueRemoval({ requests, stockRequests, inventory, compliance, classics: classicsRequests + favourites }) === "archive") {
    const { data, error } = await ctx.supabase.from("venues").update({ active: false, deleted_at: new Date().toISOString(), public_token: crypto.randomUUID() }).eq("id", d.venueId).select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) throw new Error("That venue wasn't found.");
    // Staff links have no write policy for a User Admin, so the unlink of an archived venue's staff uses the service key, after the checks above.
    const { error: unlink } = await supabaseAdmin.from("venue_members").delete().eq("venue_id", d.venueId);
    if (unlink) throw new Error(`The venue is archived, but its staff couldn't be unlinked: ${unlink.message}`);
    return "archived";
  }
  // The database refuses this if inventory or a stock request arrived since the check (foreign keys), and nothing changes.
  const { data, error } = await ctx.supabase.from("venues").delete().eq("id", d.venueId).select("id");
  if (error) throw new Error(error.code === "23503" ? "This venue now holds stock, requests or compliance checks. Try again to archive it." : error.message);
  if (!data?.length) throw new Error("That venue wasn't found.");
  return "deleted";
}

/** Head office: adds a venue in an existing organisation, checked here on the server (the database can't require one until Plan B1 Task 9, while old code may still insert). */
export async function addVenueAs(ctx: AuthContext, d: { name: string; organisationId: string }): Promise<string> {
  await assertManagesVenues(ctx);
  const name = text(d?.name, "Venue name");
  const organisationId = id(d?.organisationId, "organisation");
  const { data: org, error: e1 } = await ctx.supabase.from("organisations").select("id").eq("id", organisationId).maybeSingle();
  if (e1) throw new Error(e1.message);
  if (!org) throw new Error("Choose an organisation that exists.");
  const { data, error } = await ctx.supabase.from("venues").insert({ name: name.trim(), menus: ["Classics"], organisation_id: organisationId }).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}
