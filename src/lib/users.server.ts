import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { ROLES, type Role } from "./permissions";
import { checkStaffChange, inviteRedirectBase, replaceRole, type Actor } from "./staff-rules";
import { myRole } from "./venue";

// The handler logic behind users.functions.ts, which stays a thin wrapper. Server only: everything here is decided from the caller's verified session.

/** What requireSupabaseAuth hands a server function: a client carrying the caller's token, and their verified id. */
export type AuthContext = { supabase: any; userId: string; claims: { email?: string | undefined } };
export type CreateStaffInput = { email: string; password?: string; invite: boolean; origin: string; role: Role; venueId?: string };

/** Who is calling, from their verified session (role and active venue come from the database, never from the request). */
async function getActor(ctx: AuthContext): Promise<Actor> {
  const role = await myRole(ctx.supabase);
  const { data: venueId } = await ctx.supabase.rpc("my_venue_id");
  return { userId: ctx.userId, role, venueId: typeof venueId === "string" && venueId ? venueId : null };
}

/** The target's role and venue as stored, read fresh on every change. venue_members has user_id as its primary key, so there is at most one venue. */
async function loadTarget(id: string) {
  const { data: roles, error: e1 } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", id);
  if (e1) throw new Error(e1.message);
  const { data: members, error: e2 } = await supabaseAdmin.from("venue_members").select("venue_id").eq("user_id", id);
  if (e2) throw new Error(e2.message);
  const held = ROLES.filter((r) => roles?.some((x) => x.role === r));
  return { role: held[0] as Role | undefined, venueId: (members?.[0]?.venue_id as string | undefined) ?? null };
}

async function emailTaken(email: string): Promise<boolean> {
  const want = email.trim().toLowerCase();
  for (let page = 1; page < 100; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    if (data.users.some((u) => (u.email ?? "").toLowerCase() === want)) return true;
    if (data.users.length < 200) return false;
  }
  throw new Error("Could not check whether that email already exists.");
}

/** Staff only see menus once linked to a venue, so link them as part of creating the account. A brand-new account never has a link, so this inserts and never upserts. */
async function linkVenue(userId: string, venueId?: string) {
  if (!venueId) return;
  const { error } = await supabaseAdmin.from("venue_members").insert({ user_id: userId, venue_id: venueId });
  if (error) throw new Error(`Account created, but linking it to the venue failed: ${error.message}. Ask your admin to link it to a venue.`);
}

/** handle_new_user gives every new account the viewer role; this replaces that single row with the chosen role. */
async function giveRole(userId: string, role: Role) {
  try {
    await replaceRole(supabaseAdmin, userId, role);
  } catch (e) {
    throw new Error(`Account created, but setting its role failed: ${(e as Error).message}. It has the Viewer role until you change it.`);
  }
}

export async function listUsersAs(ctx: AuthContext) {
  const actor = await getActor(ctx);
  checkStaffChange(actor, {});
  // A Venue Manager (venueId is set, checked above) only ever sees their own venue's members.
  let users: { id: string; email?: string | undefined; last_sign_in_at?: string | undefined }[];
  if (actor.role === "admin" || actor.role === "user_admin") {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ perPage: 200 });
    if (error) throw new Error(error.message);
    users = data.users;
  } else {
    if (actor.role !== "venue_manager" || !actor.venueId) throw new Error("You can't manage accounts.");
    // Fetch exactly this venue's members by id, so staff are never missed because they fall beyond the first page of all accounts.
    const { data: mine, error } = await supabaseAdmin.from("venue_members").select("user_id").eq("venue_id", actor.venueId);
    if (error) throw new Error(error.message);
    const found = await Promise.all((mine ?? []).map(async (m) => {
      const r = await supabaseAdmin.auth.admin.getUserById(m.user_id);
      if (r.error) { if (r.error.status === 404) return null; throw new Error(r.error.message); }
      return r.data.user;
    }));
    users = found.filter((u): u is NonNullable<typeof u> => !!u);
  }
  const ids = users.map((u) => u.id);
  const { data: roles } = await supabaseAdmin.from("user_roles").select("user_id, role").in("user_id", ids);
  const { data: members } = await supabaseAdmin.from("venue_members").select("user_id, venue_id").in("user_id", ids);
  return users.map((u) => ({
    id: u.id,
    email: u.email ?? "",
    role: roles?.find((r) => r.user_id === u.id)?.role ?? "none",
    venueId: members?.find((m) => m.user_id === u.id)?.venue_id ?? null,
    // Last successful login goes to the Super Admin only: nobody else receives it, whatever the page shows.
    lastSignIn: actor.role === "admin" ? (u.last_sign_in_at ?? null) : null,
  }));
}

/**
 * "Forgot password?" on the sign-in page: asks Supabase Auth to email a single-use, time-limited reset link leading to /set-password.
 * Public, so it never says whether the email has an account: every outcome returns the same answer and failures are only logged.
 * The link's site comes from the server allowlist (inviteRedirectBase), never the browser's origin. No password is read or returned.
 */
export async function requestPasswordResetAs(data: { email: string; origin: string }): Promise<{ ok: true }> {
  try {
    const redirectTo = `${inviteRedirectBase(data.origin, process.env["SITE_URL"])}/set-password`;
    const { error } = await supabaseAdmin.auth.resetPasswordForEmail(data.email.trim(), { redirectTo });
    if (error) console.error("[accounts] password reset email failed", { status: error.status, code: error.code });
  } catch (e) {
    console.error("[accounts] password reset email failed", { message: (e as Error).message });
  }
  return { ok: true };
}

export async function createStaffAs(ctx: AuthContext, data: CreateStaffInput) {
  const actor = await getActor(ctx);
  // A Venue Manager's venue is always their own: whatever the browser sent is ignored. A User Admin is head office and never joins a venue.
  const venueId = actor.role === "venue_manager" ? (actor.venueId ?? undefined) : data.role === "user_admin" ? undefined : data.venueId;
  checkStaffChange(actor, { newRole: data.role, passwordAccount: !data.invite, ...(venueId ? { newVenueId: venueId } : {}) });
  if (!data.invite && actor.role !== "admin" && actor.role !== "user_admin") throw new Error("Venue Managers can only invite staff by email.");
  // Never touch an existing account: no role change, no move to another venue.
  if (await emailTaken(data.email)) throw new Error("That email already has an account. Nothing was changed.");
  if (data.invite) {
    // Sends the Invite email; the person picks their own password from the link.
    const { data: invited, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(data.email, { redirectTo: `${inviteRedirectBase(data.origin, process.env["SITE_URL"])}/set-password` });
    if (error) {
      console.error("[accounts] invite email failed", { status: error.status, code: error.code, message: error.message });
      throw new Error(`Invite email could not be sent: ${error.message}`);
    }
    await linkVenue(invited.user.id, venueId);
    await giveRole(invited.user.id, data.role);
    return { emailed: true };
  }
  // Password accounts are created already confirmed, so no email is sent.
  const { data: created, error } = await supabaseAdmin.auth.admin.createUser({
    email: data.email,
    password: data.password as string,
    email_confirm: true,
    app_metadata: { created_by_admin: true },
  });
  if (error) throw new Error(error.message);
  await linkVenue(created.user.id, venueId);
  await giveRole(created.user.id, data.role);
  return { emailed: false };
}

export async function setStaffRoleAs(ctx: AuthContext, data: { id: string; role: Role }) {
  const actor = await getActor(ctx);
  checkStaffChange(actor, {}); // refuse non-managers before any service-role read
  const target = await loadTarget(data.id);
  checkStaffChange(actor, { targetId: data.id, ...(target.role ? { targetRole: target.role } : {}), targetVenueId: target.venueId, newRole: data.role });
  await replaceRole(supabaseAdmin, data.id, data.role);
  // A User Admin is head office: no venue link.
  if (data.role === "user_admin" && target.venueId) {
    const { error } = await supabaseAdmin.from("venue_members").delete().eq("user_id", data.id);
    if (error) throw new Error(`The role was changed, but removing the venue link failed: ${error.message}`);
  }
  return { ok: true };
}

/** Link an account to a venue, move it to another, or (venueId null) unlink it: the Venues page's staff chips. Same rules as every staff change
 *  (checkStaffChange): head office at any venue, never a Super Admin or (for a User Admin) another User Admin; a User Admin account never has a venue.
 *  The venue must exist and not be archived. */
export async function setStaffVenueAs(ctx: AuthContext, data: { id: string; venueId: string | null }) {
  const actor = await getActor(ctx);
  checkStaffChange(actor, {}); // refuse non-managers before any service-role read
  const target = await loadTarget(data.id);
  checkStaffChange(actor, { targetId: data.id, ...(target.role ? { targetRole: target.role } : {}), targetVenueId: target.venueId, newVenueId: data.venueId });
  if (data.venueId && (target.role === "admin" || target.role === "user_admin")) throw new Error("Head office accounts aren't linked to a venue.");
  if (data.venueId === null) {
    const { error } = await supabaseAdmin.from("venue_members").delete().eq("user_id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  }
  const { data: venue, error: e1 } = await supabaseAdmin.from("venues").select("id").eq("id", data.venueId).is("deleted_at", null).maybeSingle();
  if (e1) throw new Error(e1.message);
  if (!venue) throw new Error("That venue wasn't found.");
  const { error } = await supabaseAdmin.from("venue_members").upsert({ user_id: data.id, venue_id: data.venueId }, { onConflict: "user_id" });
  if (error) throw new Error(error.message);
  return { ok: true };
}

export async function deleteUserAs(ctx: AuthContext, data: { id: string }) {
  const actor = await getActor(ctx);
  checkStaffChange(actor, {}); // refuse non-managers before any service-role read
  const target = await loadTarget(data.id);
  checkStaffChange(actor, { targetId: data.id, ...(target.role ? { targetRole: target.role } : {}), targetVenueId: target.venueId });
  // Delete the account first: if that fails the person keeps their venue. Then remove the link so no orphaned membership is left behind.
  const { error } = await supabaseAdmin.auth.admin.deleteUser(data.id);
  if (error) throw new Error(error.message);
  const { error: linkError } = await supabaseAdmin.from("venue_members").delete().eq("user_id", data.id);
  if (linkError) throw new Error(`The account was deleted, but removing its venue link failed: ${linkError.message}. Ask your admin to clear it.`);
  return { ok: true };
}
