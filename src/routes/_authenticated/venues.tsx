import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { useStore } from "@/lib/store";
import { listUsers, setStaffVenue } from "@/lib/users.functions";
import { can } from "@/lib/permissions";
import { addVenue, listOrganisations, removeVenue } from "@/lib/venues.functions";
import { VenueQr } from "@/components/VenueQr";
import { announceBarChange } from "@/lib/live";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/_authenticated/venues")({
  head: () => meta("Venues", "Create venues, choose their menus and assign staff accounts."),
  component: Venues,
});

type Venue = { id: string; name: string; active: boolean; menus: string[]; public_token: string; organisation_id: string | null };

function Venues() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin): every venue and every menu. The server and database check the same permission.
  const manages = can(role, "manageVenues");
  const s = useStore();
  const qc = useQueryClient();
  const list = useServerFn(listUsers);
  const orgsFn = useServerFn(listOrganisations);
  const removeFn = useServerFn(removeVenue);
  const staffVenueFn = useServerFn(setStaffVenue);
  const addFn = useServerFn(addVenue);
  // Server functions throw; run expects a { error } result like the direct table writes.
  const viaServer = (fn: () => Promise<unknown>) => async () => { try { await fn(); return { error: null }; } catch (e) { return { error: { message: (e as Error).message } }; } };
  const [name, setName] = useState("");
  const [org, setOrg] = useState("");
  const orgs = useQuery({ queryKey: ["organisations"], enabled: manages, queryFn: () => orgsFn() });
  const [toDelete, setToDelete] = useState<Venue | null>(null);
  const venues = useQuery({
    queryKey: ["venues"], enabled: manages,
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, active, menus, public_token, organisation_id").is("deleted_at", null).order("name");
      if (error) throw error;
      return data as Venue[];
    },
  });
  const users = useQuery({ queryKey: ["users"], queryFn: () => list(), enabled: manages });
  // Each account's venue comes with the account list (listUsers, read by the server's staff rules), so head office never reads staff links directly.
  const refresh = () => { qc.invalidateQueries({ queryKey: ["venues"] }); qc.invalidateQueries({ queryKey: ["users"] }); };
  const run = useMutation({
    mutationFn: async (fn: () => PromiseLike<{ error: { message: string } | null }>) => { const { error } = await fn(); if (error) throw new Error(error.message); },
    onSuccess: () => { refresh(); void announceBarChange(); }, onError: (e: Error) => toast.error(e.message),
  });

  if (!manages) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only head office can manage venues.</p></main>;

  // Staff who can be linked to a venue: never a head office account (Super Admin, User Admin), which has no venue.
  const viewers = (users.data ?? []).filter((u) => u.role !== "admin" && u.role !== "user_admin");
  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Venues" sub="Each venue sees only the menus you tick, and its staff can send you supply requests." />
      <form className="panel mb-6 flex flex-wrap gap-3" onSubmit={(e) => { e.preventDefault(); if (!name.trim() || !org) return; const n = name.trim(); run.mutate(viaServer(() => addFn({ data: { name: n, organisationId: org } })), { onSuccess: () => setName("") }); }}>
        <input className="field min-w-0 flex-1" placeholder="New venue name, e.g. The Crown, Leeds" value={name} onChange={(e) => setName(e.target.value)} />
        <select className="field" aria-label="Organisation" required value={org} onChange={(e) => setOrg(e.target.value)}>
          <option value="">{orgs.isLoading ? "Loading organisations…" : orgs.isError ? "Couldn't load organisations" : "Organisation…"}</option>
          {orgs.data?.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
        <button className="btn" disabled={!name.trim() || !org}>Add venue</button>
      </form>
      {venues.isLoading && <p className="text-muted-foreground">Loading…</p>}
      <div className="grid gap-4">
        {venues.data?.map((v) => (
          <section key={v.id} className={`panel ${v.active ? "" : "opacity-60"}`}>
            <div className="flex flex-wrap items-center gap-3">
              <input className="field flex-1 font-display text-xl" defaultValue={v.name} aria-label="Venue name"
                onBlur={(e) => e.target.value.trim() && e.target.value !== v.name && run.mutate(() => supabase.from("venues").update({ name: e.target.value.trim() }).eq("id", v.id))} />
              <span className="chip">{orgs.data?.find((o) => o.id === v.organisation_id)?.name ?? "No organisation"}</span>
              <span className="chip">{v.active ? "Active" : "Deactivated"}</span>
              <button className="btn-ghost" onClick={() => run.mutate(() => supabase.from("venues").update({ active: !v.active }).eq("id", v.id))}>{v.active ? "Deactivate" : "Reactivate"}</button>
              <button className="btn-ghost text-destructive" onClick={() => setToDelete(v)}>Delete</button>
            </div>
            <p className="label mt-4">Menus this venue can see</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {s.sections.map((m) => {
                const on = v.menus.includes(m);
                return <button key={m} className={`chip ${on ? "chip-on" : ""}`} onClick={() => run.mutate(() => supabase.from("venues").update({ menus: on ? v.menus.filter((x) => x !== m) : [...v.menus, m] }).eq("id", v.id))}>{on ? "✓ " : ""}{m}</button>;
              })}
            </div>
            <p className="label mt-4">Customer menu QR code</p>
            {/* Edit opens this venue's own menu edits; it sits beside Print, and stays available while the venue is deactivated. */}
            {v.active ? <VenueQr name={v.name} token={v.public_token} afterPrint={<EditMenu id={v.id} />} />
              : <div className="mt-2 flex flex-wrap items-center gap-2"><p className="text-sm text-muted-foreground">Switched off while the venue is deactivated.</p><EditMenu id={v.id} /></div>}
            <p className="label mt-4">Staff accounts</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {viewers.map((u) => {
                const at = u.venueId;
                const here = at === v.id;
                return (
                  <button key={u.id} className={`chip ${here ? "chip-on" : ""}`} title={at && !here ? "Currently at another venue — clicking moves them here" : ""}
                    onClick={() => run.mutate(viaServer(() => staffVenueFn({ data: { id: u.id, venueId: here ? null : v.id } })))}>
                    {here ? "✓ " : at ? "↪ " : ""}{u.email}
                  </button>
                );
              })}
              {viewers.length === 0 && <p className="text-sm text-muted-foreground">Create staff accounts on the Accounts page first.</p>}
            </div>
          </section>
        ))}
      </div>
      <AlertDialog open={!!toDelete} onOpenChange={(o) => !o && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {toDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its staff accounts are unlinked (the accounts themselves stay on the Accounts page) and its QR code stops working straight away.
              If the venue holds any stock or ingredients, has sent any requests or has any compliance checks, it is archived so those records and their history are kept; otherwise it is removed permanently. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep venue</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" onClick={() => { const v = toDelete!; setToDelete(null); run.mutate(async () => { try { const r = await removeFn({ data: { venueId: v.id } }); toast.success(r === "archived" ? `${v.name} archived` : `${v.name} deleted`); return { error: null }; } catch (e) { return { error: { message: (e as Error).message } }; } }); }}>Delete venue</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  );
}

/** Opens the venue's edit-menu page: its own additions and removals, shown on its QR menu. */
const EditMenu = ({ id }: { id: string }) => <Link to="/venues/$id/menu" params={{ id }} className="btn-ghost">Edit</Link>;
