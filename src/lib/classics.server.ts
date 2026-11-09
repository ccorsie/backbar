import { mapInventoryError } from "./inventory";
import { can } from "./permissions";
import { classicsRequestBlock, sortClassicsRequests, type ClassicsRequest, type ClassicsStatus } from "./classics";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";
import { editsOf, loadState, myVenue } from "./venues.server";

// The handler logic behind classics.functions.ts, which stays a thin wrapper. Server only. Reads go through the caller's own client, so row-level
// security decides which venues' requests they get; writes are the database functions, which take person, role and venue from the session.

const SELECT = "id, venue_id, cocktail_id, cocktail_name, note, status, requester_email, requester_role, created_at, reviewer_email, reviewed_at, review_note, venues(name)";
const ALREADY = "This drink has already been requested for your venue.";
type Row = { id: string; venue_id: string; cocktail_id: string; cocktail_name: string; note: string | null; status: string; requester_email: string; requester_role: string;
  created_at: string; reviewer_email: string | null; reviewed_at: string | null; review_note: string | null; venues: { name: string } | null };
const DECIDED = "This request has already been decided. Reload and try again.";

/** Classics requests: head office every venue's (or the one venue it names), Venue Managers and Supervisors their own venue's. Nobody else. */
export async function listClassicsRequestsAs(ctx: AuthContext, venueId?: string): Promise<ClassicsRequest[]> {
  const role = await myRole(ctx.supabase);
  const headOffice = can(role, "reviewClassics");
  if (!headOffice && !can(role, "requestClassics")) throw new Error("Your role can't see Classics requests.");
  let q = ctx.supabase.from("classics_requests" as never).select(SELECT).order("created_at", { ascending: false }).limit(500);
  if (headOffice) { if (venueId) q = q.eq("venue_id", venueId); }
  else {
    const venue = await myVenue(ctx.supabase);
    if (!venue) return [];
    q = q.eq("venue_id", venue.id);
  }
  const [{ data, error }, s] = await Promise.all([q, loadState()]);
  if (error) throw mapInventoryError(error, "read");
  const ids = new Set(s.cocktails.map((c) => c.id));
  return sortClassicsRequests((data as unknown as Row[]).map((r): ClassicsRequest => ({
    id: r.id, venueId: r.venue_id, venueName: r.venues?.name ?? "Removed venue", cocktailId: r.cocktail_id, cocktailName: r.cocktail_name, inList: ids.has(r.cocktail_id),
    note: r.note, status: r.status as ClassicsStatus, requesterEmail: r.requester_email, requesterRole: r.requester_role, createdAt: r.created_at,
    reviewerEmail: r.reviewer_email, reviewedAt: r.reviewed_at, reviewNote: r.review_note,
  })));
}

/** A Venue Manager or Supervisor asks for a drink on their own venue's Classics. The venue is always their own (from the session). */
export async function requestClassicsAs(ctx: AuthContext, d: { cocktailId: string; note?: string | undefined }): Promise<string> {
  const role = await myRole(ctx.supabase);
  if (can(role, "anyVenue")) throw new Error("Head office adds drinks to a venue's menu directly: Venues, then Edit Menu.");
  if (!can(role, "requestClassics")) throw new Error("Only a Venue Manager or Supervisor can ask for a drink on Classics.");
  const venue = await myVenue(ctx.supabase);
  if (!venue) throw new Error("Your account isn't linked to an active venue. Ask the admin.");
  const s = await loadState();
  const c = s.cocktails.find((x) => x.id === d.cocktailId);
  if (!c) throw new Error("That drink is no longer in the cocktail list.");
  const { data: mine, error: e1 } = await ctx.supabase.from("classics_requests" as never).select("cocktail_id, status").eq("venue_id", venue.id).eq("status", "pending");
  if (e1) throw mapInventoryError(e1, "read");
  const block = classicsRequestBlock(c, { menus: venue.menus ?? [], organisationId: venue.organisation_id, edits: editsOf(venue) },
    (mine as unknown as Pick<Row, "cocktail_id" | "status">[]).map((r) => ({ cocktailId: r.cocktail_id, status: r.status as ClassicsStatus })));
  if (block) throw new Error(block);
  const { data, error } = await ctx.supabase.rpc("request_classics_cocktail" as never, { _cocktail: c.id, _note: d.note?.trim() || null } as never);
  if (error) throw error.code === "23505" ? new Error(ALREADY) : mapInventoryError(error);
  return data as unknown as string;
}

/** Head office approves (the drink goes on that venue's Classics, and its QR menu) or rejects a request. The page then sends the live ping
 *  (announceBarChange), so open screens reload as after any menu change. */
export async function reviewClassicsAs(ctx: AuthContext, d: { requestId: string; approve: boolean; note?: string | undefined }): Promise<void> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "reviewClassics")) throw new Error("Only head office can approve or reject Classics requests.");
  const { error } = await ctx.supabase.rpc("review_classics_request" as never, { _request: d.requestId, _approve: d.approve, _note: d.note?.trim() || null } as never);
  if (error) throw mapInventoryError(error, "save", DECIDED);
}
