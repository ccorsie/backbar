import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { announceBarChange } from "@/lib/live";
import { assignableRoles, can, canManageRole, roleLabel, ROLES, type Role } from "@/lib/permissions";
import { createStaff, deleteUser, listUsers, setStaffRole } from "@/lib/users.functions";
import { PASSWORD_ROLES_FOR_USER_ADMIN } from "@/lib/staff-rules";

export const Route = createFileRoute("/_authenticated/users")({
  head: () => meta("Accounts", "Add and manage your team's accounts."),
  component: Users,
});

type VenueOption = { id: string; name: string; active: boolean };

function Users() {
  const { role, user } = Route.useRouteContext();
  // Accounts keep their own rules (checkStaffChange): only the Super Admin itself manages head office accounts, so this page checks that role, not full access.
  const isAdmin = role === "admin";
  const allowed = can(role, "manageStaff");
  // Head office (Super Admin, User Admin) works across every venue; a Venue Manager only at their own.
  const anyVenue = isAdmin || role === "user_admin";
  const roles = assignableRoles(role);
  const qc = useQueryClient();
  const list = useServerFn(listUsers);
  const create = useServerFn(createStaff);
  const del = useServerFn(deleteUser);
  const changeRole = useServerFn(setStaffRole);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [inviteChoice, setInvite] = useState(true);
  const [venueId, setVenueId] = useState("");
  const [newRole, setNewRole] = useState<Role>("viewer");
  const users = useQuery({ queryKey: ["users"], queryFn: () => list(), enabled: allowed });
  // Only head office picks venues. A Venue Manager's accounts always join their own venue, decided by the server.
  const venues = useQuery({
    queryKey: ["venues", "options"], enabled: anyVenue,
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, active").is("deleted_at", null).order("name");
      if (error) throw error;
      return data as VenueOption[];
    },
  });
  // Default new accounts to the first venue, so nobody is created without menus by accident.
  useEffect(() => { if (anyVenue && !venueId && venues.data?.[0]) setVenueId(venues.data[0].id); }, [anyVenue, venues.data, venueId]);
  const venueName = (id: string | null) => venues.data?.find((v) => v.id === id)?.name;
  // A User Admin is head office and never joins a venue (the server ignores one).
  const pickVenue = anyVenue && newRole !== "user_admin";
  // Who may set a password instead of inviting: the Super Admin for anyone; a User Admin only for Bartenders and Viewers (the server checks the same).
  const passwordAllowed = isAdmin || (role === "user_admin" && PASSWORD_ROLES_FOR_USER_ADMIN.includes(newRole));
  const invite = inviteChoice || !passwordAllowed;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["users"] });
    qc.invalidateQueries({ queryKey: ["venue_members"] });
    void announceBarChange();
  };
  const add = useMutation({
    mutationFn: () => create({ data: { email: email.trim(), password: invite ? "" : password, invite, origin: window.location.origin, role: newRole, ...(pickVenue && venueId ? { venueId } : {}) } }),
    onSuccess: (r) => {
      const where = pickVenue && venueName(venueId) ? ` and linked to ${venueName(venueId)}` : "";
      toast.success(r.emailed ? `Invite sent to ${email}${where}. Ask them to check spam if it doesn't arrive.` : `Account created for ${email}${where}. No email is sent — give them the password yourself.`);
      setEmail(""); setPassword(""); refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => del({ data: { id } }),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });
  const setRole = useMutation({
    mutationFn: (v: { id: string; role: Role }) => changeRole({ data: v }),
    onSuccess: () => { refresh(); toast.success("Role updated"); },
    onError: (e: Error) => toast.error(e.message),
  });
  const setVenue = useMutation({
    mutationFn: async (v: { userId: string; venueId: string }) => {
      const { error } = v.venueId
        ? await supabase.from("venue_members").upsert({ user_id: v.userId, venue_id: v.venueId })
        : await supabase.from("venue_members").delete().eq("user_id", v.userId);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { refresh(); toast.success("Venue updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!allowed) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your role can't manage accounts.</p></main>;

  const noVenues = anyVenue && venues.isSuccess && venues.data.length === 0;
  // Listed in rank order: Super Admins, then User Admins directly under them, then venue staff; accounts with no known role last.
  const rank = (r: string) => { const i = (ROLES as readonly string[]).indexOf(r); return i < 0 ? ROLES.length : i; };
  const sorted = [...(users.data ?? [])].sort((a, b) => rank(a.role) - rank(b.role));
  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title="Accounts" sub={anyVenue ? "Add people and choose their role. They see the menus of the venue you link them to." : "Add people to your venue and choose their role. They see your venue's menus."} />
      <form className="panel mb-6 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <input className="field" type="email" required placeholder="Their email" value={email} onChange={(e) => setEmail(e.target.value)} />
        <select className="field" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} aria-label="Role">
          {roles.map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
        </select>
        {pickVenue && (
          <select className="field sm:col-span-2" value={venueId} onChange={(e) => setVenueId(e.target.value)} aria-label="Venue">
            <option value="">No venue yet (sees no menus)</option>
            {venues.data?.map((v) => <option key={v.id} value={v.id}>{v.name}{v.active ? "" : " (deactivated)"}</option>)}
          </select>
        )}
        {invite ? <p className="self-center text-sm text-muted-foreground">They'll get an email to choose a password.</p> : <input className="field" type="text" required minLength={6} placeholder="Starting password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        <button className="btn" disabled={add.isPending}>{add.isPending ? "Creating…" : invite ? "Send invite" : "Create account"}</button>
        {anyVenue && !passwordAllowed && <p className="text-sm text-muted-foreground sm:col-span-2">Venue Managers and Supervisors are invited by email.</p>}
        {passwordAllowed && <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Email them an invite (untick to set a password yourself; no email is sent)</label>}
        {noVenues && <p className="text-sm text-primary sm:col-span-2">Add a venue on the Venues page first, so staff have menus to see.</p>}
      </form>
      <ul className="panel divide-y divide-border p-0">
        {users.isLoading && <li className="p-5 text-muted-foreground">Loading…</li>}
        {sorted.map((u) => {
          const known = (ROLES as readonly string[]).includes(u.role);
          const uRole = known ? (u.role as Role) : null;
          const admin = uRole === "admin";
          // A Super Admin can give a role to an account that has none; the server refuses this for a Venue Manager.
          const editable = u.id !== user.id && !admin && (isAdmin || (!!uRole && canManageRole(role, uRole)));
          return (
            <li key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <div className="min-w-0">
                <p className="truncate">{u.email}</p>
                <p className="text-xs text-muted-foreground">
                  {uRole ? roleLabel[uRole] : "No role"}{u.lastSignIn ? ` · last in ${new Date(u.lastSignIn).toLocaleDateString("en-GB")}` : " · never signed in"}
                </p>
                {anyVenue && !admin && uRole !== "user_admin" && !u.venueId && <p className="text-xs text-primary">Not linked to a venue: they can't see any menus yet.</p>}
              </div>
              <div className="flex items-center gap-2">
                {editable && (
                  <select className="field py-1 text-sm" aria-label={`Role for ${u.email}`} value={uRole ?? ""} disabled={setRole.isPending}
                    onChange={(e) => setRole.mutate({ id: u.id, role: e.target.value as Role })}>
                    {!uRole && <option value="" disabled>No role</option>}
                    {uRole && !roles.includes(uRole) && <option value={uRole}>{roleLabel[uRole]}</option>}
                    {roles.map((r) => <option key={r} value={r}>{roleLabel[r]}</option>)}
                  </select>
                )}
                {isAdmin && !admin && uRole !== "user_admin" && (
                  <select className="field py-1 text-sm" aria-label={`Venue for ${u.email}`} value={u.venueId ?? ""} disabled={setVenue.isPending}
                    onChange={(e) => setVenue.mutate({ userId: u.id, venueId: e.target.value })}>
                    <option value="">No venue</option>
                    {venues.data?.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
                  </select>
                )}
                {(editable || (isAdmin && !admin && u.id !== user.id)) && <button className="btn-ghost" onClick={() => confirm(`Remove ${u.email}? They will no longer be able to sign in.`) && remove.mutate(u.id)}>Remove</button>}
              </div>
            </li>
          );
        })}
      </ul>
    </main>
  );
}
