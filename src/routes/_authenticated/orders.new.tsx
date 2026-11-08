import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { EXPECTED_PAST_MESSAGE, ExpectedDateField, expectedInPast } from "@/components/ExpectedDate";
import { NoVenue, PurchasingGate } from "@/components/PurchasingGate";
import { CopyPrint, draftInput, draftReady, draftText, OrderLines, OrderPrint, SupplierDetails, type DraftLine } from "@/components/OrderLines";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { isOrderConflict, tomorrowLondon } from "@/lib/purchasing";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { createPurchaseOrder, getSuppliers, getVenueSuppliers, sendPurchaseOrder, setOrderLines } from "@/lib/purchasing.functions";
import { useVenue } from "@/lib/store";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/orders/new")({
  head: () => meta("New order", "Build an order for one supplier from what's low and what's been requested."),
  // venue (head office only): the one venue the order is for, as on Stock. supplier: the chosen supplier. "Order now" on Requests opens this page with both.
  validateSearch: (q: Record<string, unknown>): { venue?: string; supplier?: string } => ({
    ...(typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
    ...(typeof q["supplier"] === "string" ? { supplier: q["supplier"] } : {}),
  }),
  component: NewOrder,
});

function NewOrder() {
  const { role } = Route.useRouteContext();
  return <PurchasingGate role={role}><NewOrderPage /></PurchasingGate>;
}

function NewOrderPage() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin) has no venue: it works at any venue through the dropdown.
  const headOffice = can(role, "anyVenue");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  // A bare venue id (from the Orders page) means that venue; head office must pick a single venue before ordering.
  const requested = parseScope(search.venue);
  const scope: VenueScope | null = headOffice ? requested : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const venueId = scope?.kind === "venue" ? scope.id : null;
  const venue = headOffice ? venues.find((v) => v.id === venueId) : myVenue ? { id: myVenue.id, name: myVenue.name, organisationId: null } : undefined;
  const venueName = venue?.name ?? "";

  const suppliersFn = useServerFn(getSuppliers), venueSuppliersFn = useServerFn(getVenueSuppliers);
  // Staff always get their own brand's suppliers; head office asks for the chosen venue's brand.
  const orgId = headOffice ? venue?.organisationId ?? null : null;
  const suppliersQ = useQuery({
    queryKey: ["purchasing", "suppliers", orgId ?? "own", venueId], enabled: !!venueId && (!headOffice || !!orgId),
    queryFn: () => suppliersFn({ data: { ...(orgId ? { organisationId: orgId } : {}), venueId: venueId! } }),
  });
  const accountsQ = useQuery({ queryKey: ["purchasing", "venueSuppliers", venueId], enabled: !!venueId, queryFn: () => venueSuppliersFn({ data: { venueId: venueId! } }) });
  // Archived suppliers can't get new orders, so they aren't offered.
  const active = (suppliersQ.data ?? []).filter((x) => !x.archivedAt);
  const supplier = active.find((x) => x.id === search.supplier) ?? null;
  const account = accountsQ.data?.find((a) => a.supplierId === supplier?.id) ?? null;

  if (!scope) return <NoVenue />;
  const pick = (patch: { venue?: string | undefined; supplier?: string | undefined }) => void navigate({ search: (p: { venue?: string; supplier?: string }) => { return Object.fromEntries(Object.entries({ ...p, ...patch }).filter(([, v]) => !!v)) as { venue?: string; supplier?: string }; }, replace: true });
  return (
    <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">
      <div className="print:hidden">
        <Link to="/orders" search={headOffice && venueId ? { venue: `venue:${venueId}` } : {}} className="text-sm text-muted-foreground hover:text-primary">← Orders</Link>
        <PageTitle title="New order" sub={venueName || (headOffice ? "Choose a venue" : "Your venue")}>
          {headOffice && <VenuePicker value={scope} onChange={(v) => pick({ venue: scopeParam(v), supplier: undefined })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
        </PageTitle>
        {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
        {!venueId && <p className="panel text-muted-foreground">Choose a single venue above: an order is for one venue.</p>}
        {venueId && headOffice && pickerQ.data && !venue && <p className="panel text-destructive">That venue isn't on the list. Choose another above.</p>}
      </div>
        {venueId && (!headOffice || venue) && (
          <>
            <label className="mb-6 block print:hidden">
              <span className="label">Supplier</span>
              {suppliersQ.isLoading && <p className="text-sm text-muted-foreground">Loading suppliers…</p>}
              {suppliersQ.isError && <p className="text-sm text-destructive">Couldn't load suppliers. {(suppliersQ.error as Error).message} <button className="underline" onClick={() => void suppliersQ.refetch()}>Try again</button></p>}
              {suppliersQ.data && active.length === 0 && <p className="text-sm text-muted-foreground">No suppliers yet. Head office adds them on the Suppliers page.</p>}
              {active.length > 0 && (
                <select className="field mt-1 block w-full max-w-md" value={supplier?.id ?? ""} onChange={(e) => pick({ supplier: e.target.value || undefined })}>
                  <option value="">Choose a supplier…</option>
                  {active.map((x) => <option key={x.id} value={x.id}>{x.name}{x.items !== null ? ` (${x.items} items)` : ""}</option>)}
                </select>
              )}
            </label>
            {supplier && <Draft key={`${venueId}:${supplier.id}`} venueId={venueId} venueName={venueName} supplier={supplier} account={account} showCosts={can(role, "seeStockPrices")} />}
          </>
        )}
    </main>
  );
}

/** The new order's lines. Nothing is stored until Save draft or Mark as sent, so leaving the page leaves no empty draft behind (unless saving its lines failed after the draft was made). */
function Draft({ venueId, venueName, supplier, account, showCosts }: { venueId: string; venueName: string; supplier: { id: string; name: string; phone: string | null; email: string | null; website: string | null }; account: Parameters<typeof SupplierDetails>[0]["account"]; showCosts: boolean }) {
  const qc = useQueryClient();
  const navigate = Route.useNavigate();
  const createFn = useServerFn(createPurchaseOrder), linesFn = useServerFn(setOrderLines), sendFn = useServerFn(sendPurchaseOrder);
  const [lines, setLines] = useState<DraftLine[] | null>(null);
  const [busy, setBusy] = useState<"" | "save" | "send">("");
  const [expected, setExpected] = useState(() => tomorrowLondon());
  const text = { supplierName: supplier.name, accountNumber: account?.accountNumber, venueName, lines: draftText(lines ?? []) };

  // The draft made by an earlier attempt whose lines weren't saved (still version 1): a retry saves the lines onto it rather than making a second draft.
  const [created, setCreated] = useState<string | null>(null);

  const save = async (send: boolean) => {
    if (!lines) return;
    // Checked here first so nothing is created or saved for a date the server would refuse.
    if (send && expectedInPast(expected)) { toast.error("Not sent", { description: EXPECTED_PAST_MESSAGE }); return; }
    setBusy(send ? "send" : "save");
    let orderId = created, linesSaved = false;
    try {
      if (!orderId) { orderId = await createFn({ data: { venueId, supplierId: supplier.id } }); setCreated(orderId); }
      let version = 1;
      if (lines.length) version = await linesFn({ data: { orderId, version, lines: draftInput(lines) } });
      linesSaved = true;
      if (send) await sendFn({ data: { orderId, version, expectedDate: expected || null } });
      toast.success(send ? "Order marked as sent" : "Draft saved", { description: send ? "Send it to the supplier the usual way: Copy order or Print." : undefined });
      void qc.invalidateQueries({ queryKey: ["purchasing"] });
      void navigate({ to: "/orders/$id", params: { id: orderId } });
    } catch (e) {
      const message = (e as Error).message;
      if (orderId && (linesSaved || isOrderConflict(e))) {
        // The lines are stored (only sending failed), or the draft changed elsewhere: open the draft, where the step can be retried from what is stored.
        toast.error(send ? "Not sent" : "Not saved", { description: `${message} The draft was saved; it is open now.` });
        void qc.invalidateQueries({ queryKey: ["purchasing"] });
        void navigate({ to: "/orders/$id", params: { id: orderId } });
      } else {
        // Nothing, or only an empty draft, was stored: keep the typed lines here so pressing again saves them (onto that draft).
        toast.error(send ? "Not sent" : "Not saved", { description: `${message}${orderId ? " The draft was made but its lines weren't saved. Your lines are kept here: press the button again." : ""}` });
      }
    } finally { setBusy(""); }
  };

  const ready = !!lines && draftReady(lines);
  return (
    <>
      <div className="space-y-6 print:hidden">
        <SupplierDetails supplier={supplier} account={account} />
        <OrderLines venueId={venueId} supplierId={supplier.id} lines={lines} onChange={setLines} showCosts={showCosts} disabled={!!busy} />
        <div className="flex flex-wrap items-end justify-between gap-3">
          <CopyPrint order={text} />
          <div className="flex flex-wrap items-end gap-2">
            <ExpectedDateField value={expected} onChange={setExpected} disabled={!!busy} />
            <button className="btn-ghost" disabled={!ready || !!busy} onClick={() => void save(false)}>{busy === "save" ? "Saving…" : "Save draft"}</button>
            <button className="btn" disabled={!ready || !lines?.length || !!busy} onClick={() => void save(true)}>{busy === "send" ? "Sending…" : "Mark as sent"}</button>
          </div>
        </div>
      </div>
      <OrderPrint order={text} status="Draft" />
    </>
  );
}

