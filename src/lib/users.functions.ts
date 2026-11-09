import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ROLES, type Role } from "./permissions";
import type { CreateStaffInput } from "./users.server";

const UUID = /^[0-9a-f-]{36}$/i;
const isRole = (r: unknown): r is Role => typeof r === "string" && (ROLES as readonly string[]).includes(r);

export const listUsers = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./users.server")).listUsersAs(context));

/** Public (no session): the sign-in page's "Forgot password?". Always answers the same, so it never reveals whether an email has an account. */
export const requestPasswordReset = createServerFn({ method: "POST" })
  .inputValidator((d: { email: string; origin: string }) => {
    if (typeof d?.email !== "string" || d.email.length > 320 || !/^\S+@\S+\.\S+$/.test(d.email)) throw new Error("Enter a valid email.");
    if (typeof d.origin !== "string" || !/^https?:\/\/[^/\s]+$/.test(d.origin)) throw new Error("Invalid site address.");
    return { email: d.email, origin: d.origin };
  })
  .handler(async ({ data }) => (await import("./users.server")).requestPasswordResetAs(data));

export const createStaff =createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: CreateStaffInput) => {
    if (!/^\S+@\S+\.\S+$/.test(d.email)) throw new Error("Enter a valid email.");
    if (!isRole(d.role)) throw new Error("Choose a role.");
    if (d.venueId && !UUID.test(d.venueId)) throw new Error("Invalid venue.");
    if (!d.invite && (!d.password || d.password.length < 6)) throw new Error("Password must be at least 6 characters.");
    if (!/^https?:\/\/[^/\s]+$/.test(d.origin)) throw new Error("Invalid site address.");
    return { ...d, ...(d.venueId ? { venueId: d.venueId.toLowerCase() } : {}) };
  })
  .handler(async ({ data, context }) => (await import("./users.server")).createStaffAs(context, data));

export const setStaffRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; role: Role }) => {
    if (!UUID.test(d.id)) throw new Error("Invalid account.");
    if (!isRole(d.role)) throw new Error("Choose a role.");
    return { ...d, id: d.id.toLowerCase() };
  })
  .handler(async ({ data, context }) => (await import("./users.server")).setStaffRoleAs(context, data));

export const deleteUser = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => {
    if (!UUID.test(d.id)) throw new Error("Invalid account.");
    return { ...d, id: d.id.toLowerCase() };
  })
  .handler(async ({ data, context }) => (await import("./users.server")).deleteUserAs(context, data));

/** The Venues page's staff chips: link an account to a venue, move it, or unlink it (venueId null). Checked by checkStaffChange on the server. */
export const setStaffVenue = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; venueId: string | null }) => {
    if (!UUID.test(d?.id ?? "")) throw new Error("Invalid account.");
    if (d.venueId !== null && !UUID.test(d.venueId ?? "")) throw new Error("Invalid venue.");
    return { id: d.id.toLowerCase(), venueId: d.venueId === null ? null : d.venueId.toLowerCase() };
  })
  .handler(async ({ data, context }) => (await import("./users.server")).setStaffVenueAs(context, data));
