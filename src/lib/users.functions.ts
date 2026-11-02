import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Only the bar admin can manage accounts.");
}

/** Staff only see menus once linked to a venue, so link them as part of creating the account. */
async function linkVenue(userId: string, venueId?: string) {
  if (!venueId) return;
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.from("venue_members").upsert({ user_id: userId, venue_id: venueId });
  if (error) throw new Error(`Account created, but linking it to the venue failed: ${error.message}. Link it on the Venues page.`);
}

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ perPage: 200 });
    if (error) throw new Error(error.message);
    const { data: roles } = await supabaseAdmin.from("user_roles").select("user_id, role");
    const { data: members } = await supabaseAdmin.from("venue_members").select("user_id, venue_id");
    return data.users.map((u) => ({
      id: u.id,
      email: u.email ?? "",
      role: roles?.find((r) => r.user_id === u.id)?.role ?? "none",
      venueId: members?.find((m) => m.user_id === u.id)?.venue_id ?? null,
      lastSignIn: u.last_sign_in_at ?? null,
    }));
  });

export const createViewer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { email: string; password?: string; invite: boolean; origin: string; venueId?: string }) => {
    if (!/^\S+@\S+\.\S+$/.test(d.email)) throw new Error("Enter a valid email.");
    if (d.venueId && !/^[0-9a-f-]{36}$/i.test(d.venueId)) throw new Error("Invalid venue.");
    if (!d.invite && (!d.password || d.password.length < 6)) throw new Error("Password must be at least 6 characters.");
    if (!/^https?:\/\/[^/\s]+$/.test(d.origin)) throw new Error("Invalid site address.");
    return d;
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.invite) {
      // Sends the Invite email; the person picks their own password from the link.
      const { data: invited, error } = await supabaseAdmin.auth.admin.inviteUserByEmail(data.email, { redirectTo: `${data.origin}/set-password` });
      if (error) {
        console.error("[accounts] invite email failed", { status: error.status, code: error.code, message: error.message });
        throw new Error(`Invite email could not be sent: ${error.message}`);
      }
      await linkVenue(invited.user.id, data.venueId);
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
    await linkVenue(created.user.id, data.venueId);
    return { emailed: false };
  });

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    if (data.id === context.userId) throw new Error("You can't delete the admin account.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    // Remove their venue link too, so no orphaned membership is left behind.
    await supabaseAdmin.from("venue_members").delete().eq("user_id", data.id);
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
