import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { addVenueIngredient, addVenueIngredientDirect, requestStockItem } from "@/lib/inventory.functions";
import { requestItemProblem } from "@/lib/inventory";

export type RequestTarget = { id: string; name: string; product?: string | null | undefined; unit?: string | null | undefined };

/** Asks for a new item at a venue, or, started from an item's row (`existing`), for that item's quantity. A quantity above 0 is required and the person confirms before anything is sent. An approver adding a new item adds it at once (the database decides); everyone else files a request. A failed send keeps what was typed. */
export function RequestItemDialog({ open, onOpenChange, venueId, venueName, existing, approver, initialName, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; venueId: string; venueName: string; existing?: RequestTarget | null | undefined; approver: boolean; initialName?: string | undefined; onDone: () => void }) {
  const addFn = useServerFn(addVenueIngredient);
  const directFn = useServerFn(addVenueIngredientDirect);
  const requestFn = useServerFn(requestStockItem);
  const [f, setF] = useState({ name: "", category: "", product: "", unit: "", quantity: "", note: "" });
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A fresh form each time the dialog opens; closing after a failure keeps nothing hidden because the user chose to close.
  useEffect(() => { if (open) { setF({ name: initialName ?? "", category: "", product: "", unit: "", quantity: "", note: "" }); setConfirming(false); setError(""); } }, [open, existing?.id, initialName]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  const direct = approver && !existing;
  const blank = f.quantity.trim() === "";
  const qty = Number(f.quantity);
  const problem = requestItemProblem({ existing: !!existing, direct, name: f.name, quantity: f.quantity });
  const what = existing ? `Change ${existing.name} to ${qty}` : `${direct ? "Add" : "Request"} ${f.name.trim()}${direct && blank ? ", not counted yet" : ` at ${qty}`}`;

  const send = async () => {
    setBusy(true); setError("");
    try {
      const extra = { venueId, category: f.category.trim() || null, product: f.product.trim() || null, unit: f.unit.trim() || null, note: f.note.trim() || null };
      if (existing) {
        await requestFn({ data: { venueId, name: existing.name, venueIngredientId: existing.id, quantity: qty, note: extra.note } });
        toast.success("Request sent", { description: `${existing.name} is waiting for approval.` });
      } else {
        if (direct) await directFn({ data: { ...extra, name: f.name.trim(), quantity: blank ? null : qty } });
        const r = direct ? { status: "approved" } : await addFn({ data: { ...extra, name: f.name.trim(), quantity: qty } });
        toast.success(r.status === "approved" ? "Item added" : "Request sent", { description: r.status === "approved" ? `${f.name.trim()} is now on ${venueName}'s list.` : `${f.name.trim()} is waiting for approval.` });
      }
      onDone();
      onOpenChange(false);
    } catch (e) {
      setError((e as Error).message); setConfirming(false);
      toast.error("Not sent", { description: (e as Error).message });
    } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">{existing ? `Request a change to ${existing.name}` : direct ? "Add item" : "Request item"}</DialogTitle>
          <DialogDescription>{venueName}. {existing ? "A manager or supervisor approves the new quantity." : direct ? "It goes on the list now, with your email on the history. Leave the quantity blank to add it as Not counted." : "A manager or supervisor approves it before it joins the list."}</DialogDescription>
        </DialogHeader>
        {confirming ? (
          <div className="space-y-4">
            <p className="panel text-sm">{what}{existing ? "?" : f.unit.trim() ? ` (${f.unit.trim()})?` : "?"}{f.note.trim() && <span className="mt-1 block text-xs text-muted-foreground">{f.note.trim()}</span>}</p>
            <div className="flex justify-end gap-2">
              <button className="btn-ghost" disabled={busy} onClick={() => setConfirming(false)}>Back</button>
              <button className="btn" disabled={busy} onClick={send}>{busy ? "Sending…" : direct ? "Confirm and add" : "Confirm request"}</button>
            </div>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (!problem) setConfirming(true); }}>
            {!existing && <label className="block"><span className="label">Name</span><input className="field mt-1 w-full" value={f.name} onChange={set("name")} maxLength={200} autoFocus={!initialName} /></label>}
            {!existing && <div className="grid grid-cols-2 gap-3">
              <label className="block"><span className="label">Category</span><input className="field mt-1 w-full" value={f.category} onChange={set("category")} /></label>
              <label className="block"><span className="label">Unit</span><input className="field mt-1 w-full" placeholder="e.g. 70cl" value={f.unit} onChange={set("unit")} maxLength={50} /></label>
            </div>}
            {!existing && <label className="block"><span className="label">Product (optional)</span><input className="field mt-1 w-full" value={f.product} onChange={set("product")} /></label>}
            <label className="block"><span className="label">{existing ? "New quantity" : direct ? "Quantity (optional)" : "Quantity"}</span><input className="field mt-1 w-full" type="number" min={0} step="any" inputMode="decimal" value={f.quantity} onChange={set("quantity")} autoFocus={!!existing || !!initialName} /></label>
            <label className="block"><span className="label">Note (optional)</span><textarea className="field mt-1 w-full" rows={2} value={f.note} onChange={set("note")} maxLength={1000} /></label>
            {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={() => onOpenChange(false)}>Cancel</button>
              <button type="submit" className="btn" disabled={!!problem} title={problem}>Continue</button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
