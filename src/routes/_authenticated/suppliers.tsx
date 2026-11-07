import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { NoVenue, PurchasingGate } from "@/components/PurchasingGate";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { archiveSupplier, getSuppliers, getVenueSuppliers, saveSupplier, saveVenueSupplier } from "@/lib/purchasing.functions";
import { dash } from "@/lib/purchasing";
import type { SupplierRow, VenueSupplier } from "@/lib/purchasing.server";
import { scopeLabel } from "@/lib/venue-picker";
import { useVenue } from "@/lib/store";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/suppliers")({
  head: () => meta("Suppliers", "The brand's suppliers and each venue's account details with them."),
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Suppliers,
});

function Suppliers() {
  const { role } = Route.useRouteContext();
  return <PurchasingGate role={role}><SuppliersPage /></PurchasingGate>;
}

const SUPPLIER_FIELDS = [["name", "Name"], ["phone", "Phone"], ["email", "Email"], ["website", "Website"], ["notes", "Notes"]] as const;
const ACCOUNT_FIELDS = [["account_number", "Account number"], ["contact", "Contact"], ["order_cutoff", "Order cut-off"], ["delivery_days", "Delivery days"], ["notes", "Notes"]] as const;
type Fields = Record<string, string>;

function SuppliersPage() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin) has no venue: it works at any venue through the dropdown.
  const headOffice = can(role, "anyVenue");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  const scope: VenueScope | null = headOffice ? parseScope(search.venue) : myVenue ? { kind: "venue", id: myVenue.id } : null;
  // The brand and venue in view: a venue scope gives both (with its item counts and account details); a brand scope gives the brand; All Venues lists every brand's suppliers.
  const venueId = scope?.kind === "venue" ? scope.id : null;
  const orgId = headOffice ? (scope?.kind === "org" ? scope.id : venues.find((v) => v.id === venueId)?.organisationId ?? null) : null;
  const suppliersFn = useServerFn(getSuppliers), accountsFn = useServerFn(getVenueSuppliers);
  const waitingForVenue = headOffice && !!venueId && !pickerQ.data;
  const suppliersQ = useQuery({
    queryKey: ["purchasing", "suppliers", orgId ?? (headOffice ? "all" : "own"), venueId], enabled: !!scope && !waitingForVenue,
    queryFn: () => suppliersFn({ data: { ...(orgId ? { organisationId: orgId } : {}), ...(venueId ? { venueId } : {}) } }),
  });
  const accountsQ = useQuery({ queryKey: ["purchasing", "venueSuppliers", venueId], enabled: !!venueId, queryFn: () => accountsFn({ data: { venueId: venueId! } }) });
  const [adding, setAdding] = useState(false);

  if (!scope) return <NoVenue />;
  const label = headOffice ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  const rows = suppliersQ.data ?? [];
  const byOrg = headOffice && !orgId ? orgs.map((o) => ({ org: o, rows: rows.filter((r) => r.organisationId === o.id) })).filter((g) => g.rows.length) : [{ org: null, rows }];
  return (
    <main className="mx-auto max-w-5xl px-4 py-10 sm:px-5">
      <PageTitle title="Suppliers" sub={label}>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {headOffice && <VenuePicker value={scope} onChange={(v) => void navigate({ search: { venue: scopeParam(v) } })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
          {can(role, "manageSuppliers") && orgId && !adding && <button className="btn" onClick={() => setAdding(true)}>Add supplier</button>}
        </div>
      </PageTitle>
      {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
      {headOffice && !orgId && scope.kind === "all" && <p className="mb-4 text-sm text-muted-foreground">Choose a brand to add a supplier, or a venue to see its account details and how many of its items each supplier supplies.</p>}
      {!headOffice && <p className="mb-4 text-sm text-muted-foreground">{can(role, "editVenueSupplier") ? "Head office keeps the supplier list. Fill in your venue's account details with each supplier." : "Head office keeps the supplier list and your Venue Manager keeps the account details."}</p>}
      {adding && orgId && <SupplierForm orgId={orgId} onClose={() => setAdding(false)} />}

      {(suppliersQ.isLoading || waitingForVenue) && <p className="panel text-muted-foreground">Loading suppliers…</p>}
      {suppliersQ.isError && <p className="panel text-destructive">Couldn't load suppliers. {(suppliersQ.error as Error).message} <button className="underline" onClick={() => void suppliersQ.refetch()}>Try again</button></p>}
      {accountsQ.isError && <p className="panel mb-4 text-destructive">Couldn't load the account details. {(accountsQ.error as Error).message} <button className="underline" onClick={() => void accountsQ.refetch()}>Try again</button></p>}
      {suppliersQ.data && rows.length === 0 && <p className="panel text-muted-foreground">No suppliers yet.{can(role, "manageSuppliers") ? " Add the first one above." : " Head office adds them."}</p>}
      <div className="space-y-8">
        {byOrg.map((g) => (
          <section key={g.org?.id ?? "one"} className="space-y-3">
            {g.org && <h2 className="label">{g.org.name}</h2>}
            {g.rows.map((r) => <SupplierCard key={r.id} s={r} venueId={venueId} account={accountsQ.data?.find((a) => a.supplierId === r.id) ?? null} />)}
          </section>
        ))}
      </div>
    </main>
  );
}

function SupplierCard({ s, venueId, account }: { s: SupplierRow; venueId: string | null; account: VenueSupplier | null }) {
  const { role } = Route.useRouteContext();
  const qc = useQueryClient();
  const archiveFn = useServerFn(archiveSupplier);
  const [editing, setEditing] = useState<"" | "supplier" | "account">("");
  const [busy, setBusy] = useState(false);
  const archived = !!s.archivedAt;
  const admin = can(role, "manageSuppliers");
  const toggleArchive = async () => {
    setBusy(true);
    try {
      await archiveFn({ data: { supplierId: s.id, archived: !archived } });
      toast.success(archived ? `${s.name} is back on the list` : `${s.name} archived`, { description: archived ? undefined : "It stays on old orders but can't get new ones." });
      await qc.invalidateQueries({ queryKey: ["purchasing"] });
    } catch (e) { toast.error(archived ? "Not unarchived" : "Not archived", { description: (e as Error).message }); }
    finally { setBusy(false); }
  };
  const item = (k: string, v: string | null) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{dash(v)}</dd></div>;
  return (
    <article className={`panel ${archived ? "opacity-60" : ""}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-display text-xl">{s.name} {archived && <span className="chip ml-1 align-middle text-xs">Archived</span>}</h3>
          {s.items !== null && <p className="text-sm text-muted-foreground">Supplies {s.items} of this venue's items</p>}
        </div>
        {admin && (
          <div className="flex flex-wrap gap-2">
            {!archived && editing !== "supplier" && <button className="btn-ghost py-1" onClick={() => setEditing("supplier")}>Edit</button>}
            <button className="btn-ghost py-1" disabled={busy} onClick={() => void toggleArchive()}>{busy ? "Saving…" : archived ? "Unarchive" : "Archive"}</button>
          </div>
        )}
      </div>
      {editing === "supplier"
        ? <SupplierForm orgId={s.organisationId} supplier={s} onClose={() => setEditing("")} />
        : <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">{item("Phone", s.phone)}{item("Email", s.email)}{item("Website", s.website)}{item("Notes", s.notes)}</dl>}
      {venueId && !archived && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="label">This venue's account</h4>
            {can(role, "editVenueSupplier") && editing !== "account" && <button className="btn-ghost py-1" onClick={() => setEditing("account")}>{account ? "Edit account details" : "Add account details"}</button>}
          </div>
          {editing === "account"
            ? <AccountForm venueId={venueId} supplierId={s.id} account={account} onClose={() => setEditing("")} />
            : <dl className="mt-2 grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">{item("Account number", account?.accountNumber ?? null)}{item("Contact", account?.contact ?? null)}{item("Order cut-off", account?.orderCutoff ?? null)}{item("Delivery days", account?.deliveryDays ?? null)}{item("Notes", account?.notes ?? null)}</dl>}
        </div>
      )}
    </article>
  );
}

/** A small form of text fields. Blank optional fields are stored empty and show "—". A failed save keeps what was typed. */
function FieldsForm({ fields, initial, onSave, onClose, saveLabel }: { fields: readonly (readonly [string, string])[]; initial: Fields; onSave: (f: Fields) => Promise<void>; onClose: () => void; saveLabel: string }) {
  const [f, setF] = useState<Fields>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setError("");
    try { await onSave(f); onClose(); } catch (x) { setError((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => void submit(e)}>
      {fields.map(([k, label]) => (
        <label key={k} className={`block text-sm ${k === "notes" ? "sm:col-span-2" : ""}`}>
          <span className="label">{label}</span>
          {k === "notes"
            ? <textarea className="field mt-1 w-full" maxLength={1000} value={f[k] ?? ""} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} />
            : <input className="field mt-1 w-full" maxLength={200} required={k === "name"} value={f[k] ?? ""} onChange={(e) => setF((p) => ({ ...p, [k]: e.target.value }))} />}
        </label>
      ))}
      {error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}
      <div className="flex gap-2 sm:col-span-2">
        <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : saveLabel}</button>
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

function SupplierForm({ orgId, supplier, onClose }: { orgId: string; supplier?: SupplierRow; onClose: () => void }) {
  const qc = useQueryClient();
  const saveFn = useServerFn(saveSupplier);
  const initial: Fields = { name: supplier?.name ?? "", phone: supplier?.phone ?? "", email: supplier?.email ?? "", website: supplier?.website ?? "", notes: supplier?.notes ?? "" };
  const form = <FieldsForm fields={SUPPLIER_FIELDS} initial={initial} saveLabel={supplier ? "Save supplier" : "Add supplier"} onClose={onClose} onSave={async (f) => {
    if (!f["name"]?.trim()) throw new Error("Enter the supplier's name.");
    await saveFn({ data: { supplierId: supplier?.id ?? null, organisationId: supplier ? null : orgId, fields: f } });
    toast.success(supplier ? "Supplier saved" : `${f["name"]!.trim()} added`);
    await qc.invalidateQueries({ queryKey: ["purchasing"] });
  }} />;
  return supplier ? form : <section className="panel mb-6"><h2 className="label">New supplier</h2>{form}</section>;
}

function AccountForm({ venueId, supplierId, account, onClose }: { venueId: string; supplierId: string; account: VenueSupplier | null; onClose: () => void }) {
  const qc = useQueryClient();
  const saveFn = useServerFn(saveVenueSupplier);
  const initial: Fields = { account_number: account?.accountNumber ?? "", contact: account?.contact ?? "", order_cutoff: account?.orderCutoff ?? "", delivery_days: account?.deliveryDays ?? "", notes: account?.notes ?? "" };
  return <FieldsForm fields={ACCOUNT_FIELDS} initial={initial} saveLabel="Save account details" onClose={onClose} onSave={async (f) => {
    await saveFn({ data: { venueId, supplierId, fields: f } });
    toast.success("Account details saved");
    await qc.invalidateQueries({ queryKey: ["purchasing"] });
  }} />;
}
