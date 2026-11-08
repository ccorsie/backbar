import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { StockHistory } from "@/components/StockHistory";
import { PendingRequests } from "@/components/PendingRequests";
import { RequestItemDialog, type RequestTarget } from "@/components/RequestItemDialog";
import { meta } from "@/lib/meta";
import { adjustStock, getCatalogue, getOverview, setStockMinimum } from "@/lib/inventory.functions";
import { getOnOrder, setStockPar } from "@/lib/purchasing.functions";
import { byIngredient, isConflict, parseScope, scopeParam, summarise, type CatalogueRow, type OverviewRow, type OverviewTotals, type VenueScope } from "@/lib/inventory";
import { scopeLabel, venueRowsOf } from "@/lib/venue-picker";
import { loadBar, money, useStore, useVenue } from "@/lib/store";
import { inventoryChanged } from "@/lib/live";
import { can } from "@/lib/permissions";
import { addToSavedBasket } from "@/lib/basket";
import { STOCK_STATUSES, stockStatus, stockStatusLabel, stockValue, type StockStatus } from "@/lib/stock";

export const Route = createFileRoute("/_authenticated/stock")({
  head: () => meta("Stock", "What's in stock, running low and out of stock at each venue."),
  // The venue scope: all, org:<id> or venue:<id>. A bare venue id (Home's old links) still means that venue.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Stock,
});

const tone: Record<StockStatus, string> = { in: "text-muted-foreground", low: "text-primary", out: "text-destructive", uncounted: "text-muted-foreground" };
type CatalogueRowV = CatalogueRow & { status: StockStatus };
const qtyLine = (t: OverviewTotals) => (t.quantities.length ? t.quantities.map((u) => `${u.qty}${u.unit ? ` × ${u.unit}` : ""}`).join(" + ") : "Not counted");
const SHOW = 200;
const rowValue = (r: CatalogueRow) => stockValue({ qty: r.qty, unit: r.unit ?? undefined }, r.price ?? r.referencePrice);

function Stock() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin) has no venue: it works at any venue through the dropdown.
  const headOffice = can(role, "anyVenue");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const requested = parseScope(search.venue);
  // Staff see their own venue only; the server limits them to it whatever is asked.
  const scope: VenueScope | null = headOffice ? requested : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const choose = (s: VenueScope) => void navigate({ search: { venue: scopeParam(s) } });

  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);

  if (!scope) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;
  const label = headOffice ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Stock" sub={label}>
        {headOffice && <VenuePicker value={scope} onChange={choose} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
      </PageTitle>
      {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
      <PendingRequests key={scopeParam(scope)} scope={scope} canReview={can(role, "reviewStockItems")} />
      {scope.kind === "venue"
        ? <VenueStockTable venueId={scope.id} venueName={headOffice ? venues.find((v) => v.id === scope.id)?.name ?? "this venue" : myVenue?.name ?? "your venue"} />
        : <Overview scope={scope} onPick={choose} />}
    </main>
  );
}

// ---- All Venues, or one brand ----
function Overview({ scope, onPick }: { scope: VenueScope; onPick: (s: VenueScope) => void }) {
  const { role } = Route.useRouteContext();
  const s = useStore();
  const showCosts = can(role, "seeStockPrices");
  const overviewFn = useServerFn(getOverview);
  const q = useQuery({ queryKey: ["inventory", "overview", scopeParam(scope)], queryFn: () => overviewFn({ data: { scope: scopeParam(scope) } }) });
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<"" | "low" | "out">("");
  const [more, setMore] = useState(SHOW);
  const rows: OverviewRow[] = q.data?.rows ?? [];
  const totals = useMemo(() => summarise(rows), [rows]);
  const perVenue = useMemo(() => venueRowsOf(rows), [rows]);
  const holdings = useMemo(() => byIngredient(rows, scope), [rows, scope]);
  const shown = holdings.filter((h) => (!text || h.name.toLowerCase().includes(text.toLowerCase())) && (filter === "" || (filter === "low" ? h.totals.low > 0 : h.totals.outOfStock > 0)));

  if (q.isLoading) return <p className="panel text-muted-foreground">Loading stock…</p>;
  if (q.isError) return <p className="panel text-destructive">Couldn't load stock. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  if (!rows.length) return <p className="panel text-muted-foreground">Nothing is on a stock list here yet.</p>;
  const card = (title: string, value: string | number, on?: boolean, click?: () => void, hint?: string) => {
    const inner = <><p className="label">{title}</p><p className="mt-1 font-display text-2xl text-primary">{value}</p>{hint && <p className="text-xs text-muted-foreground">{hint}</p>}</>;
    return click ? <button key={title} className={`panel p-4 text-left ${on ? "border-primary" : ""}`} aria-pressed={on} onClick={click}>{inner}</button> : <div key={title} className="panel p-4">{inner}</div>;
  };
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">Choose a single venue to change quantities, minimums or pars.</p>
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {card("Ingredients", holdings.length, undefined, undefined, `${totals.items} on lists`)}
        {card("Running low", totals.low, filter === "low", () => { setFilter(filter === "low" ? "" : "low"); setMore(SHOW); })}
        {card("Out of stock", totals.outOfStock, filter === "out", () => { setFilter(filter === "out" ? "" : "out"); setMore(SHOW); })}
        {card("Not counted", totals.notCounted, undefined, undefined, "never added as 0")}
      </div>
      <p className="mb-6 text-sm text-muted-foreground">Counted: {qtyLine(totals)}{showCosts && <> · {totals.value === null ? "no value yet" : `worth ${money(totals.value, s)}`}{totals.unpriced > 0 && ` (${totals.unpriced} counted without a price)`}</>}</p>

      <section className="panel mb-6 overflow-x-auto">
        <h2 className="label mb-2">Stock by venue</h2>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Venue</th><th className="font-normal">Brand</th><th className="font-normal">Items</th><th className="font-normal">Not counted</th><th className="font-normal">Low</th><th className="font-normal">Out</th>{showCosts && <th className="text-right font-normal">Value</th>}</tr></thead>
          <tbody>
            {perVenue.map((v) => (
              <tr key={v.venueId} className="border-t border-border">
                <td className="py-2 pr-3"><button className="text-left text-primary hover:underline" onClick={() => onPick({ kind: "venue", id: v.venueId })}>{v.venueName}</button></td>
                <td className="pr-3 text-muted-foreground">{v.organisationName}</td>
                <td className="pr-3">{v.totals.items}</td><td className="pr-3">{v.totals.notCounted}</td><td className="pr-3">{v.totals.low}</td><td className="pr-3">{v.totals.outOfStock}</td>
                {showCosts && <td className="text-right">{money(v.totals.value, s)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <input className="field mb-4 w-full" placeholder="Search ingredients…" aria-label="Search ingredients" value={text} onChange={(e) => { setText(e.target.value); setMore(SHOW); }} />
      {shown.length === 0 && <p className="text-muted-foreground">No ingredients match.</p>}
      <section className="panel overflow-x-auto">
        <h2 className="label mb-2">Every ingredient, with each venue holding it</h2>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Ingredient</th><th className="font-normal">Total counted</th><th className="font-normal">Venues</th></tr></thead>
          <tbody>
            {shown.slice(0, more).map((h) => (
              <tr key={h.key} className="border-t border-border align-top">
                <td className="py-2 pr-3">{h.name}<span className="block text-xs text-muted-foreground">{h.category ?? "Other"}{h.organisations.length > 1 || scope.kind === "all" ? ` · ${h.organisations.map((o) => o.name).join(", ")}` : ""}</span></td>
                <td className="whitespace-nowrap pr-3">{qtyLine(h.totals)}</td>
                <td className="py-2">
                  <div className="flex flex-wrap gap-1">
                    {h.venues.map((v) => (
                      <button key={v.rowId} className={`chip ${v.low || v.qty === 0 ? "chip-on" : ""}`} title={`${v.organisationName}${v.product ? ` · ${v.product}` : ""}`} onClick={() => onPick({ kind: "venue", id: v.venueId })}>
                        {v.venueName}: {v.qty === null ? "Not counted" : `${v.qty}${v.unit ? ` × ${v.unit}` : ""}`}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {shown.length > more && <button className="btn-ghost mt-3" onClick={() => setMore(more + SHOW)}>Show more ({shown.length - more} left)</button>}
      </section>
    </>
  );
}

// ---- One venue ----
function VenueStockTable({ venueId, venueName }: { venueId: string; venueName: string }) {
  const { role, user } = Route.useRouteContext();
  const s = useStore();
  const qc = useQueryClient();
  const showCosts = can(role, "seeStockPrices"), editor = can(role, "editStock"), approver = can(role, "reviewStockItems"), buyer = can(role, "placeOrders");
  // The basket: staff send for their own venue; head office keeps one basket per venue and sends it for this one.
  const headOffice = can(role, "anyVenue");
  const basket = can(role, "submitRequests");
  const navigate = Route.useNavigate();
  const toBasket = (r: CatalogueRowV) => {
    const n = addToSavedBasket(user.id, "ingredient", r.name, headOffice ? venueId : undefined);
    toast.success(`${r.name} added to basket`, { description: n > 1 ? `${n} in your basket${headOffice ? ` for ${venueName}` : ""}.` : headOffice ? `For ${venueName}.` : undefined, action: { label: "View basket", onClick: () => void navigate({ to: "/basket", search: headOffice ? { venue: `venue:${venueId}` } : {} }) } });
  };
  // Every saved change: re-read here, tell other screens (Ingredients shows the same status), and for venue staff refresh what their recipes can make.
  const synced = () => { inventoryChanged(qc); if (!headOffice) void loadBar(false); };
  const catalogueFn = useServerFn(getCatalogue), adjustFn = useServerFn(adjustStock), minimumFn = useServerFn(setStockMinimum), parFn = useServerFn(setStockPar), onOrderFn = useServerFn(getOnOrder);
  const key = ["inventory", "catalogue", venueId];
  const catalogue = useQuery({ queryKey: key, queryFn: () => catalogueFn({ data: { venueId } }) });
  // What is still due on sent and part-received orders. Only for those who see orders: the server refuses Bartenders and Viewers.
  const onOrder = useQuery({ queryKey: ["purchasing", "onOrder", venueId], enabled: buyer, queryFn: () => onOrderFn({ data: { venueId } }) });
  const [status, setStatus] = useState<StockStatus | "">("");
  const [q, setQ] = useState("");
  const [qd, setQd] = useState<Record<string, string>>({}), [md, setMd] = useState<Record<string, string>>({}), [pd, setPd] = useState<Record<string, string>>({});
  const [state, setState] = useState<Record<string, "saving" | "saved" | string>>({});
  const [history, setHistory] = useState<{ id: string; name: string } | null>(null);
  const [dialog, setDialog] = useState<{ existing: RequestTarget | null } | null>(null);

  const rows: CatalogueRowV[] = useMemo(() => (catalogue.data ?? []).filter((r) => !r.removedAt).map((r) => ({ ...r, status: stockStatus(r.qty, r.minQty ?? undefined) })).sort((a, b) => (a.category ?? "Other").localeCompare(b.category ?? "Other") || a.name.localeCompare(b.name)), [catalogue.data]);
  const count = (st: StockStatus) => rows.filter((r) => r.status === st).length;
  const shown = rows.filter((r) => (!status || r.status === status) && [r.name, r.product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase())));
  const groups = shown.reduce<Record<string, CatalogueRowV[]>>((g, r) => ((g[r.category || "Other"] ??= []).push(r), g), {});
  let total = 0, unpriced = 0;
  for (const r of rows) { if (r.qty === null) continue; const v = rowValue(r); if (v === null) unpriced++; else total += v; }
  const asOf = rows.map((r) => r.countedAt).filter((d): d is string => !!d).sort().pop()?.slice(0, 10);

  const mark = (id: string, v: string | null) => setState((p) => { const n = { ...p }; if (v === null) delete n[id]; else n[id] = v; return n; });
  const patch = (id: string, f: (r: CatalogueRow) => CatalogueRow) => qc.setQueryData<CatalogueRow[]>(key, (old) => old?.map((r) => (r.id === id ? f(r) : r)));
  const failed = (id: string, what: string, e: unknown, typed?: string) => {
    if (isConflict(e)) {
      // Someone else got there first: say so, drop what was typed and show the current number.
      toast.error("Quantity changed by someone else", { description: `${(e as Error).message}${typed ? ` You had typed ${typed}; enter it again if it is still right.` : ""}` });
      setQd((p) => { const n = { ...p }; delete n[id]; return n; });
      mark(id, null);
      void qc.invalidateQueries({ queryKey: ["inventory"] });
    } else {
      // Keep what was typed so it can be retried.
      toast.error(`${what} not saved`, { description: (e as Error).message });
      mark(id, (e as Error).message);
    }
  };
  const saveQty = async (r: CatalogueRowV, v: string) => {
    const n = Number(v);
    if (v.trim() === "" || !Number.isFinite(n) || n < 0) { mark(r.id, "Enter a number, 0 or more."); return; }
    if (n === r.qty) { setQd((p) => { const m = { ...p }; delete m[r.id]; return m; }); mark(r.id, null); return; }
    mark(r.id, "saving");
    try {
      await adjustFn({ data: { venueIngredientId: r.id, qty: n, reason: "count", expected: r.qty, checkExpected: true } });
      patch(r.id, (x) => ({ ...x, qty: n, countedAt: new Date().toISOString() }));
      setQd((p) => { const m = { ...p }; delete m[r.id]; return m; });
      mark(r.id, "saved");
      toast.success(`${r.name} set to ${n}`, { description: `Now ${stockStatusLabel[stockStatus(n, r.minQty ?? undefined)].toLowerCase()}.` });
      synced();
      setTimeout(() => setState((p) => (p[r.id] === "saved" ? (({ [r.id]: _x, ...rest }) => rest)(p) : p)), 2500);
    } catch (e) { failed(r.id, "Quantity", e, v.trim()); }
  };
  const saveMin = async (r: CatalogueRowV, v: string) => {
    const min = v.trim() === "" ? null : Number(v);
    if (min !== null && (!Number.isFinite(min) || min < 0)) { mark("m" + r.id, "Enter a number, 0 or more."); return; }
    if (min === r.minQty) { setMd((p) => { const m = { ...p }; delete m[r.id]; return m; }); mark("m" + r.id, null); return; }
    mark("m" + r.id, "saving");
    try {
      await minimumFn({ data: { venueIngredientId: r.id, min } });
      patch(r.id, (x) => ({ ...x, minQty: min }));
      setMd((p) => { const m = { ...p }; delete m[r.id]; return m; });
      mark("m" + r.id, "saved");
      toast.success(`Minimum saved for ${r.name}`);
      synced();
    } catch (e) { failed("m" + r.id, "Minimum", e); }
  };
  // Par: what a suggested order fills up to. Blank clears it; the server refuses one below the minimum and says so.
  const savePar = async (r: CatalogueRowV, v: string) => {
    const par = v.trim() === "" ? null : Number(v);
    if (par !== null && (!Number.isFinite(par) || par < 0)) { mark("p" + r.id, "Enter a number, 0 or more."); return; }
    if (par === r.parQty) { setPd((p) => { const m = { ...p }; delete m[r.id]; return m; }); mark("p" + r.id, null); return; }
    mark("p" + r.id, "saving");
    try {
      await parFn({ data: { venueIngredientId: r.id, par } });
      patch(r.id, (x) => ({ ...x, parQty: par }));
      setPd((p) => { const m = { ...p }; delete m[r.id]; return m; });
      mark("p" + r.id, "saved");
      toast.success(`Par saved for ${r.name}`);
      synced();
      void qc.invalidateQueries({ queryKey: ["purchasing"] });
    } catch (e) { failed("p" + r.id, "Par", e); }
  };
  const due = (r: CatalogueRow) => { const n = onOrder.data?.[r.id]; return n ? <>{n}{r.unit && <span className="text-xs text-muted-foreground"> × {r.unit}</span>}</> : "—"; };
  const note = (id: string) => { const v = state[id]; return v && v !== "saving" && v !== "saved" ? <span className="block text-xs text-destructive" role="alert">{v}</span> : v === "saving" ? <span className="block text-xs text-muted-foreground">Saving…</span> : v === "saved" ? <span className="block text-xs text-primary">Saved</span> : null; };

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{!catalogue.data ? "" : asOf ? `Counted ${asOf}` : "Item list only, not counted yet"}{showCosts && catalogue.data && total > 0 && ` · worth ${money(total, s)}${unpriced ? ` (${unpriced} counted without a price)` : ""}`}</p>
        {/* A User Admin counts stock but never adds catalogue items: the Super Admin or the venue adds them. */}
        {(approver || !headOffice) && <button className="btn" onClick={() => setDialog({ existing: null })}>{approver ? "Add item" : "Request item"}</button>}
      </div>
      {catalogue.isLoading && <p className="panel text-muted-foreground">Loading stock…</p>}
      {catalogue.isError && <p className="panel text-destructive">Couldn't load this venue's stock. {(catalogue.error as Error).message} <button className="underline" onClick={() => void catalogue.refetch()}>Try again</button></p>}
      {catalogue.data && rows.length === 0 && <p className="panel text-muted-foreground">{venueName} doesn't have a stock list yet.{approver ? " Add the first item above." : headOffice ? " The Super Admin or the venue's Venue Manager adds items." : " Request an item above."}</p>}
      {rows.length > 0 && <>
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {STOCK_STATUSES.map((st) => (
            <button key={st} className={`panel p-4 text-left ${status === st ? "border-primary" : ""}`} aria-pressed={status === st} onClick={() => setStatus(status === st ? "" : st)}>
              <p className="label">{stockStatusLabel[st]}</p>
              <p className="mt-1 font-display text-2xl text-primary">{count(st)}</p>
            </button>
          ))}
        </div>
        <input className="field mb-6 w-full" placeholder="Search stock…" aria-label="Search stock" value={q} onChange={(e) => setQ(e.target.value)} />
        {shown.length === 0 && <p className="text-muted-foreground">No items match.</p>}
        <div className="space-y-6">
          {Object.entries(groups).map(([cat, items]) => (
            <section key={cat} className="panel overflow-x-auto">
              <h2 className="label mb-2">{cat}</h2>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 font-normal">Item</th><th className="font-normal">Quantity</th><th className="font-normal">Status</th><th className="font-normal">Minimum</th><th className="font-normal">Par</th>{buyer && <th className="font-normal">On order</th>}{showCosts && <th className="text-right font-normal">Value</th>}<th />
                </tr></thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={r.id} className="border-t border-border align-top">
                      <td className="py-2 pr-3">{r.name}{r.product && <span className="block text-xs text-muted-foreground">{r.product}</span>}</td>
                      <td className="whitespace-nowrap py-2 pr-3">
                        {editor
                          ? <><input type="number" min={0} step="any" inputMode="decimal" className="field w-20 py-1" aria-label={`Quantity for ${r.name}`} placeholder="—" value={qd[r.id] ?? (r.qty ?? "")} onChange={(e) => setQd((p) => ({ ...p, [r.id]: e.target.value }))} onBlur={(e) => qd[r.id] !== undefined && void saveQty(r, e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />{r.unit && <span className="text-xs text-muted-foreground"> × {r.unit}</span>}{note(r.id)}</>
                          : <>{r.qty ?? "—"}{r.unit && <span className="text-xs text-muted-foreground"> × {r.unit}</span>}</>}
                      </td>
                      <td className={`py-2 pr-3 ${tone[r.status]}`}>{stockStatusLabel[r.status]}</td>
                      <td className="py-2 pr-3">
                        {editor
                          ? <><input type="number" min={0} step="any" inputMode="decimal" className="field w-20 py-1" aria-label={`Minimum for ${r.name}`} placeholder="none" value={md[r.id] ?? (r.minQty ?? "")} onChange={(e) => setMd((p) => ({ ...p, [r.id]: e.target.value }))} onBlur={(e) => md[r.id] !== undefined && void saveMin(r, e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />{note("m" + r.id)}</>
                          : r.minQty ?? "—"}
                      </td>
                      <td className="py-2 pr-3">
                        {editor
                          ? <><input type="number" min={0} step="any" inputMode="decimal" className="field w-20 py-1" aria-label={`Par for ${r.name}`} placeholder="none" value={pd[r.id] ?? (r.parQty ?? "")} onChange={(e) => setPd((p) => ({ ...p, [r.id]: e.target.value }))} onBlur={(e) => pd[r.id] !== undefined && void savePar(r, e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />{note("p" + r.id)}</>
                          : r.parQty ?? "—"}
                      </td>
                      {buyer && <td className="whitespace-nowrap py-2 pr-3">{onOrder.isError ? <span className="text-xs text-destructive" title={(onOrder.error as Error).message}>Couldn't load</span> : due(r)}</td>}
                      {showCosts && <td className="py-2 text-right">{money(rowValue(r), s)}</td>}
                      <td className="whitespace-nowrap py-2 pl-3 text-right">
                        {basket && <button className="btn-ghost mr-1 py-1" aria-label={`Add ${r.name} to basket`} onClick={() => toBasket(r)}>+ Basket</button>}
                        {!editor && <button className="btn-ghost mr-1 py-1" onClick={() => setDialog({ existing: { id: r.id, name: r.name, product: r.product, unit: r.unit } })}>Request change</button>}
                        <button className="btn-ghost py-1" onClick={() => setHistory({ id: r.id, name: r.name })}>History</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </>}
      <StockHistory item={history} onClose={() => setHistory(null)} />
      <RequestItemDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} venueId={venueId} venueName={venueName} existing={dialog?.existing} approver={approver} onDone={synced} />
    </>
  );
}
