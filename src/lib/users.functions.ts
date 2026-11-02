import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ROLES, type Role } from "./permissions";
import { checkStaffChange, replaceRole, type Actor } from "./staff-rules";
import { myRole } from "./venue";

const UUID = /^[0-9a-f-]{36}$/i;
const isRole = (r: unknown): r is Role => typeof r === "string" && (ROLES as readonly string[]).includes(r);

/** Who is calling, from their verified session (role and active venue come from the database, never from the request). */
async function getActor(ctx: { supabase: any; userId: string }): Promise<Actor> {
  const role = await myRole(ctx.supabase);
  const { data: venueId } = await ctx.supabase.rpc("my_venue_id");
  return { userId: ctx.userId, role, venueId: typeof venueId === "string" && venueId ? venueId : null };
}

/** The target's role and venue as stored, read fresh on every change. venue_members has user_id as its primary key, so there is at most one venue. */
async function loadTarget(id: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: roles, error: e1 } = await supabaseAdmin.from("user_roles").select("role").eq("user_id", id);
  if (e1) throw new Error(e1.message);
  const { data: members, error: e2 } = await supabaseAdmin.from("venue_members").select("venue_id").eq("user_id", id);
  if (e2) throw new Error(e2.message);
  const held = ROLES.filter((r) => roles?.some((x) => x.role === r));
  return { role: held[0] as Role | undefined, venueId: (members?.[0]?.venue_id as string | undefined) ?? null };
}

async function emailTaken(email: string): Promise<boolean> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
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
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.from("venue_members").insert({ user_id: userId, venue_id: venueId });
  if (error) throw new Error(`Account created, but linking it to the venue failed: ${error.message}. Ask your admin to link it to a venue.`);
}

/** handle_new_user gives every new account the viewer role; this replaces that single row with the chosen role. */
async function giveRole(userId: string, role: Role) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  try {
    await replaceRole(supabaseAdmin, userId, role);
  } catch (e) {
    throw new Error(`Account created, but setting its role failed: ${(e as Error).message}. It has the Viewer role until you change it.`);
  }
}

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const actor = await getActor(context);
    checkStaffChange(actor, {});
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // A Venue Manager (venueId is set, checked above) only ever sees their own venue's members.
    let users: { id: string; email?: string | undefined; last_sign_in_at?: string | undefined }[];
    if (actor.role === "admin") {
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
      lastSignIn: u.last_sign_in_at ?? null,
    }));
  });

export const createStaff = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { email: string; password?: string; invite: boolean; origin: string; role: Role; venueId?: string }) => {
    if (!/^\S+@\S+\.\S+$/.test(d.email)) throw new Error("Enter a valid email.");
    if (!isRole(d.role)) throw new Error("Choose a role.");
    if (d.venueId && !UUID.test(d.venueId)) throw new Error("Invalid venue.");
    if (!d.invite && (!d.password || d.password.length < 6)) throw new Error("Password must be at least 6 characters.");
    if (!/^https?:\/\/[^/\s]+$/.test(d.origin)) throw new Error("Invalid site address.");
    return { ...d, ...(d.venueId ? { venueId: d.venueId.toLowerCase() } : {}) };
  })
  .handler(async ({ data, context }) => {
    const actor = await getActor(context);
    // A Venue Manager's venue is always their own: whatever the browser sent is ignored.
    const venueId = actor.role === "venue_manager" ? (actor.venueId ?? undefined) : data.venueId;
    checkStaffChange(actor, { newRole: data.role, ...(venueId ? { newVenueId: venueId } : {}) });
    // Never touch an existing account: no role change, no move to another venue.
    if (await emailTaken(data.email)) throw new Error("That email already has an account. Nothing was changed.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.invite) {
      // Sends the Invite email; the person picks their own password from the link.
      const { data: invited, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(data.email, { redirectTo: `${data.origin}/set-password` });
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
  });

export const setStaffRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; role: Role }) => {
    if (!UUID.test(d.id)) throw new Error("Invalid account.");
    if (!isRole(d.role)) throw new Error("Choose a role.");
    return { ...d, id: d.id.toLowerCase() };
  })
  .handler(async ({ data, context }) => {
    const actor = await getActor(context);
    checkStaffChange(actor, {}); // refuse non-managers before any service-role read
    const target = await loadTarget(data.id);
    checkStaffChange(actor, { targetId: data.id, ...(target.role ? { targetRole: target.role } : {}), targetVenueId: target.venueId, newRole: data.role });
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await replaceRole(supabaseAdmin, data.id, data.role);
    return { ok: true };
  });

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => {
    if (!UUID.test(d.id)) throw new Error("Invalid account.");
    return { ...d, id: d.id.toLowerCase() };
  })
  .handler(async ({ data, context }) => {
    const actor = await getActor(context);
    checkStaffChange(actor, {}); // refuse non-managers before any service-role read
    const target = await loadTarget(data.id);
    checkStaffChange(actor, { targetId: data.id, ...(target.role ? { targetRole: target.role } : {}), targetVenueId: target.venueId });
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Delete the account first: if that fails the person keeps their venue. Then remove the link so no orphaned membership is left behind.
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.id);
    if (error) throw new Error(error.message);
    const { error: linkError } = await supabaseAdmin.from("venue_members").delete().eq("user_id", data.id);
    if (linkError) throw new Error(`The account was deleted, but removing its venue link failed: ${linkError.message}. Ask your admin to clear it.`);
    return { ok: true };
  });
