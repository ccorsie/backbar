import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { classicsStatusLabel, type ClassicsRequest, type ClassicsStatus } from "@/lib/classics";
import { getClassicsRequests, requestClassics, reviewClassics } from "@/lib/classics.functions";
import { menusOf, type Cocktail } from "@/lib/cocktails";
import { announceBarChange } from "@/lib/live";
import { can, roleLabel, type Role } from "@/lib/permissions";
import { CLASSICS } from "@/lib/prices";
import type { State } from "@/lib/store";

// Classics requests (migration 0044): a Venue Manager or Supervisor asks for a drink on their own venue's Classics menu (ClassicsRequestButton, on the
// recipe page); head office approves or rejects them, and staff follow their own venue's (ClassicsRequestsPanel, on Requests).

const KEY = ["classics", "requests"] as const;
const stamp = (iso: string) => new Date(iso).toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
const statusClass: Record<ClassicsStatus, string> = { pending: "chip", approved: "chip chip-on", rejected: "chip text-destructive" };

function useClassicsRequests(enabled: boolean, venueId?: string) {
  const list = useServerFn(getClassicsRequests);
  return useQuery({ queryKey: [...KEY, venueId ?? "mine"], enabled, queryFn: () => list({ data: venueId ? { venueId } : {} }) });
}

/** On the recipe page, for a Venue Manager or Supervisor: ask for this drink on the venue's Classics, or see where that request stands. */
export function ClassicsRequestButton({ c, s, role }: { c: Cocktail; s: State; role: Role }) {
  const show = can(role, "requestClassics") && !can(role, "anyVenue") && !!s.library;
  const q = useClassicsRequests(show);
  const qc = useQueryClient();
  const send = useServerFn(requestClassics);
  const [note, setNote] = useState("");
  const [open, setOpen] = useState(false);
  const m = useMutation({
    mutationFn: () => send({ data: { cocktailId: c.id, ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: () => { toast.success(`Asked for ${c.name} on your Classics menu`, { description: "Head office will approve or reject it." }); setOpen(false); setNote(""); void qc.invalidateQueries({ queryKey: KEY }); },
    onError: (e) => toast.error("Request not sent", { description: (e as Error).message }),
  });
  if (!show) return null;
  // Listed on Classics here: the venue has Classics on and its copy of the drink is on it (venueView applies the venue's own edits).
  const onClassics = s.sections.includes(CLASSICS) && s.cocktails.some((x) => x.id === c.id && menusOf(x).includes(CLASSICS));
  const mine = (q.data ?? []).filter((r) => r.cocktailId === c.id);
  const pending = mine.find((r) => r.status === "pending");
  const last = mine.find((r) => r.status !== "pending");
  return (
    <div className="panel no-print mt-6">
      <h2 className="font-display text-2xl">Classics menu</h2>
      {onClassics ? <p className="mt-2 text-sm text-primary">On your Classics menu.</p>
        : !s.sections.includes(CLASSICS) ? <p className="mt-2 text-sm text-muted-foreground">Your venue doesn't have the Classics menu switched on, so drinks can't be requested for it. Ask head office.</p>
        : pending ? <p className="mt-2 text-sm">Requested {stamp(pending.createdAt)} by {pending.requesterEmail}: <span className={statusClass.pending}>{classicsStatusLabel.pending}</span></p>
        : (
          <>
            {last && <p className="mt-2 text-sm text-muted-foreground">Last request: {classicsStatusLabel[last.status]}{last.reviewNote ? ` (${last.reviewNote})` : ""}.</p>}
            {open ? (
              <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
                <label className="block"><span className="label">Note for head office (optional)</span>
                  <textarea className="field mt-1 w-full" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Guests keep asking for it" />
                </label>
                <div className="flex gap-2"><button className="btn" disabled={m.isPending}>{m.isPending ? "Sending…" : "Send request"}</button><button type="button" className="btn-ghost" onClick={() => setOpen(false)}>Cancel</button></div>
              </form>
            ) : (
              <button className="btn mt-3" onClick={() => setOpen(true)}>Ask for it on our Classics menu</button>
            )}
            <p className="mt-2 text-xs text-muted-foreground">Only your venue's menu changes. Head office approves or rejects it.</p>
          </>
        )}
    </div>
  );
}

/** On Requests: head office reviews every venue's (or the one venue picked); Venue Managers and Supervisors see their own venue's. */
export function ClassicsRequestsPanel({ role, venueId }: { role: Role; venueId?: string | undefined }) {
  const reviewer = can(role, "reviewClassics");
  const show = reviewer || can(role, "requestClassics");
  const q = useClassicsRequests(show, reviewer ? venueId : undefined);
  const [status, setStatus] = useState<ClassicsStatus | "">(reviewer ? "pending" : "");
  const rows = useMemo(() => (q.data ?? []).filter((r) => !status || r.status === status), [q.data, status]);
  if (!show) return null;
  const waiting = (q.data ?? []).filter((r) => r.status === "pending").length;
  return (
    <section className="panel mb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-display text-2xl">Classics requests{waiting > 0 && <span className="ml-2 text-base text-primary">{waiting} waiting</span>}</h2>
          <p className="text-sm text-muted-foreground">{reviewer ? "Drinks a venue has asked for on its own Classics menu. Approving adds it there and to its QR menu, nowhere else." : "Drinks your venue has asked for on its Classics menu. Ask from a drink's recipe page."}</p>
        </div>
        <select className="field" aria-label="Classics request status" value={status} onChange={(e) => setStatus(e.target.value as ClassicsStatus | "")}>
          <option value="">All statuses</option>
          {(["pending", "approved", "rejected"] as const).map((k) => <option key={k} value={k}>{classicsStatusLabel[k]}</option>)}
        </select>
      </div>
      {q.isLoading && <p className="mt-3 text-sm text-muted-foreground">Loading…</p>}
      {q.error && <p className="mt-3 text-sm text-destructive">Couldn't load Classics requests: {(q.error as Error).message}</p>}
      {q.data && rows.length === 0 && <p className="mt-3 text-sm text-muted-foreground">{status === "pending" ? "Nothing waiting." : "No Classics requests."}</p>}
      <ul className="mt-3 divide-y divide-border">
        {rows.map((r) => <RequestRow key={r.id} r={r} reviewer={reviewer} />)}
      </ul>
    </section>
  );
}

function RequestRow({ r, reviewer }: { r: ClassicsRequest; reviewer: boolean }) {
  const qc = useQueryClient();
  const review = useServerFn(reviewClassics);
  const [note, setNote] = useState("");
  const m = useMutation({
    mutationFn: (approve: boolean) => review({ data: { requestId: r.id, approve, ...(note.trim() ? { note: note.trim() } : {}) } }),
    onSuccess: (_, approve) => {
      toast.success(approve ? `${r.cocktailName} is on ${r.venueName}'s Classics menu` : `Rejected ${r.cocktailName} for ${r.venueName}`, approve ? { description: "Its QR menu shows it now." } : undefined);
      void qc.invalidateQueries({ queryKey: KEY });
      if (approve) void announceBarChange();
    },
    onError: (e) => { toast.error("Not saved", { description: (e as Error).message }); void qc.invalidateQueries({ queryKey: KEY }); },
  });
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-display text-lg">{r.cocktailName}{!r.inList && <span className="ml-2 text-xs text-destructive">No longer in the cocktail list</span>}</p>
          <p className="text-sm"><span className="label">Venue</span> {r.venueName}</p>
          <p className="text-sm text-muted-foreground">Requested by {r.requesterEmail || "unknown"} ({roleLabel[r.requesterRole as Role] ?? r.requesterRole}), {stamp(r.createdAt)}</p>
          {r.note && <p className="mt-1 text-sm">"{r.note}"</p>}
          {r.reviewedAt && <p className="mt-1 text-xs text-muted-foreground">{classicsStatusLabel[r.status]} by {r.reviewerEmail || "head office"}, {stamp(r.reviewedAt)}{r.reviewNote ? `: ${r.reviewNote}` : ""}</p>}
        </div>
        <span className={statusClass[r.status]}>{classicsStatusLabel[r.status]}</span>
      </div>
      {reviewer && r.status === "pending" && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input className="field min-w-0 flex-1 py-1 text-sm" aria-label={`Note for ${r.venueName}`} maxLength={1000} placeholder="Note for the venue (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn" disabled={m.isPending || !r.inList} title={r.inList ? undefined : "The drink was deleted from the cocktail list"} onClick={() => m.mutate(true)}>Approve</button>
          <button className="btn-ghost" disabled={m.isPending} onClick={() => m.mutate(false)}>Reject</button>
        </div>
      )}
    </li>
  );
}
