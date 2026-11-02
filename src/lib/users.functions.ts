import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

async function assertAdmin(ctx: { supabase: any; userId: string }) {
  const { data } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (!data) throw new Error("Only the bar admin can manage accounts.");
}

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ perPage: 200 });
    if (error) throw new Error(error.message);
    const { data: roles } = await supabaseAdmin.from("user_roles").select("user_id, role");
    return data.users.map((u) => ({
      id: u.id,
      email: u.email ?? "",
      role: roles?.find((r) => r.user_id === u.id)?.role ?? "none",
      lastSignIn: u.last_sign_in_at ?? null,
    }));
  });

export const createViewer = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { email: string; password?: string; invite: boolean; origin: string }) => {
    if (!/^\S+@\S+\.\S+$/.test(d.email)) throw new Error("Enter a valid email.");
    if (!d.invite && (!d.password || d.password.length < 6)) throw new Error("Password must be at least 6 characters.");
    if (!/^https?:\/\/[^/\s]+$/.test(d.origin)) throw new Error("Invalid site address.");
    return d;
  })
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    if (data.invite) {
      // Sends the Invite email; the person picks their own password from the link.
      const { error } = await supabaseAdmin.auth.admin.inviteUserByEmail(data.email, { redirectTo: `${data.origin}/set-password` });
      if (error) {
        console.error("[accounts] invite email failed", { status: error.status, code: error.code, message: error.message });
        throw new Error(`Invite email could not be sent: ${error.message}`);
      }
      return { emailed: true };
    }
    // Password accounts are created already confirmed, so no email is sent.
    const { error } = await supabaseAdmin.auth.admin.createUser({
      email: data.email,
      password: data.password as string,
      email_confirm: true,
      app_metadata: { created_by_admin: true },
    });
    if (error) throw new Error(error.message);
    return { emailed: false };
  });

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    await assertAdmin(context);
    if (data.id === context.userId) throw new Error("You can't delete the admin account.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin.auth.admin.deleteUser(data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });
