import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { NoVenue } from "@/components/PurchasingGate";
import { ClassicsRequestsPanel } from "@/components/ClassicsRequests";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { STATUSES, statusLabel, type RequestItem, type Status } from "@/lib/venue";
import { announceBarChange } from "@/lib/live";
import { can } from "@/lib/permissions";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { scopeLabel } from "@/lib/venue-picker";
import { useVenue } from "@/lib/store";
import { getRequestLines, reviewRequestLine } from "@/lib/purchasing.functions";
import { groupRequests, orderNow, requestLineStatusLabel, reviewQuantity } from "@/lib/purchasing";
import type { RequestLine } from "@/lib/purchasing.server";

export const Route = createFileRoute("/_authenticated/requests")({
  head: () => meta("Venue requests", "Supply requests sent in by each venue, with their status."),
  // Head office's venue scope, the same address parameter as Stock and Orders: all, org:<id> or venue:<id>.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Requests,
});

const kindLabel = (k: RequestItem["kind"]) => (k === "cocktail" ? "Cocktail" : k === "wine" ? "Wine" : "Bottle / mixer");
const stamp = (iso: string) => new Date(iso).toLocaleString("en-GB");

/** Supervisors and above get the request lines (their venue's queue; head office's is every venue's, through the venue dropdown). Bartenders and Viewers keep the plain list
 *  of what was sent: the server refuses them request lines. */
function Requests() {
  const { role } = Route.useRouteContext();
  return can(role, "placeOrders") ? <RequestQueue /> : <OurRequests />;
}

/** Shared filters: request status and date sent. */
function useFilters() {
  const [status, setStatus] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const keep = (r: { status: string; createdAt: string }) => (!status || r.status === status) && (!from || r.createdAt.slice(0, 10) >= from) && (!to || r.createdAt.slice(0, 10) <= to);
  const controls = (
    <>
      <select className="field" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status"><option value="">Any status</option>{STATUSES.map((x) => <option key={x} value={x}>{statusLabel[x]}</option>)}</select>
      <label className="text-sm">From <input className="field w-full" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
      <label className="text-sm">To <input className="field w-full" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
    </>
  );
  return { keep, controls };
}

// ---- Venue Manager and Supervisor (own venue); head office, Super Admin and User Admin (every venue, through the dropdown). Each reviews line by line. ----
function RequestQueue() {
  const { role } = Route.useRouteContext();
  const headOffice = can(role, "anyVenue");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  const scope: VenueScope | null = headOffice ? parseScope(search.venue) : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const param = scope ? scopeParam(scope) : "";
  const reviewer = can(role, "reviewRequests");
  const linesFn = useServerFn(getRequestLines);
  // Under ["venue_requests"] so live updates refresh it.
  const lines = useQuery({ queryKey: ["venue_requests", "lines", param], enabled: !!scope, queryFn: () => linesFn({ data: { scope: param } }) });
  const { keep, controls } = useFilters();
  const [open, setOpen] = useState<string | null>(null);
  const requests = useMemo(() => groupRequests(lines.data ?? []), [lines.data]);

  if (!scope) return <NoVenue />;
  const list = requests.filter((r) => keep(r.request));
  const label = headOffice ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <PageTitle title={headOffice ? "Venue requests" : "Our requests"} sub={headOffice ? `${label} · what each venue's staff have asked for. Approve, amend or reject each line, then order what's approved.` : `${label} · approve, amend or reject each line. Approved lines go on the next order to their supplier.`}>
        {headOffice && <VenuePicker value={scope} onChange={(v) => void navigate({ search: { venue: scopeParam(v) } })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
      </PageTitle>
      {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
      {/* Classics requests: head office reviews them (one venue when one is picked, else every venue's); Venue Managers and Supervisors follow their own. */}
      <ClassicsRequestsPanel role={role} venueId={scope.kind === "venue" ? scope.id : undefined} />
      <h2 className="mb-3 font-display text-2xl">Supply requests</h2>
      <div className="panel mb-6 grid gap-3 sm:grid-cols-3">{controls}</div>
      {lines.isLoading && <p className="text-muted-foreground">Loading…</p>}
      {lines.isError && <p className="panel text-destructive">Couldn't load requests. {(lines.error as Error).message} <button className="underline" onClick={() => void lines.refetch()}>Try again</button></p>}
      {lines.isSuccess && list.length === 0 && <p className="text-muted-foreground">No requests match.</p>}
      <ul className="grid gap-3">
        {list.map((r) => {
          const pending = r.lines.filter((l) => l.status === "pending").length;
          const st = r.request.status as Status;
          return (
            <li key={r.requestId} className="panel">
              <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open === r.requestId} onClick={() => setOpen(open === r.requestId ? null : r.requestId)}>
                <div>
                  <p className="font-display text-xl">{r.venueName}</p>
                  <p className="text-xs text-muted-foreground">{r.request.requesterEmail} · {stamp(r.request.createdAt)} · {r.lines.length} item{r.lines.length === 1 ? "" : "s"}</p>
                </div>
                <span className="flex flex-wrap gap-1">
                  {reviewer && pending > 0 && st !== "cancelled" && <span className="chip chip-on">{pending} to review</span>}
                  <span className={`chip ${st === "submitted" ? "chip-on" : ""}`}>{statusLabel[st] ?? r.request.status}</span>
                </span>
              </button>
              {open === r.requestId && (
                <div className="mt-4 overflow-x-auto border-t border-border pt-4">
                  <table className="w-full text-sm">
                    <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Item</th><th className="text-right font-normal">Asked</th><th className="text-right font-normal">Approved</th><th className="pl-3 font-normal">Line</th></tr></thead>
                    <tbody>{r.lines.map((l) => <LineRow key={l.id} line={l} review={reviewer && st !== "cancelled"} />)}</tbody>
                  </table>
                  {r.request.notes && <p className="mt-3 whitespace-pre-wrap text-sm"><span className="label">Notes: </span>{r.request.notes}</p>}
                  {st !== "cancelled" && <OrderNow venueId={r.venueId} lines={r.lines} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </main>
  );
}

/** After approving: one "Order now" per supplier of the request's approved lines not yet on an order. It opens New order for that venue and supplier, where the draft starts
 *  with every approved, unlinked line for that supplier at the venue (from any request, linked to its request lines) plus anything below par, to check and Mark as sent. An item with no active supplier can't be ordered:
 *  say so, and point to where a supplier is linked (Ingredients: the Super Admin and Venue Managers). */
function OrderNow({ venueId, lines }: { venueId: string; lines: RequestLine[] }) {
  const { role } = Route.useRouteContext();
  const { suppliers, noSupplier } = orderNow(lines);
  if (!can(role, "placeOrders") || (!suppliers.length && !noSupplier.length)) return null;
  const linker = can(role, "editCatalogue");
  return (
    <div className="mt-4 space-y-2 border-t border-border pt-4">
      {suppliers.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {suppliers.map((g) => (
            <Link key={g.supplierId} to="/orders/new" search={{ venue: `venue:${venueId}`, supplier: g.supplierId }} className="btn py-1">
              Order approved lines for {g.supplierName}
            </Link>
          ))}
        </div>
      )}
      {noSupplier.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {noSupplier.map((l) => (l.archived ? `${l.name}'s supplier is archived` : `${l.name} has no supplier yet`)).join("; ")}, so {noSupplier.length === 1 ? "it" : "they"} can't be ordered.{" "}
          {linker
            ? <Link to="/ingredients" search={can(role, "anyVenue") ? { venue: `venue:${venueId}` } : {}} className="text-primary underline">Link a supplier on Ingredients</Link>
            : "Ask the Super Admin or the venue's Venue Manager to link one on Ingredients."}
        </p>
      )}
    </div>
  );
}

/** One request line. A pending line with an item can be approved (as asked, or an amended quantity) or rejected; a note (no item on the venue's list) can only be dismissed. */
function LineRow({ line: l, review }: { line: RequestLine; review: boolean }) {
  const qc = useQueryClient();
  const reviewFn = useServerFn(reviewRequestLine);
  const [qty, setQty] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const note = l.venueIngredientId === null;
  const act = review && l.status === "pending";
  const decide = async (approve: boolean) => {
    const q = approve ? reviewQuantity(qty) : { qty: null };
    if ("error" in q) { setProblem(q.error); return; }
    setProblem(""); setBusy(true);
    try {
      await reviewFn({ data: { lineId: l.id, approve, quantity: q.qty, reason: reason.trim() || null } });
      toast.success(`${l.name} ${approve ? "approved" : note ? "dismissed" : "rejected"}`);
      void announceBarChange();
      await Promise.all([qc.invalidateQueries({ queryKey: ["venue_requests"] }), qc.invalidateQueries({ queryKey: ["purchasing"] })]);
    } catch (e) {
      // Keep what was typed so it can be tried again.
      setProblem((e as Error).message);
      toast.error(`${l.name} not saved`, { description: (e as Error).message });
    } finally { setBusy(false); }
  };
  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-3">
        {l.name}
        <span className="block text-xs text-muted-foreground">{kindLabel(l.kind)}{note && " · not on your list, so it stays a note"}{l.note && ` · ${l.note}`}</span>
        {act && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {!note && <input type="number" min={1} max={999} step={1} inputMode="numeric" className="field w-20 py-1" aria-label={`Approve quantity for ${l.name}`} placeholder={String(l.qtyRequested)} value={qty} onChange={(e) => setQty(e.target.value)} />}
            <input className="field min-w-0 flex-1 py-1" maxLength={1000} aria-label={`Reason for ${l.name}`} placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} />
            {!note && <button className="btn py-1" disabled={busy} aria-label={`Approve ${l.name}`} onClick={() => void decide(true)}>Approve</button>}
            <button className="btn-ghost py-1" disabled={busy} aria-label={`${note ? "Dismiss" : "Reject"} ${l.name}`} onClick={() => void decide(false)}>{note ? "Dismiss" : "Reject"}</button>
          </div>
        )}
        {problem && <span className="mt-1 block text-xs text-destructive" role="alert">{problem}</span>}
      </td>
      <td className="py-2 text-right">{l.qtyRequested}</td>
      <td className="py-2 text-right">{l.qtyApproved ?? "—"}</td>
      <td className="py-2 pl-3">
        {requestLineStatusLabel(l.status, l.venueIngredientId)}
        {l.reviewerEmail && <span className="block text-xs text-muted-foreground">by {l.reviewerEmail}{l.reviewedAt ? `, ${stamp(l.reviewedAt)}` : ""}</span>}
        {l.reason && <span className="block text-xs text-muted-foreground">{l.reason}</span>}
      </td>
    </tr>
  );
}

// ---- Bartender and Viewer: what their venue has sent, read-only ----
type Req = { id: string; venue_id: string; venue_name: string; user_email: string; status: Status; notes: string; items: RequestItem[]; created_at: string };

function OurRequests() {
  const [open, setOpen] = useState<string | null>(null);
  const { keep, controls } = useFilters();
  // RLS limits venue accounts to their own venue's requests.
  const reqs = useQuery({
    queryKey: ["venue_requests"],
    queryFn: async () => {
      const { data, error } = await supabase.from("venue_requests").select("id, venue_id, venue_name, user_email, status, notes, items, created_at").order("created_at", { ascending: false });
      if (error) throw error;
      return data as unknown as Req[];
    },
  });
  const list = (reqs.data ?? []).filter((r) => keep({ status: r.status, createdAt: r.created_at }));

  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <PageTitle title="Our requests" sub="Requests your venue has sent and where they're up to." />
      <div className="panel mb-6 grid gap-3 sm:grid-cols-3">{controls}</div>
      {reqs.isLoading && <p className="text-muted-foreground">Loading…</p>}
      {reqs.isError && <p className="panel text-destructive">Couldn't load requests. {(reqs.error as Error).message} <button className="underline" onClick={() => void reqs.refetch()}>Try again</button></p>}
      {reqs.isSuccess && list.length === 0 && <p className="text-muted-foreground">No requests match.</p>}
      <ul className="grid gap-3">
        {list.map((r) => (
          <li key={r.id} className="panel">
            <button className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)}>
              <div>
                <p className="font-display text-xl">{r.venue_name}</p>
                <p className="text-xs text-muted-foreground">{r.user_email} · {stamp(r.created_at)} · {r.items.length} item{r.items.length === 1 ? "" : "s"}</p>
              </div>
              <span className={`chip ${r.status === "submitted" ? "chip-on" : ""}`}>{statusLabel[r.status]}</span>
            </button>
            {open === r.id && (
              <div className="mt-4 border-t border-border pt-4">
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-muted-foreground"><th>Item</th><th>Type</th><th className="text-right">Qty</th></tr></thead>
                  <tbody>{r.items.map((i) => <tr key={i.kind + i.id} className="border-t border-border"><td className="py-1">{i.name}<div className="text-xs text-muted-foreground">{i.detail}</div></td><td>{kindLabel(i.kind)}</td><td className="text-right">{i.qty}</td></tr>)}</tbody>
                </table>
                {r.notes && <p className="mt-3 whitespace-pre-wrap text-sm"><span className="label">Notes: </span>{r.notes}</p>}
              </div>
            )}
          </li>
        ))}
      </ul>
    </main>
  );
}
