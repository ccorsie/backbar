import { mapInventoryError } from "./inventory";
import { can } from "./permissions";
import { byVenue, readRecipe, type Favourite, type FavouriteInput, type FavouriteStatus } from "./favourites";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";
import { myVenue } from "./venues.server";

// The handler logic behind favourites.functions.ts, which stays a thin wrapper. Server only. Reads go through the caller's own client, so row-level
// security decides whose submissions they get; writes are the database functions, which take person, role and venue from the session.

type Row = { id: string; venue_id: string; name: string; created_by: string; created_by_title: string; photo_path: string | null; updated_at: string | null; updater_email: string | null; removed_at: string | null; remover_email: string | null; recipe: unknown; note: string | null; status: string; requester_email: string;
  requester_role: string; created_at: string; reviewer_email: string | null; reviewed_at: string | null; review_note: string | null; added_directly: boolean };
const SELECT = "id, venue_id, name, created_by, created_by_title, photo_path, updated_at, updater_email, removed_at, remover_email, recipe, note, status, requester_email, requester_role, created_at, reviewer_email, reviewed_at, review_note, added_directly";
const DECIDED = "This submission has already been decided. Reload and try again.";

export type FavouritesPage = { headOffice: boolean; venues: { venue: { id: string; name: string }; rows: Favourite[] }[] };

/** Head office: every live venue, each with its submissions. Venue Managers and Supervisors: their own venue only. Nobody else. */
export async function listFavouritesAs(ctx: AuthContext): Promise<FavouritesPage> {
  const role = await myRole(ctx.supabase);
  const headOffice = can(role, "reviewFavourites");
  if (!headOffice && !can(role, "submitFavourites")) throw new Error("Your role can't see Bartenders' Favourites.");
  let venues: { id: string; name: string }[];
  if (headOffice) {
    const { data, error } = await ctx.supabase.from("venues").select("id, name").is("deleted_at", null).order("name");
    if (error) throw mapInventoryError(error, "read");
    venues = data;
  } else {
    const v = await myVenue(ctx.supabase);
    if (!v) return { headOffice, venues: [] };
    venues = [{ id: v.id, name: v.name }];
  }
  let q = ctx.supabase.from("venue_cocktail_submissions" as never).select(SELECT).order("created_at", { ascending: false }).limit(1000);
  if (!headOffice) q = q.eq("venue_id", venues[0]!.id);
  const { data, error } = await q;
  if (error) throw mapInventoryError(error, "read");
  const name = new Map(venues.map((v) => [v.id, v.name]));
  const rows = (data as unknown as Row[]).map((r): Favourite => ({
    id: r.id, venueId: r.venue_id, venueName: name.get(r.venue_id) ?? "Removed venue", name: r.name, createdBy: r.created_by, createdByTitle: r.created_by_title ?? "", recipe: readRecipe(r.recipe),
    note: r.note, status: r.status as FavouriteStatus, requesterEmail: r.requester_email, requesterRole: r.requester_role, createdAt: r.created_at,
    reviewerEmail: r.reviewer_email, reviewedAt: r.reviewed_at, reviewNote: r.review_note, addedDirectly: r.added_directly === true, photoPath: r.photo_path,
    updatedAt: r.updated_at, updaterEmail: r.updater_email, removedAt: r.removed_at, removerEmail: r.remover_email,
  }));
  return { headOffice, venues: byVenue(venues, rows) };
}

/** A Venue Manager or Supervisor submits a cocktail their bartenders created, for their own venue (from the session). */
export async function submitFavouriteAs(ctx: AuthContext, d: FavouriteInput): Promise<string> {
  const role = await myRole(ctx.supabase);
  if (can(role, "anyVenue")) throw new Error("Head office has no venue of its own: a venue's Venue Manager or Supervisor submits these.");
  if (!can(role, "submitFavourites")) throw new Error("Only a Venue Manager or Supervisor can submit a cocktail.");
  const { data, error } = await ctx.supabase.rpc("submit_venue_cocktail" as never, { _name: d.name, _created_by: d.createdBy, _created_by_title: d.createdByTitle, _recipe: d.recipe, _note: d.note ?? null } as never);
  if (error) throw error.code === "23505" ? new Error("A cocktail with this name is already waiting for head office.") : mapInventoryError(error);
  return data as unknown as string;
}

/** Head office approves (on that venue's Classics and QR menu only) or rejects a submission. The page then sends the live ping. */
export async function reviewFavouriteAs(ctx: AuthContext, d: { submissionId: string; approve: boolean; note?: string | undefined }): Promise<void> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewFavourites")) throw new Error("Only head office can approve or reject Bartenders' Favourites.");
  const { error } = await ctx.supabase.rpc("review_venue_cocktail" as never, { _submission: d.submissionId, _approve: d.approve, _note: d.note?.trim() || null } as never);
  if (error) throw mapInventoryError(error, "save", DECIDED);
}

/** Head office adds a cocktail straight to one venue's Bartenders' Favourites (0046): approved at once, so that venue's page and QR menu show it, and
 *  no other venue's. The venue is the one head office chose; the database checks it's a live venue. The page then sends the live ping. */
export async function addFavouriteAs(ctx: AuthContext, d: FavouriteInput & { venueId: string }): Promise<string> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewFavourites")) throw new Error("Only head office can add a cocktail straight to a venue's Bartenders' Favourites.");
  const { data, error } = await ctx.supabase.rpc("add_venue_favourite" as never, { _venue: d.venueId, _name: d.name, _created_by: d.createdBy, _created_by_title: d.createdByTitle, _recipe: d.recipe, _note: d.note ?? null } as never);
  if (error) throw mapInventoryError(error);
  return data as unknown as string;
}

/** Sets (a path already uploaded to the entry's venue folder) or removes (null) one entry's photo: head office at any venue, a Venue Manager or
 *  Supervisor at their own (the database checks both, and that the file is in that venue's folder). Returns the previous photo, for the page to delete. */
export async function setFavouritePhotoAs(ctx: AuthContext, d: { submissionId: string; path: string | null }): Promise<string | null> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewFavourites") && !can(role, "submitFavourites")) throw new Error("Only a Venue Manager, Supervisor or head office can change this photo.");
  const { data, error } = await ctx.supabase.rpc("set_venue_favourite_photo" as never, { _submission: d.submissionId, _path: d.path } as never);
  if (error) throw mapInventoryError(error);
  return (data as unknown as string | null) ?? null;
}

/** Head office edits one venue's entry (0049): name, creator and title, recipe, note. Only that row changes, so only that venue's page and QR menu. */
export async function editFavouriteAs(ctx: AuthContext, d: FavouriteInput & { submissionId: string }): Promise<void> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewFavourites")) throw new Error("Only head office can edit Bartenders' Favourites.");
  const { error } = await ctx.supabase.rpc("edit_venue_favourite" as never, {
    _submission: d.submissionId, _name: d.name, _created_by: d.createdBy, _created_by_title: d.createdByTitle, _recipe: d.recipe, _note: d.note ?? null,
  } as never);
  if (error) throw mapInventoryError(error, "save", "This cocktail has been deleted. Reload the page.");
}

/** Head office deletes one venue's entry (0049): it leaves that venue's collection and QR menu; the record stays as history. */
export async function removeFavouriteAs(ctx: AuthContext, d: { submissionId: string }): Promise<void> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewFavourites")) throw new Error("Only head office can delete Bartenders' Favourites.");
  const { error } = await ctx.supabase.rpc("remove_venue_favourite" as never, { _submission: d.submissionId } as never);
  if (error) throw mapInventoryError(error, "save", "This cocktail has already been deleted. Reload the page.");
}
