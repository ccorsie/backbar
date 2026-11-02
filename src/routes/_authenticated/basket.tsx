import { createFileRoute, Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { useStore, useVenue } from "@/lib/store";
import { submitRequest } from "@/lib/venues.functions";
import type { BasketLine } from "@/lib/venue";
import { announceBarChange } from "@/lib/live";
import { can } from "@/lib/permissions";
import { wineLabel } from "@/lib/wines";

export const Route = createFileRoute("/_authenticated/basket")({
  head: () => meta("Basket", "Build a supply request for your venue and send it to the admin."),
  component: Basket,
});

const newKey = () => crypto.randomUUID();

function Basket() {
  const { user, isAdmin, role } = Route.useRouteContext();
  const s = useStore();
  const venue = useVenue();
  const send = useServerFn(submitRequest);
  const storeKey = `backbar-basket-${user.id}`;
  const [lines, setLines] = useState<BasketLine[]>([]);
  const [notes, setNotes] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const key = useRef(newKey());

  useEffect(() => {
    try { const d = JSON.parse(localStorage.getItem(storeKey) || "{}"); setLines(d.lines ?? []); setNotes(d.notes ?? ""); if (d.key) key.current = d.key; } catch {}
    setLoaded(true);
  }, [storeKey]);
  useEffect(() => { if (loaded) localStorage.setItem(storeKey, JSON.stringify({ lines, notes, key: key.current })); }, [lines, notes, loaded, storeKey]);

  if (isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Baskets are for venue accounts. See <Link to="/requests" className="text-primary underline">Venue requests</Link>.</p></main>;
  if (!venue) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;
  if (!can(role, "submitRequests")) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your role can view menus but can't submit requests.</p></main>;

  const add = (kind: BasketLine["kind"], id: string) => { setDone(null); setLines((ls) => ls.some((l) => l.kind === kind && l.id === id) ? ls.map((l) => l.kind === kind && l.id === id ? { ...l, qty: l.qty + 1 } : l) : [...ls, { kind, id, qty: 1 }]); };
  const setQty = (l: BasketLine, qty: number) => setLines((ls) => ls.map((x) => x === l ? { ...x, qty: Math.max(1, Math.min(999, qty || 1)) } : x));
  const nameOf = (l: BasketLine) => {
    if (l.kind === "cocktail") return s.cocktails.find((c) => c.id === l.id)?.name ?? "No longer on menu";
    if (l.kind === "wine") { const w = s.wines.find((x) => x.id === l.id); return w ? wineLabel(w) : "No longer on menu"; }
    return l.id;
  };

  const submit = async () => {
    if (sending || !lines.length) return;
    setSending(true);
    try {
      await send({ data: { lines, notes, clientKey: key.current } });
      // Only clear once the request is safely saved.
      key.current = newKey();
      setLines([]); setNotes("");
      setDone(new Date().toLocaleString());
      void announceBarChange();
      toast.success("Request sent to the admin");
    } catch (e) { toast.error("Request not sent — your basket is kept", { description: (e as Error).message }); }
    finally { setSending(false); }
  };

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Basket" sub={`Supply request for ${venue.name}. Nothing is paid here — the admin receives your list.`}>
        <span className="chip">{done ? "Submitted" : lines.length ? "Draft" : "Empty"}</span>
      </PageTitle>
      {done && <div className="panel mb-6 border-primary"><p className="font-display text-xl text-primary">Request submitted</p><p className="text-sm text-muted-foreground">Sent {done}. Track it on <Link to="/requests" className="underline">Requests</Link>.</p></div>}
      <section className="panel mb-6">
        <h2 className="font-display text-2xl">Your basket {lines.length > 0 && <span className="text-base text-muted-foreground">· draft, not sent yet</span>}</h2>
        {lines.length === 0 ? <p className="mt-2 text-muted-foreground">Add drinks or bottles from below.</p> : (
          <ul className="mt-3 divide-y divide-border">
            {lines.map((l) => (
              <li key={l.kind + l.id} className="flex items-center justify-between gap-3 py-2">
                <div><p>{nameOf(l)}</p><p className="text-xs text-muted-foreground">{l.kind === "cocktail" ? "Cocktail (batch)" : l.kind === "wine" ? "Wine" : "Bottle / mixer"}</p></div>
                <div className="flex items-center gap-2">
                  <button className="chip" aria-label="Fewer" onClick={() => setQty(l, l.qty - 1)}>−</button>
                  <input className="field w-16 text-center" type="number" min={1} max={999} value={l.qty} aria-label="Quantity" onChange={(e) => setQty(l, +e.target.value)} />
                  <button className="chip" aria-label="More" onClick={() => setQty(l, l.qty + 1)}>+</button>
                  <button className="text-muted-foreground hover:text-primary" onClick={() => setLines((ls) => ls.filter((x) => x !== l))}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <label className="mt-4 block"><span className="label">Notes (optional)</span>
          <textarea className="field mt-1 w-full" rows={3} maxLength={2000} placeholder="e.g. Needed by Friday, event for 80 guests" value={notes} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <button className="btn mt-4" disabled={!lines.length || sending} onClick={submit}>{sending ? "Sending…" : "Submit request"}</button>
      </section>
      <div className="grid gap-6 md:grid-cols-2">
        <section className="panel">
          <h2 className="font-display text-2xl">Drinks on your menu</h2>
          <ul className="mt-3 divide-y divide-border">
            {s.cocktails.map((c) => <li key={c.id} className="flex items-center justify-between py-2"><span>{c.name} <span className="text-xs text-muted-foreground">{c.section}</span></span><button className="chip" onClick={() => add("cocktail", c.id)}>+ Add</button></li>)}
          </ul>
        </section>
        <section className="panel">
          <h2 className="font-display text-2xl">Bottles & mixers</h2>
          <ul className="mt-3 divide-y divide-border">
            {s.ingredients.map((i) => <li key={i.name} className="flex items-center justify-between py-2"><span>{i.name} <span className="text-xs text-muted-foreground">{i.category}</span></span><button className="chip" onClick={() => add("ingredient", i.name)}>+ Add</button></li>)}
          </ul>
        </section>
        {s.wines.length > 0 && <section className="panel">
          <h2 className="font-display text-2xl">Wines</h2>
          <ul className="mt-3 divide-y divide-border">
            {s.wines.map((w) => <li key={w.id} className="flex items-center justify-between py-2"><span>{wineLabel(w)} <span className="text-xs text-muted-foreground">{w.section}</span></span><button className="chip" onClick={() => add("wine", w.id)}>+ Add</button></li>)}
          </ul>
        </section>}
      </div>
    </main>
  );
}
