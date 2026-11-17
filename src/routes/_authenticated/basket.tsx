import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { normalize, useStore, useVenue, type State } from "@/lib/store";
import { getVenueBar, submitRequest } from "@/lib/venues.functions";
import type { BasketLine } from "@/lib/venue";
import { addLine, basketKey } from "@/lib/basket";
import { announceBarChange } from "@/lib/live";
import { can } from "@/lib/permissions";
import { parseScope, scopeParam } from "@/lib/inventory";
import { wineLabel } from "@/lib/wines";
import { menuOrder } from "@/lib/cocktails";

export const Route = createFileRoute("/_authenticated/basket")({
  head: () => meta("Basket", "Build a supply request for your venue and send it to the admin."),
  // Head office's chosen venue, the same address parameter as Stock: venue:<id>.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Basket,
});

const newKey = () => crypto.randomUUID();
const note = (text: string) => <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">{text}</p></main>;

function Basket() {
  const { role } = Route.useRouteContext();
  if (!can(role, "submitRequests")) return note("Your role can view menus but can't submit requests.");
  return can(role, "anyVenue") ? <HeadOfficeBasket /> : <StaffBasket />;
}

/** Staff: their own venue's basket, from the bar they already have. */
function StaffBasket() {
  const s = useStore();
  const venue = useVenue();
  if (!venue) return note("Your account isn't linked to a venue yet. Ask the admin to add you.");
  return <BasketView state={s} venueName={venue.name} />;
}

/** Head office has no venue: it picks one and sends the request on its behalf (recorded under the sender's email, the same approval flow). The lists are exactly what that
 *  venue's staff can ask for, from the server (getVenueBar with the venue); the basket is kept per venue. */
function HeadOfficeBasket() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues: all } = usePickerData(true);
  // Only active venues can take a request (submit_venue_request refuses the rest), so inactive ones aren't offered.
  const venues = all.filter((v) => v.active !== false);
  const scope = parseScope(search.venue);
  const venueId = scope.kind === "venue" ? scope.id : null;
  const barFn = useServerFn(getVenueBar);
  const bar = useQuery({ queryKey: ["venueView", venueId], enabled: !!venueId, queryFn: () => barFn({ data: { venueId: venueId! } }) });
  const name = bar.data?.venue?.name ?? venues.find((v) => v.id === venueId)?.name ?? "";
  return (
    <>
      <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-5 pt-10">
        <p className="text-sm text-muted-foreground">Send a supply request on a venue's behalf. It goes to that venue's queue under your email.</p>
        <VenuePicker value={scope} onChange={(v) => void navigate({ search: { venue: scopeParam(v) } })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />
      </div>
      {!venueId ? note("Choose a single venue above: a request is for one venue.")
        : bar.isLoading ? note("Loading the venue's menus…")
        : bar.isError ? <main className="mx-auto max-w-3xl px-5 py-10"><p className="panel text-destructive">Couldn't load this venue. {(bar.error as Error).message} <button className="underline" onClick={() => void bar.refetch()}>Try again</button></p></main>
        : bar.data?.state ? <BasketView key={venueId} state={normalize(bar.data.state)} venueName={name} venueId={venueId} />
        : note("That venue wasn't found. Choose another.")}
    </>
  );
}

function BasketView({ state: s, venueName, venueId }: { state: State; venueName: string; venueId?: string }) {
  const { user } = Route.useRouteContext();
  const send = useServerFn(submitRequest);
  const storeKey = basketKey(user.id, venueId);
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
  useEffect(() => { if (loaded) try { localStorage.setItem(storeKey, JSON.stringify({ lines, notes, key: key.current })); } catch {} }, [lines, notes, loaded, storeKey]);

  const add = (kind: BasketLine["kind"], id: string) => { setDone(null); setLines((ls) => addLine(ls, kind, id)); };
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
      await send({ data: { lines, notes, clientKey: key.current, ...(venueId ? { venueId } : {}) } });
      // Only clear once the request is safely saved.
      key.current = newKey();
      setLines([]); setNotes("");
      setDone(new Date().toLocaleString());
      void announceBarChange();
      toast.success(venueId ? `Request sent for ${venueName}` : "Request sent to the admin");
    } catch (e) { toast.error("Request not sent — your basket is kept", { description: (e as Error).message }); }
    finally { setSending(false); }
  };

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Basket" sub={`Supply request for ${venueName}. Nothing is paid here — ${venueId ? "the venue's reviewers and head office see it in Venue requests." : "the admin receives your list."}`}>
        <span className="chip">{done ? "Submitted" : lines.length ? "Draft" : "Empty"}</span>
      </PageTitle>
      {done && <div className="panel mb-6 border-primary"><p className="font-display text-xl text-primary">Request submitted</p><p className="text-sm text-muted-foreground">Sent {done}. Track it on <Link to="/requests" search={venueId ? { venue: `venue:${venueId}` } : {}} className="underline">Requests</Link>.</p></div>}
      <section className="panel mb-6">
        <h2 className="font-display text-2xl">{venueId ? `Basket for ${venueName}` : "Your basket"} {lines.length > 0 && <span className="text-base text-muted-foreground">· draft, not sent yet</span>}</h2>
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
          <h2 className="font-display text-2xl">{venueId ? `Drinks on ${venueName}'s menu` : "Drinks on your menu"}</h2>
          <ul className="mt-3 divide-y divide-border">
            {menuOrder(s.cocktails, s.sections).map((c) => <li key={c.id} className="flex items-center justify-between py-2"><span>{c.name} <span className="text-xs text-muted-foreground">{c.section}</span></span><button className="chip" aria-label={`Add ${c.name}`} onClick={() => add("cocktail", c.id)}>+ Add</button></li>)}
          </ul>
        </section>
        <section className="panel">
          <h2 className="font-display text-2xl">Bottles & mixers</h2>
          <ul className="mt-3 divide-y divide-border">
            {s.ingredients.map((i) => <li key={i.name} className="flex items-center justify-between py-2"><span>{i.name} <span className="text-xs text-muted-foreground">{i.category}</span></span><button className="chip" aria-label={`Add ${i.name}`} onClick={() => add("ingredient", i.name)}>+ Add</button></li>)}
          </ul>
        </section>
        {s.wines.some((w) => !w.elsewhere) && <section className="panel">
          <h2 className="font-display text-2xl">Wines</h2>
          <ul className="mt-3 divide-y divide-border">
            {s.wines.filter((w) => !w.elsewhere).map((w) => <li key={w.id} className="flex items-center justify-between py-2"><span>{wineLabel(w)} <span className="text-xs text-muted-foreground">{w.section}</span></span><button className="chip" aria-label={`Add ${wineLabel(w)}`} onClick={() => add("wine", w.id)}>+ Add</button></li>)}
          </ul>
        </section>}
      </div>
    </main>
  );
}
