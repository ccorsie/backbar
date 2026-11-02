import { assignableRoles, canManageRole, ROLES, type Role } from "./permissions";

export type Actor = { userId: string; role: Role; venueId: string | null };
export type StaffChange = { targetId?: string; targetRole?: Role; targetVenueId?: string | null; newRole?: Role; newVenueId?: string | null };

const no = (why: string): never => { throw new Error(why); };

/**
 * Pure rule check for any staff action (list, create, change role, delete). Throws a readable Error when refused; refuses by default.
 * Target role and venue must come from the database, never from the browser. An omitted newVenueId means "no venue change".
 */
export function checkStaffChange(actor: Actor, change: StaffChange): void {
  const { targetId, targetRole, targetVenueId, newRole, newVenueId } = change;
  if (!(ROLES as readonly string[]).includes(actor.role)) return no("You can't manage accounts.");
  if (actor.role !== "admin" && actor.role !== "venue_manager") return no("You can't manage accounts.");
  if (targetId !== undefined && targetId === actor.userId) return no("You can't change or remove your own account.");
  if (newRole !== undefined && !assignableRoles(actor.role).includes(newRole)) return no(`You can't give the ${newRole} role.`);

  if (actor.role === "admin") {
    // assignableRoles and canManageRole have no admin entry, so another Super Admin can never be changed or removed here.
    if (targetId !== undefined && targetRole === "admin") return no("A Super Admin account can't be changed or removed here.");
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

/** Minimal slice of a Supabase client that replaceRole needs. */
type RolesDb = { from: (t: "user_roles") => any };

/**
 * Give a user exactly one role. user_roles is unique on (user_id, role) and my_role() picks by enum order, so a second row would
 * silently keep the old, possibly higher, role. Updates the existing row; inserts only if the user has none.
 */
export async function replaceRole(db: RolesDb | { from: (t: string) => any }, userId: string, role: Role): Promise<void> {
  if (role === "admin" || !(ROLES as readonly string[]).includes(role)) throw new Error("That role can't be assigned.");
  const { data, error } = await db.from("user_roles").update({ role }).eq("user_id", userId).select("user_id");
  if (error) throw new Error(`Could not set the role: ${error.message}`);
  if ((data as unknown[] | null)?.length) return;
  const ins = await db.from("user_roles").insert({ user_id: userId, role });
  if (ins.error) throw new Error(`Could not set the role: ${ins.error.message}`);
}
