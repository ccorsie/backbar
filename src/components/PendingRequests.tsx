import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { getPendingRequests, reviewStockItem } from "@/lib/inventory.functions";
import { scopeParam, type VenueScope } from "@/lib/inventory";
import { inventoryChanged } from "@/lib/live";

/** Pending stock requests in scope. Approvers can amend the number, approve or reject (with a reason); everyone else just sees the status of what's waiting. Shows nothing when there are none. A failed review keeps what was typed. */
export function PendingRequests({ scope, canReview }: { scope: VenueScope; canReview: boolean }) {
  const qc = useQueryClient();
  const listFn = useServerFn(getPendingRequests);
  const reviewFn = useServerFn(reviewStockItem);
  const key = scopeParam(scope);
  const list = useQuery({ queryKey: ["inventory", "pending", key], queryFn: () => listFn({ data: { scope: key } }) });
  const [qtys, setQtys] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const review = async (id: string, name: string, approve: boolean, original: number) => {
    const typed = qtys[id];
    const q = typed === undefined || typed.trim() === "" ? original : Number(typed);
    if (approve && (!Number.isFinite(q) || q <= 0)) { toast.error("Enter a quantity above 0 first."); return; }
    setBusy(id);
    try {
      await reviewFn({ data: { requestId: id, approve, ...(approve && q !== original ? { quantity: q } : {}), ...(!approve && reasons[id]?.trim() ? { reason: reasons[id]!.trim() } : {}) } });
      toast.success(approve ? `Approved ${name}${q !== original ? ` at ${q}` : ""}` : `Rejected ${name}`);
      setRejecting(null);
      inventoryChanged(qc);
    } catch (e) {
      toast.error(approve ? "Not approved" : "Not rejected", { description: (e as Error).message });
      void qc.invalidateQueries({ queryKey: ["inventory", "pending"] });
    } finally { setBusy(null); }
  };

  if (list.isLoading) return <section className="panel mb-6 text-muted-foreground">Loading requests…</section>;
  if (list.isError) return <section className="panel mb-6 text-destructive">Couldn't load requests. {(list.error as Error).message} <button className="underline" onClick={() => void list.refetch()}>Try again</button></section>;
  const rows = list.data ?? [];
  if (!rows.length) return null;
  const showVenue = scope.kind !== "venue";
  return (
    <section className="panel mb-6" aria-label="Pending requests">
      <h2 className="label mb-2">Pending requests ({rows.length})</h2>
      <ul className="divide-y divide-border">
        {rows.map((r) => {
          const name = r.name ?? "Item";
          return (
            <li key={r.id} className="flex flex-col gap-2 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="break-words"><span className="font-medium">{name}</span>{r.kind === "quantity" ? <span className="text-muted-foreground"> · new quantity {r.quantity}{r.unit ? ` × ${r.unit}` : ""}</span> : <span className="text-muted-foreground"> · new item, quantity {r.quantity}{r.unit ? ` × ${r.unit}` : ""}</span>}</p>
                <p className="break-words text-xs text-muted-foreground">{showVenue && `${r.venueName} · `}{r.requesterEmail}{r.category && ` · ${r.category}`}{r.product && ` · ${r.product}`}</p>
                {r.note && <p className="break-words text-xs">{r.note}</p>}
                {!canReview && <p className="text-xs text-muted-foreground">Waiting for a manager or supervisor.</p>}
              </div>
              {canReview && (
                <div className="flex flex-wrap items-center gap-2">
                  <input type="number" min={0} step="any" className="field w-24 py-1" aria-label={`Quantity for ${name}`} value={qtys[r.id] ?? String(r.quantity)} onChange={(e) => setQtys((p) => ({ ...p, [r.id]: e.target.value }))} />
                  <button className="btn py-1" disabled={busy === r.id} onClick={() => review(r.id, name, true, r.quantity)}>{busy === r.id ? "Saving…" : "Approve"}</button>
                  {rejecting === r.id ? (
                    <>
                      <input className="field w-40 py-1" placeholder="Reason (optional)" aria-label={`Reason for rejecting ${name}`} value={reasons[r.id] ?? ""} onChange={(e) => setReasons((p) => ({ ...p, [r.id]: e.target.value }))} />
                      <button className="btn-ghost py-1" disabled={busy === r.id} onClick={() => review(r.id, name, false, r.quantity)}>Confirm reject</button>
                      <button className="btn-ghost py-1" onClick={() => setRejecting(null)}>Cancel</button>
                    </>
                  ) : <button className="btn-ghost py-1" disabled={busy === r.id} onClick={() => setRejecting(r.id)}>Reject</button>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
