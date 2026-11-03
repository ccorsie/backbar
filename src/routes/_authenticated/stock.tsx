import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { getCatalogue, setStockMinimum } from "@/lib/inventory.functions";
import { parseScope } from "@/lib/inventory";
import { money, useStore, useVenue } from "@/lib/store";
import { can } from "@/lib/permissions";
import { STOCK_STATUSES, stockStatusLabel, stockValue, venueStock, type StockRow, type StockStatus } from "@/lib/stock";

export const Route = createFileRoute("/_authenticated/stock")({
  head: () => meta("Stock", "What's in stock, running low and out of stock at each venue."),
  // Home links a Super Admin straight to one venue's list.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Stock,
});

const tone: Record<StockStatus, string> = { in: "text-muted-foreground", low: "text-primary", out: "text-destructive", uncounted: "text-muted-foreground" };

function Stock() {
  const { isAdmin, role } = Route.useRouteContext();
  const s = useStore();
  const myVenue = useVenue();
  const search = Route.useSearch();
  const qc = useQueryClient();
  // The venue search param: a bare venue id (Home's old links) or venue:<id>.
  const fromSearch = parseScope(search.venue);
  const [picked, setPicked] = useState(isAdmin && fromSearch.kind === "venue" ? fromSearch.id : "");
  const [status, setStatus] = useState<StockStatus | "">("");
  const [q, setQ] = useState("");
  const venues = useQuery({
    queryKey: ["venues"], enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, active, menus, public_token").is("deleted_at", null).order("name");
      if (error) throw error;
      return data;
    },
  });
  // Staff get their own list with the bar; the admin reads the picked venue's inventory records. (Task 6 rebuilds this page.)
  const venueId = picked || venues.data?.[0]?.id || "";
  const catalogueFn = useServerFn(getCatalogue);
  const minimumFn = useServerFn(setStockMinimum);
  const catalogue = useQuery({ queryKey: ["inventory", "catalogue", venueId], enabled: isAdmin && !!venueId, queryFn: () => catalogueFn({ data: { venueId } }) });
  const stock = isAdmin ? (catalogue.data ? venueStock(catalogue.data, { costs: true }) : null) : s.venueStock;
  const rows = stock?.rows ?? [];
  const count = (st: StockStatus) => rows.filter((r) => r.status === st).length;
  const shown = rows.filter((r) => (!status || r.status === status) && [r.name, r.product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase())));
  const groups = shown.reduce<Record<string, StockRow[]>>((g, r) => ((g[r.category] ??= []).push(r), g), {});
  const showCosts = can(role, "seeCosts");
  // Prices come on each row from the server: the venue's own, else the reference price.
  const total = rows.reduce((t, r) => t + (stockValue(r, r.price) ?? 0), 0);
  const setMin = async (name: string, v: string) => {
    const row = catalogue.data?.find((r) => r.name === name && !r.removedAt);
    if (!row) return;
    try {
      await minimumFn({ data: { venueIngredientId: row.id, min: v.trim() === "" || !Number.isFinite(+v) ? null : +v } });
      toast.success(`Minimum saved for ${name}`);
    } catch (e) { toast.error("Minimum not saved", { description: (e as Error).message }); }
    void qc.invalidateQueries({ queryKey: ["inventory"] });
  };

  if (!isAdmin && !myVenue) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Stock" sub={!stock ? "No stock list yet" : stock.asOf ? `Counted ${stock.asOf}${showCosts ? ` · worth ${money(total, s)}` : ""}` : "Item list only, not counted yet"}>
        {isAdmin && (
          <select className="field" aria-label="Venue" value={venueId} onChange={(e) => { setPicked(e.target.value); setStatus(""); }}>
            {venues.data?.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        )}
      </PageTitle>

      {isAdmin && catalogue.isLoading && <p className="panel text-muted-foreground">Loading stock…</p>}
      {isAdmin && catalogue.isError && <p className="panel text-destructive">Couldn't load this venue's stock. {(catalogue.error as Error).message}</p>}
      {!stock && !(isAdmin && (catalogue.isLoading || catalogue.isError)) && <p className="panel text-muted-foreground">{isAdmin ? "This venue doesn't have a stock list yet." : "Your venue doesn't have a stock list yet."}</p>}
      {stock && <>
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {STOCK_STATUSES.map((st) => (
            <button key={st} className={`panel p-4 text-left ${status === st ? "border-primary" : ""}`} onClick={() => setStatus(status === st ? "" : st)}>
              <p className="label">{stockStatusLabel[st]}</p>
              <p className="mt-1 font-display text-2xl text-primary">{count(st)}</p>
            </button>
          ))}
        </div>
        <input className="field mb-6 w-full" placeholder="Search stock…" value={q} onChange={(e) => setQ(e.target.value)} />
        {shown.length === 0 && <p className="text-muted-foreground">No items match.</p>}
        <div className="space-y-6">
          {Object.entries(groups).map(([cat, items]) => (
            <section key={cat} className="panel overflow-x-auto">
              <h2 className="label mb-2">{cat}</h2>
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground">
                  <th className="py-1 font-normal">Item</th><th className="font-normal">Quantity</th><th className="font-normal">Status</th>
                  {isAdmin && <th className="font-normal">Minimum</th>}{showCosts && <th className="text-right font-normal">Value</th>}
                </tr></thead>
                <tbody>
                  {items.map((r) => (
                    <tr key={venueId + r.name} className="border-t border-border">
                      <td className="py-2 pr-3">{r.name}{r.product && <span className="block text-xs text-muted-foreground">{r.product}</span>}</td>
                      <td className="pr-3">{r.qty ?? "—"}{r.unit && <span className="text-xs text-muted-foreground"> × {r.unit}</span>}</td>
                      <td className={`pr-3 ${tone[r.status]}`}>{stockStatusLabel[r.status]}</td>
                      {isAdmin && <td className="pr-3"><input type="number" min={0} step="any" className="field w-20 py-1" aria-label={`Minimum for ${r.name}`} defaultValue={r.min ?? ""} onBlur={(e) => e.target.value !== String(r.min ?? "") && setMin(r.name, e.target.value)} /></td>}
                      {showCosts && <td className="text-right">{money(stockValue(r, r.price), s)}</td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </div>
      </>}
    </main>
  );
}
