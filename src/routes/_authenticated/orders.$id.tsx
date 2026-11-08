import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { dateLabel, EXPECTED_PAST_MESSAGE, ExpectedDateField, expectedInPast, LateBadge } from "@/components/ExpectedDate";
import { PurchasingGate, when } from "@/components/PurchasingGate";
import { CopyPrint, draftInput, draftReady, draftText, OrderLines, OrderPrint, SupplierDetails, type DraftLine } from "@/components/OrderLines";
import { ReceiveDelivery } from "@/components/ReceiveDelivery";
import { meta } from "@/lib/meta";
import { cancelPurchaseOrder, closePurchaseOrder, getOrder, getSuppliers, sendPurchaseOrder, setOrderLines } from "@/lib/purchasing.functions";
import { londonDate } from "@/lib/compliance";
import { dash, isLate, isOrderConflict, lineValue, orderStatusLabel, tomorrowLondon } from "@/lib/purchasing";
import type { OrderDetail } from "@/lib/purchasing.server";
import { money, useStore } from "@/lib/store";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/orders/$id")({
  head: () => meta("Order", "One order to a supplier: its lines, deliveries and status."),
  component: Order,
});

function Order() {
  const { role } = Route.useRouteContext();
  return <PurchasingGate role={role}><OrderPage /></PurchasingGate>;
}

function OrderPage() {
  const { id } = Route.useParams();
  const { role } = Route.useRouteContext();
  const headOffice = can(role, "anyVenue");
  const orderFn = useServerFn(getOrder);
  const q = useQuery({ queryKey: ["purchasing", "order", id], queryFn: () => orderFn({ data: { orderId: id } }) });
  const back = <Link to="/orders" search={headOffice && q.data ? { venue: `venue:${q.data.order.venueId}` } : {}} className="text-sm text-muted-foreground hover:text-primary print:hidden">← Orders</Link>;

  if (q.isLoading) return <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">{back}<p className="panel mt-6 text-muted-foreground">Loading order…</p></main>;
  if (q.isError) return <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">{back}<p className="panel mt-6 text-destructive">Couldn't load this order. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p></main>;
  if (!q.data) return <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">{back}<p className="panel mt-6 text-muted-foreground">This order doesn't exist, or it belongs to another venue.</p></main>;
  // Keyed by version: after any save or a conflict reload, the page starts again from what is stored.
  return <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">{back}<OrderView key={`${id}:${q.data.order.version}`} detail={q.data} /></main>;
}

function OrderView({ detail }: { detail: OrderDetail }) {
  const { role } = Route.useRouteContext();
  const s = useStore();
  const qc = useQueryClient();
  const showCosts = can(role, "seeStockPrices");
  const { order } = detail;
  const linesFn = useServerFn(setOrderLines), sendFn = useServerFn(sendPurchaseOrder), cancelFn = useServerFn(cancelPurchaseOrder), closeFn = useServerFn(closePurchaseOrder), suppliersFn = useServerFn(getSuppliers);
  // The supplier's own phone, email and website (the order carries only its name).
  const suppliersQ = useQuery({ queryKey: ["purchasing", "suppliers", "org-of", order.venueId], queryFn: () => suppliersFn({ data: { venueId: order.venueId } }) });
  const supplier = suppliersQ.data?.find((x) => x.id === order.supplierId) ?? { name: order.supplierName };
  const draft = order.status === "draft";
  const [lines, setLines] = useState<DraftLine[]>(() => detail.lines.map((l) => ({
    venueIngredientId: l.venueIngredientId, name: l.name, product: l.product, unit: l.unit, itemCode: l.itemCode, price: l.expectedPrice,
    qty: String(l.qtyOrdered), requestLineIds: l.requestLineIds, requestedBy: l.requestedBy,
  })));
  const [busy, setBusy] = useState("");
  const [expected, setExpected] = useState(() => tomorrowLondon());
  const [confirming, setConfirming] = useState<"" | "cancel" | "close">("");
  const [receiving, setReceiving] = useState(false);
  const reload = () => qc.invalidateQueries({ queryKey: ["purchasing"] });

  /** Runs a sequence of order writes. A conflict says so and reloads the order (the page then starts again from what is stored). Any other error keeps what was typed,
   *  unless an earlier write in the sequence already succeeded (Mark as sent saves the lines first): the stored version has moved on, so the order is reloaded at it,
   *  with the server's error still shown, and the next write uses the new version instead of failing as a false conflict. */
  const run = async (what: string, done: string, f: (wrote: () => void) => Promise<unknown>) => {
    setBusy(what);
    let written = false;
    try {
      await f(() => { written = true; });
      toast.success(done);
      setConfirming("");
      await reload();
    } catch (e) {
      if (isOrderConflict(e)) { toast.error("This order changed", { description: (e as Error).message }); await reload(); }
      else {
        toast.error(`${what} failed`, { description: `${(e as Error).message}${written ? " The lines were saved; the order has been reloaded." : ""}` });
        if (written) await reload();
      }
    } finally { setBusy(""); }
  };
  const saveLines = () => linesFn({ data: { orderId: order.id, version: order.version, lines: draftInput(lines) } });
  const save = () => run("Save", "Draft saved", saveLines);
  const send = () => {
    // Checked before the lines are saved, so a past date saves nothing and sends nothing.
    if (expectedInPast(expected)) { toast.error("Not sent", { description: EXPECTED_PAST_MESSAGE }); return Promise.resolve(); }
    return sendNow();
  };
  const sendNow = () => run("Send", "Order marked as sent", async (wrote) => {
    const version = await saveLines();
    wrote();
    await sendFn({ data: { orderId: order.id, version, expectedDate: expected || null } });
  });
  const cancel = () => run("Cancel", "Order cancelled", () => cancelFn({ data: { orderId: order.id, version: order.version } }));
  const close = () => run("Close", "Order closed: the rest isn't coming", () => closeFn({ data: { orderId: order.id, version: order.version } }));

  const received = detail.lines.some((l) => l.qtyReceived > 0);
  const canCancel = draft || (order.status === "sent" && !received);
  const canReceive = order.status === "sent" || order.status === "part_received";
  const text = { supplierName: order.supplierName, accountNumber: detail.venueSupplier?.accountNumber, venueName: order.venueName, lines: draft ? draftText(lines) : detail.lines };
  const names = new Map(detail.lines.map((l) => [l.id, l]));
  const history = [
    `Started by ${order.createdByEmail}, ${when(order.createdAt)}`,
    order.sentByEmail && `Sent by ${order.sentByEmail}, ${when(order.sentAt)}`,
    order.closedByEmail && `Closed by ${order.closedByEmail}, ${when(order.closedAt)}`,
  ].filter(Boolean).join(" · ");

  return (
    <>
      <div className="space-y-6 print:hidden">
        <PageTitle title={order.supplierName || "Order"} sub={`${order.venueName} · ${orderStatusLabel[order.status]}`} />
        <p className="-mt-6 text-sm text-muted-foreground">{history}</p>
        {order.expectedDate && <p className="text-sm">Expected {dateLabel(order.expectedDate)}{isLate(order, londonDate()) && <> <LateBadge /></>}</p>}
        {order.notes?.trim() && <p className="text-sm">Note: {order.notes}</p>}
        <SupplierDetails supplier={supplier} account={detail.venueSupplier} />

        {draft
          ? <OrderLines venueId={order.venueId} supplierId={order.supplierId} lines={lines} onChange={setLines} showCosts={showCosts} disabled={!!busy} />
          : (
            <section className="panel overflow-x-auto">
              <h2 className="label mb-2">Lines</h2>
              {detail.lines.length === 0 ? <p className="text-sm text-muted-foreground">This order has no lines.</p> : (
                <table className="w-full text-sm">
                  <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Item</th><th className="font-normal">Ordered</th><th className="font-normal">Received</th><th className="font-normal">Due</th>{showCosts && <th className="text-right font-normal">Expected</th>}</tr></thead>
                  <tbody>
                    {detail.lines.map((l) => (
                      <tr key={l.id} className="border-t border-border align-top">
                        <td className="py-2 pr-3">{l.name}{l.product && <span className="block text-xs text-muted-foreground">{l.product}</span>}<span className="block text-xs text-muted-foreground">Code {dash(l.itemCode)}</span>{l.requestedBy.length > 0 && <span className="block text-xs text-primary">Requested by {l.requestedBy.join(", ")}</span>}</td>
                        <td className="whitespace-nowrap py-2 pr-3">{l.qtyOrdered}{l.unit && <span className="text-xs text-muted-foreground"> × {l.unit}</span>}</td>
                        <td className="py-2 pr-3">{l.qtyReceived}{l.qtyReceived > l.qtyOrdered && <span className="block text-xs text-primary">over</span>}</td>
                        <td className="py-2 pr-3">{l.outstanding}</td>
                        {showCosts && <td className="whitespace-nowrap py-2 text-right">{money(lineValue(l.qtyOrdered, l.unit, l.expectedPrice), s)}<span className="block text-xs text-muted-foreground">{l.expectedPrice === null ? "no price" : `${money(l.expectedPrice, s)} each`}</span></td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {showCosts && detail.lines.length > 0 && <p className="mt-3 text-sm">Expected total: <strong>{money(order.value, s)}</strong>{order.unpriced > 0 && <span className="text-muted-foreground"> ({order.unpriced} without a price, not counted)</span>}</p>}
            </section>
          )}

        <div className="flex flex-wrap items-end justify-between gap-3">
          <CopyPrint order={text} />
          <div className="flex flex-wrap items-end gap-2">
            {draft && <ExpectedDateField value={expected} onChange={setExpected} disabled={!!busy} />}
            {draft && <button className="btn-ghost" disabled={!draftReady(lines) || !!busy} onClick={() => void save()}>{busy === "Save" ? "Saving…" : "Save draft"}</button>}
            {draft && <button className="btn" disabled={!draftReady(lines) || !lines.length || !!busy} onClick={() => void send()}>{busy === "Send" ? "Sending…" : "Mark as sent"}</button>}
            {canReceive && <button className="btn" disabled={!!busy} onClick={() => setReceiving(true)}>Receive delivery</button>}
            {canCancel && confirming !== "cancel" && <button className="btn-ghost" disabled={!!busy} onClick={() => setConfirming("cancel")}>Cancel order</button>}
            {order.status === "part_received" && confirming !== "close" && <button className="btn-ghost" disabled={!!busy} onClick={() => setConfirming("close")}>Close order</button>}
          </div>
        </div>
        {confirming === "cancel" && (
          <div className="panel flex flex-wrap items-center justify-between gap-3 border-destructive" role="alertdialog" aria-label="Cancel this order?">
            <p className="text-sm">Cancel this order?{order.status === "sent" && " Tell the supplier too: Back Bar doesn't contact them."} Any requested lines go back to the next order.</p>
            <div className="flex gap-2"><button className="btn-ghost" onClick={() => setConfirming("")}>Keep it</button><button className="btn" disabled={!!busy} onClick={() => void cancel()}>{busy === "Cancel" ? "Cancelling…" : "Yes, cancel order"}</button></div>
          </div>
        )}
        {confirming === "close" && (
          <div className="panel flex flex-wrap items-center justify-between gap-3" role="alertdialog" aria-label="Close this order?">
            <p className="text-sm">Close this order? The rest isn't coming: it becomes Received and nothing more can be received on it.</p>
            <div className="flex gap-2"><button className="btn-ghost" onClick={() => setConfirming("")}>Keep it open</button><button className="btn" disabled={!!busy} onClick={() => void close()}>{busy === "Close" ? "Closing…" : "Yes, close order"}</button></div>
          </div>
        )}
        {!draft && <p className="text-xs text-muted-foreground">{order.status === "sent" || order.status === "part_received" ? "Sent orders can't be edited, only received or cancelled (while nothing is received)." : ""}</p>}

        {detail.receipts.length > 0 && (
          <section className="panel">
            <h2 className="label mb-2">Deliveries</h2>
            <ul className="space-y-3 text-sm">
              {detail.receipts.map((r) => (
                <li key={r.id} className="border-t border-border pt-2">
                  <p className="text-xs text-muted-foreground">Received by {r.receivedByEmail}, {when(r.receivedAt)}{r.note?.trim() && ` · ${r.note}`}</p>
                  <ul className="mt-1">
                    {r.lines.map((g) => {
                      const l = names.get(g.orderLineId);
                      return <li key={g.orderLineId}>{l?.name ?? "Item"}: {g.qtyReceived}{l?.unit ? ` × ${l.unit}` : ""}{g.qtyReceived === 0 && " (missing)"}{showCosts && g.invoicePrice !== null && <span className="text-muted-foreground"> at {money(g.invoicePrice, s)} each</span>}</li>;
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <OrderPrint order={text} status={orderStatusLabel[order.status]} date={order.sentAt ?? order.createdAt} />
      {canReceive && <ReceiveDelivery open={receiving} onOpenChange={setReceiving} detail={detail} showCosts={showCosts} onDone={() => void reload()} />}
    </>
  );
}
