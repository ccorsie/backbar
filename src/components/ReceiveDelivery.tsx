import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { receivePurchaseOrder } from "@/lib/purchasing.functions";
import { dash, isOrderConflict } from "@/lib/purchasing";
import type { OrderDetail, OrderLine } from "@/lib/purchasing.server";
import { money, useStore } from "@/lib/store";

/** Receive delivery for a sent or part-received order. Each line starts at what is still due; the person changes it (short, missing = 0, or over: allowed, with a warning)
 *  and types an invoice price only where it differs from the expected one. One Confirm sends everything in one transaction. The client key is made once each time the
 *  dialog opens and kept across retries of the same submit, so a retry after a lost reply can't receive twice. A conflict closes the dialog and the page reloads the order. */
export function ReceiveDelivery({ open, onOpenChange, detail, showCosts, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; detail: OrderDetail; showCosts: boolean; onDone: (conflict: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Receive delivery</DialogTitle>
          <DialogDescription>{detail.order.supplierName} · {detail.order.venueName}. Each line starts at what is still due: change it to what arrived (0 if missing).</DialogDescription>
        </DialogHeader>
        {/* Mounted only while open, so each opening starts fresh with a new client key. */}
        {open && <ReceiveForm detail={detail} showCosts={showCosts} onDone={(c) => { onOpenChange(false); onDone(c); }} />}
      </DialogContent>
    </Dialog>
  );
}

type Entry = { qty: string; price: string };
const qtyError = (v: string) => { const n = Number(v); return v.trim() !== "" && Number.isInteger(n) && n >= 0 ? "" : "Enter a whole number, 0 or more."; };
const priceError = (v: string) => { const n = Number(v); return v.trim() === "" || (Number.isFinite(n) && n >= 0) ? "" : "Enter a price, 0 or more, or leave it blank."; };
/** The invoice price to send: only when typed and different from the expected price. */
export const changedPrice = (typed: string, expected: number | null): number | null => {
  if (typed.trim() === "") return null;
  const n = Number(typed);
  return Number.isFinite(n) && n !== expected ? n : null;
};

function ReceiveForm({ detail, showCosts, onDone }: { detail: OrderDetail; showCosts: boolean; onDone: (conflict: boolean) => void }) {
  const s = useStore();
  const receiveFn = useServerFn(receivePurchaseOrder);
  const [clientKey] = useState(() => crypto.randomUUID());
  const [entries, setEntries] = useState<Record<string, Entry>>(() => Object.fromEntries(detail.lines.map((l) => [l.id, { qty: String(l.outstanding), price: "" }])));
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const set = (id: string, k: keyof Entry, v: string) => setEntries((p) => ({ ...p, [id]: { ...p[id]!, [k]: v } }));

  const invalid = detail.lines.some((l) => qtyError(entries[l.id]!.qty) || priceError(entries[l.id]!.price));
  // A line goes in when something arrived, a price was typed, or something was still due (so a short or missing line is recorded). Fully received lines left at 0 are skipped.
  const sent = detail.lines
    .map((l) => ({ l, qty: Number(entries[l.id]!.qty), price: showCosts ? changedPrice(entries[l.id]!.price, l.expectedPrice) : null }))
    .filter(({ l, qty, price }) => qty > 0 || price !== null || l.outstanding > 0);
  const nothing = !sent.some((x) => x.qty > 0);

  const confirm = async () => {
    setBusy(true); setError("");
    try {
      await receiveFn({ data: { orderId: detail.order.id, version: detail.order.version, clientKey, note: note.trim() || null, lines: sent.map(({ l, qty, price }) => ({ orderLineId: l.id, qty, price })) } });
      toast.success("Delivery received", { description: "Stock and prices are updated." });
      onDone(false);
    } catch (e) {
      if (isOrderConflict(e)) {
        toast.error("This order changed", { description: (e as Error).message });
        onDone(true);
        return;
      }
      // Keep what was typed and the same client key, so Confirm can simply be pressed again.
      setError((e as Error).message);
    } finally { setBusy(false); }
  };

  return (
    <div className="space-y-4">
      <ul className="space-y-3">
        {detail.lines.map((l) => <ReceiveLine key={l.id} l={l} e={entries[l.id]!} showCosts={showCosts} money={(n) => money(n, s)} set={(k, v) => set(l.id, k, v)} disabled={busy} />)}
      </ul>
      <label className="block text-sm">
        <span className="label">Note (optional)</span>
        <textarea className="field mt-1 w-full" maxLength={1000} value={note} disabled={busy} onChange={(e) => setNote(e.target.value)} placeholder="Delivery note number, anything damaged…" />
      </label>
      {nothing && !invalid && <p className="text-sm text-muted-foreground">Nothing is entered as received. If the rest isn't coming, close the order instead.</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error} Your entries are kept; press Confirm again to retry.</p>}
      <div className="flex justify-end gap-2">
        <button className="btn" disabled={busy || invalid || nothing} onClick={() => void confirm()}>{busy ? "Confirming…" : "Confirm delivery"}</button>
      </div>
    </div>
  );
}

function ReceiveLine({ l, e, showCosts, money, set, disabled }: { l: OrderLine; e: Entry; showCosts: boolean; money: (n: number | null) => string; set: (k: keyof Entry, v: string) => void; disabled: boolean }) {
  const qty = Number(e.qty);
  const over = qtyError(e.qty) === "" && qty > l.outstanding;
  const unitChanged = (l.unit ?? "") !== (l.itemUnit ?? "");
  return (
    <li className="border-t border-border pt-3 text-sm">
      <p>{l.name}{l.product && <span className="text-muted-foreground"> · {l.product}</span>} <span className="text-xs text-muted-foreground">· code {dash(l.itemCode)}</span></p>
      <p className="text-xs text-muted-foreground">Ordered {l.qtyOrdered}{l.unit ? ` × ${l.unit}` : ""} · received so far {l.qtyReceived} · due {l.outstanding}</p>
      {unitChanged && <p className="text-xs text-destructive" role="note">Ordered in {l.unit ?? "no unit"}; this item is now counted in {l.itemUnit ?? "no unit"}. Enter what arrived in {l.unit ?? "the ordered unit"}.</p>}
      <div className="mt-2 flex flex-wrap items-start gap-3">
        <label className="block">
          <span className="text-xs text-muted-foreground">Received{l.unit ? ` (× ${l.unit})` : ""}</span>
          <input type="number" min={0} step={1} inputMode="numeric" className="field block w-24 py-1" aria-label={`Received of ${l.name}`} value={e.qty} disabled={disabled} onChange={(x) => set("qty", x.target.value)} />
        </label>
        {showCosts && (
          <label className="block">
            <span className="text-xs text-muted-foreground">Invoice price, if different</span>
            <input type="number" min={0} step="any" inputMode="decimal" className="field block w-32 py-1" aria-label={`Invoice price of ${l.name}`} placeholder={l.expectedPrice === null ? "no price" : money(l.expectedPrice)} value={e.price} disabled={disabled} onChange={(x) => set("price", x.target.value)} />
          </label>
        )}
      </div>
      {qtyError(e.qty) && <p className="text-xs text-destructive" role="alert">{qtyError(e.qty)}</p>}
      {priceError(e.price) && <p className="text-xs text-destructive" role="alert">{priceError(e.price)}</p>}
      {over && <p className="text-xs text-primary" role="note">More than due ({l.outstanding}). It will be recorded as received.</p>}
      {qtyError(e.qty) === "" && qty === 0 && l.outstanding > 0 && <p className="text-xs text-muted-foreground">Recorded as missing.</p>}
    </li>
  );
}
