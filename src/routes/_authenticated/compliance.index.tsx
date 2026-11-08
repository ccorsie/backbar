import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { ComplianceCheckForm, type CheckFormInput } from "@/components/ComplianceCheckForm";
import { ComplianceDoIt, type DoItInput } from "@/components/ComplianceDoIt";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { Sheet as Panel, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { meta } from "@/lib/meta";
import { dayLabel, groupBySchedule, rangeLabel, scheduleHeading, scheduleLabel, statusText, summariseStatuses, type ComplianceCounts, type Status } from "@/lib/compliance";
import { archiveComplianceCheck, completeComplianceCheck, getComplianceHistory, getComplianceOverview, getComplianceSheet, saveComplianceCheck } from "@/lib/compliance.functions";
import type { CheckView, EntryView } from "@/lib/compliance.server";
import { enableChecklist, getVenueChecklists } from "@/lib/checklist.functions";
import type { ListSummary } from "@/lib/checklist.server";
import { discardCompliancePhoto, uploadCompliancePhoto } from "@/lib/compliance-photos";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { scopeLabel } from "@/lib/venue-picker";
import { useVenue } from "@/lib/store";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/compliance/")({
  head: () => meta("Compliance", "Daily, weekly and monthly checks at each venue: what's due, overdue and failed."),
  // The venue scope, as Stock: all, org:<id> or venue:<id>. Only head office can choose; staff always get their own venue.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Compliance,
});

const tone: Record<Status, string> = { done: "text-primary", failed: "text-destructive", overdue: "text-destructive", due: "", not_started: "text-muted-foreground" };
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const readingText = (e: { reading: number | null }, c: { unit: string | null }) => (e.reading === null ? "" : ` · ${e.reading}${c.unit ? ` ${c.unit}` : ""}`);

function Compliance() {
  const { role } = Route.useRouteContext();
  const headOffice = can(role, "seeAllCompliance");
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  const scope: VenueScope | null = headOffice ? parseScope(search.venue) : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const choose = (s: VenueScope) => void navigate({ search: { venue: scopeParam(s) } });

  if (!scope) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;
  const label = headOffice ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-5 sm:py-10">
      <PageTitle title="Compliance" sub={label}>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {headOffice && <VenuePicker value={scope} onChange={choose} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
          {can(role, "complianceTemplates") && <Link to="/compliance/templates" className="btn-ghost">Templates</Link>}
        </div>
      </PageTitle>
      {headOffice && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
      {scope.kind === "venue" ? <VenueSheet venueId={scope.id} /> : <Overview scope={scope} onPick={choose} />}
    </main>
  );
}

const countCard = (title: string, value: number | string, hint?: string, warn?: boolean) => (
  <div key={title} className="panel p-4">
    <p className="label">{title}</p>
    <p className={`mt-1 font-display text-2xl ${warn ? "text-destructive" : "text-primary"}`}>{value}</p>
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
  </div>
);
function CountCards({ c }: { c: ComplianceCounts }) {
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
      {countCard("Due today", c.dueToday)}
      {countCard("Overdue", c.overdue, undefined, c.overdue > 0)}
      {countCard("Failed", c.failed, "latest entry out of range", c.failed > 0)}
      {countCard("Checks set up", c.checks)}
    </div>
  );
}

// ---- All Venues, or one brand: counts per venue ----
function Overview({ scope, onPick }: { scope: VenueScope; onPick: (s: VenueScope) => void }) {
  const overviewFn = useServerFn(getComplianceOverview);
  const q = useQuery({ queryKey: ["compliance", "overview", scopeParam(scope)], queryFn: () => overviewFn({ data: { scope: scopeParam(scope) } }) });
  if (q.isLoading) return <p className="panel text-muted-foreground">Loading checks…</p>;
  if (q.isError) return <p className="panel text-destructive">Couldn't load checks. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  const rows = q.data?.venues ?? [];
  if (!rows.length) return <p className="panel text-muted-foreground">No venues here yet.</p>;
  const total = rows.reduce<ComplianceCounts>((t, v) => ({ dueToday: t.dueToday + v.counts.dueToday, overdue: t.overdue + v.counts.overdue, failed: t.failed + v.counts.failed, checks: t.checks + v.counts.checks }), { dueToday: 0, overdue: 0, failed: 0, checks: 0 });
  return (
    <>
      <p className="mb-3 text-sm text-muted-foreground">Today is {dayLabel(q.data!.today)}. Choose a venue to see its sheet, do checks or set them up.</p>
      <CountCards c={total} />
      <section className="panel overflow-x-auto">
        <h2 className="label mb-2">By venue</h2>
        <table className="w-full text-sm">
          <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Venue</th><th className="font-normal">Brand</th><th className="font-normal">Due today</th><th className="font-normal">Overdue</th><th className="font-normal">Failed</th><th className="font-normal">Checks</th></tr></thead>
          <tbody>
            {rows.map((v) => (
              <tr key={v.venueId} className="border-t border-border">
                <td className="py-2 pr-3"><button className="text-left text-primary hover:underline" onClick={() => onPick({ kind: "venue", id: v.venueId })}>{v.venueName}</button></td>
                <td className="pr-3 text-muted-foreground">{v.organisationName}</td>
                <td className="pr-3">{v.counts.dueToday}</td>
                <td className={`pr-3 ${v.counts.overdue ? "text-destructive" : ""}`}>{v.counts.overdue}</td>
                <td className={`pr-3 ${v.counts.failed ? "text-destructive" : ""}`}>{v.counts.failed}</td>
                <td className="pr-3">{v.counts.checks || <span className="text-muted-foreground">None set up</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}

// ---- One venue's sheet ----
function VenueSheet({ venueId }: { venueId: string }) {
  const { role } = Route.useRouteContext();
  const manage = can(role, "manageCompliance"), complete = can(role, "completeCompliance");
  const qc = useQueryClient();
  const sheetFn = useServerFn(getComplianceSheet), completeFn = useServerFn(completeComplianceCheck), saveFn = useServerFn(saveComplianceCheck), archiveFn = useServerFn(archiveComplianceCheck);
  const sheet = useQuery({ queryKey: ["compliance", "sheet", venueId], queryFn: () => sheetFn({ data: { venueId } }) });
  const [doing, setDoing] = useState<{ check: CheckView; corrects?: EntryView } | null>(null);
  const [editing, setEditing] = useState<CheckView | "new" | null>(null);
  const [history, setHistory] = useState<CheckView | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ["compliance"] });

  if (sheet.isLoading) return <p className="panel text-muted-foreground">Loading checks…</p>;
  if (sheet.isError) return <p className="panel text-destructive">Couldn't load this venue's checks. {(sheet.error as Error).message} <button className="underline" onClick={() => void sheet.refetch()}>Try again</button></p>;
  if (!sheet.data) return <p className="panel text-muted-foreground">This venue's checks aren't available.</p>;
  const s = sheet.data;
  // The sheet's venue is the server's: staff always get their own, whatever was asked.
  const venue = s.venueId;

  const doIt = async (d: DoItInput) => {
    if (!doing) return;
    // The entry has passed the page's checks (Do it validates before calling this). If the database still refuses it, the photo is removed again.
    const photoPath = d.photo ? await uploadCompliancePhoto(venue, d.photo) : null;
    try {
      await completeFn({ data: { checkId: doing.check.id, reading: d.reading, note: d.note, photoPath, correctsEntryId: doing.corrects?.id ?? null } });
    } catch (e) {
      if (photoPath) await discardCompliancePhoto(photoPath);
      throw e;
    }
    toast.success(doing.corrects ? `${doing.check.name} corrected` : `${doing.check.name} done`);
    setDoing(null);
    refresh();
  };
  const save = async (fields: CheckFormInput) => {
    const check = editing === "new" ? null : editing;
    await saveFn({ data: { checkId: check?.id ?? null, venueId: check ? null : venue, fields } });
    toast.success(check ? "Check saved" : "Check added");
    setEditing(null);
    refresh();
  };
  const archive = async (c: CheckView, archived: boolean) => {
    if (archived && !window.confirm(`Archive "${c.name}"? Its history stays, and you can restore it later.`)) return;
    try {
      await archiveFn({ data: { checkId: c.id, archived } });
      toast.success(archived ? `${c.name} archived` : `${c.name} restored`);
      refresh();
    } catch (e) { toast.error(archived ? "Not archived" : "Not restored", { description: (e as Error).message }); }
  };

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{s.venueName} · today is {dayLabel(s.today)}</p>
        {manage && <button className="btn" onClick={() => setEditing("new")}>Add check</button>}
      </div>
      <ChecklistCards venueId={venue} />
      {s.checks.length > 0 && <CountCards c={summariseStatuses(s.checks.map((c) => c.status))} />}
      {s.checks.length === 0 && <p className="panel text-muted-foreground">No checks set up here yet.{manage ? " Add the first one above." : " Ask your Venue Manager to add them."}</p>}
      <div className="space-y-6">
        {groupBySchedule(s.checks).map(([sched, checks]) => (
          <section key={sched} className="panel" aria-label={scheduleHeading[sched]}>
            <h2 className="label mb-2">{scheduleHeading[sched]}</h2>
            <ul className="divide-y divide-border">
              {checks.map((c) => (
                <li key={c.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">{c.name}</p>
                    <p className="text-xs text-muted-foreground">{scheduleLabel(c)}{c.kind === "reading" && ` · ${rangeLabel(c)}`}</p>
                    <p className={`text-sm ${tone[c.status.status]}`}>{statusText(c.status)}</p>
                    <p className="break-words text-xs text-muted-foreground">{c.last ? `Last: ${when(c.last.doneAt)} by ${c.last.doneByEmail}${readingText(c.last, c)}${c.last.result === "failed" ? " (out of range)" : ""}` : "Never done"}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-1">
                    {complete && c.status.status !== "not_started" && <button className="btn min-h-11 px-5" onClick={() => setDoing({ check: c })}>Do it</button>}
                    <button className="btn-ghost py-1" onClick={() => setHistory(c)}>History</button>
                    {manage && <button className="btn-ghost py-1" onClick={() => setEditing(c)}>Edit</button>}
                    {manage && <button className="btn-ghost py-1" onClick={() => void archive(c, true)}>Archive</button>}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {manage && s.archived.length > 0 && (
        <section className="mt-6">
          <button className="btn-ghost" aria-expanded={showArchived} onClick={() => setShowArchived(!showArchived)}>{showArchived ? "Hide" : "Show"} archived checks ({s.archived.length})</button>
          {showArchived && (
            <ul className="panel mt-2 divide-y divide-border">
              {s.archived.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm">{c.name} <span className="text-xs text-muted-foreground">{scheduleLabel(c)}</span></span>
                  <span className="flex gap-1"><button className="btn-ghost py-1" onClick={() => setHistory(c)}>History</button><button className="btn-ghost py-1" onClick={() => void archive(c, false)}>Restore</button></span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <ComplianceDoIt check={doing?.check ?? null} correcting={doing?.corrects ? when(doing.corrects.doneAt) : null} onClose={() => setDoing(null)} onSubmit={doIt} />
      {editing && <ComplianceCheckForm title={editing === "new" ? "Add check" : `Edit ${editing.name}`} withStart initial={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSave={save} />}
      <History check={history} canCorrect={complete && !history?.archivedAt} onClose={() => setHistory(null)} onCorrect={(e) => { if (history) { setDoing({ check: history, corrects: e }); setHistory(null); } }} />
    </>
  );
}

const listState: Record<ListSummary["state"], string> = { not_started: "Not started today", in_progress: "In progress", staff_signed: "Signed by staff, waiting for manager sign-off", signed_off: "Signed off" };

// ---- The venue's checklists (Bar Opening Checklist and the like): today's state, and brand checklists that can be turned on here ----
function ChecklistCards({ venueId }: { venueId: string }) {
  const qc = useQueryClient();
  const listsFn = useServerFn(getVenueChecklists), enableFn = useServerFn(enableChecklist);
  const q = useQuery({ queryKey: ["compliance", "checklists", venueId], queryFn: () => listsFn({ data: { venueId } }) });
  const [busy, setBusy] = useState(false);
  if (q.isError) return <p className="panel mb-6 text-destructive">Couldn't load checklists. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  if (!q.data || (!q.data.lists.length && !q.data.templates.length)) return null;
  const enable = async (templateId: string, name: string) => {
    setBusy(true);
    try {
      const id = await enableFn({ data: { templateId, venueId } });
      toast.success(id ? `${name} turned on` : `${name} is already on here`);
      void qc.invalidateQueries({ queryKey: ["compliance"] });
    } catch (e) { toast.error("Not turned on", { description: (e as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <section className="mb-6 space-y-3" aria-label="Checklists">
      {q.data.lists.map((l) => (
        <Link key={l.id} to="/compliance/checklist/$listId" params={{ listId: l.id }} className="panel block p-4 hover:bg-muted">
          <span className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="font-display text-lg">{l.name}</span>
            <span className={`text-sm ${l.state === "signed_off" ? "text-primary" : l.state === "not_started" ? "text-destructive" : ""}`}>{listState[l.state]}</span>
          </span>
          <span className="block text-sm text-muted-foreground">
            {l.done} of {l.required} required done today{l.hasIssues && <span className="text-destructive"> · has issues</span>}
          </span>
        </Link>
      ))}
      {q.data.templates.map((t) => (
        <div key={t.id} className="panel flex flex-wrap items-center justify-between gap-2 p-4">
          <span><span className="font-medium">{t.name}</span> <span className="text-sm text-muted-foreground">is available for this venue.</span></span>
          <button className="btn" disabled={busy} onClick={() => void enable(t.id, t.name)}>Turn on</button>
        </div>
      ))}
    </section>
  );
}

function History({ check, canCorrect, onClose, onCorrect }: { check: CheckView | null; canCorrect: boolean; onClose: () => void; onCorrect: (e: EntryView) => void }) {
  const historyFn = useServerFn(getComplianceHistory);
  const q = useQuery({ queryKey: ["compliance", "history", check?.id], enabled: !!check, queryFn: () => historyFn({ data: { checkId: check!.id } }) });
  return (
    <Panel open={!!check} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="font-display">{check?.name} history</SheetTitle>
          <SheetDescription>Newest first. Entries can't be changed or deleted; put a mistake right with a correction.</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {q.isLoading && <p className="text-muted-foreground">Loading history…</p>}
          {q.isError && <p className="text-destructive">Couldn't load history. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>}
          {q.data?.length === 0 && <p className="text-muted-foreground">Not done yet.</p>}
          {q.data?.map((e) => (
            <div key={e.id} className="rounded-md border border-border p-3 text-sm">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className={`font-medium ${e.result === "failed" ? "text-destructive" : ""}`}>{e.result === "failed" ? "Failed" : "OK"}{check && readingText(e, check)}</span>
                <span className="text-xs text-muted-foreground">{when(e.doneAt)}</span>
              </div>
              <p className="break-words text-xs text-muted-foreground">{e.doneByEmail} · for {dayLabel(e.periodStart)}{e.correctsEntryId ? " · correction" : ""}</p>
              {e.note && <p className="mt-1 break-words text-xs">{e.note}</p>}
              {e.photoUrl && <a href={e.photoUrl} target="_blank" rel="noreferrer"><img src={e.photoUrl} alt={`Photo for ${check?.name}`} className="mt-2 max-h-48 rounded" loading="lazy" /></a>}
              {canCorrect && <button className="btn-ghost mt-1 py-1 text-xs" onClick={() => onCorrect(e)}>Correct this</button>}
            </div>
          ))}
        </div>
      </SheetContent>
    </Panel>
  );
}
