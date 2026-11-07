import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { LateBadge } from "@/components/ExpectedDate";
import { NoVenue, PurchasingGate, when } from "@/components/PurchasingGate";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { getOrders, getSpend } from "@/lib/purchasing.functions";
import { londonDate } from "@/lib/compliance";
import { isLate, ORDER_STATUSES, orderStatusLabel, spendBy, type OrderStatus } from "@/lib/purchasing";
import { scopeLabel } from "@/lib/venue-picker";
import { money, useStore, useVenue } from "@/lib/store";
import { can } from "@/lib/permissions";

type Search = { venue?: string; status?: OrderStatus; supplier?: string };

export const Route = createFileRoute("/_authenticated/orders/")({
  head: () => meta("Orders", "Orders to suppliers, deliveries and spend."),
  validateSearch: (q: Record<string, unknown>): Search => ({
    ...(typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
    ...(typeof q["status"] === "string" && (ORDER_STATUSES as readonly string[]).includes(q["status"]) ? { status: q["status"] as OrderStatus } : {}),
    ...(typeof q["supplier"] === "string" ? { supplier: q["supplier"] } : {}),
  }),
  component: Orders,
});

const tone: Record<OrderStatus, string> = { draft: "text-muted-foreground", sent: "text-primary", part_received: "text-primary", received: "", cancelled: "text-muted-foreground line-through" };

function Orders() {
  const { role } = Route.useRouteContext();
  return <PurchasingGate role={role}><OrdersPage /></PurchasingGate>;
}

function OrdersPage() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin) has no venue: it works at any venue through the dropdown.
  const headOffice = can(role, "anyVenue");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  const scope: VenueScope | null = headOffice ? parseScope(search.venue) : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const showCosts = can(role, "seeStockPrices");
  const s = useStore();
  const ordersFn = useServerFn(getOrders), spendFn = useServerFn(getSpend);
  const param = scope ? scopeParam(scope) : "";
  const orders = useQuery({ queryKey: ["purchasing", "orders", param], enabled: !!scope, queryFn: () => ordersFn({ data: { scope: param } }) });
  const spend = useQuery({ queryKey: ["purchasing", "spend", param], enabled: !!scope && showCosts, queryFn: () => spendFn({ data: { scope: param } }) });
  const [chosenBy, setBy] = useState<"month" | "supplier" | "venue">("month");
  const manyVenues = !!scope && scope.kind !== "venue";
  const by = chosenBy === "venue" && !manyVenues ? "month" : chosenBy;
  const spendRows = useMemo(() => spendBy(spend.data ?? [], by), [spend.data, by]);
  const suppliers = useMemo(() => [...new Map((orders.data ?? []).map((o) => [o.supplierId, o.supplierName])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [orders.data]);
  const setSearch = (patch: { [K in keyof Search]?: Search[K] | undefined }) => void navigate({ search: (p: Search) => { const n = { ...p, ...patch }; return Object.fromEntries(Object.entries(n).filter(([, v]) => !!v)) as Search; } });

  if (!scope) return <NoVenue />;
  const shown = (orders.data ?? []).filter((o) => (!search.status || o.status === search.status) && (!search.supplier || o.supplierId === search.supplier));
  const today = londonDate();
  const label = headOffice ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  return (
    <main className="mx-auto max-w-6xl px-4 py-10 sm:px-5">
      <PageTitle title="Orders" sub={label}>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {headOffice && <VenuePicker value={scope} onChange={(v) => setSearch({ venue: scopeParam(v), supplier: undefined })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
          <Link to="/orders/new" search={headOffice && scope.kind === "venue" ? { venue: scope.id } : {}} className="btn">New order</Link>
        </div>
      </PageTitle>
      {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}

      {showCosts && (
        <section className="panel mb-6 overflow-x-auto">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <h2 className="label">Spend on deliveries</h2>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Group spend by">
              {(["month", "supplier", ...(manyVenues ? ["venue"] as const : [])] as const).map((k) => (
                <button key={k} className={`chip ${by === k ? "chip-on" : ""}`} aria-pressed={by === k} onClick={() => setBy(k)}>By {k}</button>
              ))}
            </div>
          </div>
          {spend.isLoading && <p className="text-sm text-muted-foreground">Loading spend…</p>}
          {spend.isError && <p className="text-sm text-destructive">Couldn't load spend. {(spend.error as Error).message} <button className="underline" onClick={() => void spend.refetch()}>Try again</button></p>}
          {spend.data && spendRows.length === 0 && <p className="text-sm text-muted-foreground">Nothing received yet.</p>}
          {spendRows.length > 0 && (
            <table className="w-full text-sm">
              <tbody>
                {spendRows.map((r) => (
                  <tr key={r.key} className="border-t border-border">
                    <td className="py-1.5 pr-3">{r.label || "—"}</td>
                    <td className="whitespace-nowrap py-1.5 text-right">{money(r.value, s)}{r.unpriced > 0 && <span className="block text-xs text-muted-foreground">+ {r.unpriced} without a price</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      <div className="mb-4 flex flex-wrap gap-2">
        <select className="field" aria-label="Status" value={search.status ?? ""} onChange={(e) => setSearch({ status: (e.target.value || undefined) as OrderStatus | undefined })}>
          <option value="">Every status</option>
          {ORDER_STATUSES.map((st) => <option key={st} value={st}>{orderStatusLabel[st]}</option>)}
        </select>
        <select className="field min-w-0 max-w-full" aria-label="Supplier" value={search.supplier ?? ""} onChange={(e) => setSearch({ supplier: e.target.value || undefined })}>
          <option value="">Every supplier</option>
          {suppliers.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>

      {orders.isLoading && <p className="panel text-muted-foreground">Loading orders…</p>}
      {orders.isError && <p className="panel text-destructive">Couldn't load orders. {(orders.error as Error).message} <button className="underline" onClick={() => void orders.refetch()}>Try again</button></p>}
      {orders.data && orders.data.length === 0 && <p className="panel text-muted-foreground">No orders yet. Start one with New order.</p>}
      {orders.data && orders.data.length > 0 && shown.length === 0 && <p className="panel text-muted-foreground">No orders match these filters.</p>}
      {shown.length > 0 && (
        <section className="panel overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted-foreground">
              <th className="py-1 font-normal">Supplier</th>{manyVenues && <th className="font-normal">Venue</th>}<th className="font-normal">Status</th><th className="font-normal">Lines</th>{showCosts && <th className="text-right font-normal">Expected</th>}<th className="pl-3 font-normal">Placed</th>
            </tr></thead>
            <tbody>
              {shown.map((o) => (
                <tr key={o.id} className="border-t border-border align-top">
                  <td className="py-2 pr-3"><Link to="/orders/$id" params={{ id: o.id }} className="text-primary hover:underline">{o.supplierName || "—"}</Link></td>
                  {manyVenues && <td className="py-2 pr-3">{o.venueName}</td>}
                  <td className={`whitespace-nowrap py-2 pr-3 ${tone[o.status]}`}>{orderStatusLabel[o.status]}{isLate(o, today) && <> <LateBadge /></>}</td>
                  <td className="py-2 pr-3">{o.lines}</td>
                  {showCosts && <td className="whitespace-nowrap py-2 text-right">{money(o.value, s)}{o.unpriced > 0 && <span className="block text-xs text-muted-foreground">+ {o.unpriced} unpriced</span>}</td>}
                  <td className="py-2 pl-3 text-xs text-muted-foreground">{o.sentByEmail ? `Sent by ${o.sentByEmail}, ${when(o.sentAt)}` : `Started by ${o.createdByEmail}, ${when(o.createdAt)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}
