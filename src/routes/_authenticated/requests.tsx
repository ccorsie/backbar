import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { STATUSES, statusLabel, type RequestItem, type Status } from "@/lib/venue";
import { announceBarChange } from "@/lib/live";

export const Route = createFileRoute("/_authenticated/requests")({
  head: () => meta("Venue requests", "Supply requests sent in by each venue, with their status."),
  component: Requests,
});

type Req = { id: string; venue_id: string; venue_name: string; user_email: string; status: Status; notes: string; items: RequestItem[]; created_at: string };

function Requests() {
  const { isAdmin } = Route.useRouteContext();
  const qc = useQueryClient();
  const [venue, setVenue] = useState("");
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  // RLS limits venue accounts to their own venue's requests.
  const reqs = useQuery({
    queryKey: ["venue_requests"],
    queryFn: async () => {
      const { data, error } = await supabase.from("venue_requests").select("id, venue_id, venue_name, user_email, status, notes, items, created_at").order("created_at", { ascending: false });
      if (error) throw error;
      return data as unknown as Req[];
    },
  });
  const upd = useMutation({
    mutationFn: async (v: { id: string; status: Status }) => {
      const { error } = await supabase.from("venue_requests").update({ status: v.status, updated_at: new Date().toISOString() }).eq("id", v.id);
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["venue_requests"] }); void announceBarChange(); toast.success("Status updated"); },
    onError: (e: Error) => toast.error(e.message),
  });

  const all = reqs.data ?? [];
  const venues = [...new Map(all.map((r) => [r.venue_id, r.venue_name])).entries()];
  const list = all.filter((r) => (!venue || r.venue_id === venue) && (!status || r.status === status)
    && (!from || r.created_at.slice(0, 10) >= from) && (!to || r.created_at.slice(0, 10) <= to));

  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <PageTitle title={isAdmin ? "Venue requests" : "Our requests"} sub={isAdmin ? "What each venue needs. Open one to see the full list and update its status." : "Requests your venue has sent and where they're up to."} />
      <div className="panel mb-6 grid gap-3 sm:grid-cols-4">
        {isAdmin && <select className="field" value={venue} onChange={(e) => setVenue(e.target.value)} aria-label="Venue"><option value="">All venues</option>{venues.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select>}
        <select className="field" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Any status</option>{STATUSES.map((x) => <option key={x} value={x}>{statusLabel[x]}</option>)}</select>
        <label className="text-sm">From <input className="field w-full" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="text-sm">To <input className="field w-full" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
      </div>
      {reqs.isLoading && <p className="text-muted-foreground">Loading…</p>}
      {!reqs.isLoading && list.length === 0 && <p className="text-muted-foreground">No requests match.</p>}
      <ul className="grid gap-3">
        {list.map((r) => (
          <li key={r.id} className="panel">
            <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" onClick={() => setOpen(open === r.id ? null : r.id)}>
              <div>
                <p className="font-display text-xl">{r.venue_name}</p>
                <p className="text-xs text-muted-foreground">{r.user_email} · {new Date(r.created_at).toLocaleString("en-GB")} · {r.items.length} item{r.items.length === 1 ? "" : "s"}</p>
              </div>
              <span className={`chip ${r.status === "submitted" ? "chip-on" : ""}`}>{statusLabel[r.status]}</span>
            </button>
            {open === r.id && (
              <div className="mt-4 border-t border-border pt-4">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-muted-foreground"><th>Item</th><th>Type</th><th className="text-right">Qty</th></tr></thead>
                  <tbody>{r.items.map((i) => <tr key={i.kind + i.id} className="border-t border-border"><td className="py-1">{i.name}<div className="text-xs text-muted-foreground">{i.detail}</div></td><td>{i.kind === "cocktail" ? "Cocktail" : i.kind === "wine" ? "Wine" : "Bottle / mixer"}</td><td className="text-right">{i.qty}</td></tr>)}</tbody>
                </table>
                {r.notes && <p className="mt-3 whitespace-pre-wrap text-sm"><span className="label">Notes: </span>{r.notes}</p>}
                {isAdmin && (
                  <div className="mt-4 flex flex-wrap gap-2">
                    {STATUSES.map((x) => <button key={x} disabled={upd.isPending} className={`chip ${r.status === x ? "chip-on" : ""}`} onClick={() => upd.mutate({ id: r.id, status: x })}>{statusLabel[x]}</button>)}
                  </div>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
