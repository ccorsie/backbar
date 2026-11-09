import { assignableRoles, canManageRole, ROLES, type Role } from "./permissions";

export type Actor = { userId: string; role: Role; venueId: string | null };
/** passwordAccount: a new account created with a password (no email invite). */
export type StaffChange = { targetId?: string; targetRole?: Role; targetVenueId?: string | null; newRole?: Role; newVenueId?: string | null; passwordAccount?: boolean };
/** The roles a User Admin may create with a password; the rest only by email invite. */
export const PASSWORD_ROLES_FOR_USER_ADMIN: readonly Role[] = ["bartender", "viewer"];

const no = (why: string): never => { throw new Error(why); };

/**
 * Pure rule check for any staff action (list, create, change role, delete). Throws a readable Error when refused; refuses by default.
 * Target role and venue must come from the database, never from the browser. An omitted newVenueId means "no venue change".
 */
export function checkStaffChange(actor: Actor, change: StaffChange): void {
  const { targetId, targetRole, targetVenueId, newRole, newVenueId } = change;
  if (!(ROLES as readonly string[]).includes(actor.role)) return no("You can't manage accounts.");
  if (actor.role !== "admin" && actor.role !== "user_admin" && actor.role !== "venue_manager") return no("You can't manage accounts.");
  if (targetId !== undefined && targetId.toLowerCase() === actor.userId.toLowerCase()) return no("You can't change or remove your own account.");
  if (newRole !== undefined && !assignableRoles(actor.role).includes(newRole)) return no(`You can't give the ${newRole} role.`);

  if (actor.role === "admin") {
    // This explicit guard is what stops a Super Admin changing or removing another Super Admin (canManageRole would also say no, but is not consulted here).
    if (targetId !== undefined && targetRole === "admin") return no("A Super Admin account can't be changed or removed here.");
    return;
  }

  // User Admin: head office, every venue, and only the venue roles (never a Super Admin, another User Admin or an account with no known role).
  if (actor.role === "user_admin") {
    // Owner's rule: a User Admin sets a password only for Bartenders and Viewers; Venue Managers and Supervisors get an email invite.
    if (change.passwordAccount && newRole !== undefined && !PASSWORD_ROLES_FOR_USER_ADMIN.includes(newRole)) return no("User Admins can only invite Venue Managers and Supervisors by email.");
    if (targetId !== undefined && (!targetRole || !canManageRole(actor.role, targetRole))) return no("You can't manage that account.");
    return;
  }

  // Venue Manager: only their own, active venue, and only roles below them.
  if (!actor.venueId) return no("Your account isn't linked to an active venue, so you can't manage staff.");
  if (newVenueId !== undefined && newVenueId !== actor.venueId) return no("You can only manage staff at your own venue.");
  if (targetId !== undefined) {
    if (targetVenueId !== actor.venueId) return no("That account isn't at your venue.");
    if (!targetRole || !canManageRole(actor.role, targetRole)) return no("You can't manage that account.");
  }
}

/** Where an invite link may lead: the browser's origin only if it's one of our own sites, otherwise the main site. Never trusts the browser's value. */
export function inviteRedirectBase(origin: string, siteUrl?: string): string {
  const allowed = [(siteUrl || "https://backbar.uk").replace(/\/+$/, ""), "https://camserver.tail7e9969.ts.net"];
  return allowed.includes(origin) ? origin : allowed[0]!;
}

/** An account's last successful login for the Accounts page (Super Admin only): date and time in UK time, or "Never". */
export function lastLoginText(lastSignIn: string | null | undefined): string {
  const at = lastSignIn ? new Date(lastSignIn) : null;
  if (!at || Number.isNaN(at.getTime())) return "Never";
  return at.toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Minimal slice of a Supabase client that replaceRole needs. */
type RolesDb = { from: (t: "user_roles") => any };

/**
 * Give a user exactly one role. user_roles is unique on (user_id, role) and my_role() picks by enum order, so a leftover row would
 * silently keep an old, possibly higher, role. Deletes every other role row for the user first (so a failure leaves them without a
 * role, which reads as viewer, never with extra power), then ensures the wanted row exists. Repairs duplicates; safe to repeat.
 */
export async function replaceRole(db: RolesDb | { from: (t: string) => any }, userId: string, role: Role): Promise<void> {
  // Never admin. user_admin is allowed here; checkStaffChange decides who may give it (a Super Admin only).
  if (role === "admin" || !(ROLES as readonly string[]).includes(role)) throw new Error("That role can't be assigned.");
  const del = await db.from("user_roles").delete().eq("user_id", userId).neq("role", role);
  if (del.error) throw new Error(`Could not set the role: ${del.error.message}`);
  const up = await db.from("user_roles").upsert({ user_id: userId, role }, { onConflict: "user_id,role", ignoreDuplicates: true });
  if (up.error) throw new Error(`Could not set the role: ${up.error.message}`);
}
