import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { getOnOrder, getSuggestions } from "@/lib/purchasing.functions";
import { dash, lineValue, orderAsText, orderTotals, type OrderLineInput, type OrderText, type SuggestedLine, type SuggestItem } from "@/lib/purchasing";
import { money, useStore } from "@/lib/store";

// The order editor shared by New order and a draft order, plus the supplier details panel and Copy / Print, which every order page uses.
// Quantities are whole units of the item's stock unit (packs for a pack item), as the database requires.

/** One line being edited. qty is what was typed; requestLineIds are the approved request lines this line fills (Ruling 23). */
export type DraftLine = {
  venueIngredientId: string; name: string; product: string | null; unit: string | null; itemCode: string | null; price: number | null;
  qty: string; requestLineIds: string[]; requestedBy: string[];
};

export const draftFromSuggestion = (s: SuggestedLine): DraftLine => ({
  venueIngredientId: s.venueIngredientId, name: s.name, product: s.product, unit: s.unit, itemCode: s.itemCode, price: s.price,
  qty: String(s.qty), requestLineIds: s.requestLines.map((r) => r.id), requestedBy: s.requestedBy,
});

/** What is wrong with a typed quantity, or "" when it is a whole number above 0. */
export const qtyProblem = (v: string): string => {
  const n = Number(v);
  return v.trim() !== "" && Number.isInteger(n) && n >= 1 ? "" : "Enter a whole number, 1 or more.";
};
export const draftReady = (lines: readonly DraftLine[]) => lines.every((l) => !qtyProblem(l.qty));
export const draftInput = (lines: readonly DraftLine[]): OrderLineInput[] => lines.map((l) => ({ venueIngredientId: l.venueIngredientId, qty: Number(l.qty), requestLineIds: l.requestLineIds }));
export const draftText = (lines: readonly DraftLine[]) => lines.map((l) => ({ itemCode: l.itemCode, product: l.product, name: l.name, qtyOrdered: Number(l.qty) || 0, unit: l.unit }));

export const NO_ITEMS = "This supplier has no items on this venue's list. Link them on the Ingredients page.";
const unitOf = (u: string | null) => (u ? ` × ${u}` : "");
const stockLine = (i: SuggestItem | undefined, onOrder: number | undefined) => {
  if (!i) return null;
  const parts = [i.qty === null ? "Not counted" : `In stock ${i.qty}`, `min ${i.minQty ?? "—"}`, `par ${i.parQty ?? "—"}`];
  if (onOrder) parts.push(`${onOrder} on order`);
  return parts.join(" · ");
};

/** Edits a draft's lines for one supplier at one venue. The parent keeps the lines; while they are null (a new order) they start as every suggestion once suggestions load.
 *  Suggestions not on the order, and approved request lines for items already on it, are offered to add; any other active item from the supplier can be added by name. */
export function OrderLines({ venueId, supplierId, lines, onChange, showCosts, disabled }: { venueId: string; supplierId: string; lines: DraftLine[] | null; onChange: (lines: DraftLine[]) => void; showCosts: boolean; disabled?: boolean }) {
  const s = useStore();
  const suggestFn = useServerFn(getSuggestions);
  const q = useQuery({ queryKey: ["purchasing", "suggestions", venueId, supplierId], queryFn: () => suggestFn({ data: { venueId, supplierId } }) });
  const onOrderFn = useServerFn(getOnOrder);
  // What is still due on sent orders, for every item (suggestions only carry it for suggested items).
  const onOrderQ = useQuery({ queryKey: ["purchasing", "onOrder", venueId], queryFn: () => onOrderFn({ data: { venueId } }) });
  const [find, setFind] = useState("");

  useEffect(() => { if (lines === null && q.data) onChange(q.data.lines.map(draftFromSuggestion)); }, [lines, q.data, onChange]);

  const items = useMemo(() => new Map((q.data?.items ?? []).map((i) => [i.venueIngredientId, i])), [q.data]);
  const onOrder = useMemo(() => new Map(Object.entries(onOrderQ.data ?? {})), [onOrderQ.data]);
  const current = lines ?? [];
  const onIt = new Set(current.map((l) => l.venueIngredientId));
  const offers = (q.data?.lines ?? []).filter((sg) => !onIt.has(sg.venueIngredientId));
  // Approved request lines for an item already on the order, not yet linked to it.
  const extraRequests = (q.data?.lines ?? []).flatMap((sg) => {
    const l = current.find((x) => x.venueIngredientId === sg.venueIngredientId);
    const free = l ? sg.requestLines.filter((r) => !l.requestLineIds.includes(r.id)) : [];
    return free.length ? [{ sg, free }] : [];
  });
  const matches = find.trim() ? (q.data?.items ?? []).filter((i) => !onIt.has(i.venueIngredientId) && [i.name, i.product ?? "", i.itemCode ?? ""].some((x) => x.toLowerCase().includes(find.trim().toLowerCase()))).slice(0, 20) : [];
  // The supplier supplies none of this venue's active items: there is nothing to add until items are linked to it.
  const noItems = !!q.data && q.data.items.length === 0;
  const totals = orderTotals(current.map((l) => ({ qty: Number(l.qty) || 0, unit: l.unit, price: l.price })));

  const set = (vi: string, f: (l: DraftLine) => DraftLine) => onChange(current.map((l) => (l.venueIngredientId === vi ? f(l) : l)));
  const add = (l: DraftLine) => onChange([...current, l]);
  const addItem = (i: SuggestItem) => { add({ venueIngredientId: i.venueIngredientId, name: i.name, product: i.product, unit: i.unit, itemCode: i.itemCode, price: i.price, qty: "1", requestLineIds: [], requestedBy: [] }); setFind(""); };
  const addRequests = (sg: SuggestedLine, free: SuggestedLine["requestLines"]) => set(sg.venueIngredientId, (l) => ({
    ...l, qty: String((Number(l.qty) || 0) + free.reduce((n, r) => n + r.qty, 0)),
    requestLineIds: [...l.requestLineIds, ...free.map((r) => r.id)], requestedBy: [...new Set([...l.requestedBy, ...free.map((r) => r.requesterEmail)])],
  }));

  if (q.isLoading) return <p className="panel text-muted-foreground">Loading suggestions…</p>;
  if (q.isError) return <p className="panel text-destructive">Couldn't load this supplier's items. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  return (
    <div className="space-y-6">
      <section className="panel overflow-x-auto">
        <h2 className="label mb-2">On this order</h2>
        {current.length === 0
          ? <p className="text-sm text-muted-foreground">{noItems ? NO_ITEMS : "No lines yet. Nothing from this supplier is below its minimum or requested; add items below."}</p>
          : (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Item</th><th className="font-normal">Quantity</th>{showCosts && <th className="text-right font-normal">Expected</th>}<th /></tr></thead>
              <tbody>
                {current.map((l) => {
                  const problem = qtyProblem(l.qty);
                  return (
                    <tr key={l.venueIngredientId} className="border-t border-border align-top">
                      <td className="py-2 pr-3">
                        {l.name}{l.product && <span className="block text-xs text-muted-foreground">{l.product}</span>}
                        <span className="block text-xs text-muted-foreground">{["Code " + dash(l.itemCode), stockLine(items.get(l.venueIngredientId), onOrder.get(l.venueIngredientId))].filter(Boolean).join(" · ")}</span>
                        {l.requestedBy.length > 0 && <span className="block text-xs text-primary">Requested by {l.requestedBy.join(", ")}</span>}
                      </td>
                      <td className="whitespace-nowrap py-2 pr-3">
                        <input type="number" min={1} step={1} inputMode="numeric" className="field w-20 py-1" aria-label={`Quantity of ${l.name}`} disabled={disabled} value={l.qty} onChange={(e) => set(l.venueIngredientId, (x) => ({ ...x, qty: e.target.value }))} />
                        {l.unit && <span className="text-xs text-muted-foreground"> × {l.unit}</span>}
                        {problem && <span className="block text-xs text-destructive" role="alert">{problem}</span>}
                      </td>
                      {showCosts && <td className="whitespace-nowrap py-2 pr-3 text-right">{money(lineValue(Number(l.qty) || 0, l.unit, l.price), s)}<span className="block text-xs text-muted-foreground">{l.price === null ? "no price" : `${money(l.price, s)} each`}</span></td>}
                      <td className="py-2 text-right"><button className="btn-ghost py-1" disabled={disabled} onClick={() => onChange(current.filter((x) => x.venueIngredientId !== l.venueIngredientId))} aria-label={`Remove ${l.name}`}>Remove</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        {showCosts && current.length > 0 && <p className="mt-3 text-sm">Expected total: <strong>{money(totals.value, s)}</strong>{totals.unpriced > 0 && <span className="text-muted-foreground"> ({totals.unpriced} {totals.unpriced === 1 ? "line" : "lines"} without a price, not counted)</span>}</p>}
      </section>

      {(offers.length > 0 || extraRequests.length > 0) && (
        <section className="panel">
          <h2 className="label mb-2">Suggested, not on this order</h2>
          <ul className="space-y-2 text-sm">
            {offers.map((sg) => (
              <li key={sg.venueIngredientId} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <span>{sg.name}{sg.product && <span className="text-muted-foreground"> · {sg.product}</span>} — {sg.qty}{unitOf(sg.unit)}
                  {sg.requestedBy.length > 0 && <span className="block text-xs text-primary">Requested by {sg.requestedBy.join(", ")}</span>}
                </span>
                <button className="btn-ghost py-1" disabled={disabled} onClick={() => add(draftFromSuggestion(sg))}>Add</button>
              </li>
            ))}
            {extraRequests.map(({ sg, free }) => (
              <li key={`r-${sg.venueIngredientId}`} className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
                <span>{sg.name}: {free.reduce((n, r) => n + r.qty, 0)} more{unitOf(sg.unit)}<span className="block text-xs text-primary">Requested by {[...new Set(free.map((r) => r.requesterEmail))].join(", ")}</span></span>
                <button className="btn-ghost py-1" disabled={disabled} onClick={() => addRequests(sg, free)}>Add to line</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!noItems && (
      <section className="panel">
        <h2 className="label mb-2">Add another item from this supplier</h2>
        <input className="field w-full" placeholder="Find by name, product or code…" aria-label="Find an item to add" disabled={disabled} value={find} onChange={(e) => setFind(e.target.value)} />
        {find.trim() && matches.length === 0 && <p className="mt-2 text-sm text-muted-foreground">No other item from this supplier matches.</p>}
        {matches.length > 0 && (
          <ul className="mt-2 space-y-1 text-sm">
            {matches.map((i) => (
              <li key={i.venueIngredientId} className="flex flex-wrap items-center justify-between gap-2">
                <span>{i.name}{i.product && <span className="text-muted-foreground"> · {i.product}</span>}<span className="text-xs text-muted-foreground"> · {stockLine(i, onOrder.get(i.venueIngredientId))}</span></span>
                <button className="btn-ghost py-1" onClick={() => addItem(i)}>Add</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      )}
    </div>
  );
}

/** The venue's account details with a supplier and the supplier's own contact details. Blank fields show "—". */
export function SupplierDetails({ supplier, account }: { supplier: { name: string; phone?: string | null; email?: string | null; website?: string | null } | null; account: { accountNumber: string | null; contact: string | null; orderCutoff: string | null; deliveryDays: string | null; notes: string | null } | null }) {
  const row = (k: string, v: string | null | undefined) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd>{dash(v)}</dd></div>;
  return (
    <section className="panel">
      <h2 className="label mb-2">{supplier?.name ?? "Supplier"}</h2>
      <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {row("Account number", account?.accountNumber)}
        {row("Order cut-off", account?.orderCutoff)}
        {row("Delivery days", account?.deliveryDays)}
        {row("Contact", account?.contact)}
        {supplier && "phone" in supplier && row("Phone", supplier.phone)}
        {supplier && "email" in supplier && row("Email", supplier.email)}
        {supplier && "website" in supplier && row("Website", supplier.website)}
        {account?.notes?.trim() && row("Notes", account.notes)}
      </dl>
      {!account && <p className="mt-2 text-xs text-muted-foreground">This venue hasn't added its account details for this supplier yet (Suppliers page).</p>}
    </section>
  );
}

/** Copy order (plain text to the clipboard) and Print. When the clipboard isn't available (an insecure address, or refused), the text is shown to copy by hand. */
export function CopyPrint({ order }: { order: OrderText }) {
  const [manual, setManual] = useState(false);
  const text = orderAsText(order);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success("Order copied", { description: "Paste it into the supplier's portal or a message." });
    } catch {
      setManual(true);
      toast.error("Couldn't copy automatically", { description: "Select the text below and copy it." });
    }
  };
  return (
    <div className="print:hidden">
      <div className="flex flex-wrap gap-2">
        <button className="btn-ghost" disabled={!order.lines.length} onClick={() => void copy()}>Copy order</button>
        <button className="btn-ghost" disabled={!order.lines.length} onClick={() => window.print()}>Print</button>
      </div>
      {manual && <textarea readOnly className="field mt-3 h-40 w-full font-mono text-xs" aria-label="Order text" value={text} onFocus={(e) => e.currentTarget.select()} />}
    </div>
  );
}

/** The printed order: only this shows on paper (the page around it is print:hidden). No prices: it is the sheet for the supplier. */
export function OrderPrint({ order, status, date }: { order: OrderText; status?: string; date?: string | null }) {
  const account = order.accountNumber?.trim();
  return (
    <section className="hidden text-black print:block">
      <h1 className="text-2xl font-semibold">Order for {order.supplierName}</h1>
      {account && <p>Account number: {account}</p>}
      {order.venueName?.trim() && <p>From: {order.venueName}</p>}
      {(status || date) && <p>{[status, date ? new Date(date).toLocaleDateString("en-GB") : null].filter(Boolean).join(" · ")}</p>}
      <table className="mt-4 w-full border-collapse text-sm">
        <thead><tr className="text-left"><th className="border-b py-1">Item code</th><th className="border-b">Product</th><th className="border-b text-right">Quantity</th></tr></thead>
        <tbody>
          {order.lines.map((l, i) => (
            <tr key={i}><td className="border-b py-1 pr-3">{dash(l.itemCode)}</td><td className="border-b pr-3">{l.product?.trim() || l.name}</td><td className="border-b text-right">{l.qtyOrdered}{unitOf(l.unit?.trim() || null)}</td></tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
