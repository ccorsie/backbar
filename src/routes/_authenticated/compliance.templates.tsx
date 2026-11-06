import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { ComplianceCheckForm, type CheckFormInput } from "@/components/ComplianceCheckForm";
import { usePickerData } from "@/components/VenuePicker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import { rangeLabel, scheduleLabel } from "@/lib/compliance";
import { addTemplateToVenues, deleteComplianceTemplate, deleteTemplateCheck, getComplianceTemplates, saveComplianceTemplate, saveTemplateCheck } from "@/lib/compliance.functions";
import type { AddResult, Template, TemplateCheck } from "@/lib/compliance.server";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/compliance/templates")({
  head: () => meta("Compliance templates", "Brand sets of checks to add to venues."),
  component: Templates,
});

function Templates() {
  const { role } = Route.useRouteContext();
  if (!can(role, "complianceTemplates")) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Templates are for head office. <Link to="/compliance" className="text-primary underline">Back to checks</Link></p></main>;
  return <TemplatesPage />;
}

function TemplatesPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(getComplianceTemplates), saveTplFn = useServerFn(saveComplianceTemplate), delTplFn = useServerFn(deleteComplianceTemplate);
  const saveCheckFn = useServerFn(saveTemplateCheck), delCheckFn = useServerFn(deleteTemplateCheck);
  const list = useQuery({ queryKey: ["compliance", "templates"], queryFn: () => listFn() });
  const { q: pickerQ, orgs } = usePickerData(true);
  // Add to venues offers a brand's active venues only (the database skips inactive ones too: nobody works there to do the checks).
  const active = useQuery({
    queryKey: ["compliance", "activeVenues"],
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, organisation_id").eq("active", true).is("deleted_at", null).order("name");
      if (error) throw error;
      return data;
    },
  });
  const [org, setOrg] = useState("");
  const [name, setName] = useState("");
  const [editing, setEditing] = useState<{ template: Template; check: TemplateCheck | null } | null>(null);
  const [adding, setAdding] = useState<Template | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["compliance"] });
  const act = async (what: string, f: () => Promise<unknown>) => {
    try { await f(); toast.success(what); refresh(); } catch (e) { toast.error("Not saved", { description: (e as Error).message }); }
  };

  const create = async () => {
    if (!org) { toast.error("Choose a brand"); return; }
    await act("Template added", async () => { await saveTplFn({ data: { organisationId: org, name } }); setName(""); });
  };
  const rename = async (t: Template) => {
    const n = window.prompt("Template name", t.name);
    if (n && n !== t.name) await act("Template renamed", () => saveTplFn({ data: { templateId: t.id, name: n } }));
  };
  const remove = async (t: Template) => {
    if (window.confirm(`Delete the template "${t.name}"? Checks already added to venues stay.`)) await act("Template deleted", () => delTplFn({ data: { templateId: t.id } }));
  };
  const saveCheck = async (fields: CheckFormInput) => {
    if (!editing) return;
    await saveCheckFn({ data: { checkId: editing.check?.id ?? null, templateId: editing.check ? null : editing.template.id, fields } });
    toast.success(editing.check ? "Check saved" : "Check added");
    setEditing(null);
    refresh();
  };

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-5 sm:py-10">
      <PageTitle title="Compliance templates" sub="A brand's standard checks, added to its venues in one go">
        <Link to="/compliance" className="btn-ghost">Back to checks</Link>
      </PageTitle>
      <form className="panel mb-6 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label className="block"><span className="label">Brand</span>
          <select className="field mt-1 block" value={org} onChange={(e) => setOrg(e.target.value)} aria-label="Brand">
            <option value="">{pickerQ.isLoading ? "Loading…" : "Choose a brand"}</option>
            {orgs.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
        <label className="block min-w-0 flex-1"><span className="label">New template</span><input className="field mt-1 w-full" maxLength={200} placeholder="Opening checks" value={name} onChange={(e) => setName(e.target.value)} /></label>
        <button className="btn" type="submit" disabled={!name.trim()}>Add template</button>
      </form>
      {pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load brands. {(pickerQ.error as Error).message}</p>}
      {list.isLoading && <p className="panel text-muted-foreground">Loading templates…</p>}
      {list.isError && <p className="panel text-destructive">Couldn't load templates. {(list.error as Error).message} <button className="underline" onClick={() => void list.refetch()}>Try again</button></p>}
      {list.data?.length === 0 && <p className="panel text-muted-foreground">No templates yet. Add one above, then its checks.</p>}
      <div className="space-y-6">
        {list.data?.map((t) => (
          <section key={t.id} className="panel">
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-display text-xl">{t.name} <span className="text-sm text-muted-foreground">{t.organisationName}</span></h2>
              <div className="flex flex-wrap gap-1">
                <button className="btn" disabled={!t.checks.length} onClick={() => setAdding(t)}>Add to venues</button>
                <button className="btn-ghost py-1" onClick={() => setEditing({ template: t, check: null })}>Add check</button>
                <button className="btn-ghost py-1" onClick={() => void rename(t)}>Rename</button>
                <button className="btn-ghost py-1" onClick={() => void remove(t)}>Delete</button>
              </div>
            </div>
            {t.checks.length === 0 && <p className="text-sm text-muted-foreground">No checks in this template yet.</p>}
            <ul className="divide-y divide-border">
              {t.checks.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="min-w-0"><span className="block">{c.name}</span><span className="text-xs text-muted-foreground">{scheduleLabel(c)}{c.kind === "reading" ? ` · ${rangeLabel(c)}` : " · tick"}</span></span>
                  <span className="flex gap-1">
                    <button className="btn-ghost py-1" onClick={() => setEditing({ template: t, check: c })}>Edit</button>
                    <button className="btn-ghost py-1" onClick={() => window.confirm(`Remove "${c.name}" from this template?`) && void act("Check removed", () => delCheckFn({ data: { checkId: c.id } }))}>Remove</button>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {editing && <ComplianceCheckForm title={editing.check ? `Edit ${editing.check.name}` : `Add check to ${editing.template.name}`} withStart={false} initial={editing.check} onClose={() => setEditing(null)} onSave={saveCheck} />}
      {adding && (active.isError ? <p className="panel text-destructive">Couldn't load venues. {(active.error as Error).message}</p>
        : active.data && <AddToVenues template={adding} venues={active.data.filter((v) => v.organisation_id === adding.organisationId)} onClose={() => setAdding(null)} onDone={refresh} />)}
    </main>
  );
}

/** Choose venues of the template's brand, then show what was added and skipped at each. */
function AddToVenues({ template, venues, onClose, onDone }: { template: Template; venues: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const addFn = useServerFn(addTemplateToVenues);
  const [chosen, setChosen] = useState<string[]>(venues.map((v) => v.id));
  const [result, setResult] = useState<AddResult[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true); setProblem(null);
    try { setResult(await addFn({ data: { templateId: template.id, venueIds: chosen } })); onDone(); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">Add {template.name} to venues</DialogTitle>
          <DialogDescription>Active venues of {template.organisationName}. Checks start today; a name a venue already has is skipped.</DialogDescription>
        </DialogHeader>
        {result ? (
          <ul className="space-y-2 text-sm">
            {result.map((r) => (
              <li key={r.venueId} className="rounded-md border border-border p-2">
                <span className="font-medium">{r.venueName}</span>: {r.added} added{r.skipped.length > 0 && <>, {r.skipped.length} skipped <span className="block text-xs text-muted-foreground">Already there: {r.skipped.join(", ")}</span></>}
              </li>
            ))}
          </ul>
        ) : venues.length === 0 ? <p className="text-sm text-muted-foreground">This brand has no active venues.</p> : (
          <fieldset className="space-y-1">
            <legend className="sr-only">Venues</legend>
            {venues.map((v) => (
              <label key={v.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={chosen.includes(v.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, v.id] : chosen.filter((x) => x !== v.id))} />{v.name}
              </label>
            ))}
          </fieldset>
        )}
        {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
        <DialogFooter className="gap-2">
          <button className="btn-ghost" onClick={onClose} disabled={busy}>{result ? "Close" : "Cancel"}</button>
          {!result && <button className="btn" disabled={busy || chosen.length === 0} onClick={() => void go()}>{busy ? "Adding…" : `Add to ${chosen.length} venue${chosen.length === 1 ? "" : "s"}`}</button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
