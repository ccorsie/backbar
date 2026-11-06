import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { money, useStore, useVenue } from "@/lib/store";
import { can, roleLabel } from "@/lib/permissions";
import { useServerFn } from "@tanstack/react-start";
import { STOCK_STATUSES, stockStatusLabel, stockTotals, stockValue, venueTotals } from "@/lib/stock";
import { getOverview } from "@/lib/inventory.functions";
import { getOrders } from "@/lib/purchasing.functions";
import { belowMinimum, waitingDelivery } from "@/lib/purchasing";
import { getComplianceOverview } from "@/lib/compliance.functions";

export const Route = createFileRoute("/_authenticated/home")({
  head: () => meta("Home", "Stock and requests at a glance."),
  component: Home,
});

function Home() {
  const { isAdmin, role } = Route.useRouteContext();
  const s = useStore();
  const myVenue = useVenue();
  const venues = useQuery({
    queryKey: ["venues"], enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, active, menus, public_token").is("deleted_at", null).order("name");
      if (error) throw error;
      return data;
    },
  });
  // RLS limits staff to their own venue's requests. The key sits under ["venue_requests"] so live updates refresh it.
  const open = useQuery({
    queryKey: ["venue_requests", "open"], enabled: isAdmin || !!myVenue,
    queryFn: async () => {
      const { data, error } = await supabase.from("venue_requests").select("id, venue_id, status").in("status", ["submitted", "in_progress"]);
      if (error) throw error;
      return data;
    },
  });
  // Every venue's stock, from the inventory records (Super Admin only; staff get their own list with the bar).
  const overviewFn = useServerFn(getOverview);
  const overview = useQuery({ queryKey: ["inventory", "overview", "all"], enabled: isAdmin, queryFn: () => overviewFn({ data: { scope: "all" } }) });
  const openBy = (venueId: string) => (open.data ?? []).filter((r) => r.venue_id === venueId).length;
  const openCount = open.isSuccess ? String(open.data.length) : "—";
  // Orders for the Purchasing card: every venue's for the Super Admin, the venue's own for Venue Managers and Supervisors (the same query as the Orders page). Nobody else asks.
  const buyer = can(role, "placeOrders");
  const ordersScope = isAdmin ? "all" : myVenue ? `venue:${myVenue.id}` : "";
  const ordersFn = useServerFn(getOrders);
  const orders = useQuery({ queryKey: ["purchasing", "orders", ordersScope], enabled: buyer && !!ordersScope, queryFn: () => ordersFn({ data: { scope: ordersScope } }) });
  const purchasing = (below: number | null) => buyer && (
    <section className="mb-6" aria-label="Purchasing">
      <h2 className="label mb-2">Purchasing</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Link to="/orders" className="panel p-4">
          <p className="label">Waiting for delivery</p>
          <p className="mt-1 font-display text-2xl text-primary">{orders.isSuccess ? waitingDelivery(orders.data) : "—"}</p>
          <p className="text-xs text-muted-foreground">{orders.isError ? "Couldn't load orders" : "Sent or part received"}</p>
        </Link>
        <Link to="/stock" className="panel p-4">
          <p className="label">Below minimum</p>
          <p className="mt-1 font-display text-2xl text-primary">{below ?? "—"}</p>
          <p className="text-xs text-muted-foreground">Counted items under their minimum</p>
        </Link>
      </div>
    </section>
  );

  // Compliance: overdue and failed checks at every venue for head office, the venue's own for staff (the same counts as the Compliance page).
  const complianceScope = can(role, "seeAllCompliance") ? "all" : myVenue ? `venue:${myVenue.id}` : "";
  const complianceFn = useServerFn(getComplianceOverview);
  const compliance = useQuery({ queryKey: ["compliance", "overview", complianceScope], enabled: !!complianceScope, queryFn: () => complianceFn({ data: { scope: complianceScope } }) });
  const complianceTotal = (k: "overdue" | "failed") => (compliance.isSuccess ? String(compliance.data.venues.reduce((n, v) => n + v.counts[k], 0)) : "—");
  const complianceCard = !!complianceScope && (
    <section className="mb-6" aria-label="Compliance">
      <h2 className="label mb-2">Compliance</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {(["overdue", "failed"] as const).map((k) => (
          <Link key={k} to="/compliance" className="panel p-4">
            <p className="label">{k === "overdue" ? "Overdue checks" : "Failed checks"}</p>
            <p className={`mt-1 font-display text-2xl ${complianceTotal(k) !== "0" && complianceTotal(k) !== "—" ? "text-destructive" : "text-primary"}`}>{complianceTotal(k)}</p>
            <p className="text-xs text-muted-foreground">{compliance.isError ? "Couldn't load checks" : complianceScope === "all" ? "All venues" : "At your venue"}</p>
          </Link>
        ))}
      </div>
    </section>
  );

  if (isAdmin) {
    return (
      <main className="mx-auto max-w-6xl px-5 py-10">
        <PageTitle title="Home" sub={roleLabel[role]} />
        {complianceCard}
        {purchasing(overview.data ? belowMinimum(overview.data.rows) : null)}
        <section className="panel overflow-x-auto">
          <h2 className="label mb-2">Venues</h2>
          {venues.isLoading && <p className="text-sm text-muted-foreground">Loading venues…</p>}
          {venues.isError && <p className="text-sm text-destructive">Couldn't load venues.</p>}
          {venues.data?.length === 0 && <p className="text-sm text-muted-foreground">No venues yet.</p>}
          {!!venues.data?.length && (
            <table className="w-full text-sm">
              <thead><tr className="text-left text-xs text-muted-foreground">
                <th className="py-1 font-normal">Venue</th>
                {STOCK_STATUSES.map((st) => <th key={st} className="pr-3 font-normal">{stockStatusLabel[st]}</th>)}
                <th className="pr-3 font-normal">Open requests</th><th className="font-normal"><span className="sr-only">Stock</span></th>
              </tr></thead>
              <tbody>
                {venues.data.map((v) => {
                  const t = overview.data ? venueTotals(overview.data.rows, v.id) : null;
                  return (
                    <tr key={v.id} className="border-t border-border">
                      <td className="py-2 pr-3">{v.name}{!v.active && <span className="block text-xs text-muted-foreground">Not active</span>}</td>
                      {overview.isLoading ? <td colSpan={STOCK_STATUSES.length} className="pr-3 text-muted-foreground">Loading…</td>
                        : overview.isError ? <td colSpan={STOCK_STATUSES.length} className="pr-3 text-destructive">Couldn't load stock</td>
                        : t?.counted
                        ? STOCK_STATUSES.map((st) => <td key={st} className="pr-3">{t.totals[st]}</td>)
                        : <td colSpan={STOCK_STATUSES.length} className="pr-3 text-muted-foreground">{t ? "Not counted" : "No stock list"}</td>}
                      <td className="pr-3">{open.isSuccess ? openBy(v.id) : "—"}</td>
                      <td className="whitespace-nowrap text-right"><Link to="/stock" search={{ venue: v.id }} className="text-primary hover:underline">View stock</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      </main>
    );
  }

  // User Admin: head office, no venue. Recipes, accounts and compliance only; no stock, prices or purchasing.
  if (role === "user_admin") {
    return (
      <main className="mx-auto max-w-6xl px-5 py-10">
        <PageTitle title="Home" sub={roleLabel[role]} />
        {complianceCard}
        <div className="flex flex-wrap gap-3">
          {([{ to: "/cocktails", label: "Cocktails" }, { to: "/wines", label: "Wines" }, { to: "/collections", label: "Collections" }, { to: "/compliance", label: "Compliance" }, { to: "/users", label: "Accounts" }] as const).map((l) => <Link key={l.to} to={l.to} className="btn">{l.label}</Link>)}
        </div>
      </main>
    );
  }

  if (!myVenue) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;

  const stock = s.venueStock;
  const counted = !!stock?.asOf;
  const totals = stock ? stockTotals(stock.rows) : null;
  const value = stock && can(role, "seeCosts") ? stock.rows.reduce((t, r) => t + (stockValue(r, r.price) ?? 0), 0) : null;
  const links = [
    { to: "/cocktails", label: "Our menu" }, { to: "/stock", label: "Stock" },
    ...(can(role, "submitRequests") ? [{ to: "/basket", label: "Basket" }] : []),
    { to: "/requests", label: "Requests" }, { to: "/compliance", label: "Compliance" },
  ] as const;

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Home" sub={`${myVenue.name} · ${roleLabel[role]}`} />
      {!stock && <p className="panel mb-6 text-muted-foreground">Your venue doesn't have a stock list yet.</p>}
      {stock && <>
        {!counted && <p className="mb-3 text-sm text-muted-foreground">Not counted yet. These are the items on your list.</p>}
        <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {STOCK_STATUSES.map((st) => (
            <Link key={st} to="/stock" className="panel p-4">
              <p className="label">{stockStatusLabel[st]}</p>
              <p className="mt-1 font-display text-2xl text-primary">{totals?.[st] ?? 0}</p>
            </Link>
          ))}
        </div>
      </>}
      {complianceCard}
      {purchasing(stock ? belowMinimum(stock.rows.map((r) => ({ qty: r.qty, minQty: r.min }))) : 0)}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Link to="/requests" className="panel p-4"><p className="label">Open requests</p><p className="mt-1 font-display text-2xl text-primary">{openCount}</p></Link>
        {can(role, "seeCosts") && (
          <div className="panel p-4">
            <p className="label">Stock value</p>
            <p className="mt-1 font-display text-2xl text-primary">{counted ? money(value, s) : "Not counted"}</p>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-3">
        {links.map((l) => <Link key={l.to} to={l.to} className="btn">{l.label}</Link>)}
      </div>
    </main>
  );
}
