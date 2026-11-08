import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { ChecklistItemForm, type ChecklistItemInput } from "@/components/ChecklistItemForm";
import { Sheet as Panel, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { meta } from "@/lib/meta";
import { currentEntries, dailyItems, isRequiredOn, itemProblem, sectionsOf, type ChecklistEntry } from "@/lib/checklist";
import { dayLabel, dayOfWeek, isDate, parseReading, rangeLabel, readingResult, WEEKDAYS } from "@/lib/compliance";
import { addChecklistItem, archiveChecklist, getChecklist, getChecklistHistory, managerSignChecklist, placeChecklistItem, recordChecklistItem, staffSignChecklist } from "@/lib/checklist.functions";
import type { Checklist, ItemView } from "@/lib/checklist.server";
import { archiveComplianceCheck, saveComplianceCheck } from "@/lib/compliance.functions";

export const Route = createFileRoute("/_authenticated/compliance/checklist/$listId")({
  head: () => meta("Checklist", "A venue's opening checklist: today's checks, temperatures, weekly tasks and sign-off, and past checklists by date."),
  validateSearch: (q: Record<string, unknown>): { date?: string } => (isDate(q["date"]) ? { date: q["date"] as string } : {}),
  component: ChecklistPage,
});

const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });

function ChecklistPage() {
  const { listId } = Route.useParams();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const getFn = useServerFn(getChecklist);
  const q = useQuery({ queryKey: ["checklist", listId, search.date ?? "today"], queryFn: () => getFn({ data: { listId, date: search.date ?? null } }) });
  const [showHistory, setShowHistory] = useState(false);
  const pickDate = (date: string) => void navigate({ search: date && date !== q.data?.today ? { date } : {} });

  if (q.isLoading) return <main className="mx-auto max-w-3xl px-4 py-8"><p className="panel text-muted-foreground">Loading checklist…</p></main>;
  if (q.isError) return <main className="mx-auto max-w-3xl px-4 py-8"><p className="panel text-destructive">Couldn't load the checklist. {(q.error as Error).message} <button className="underline" onClick={() => void q.refetch()}>Try again</button></p></main>;
  if (!q.data) return <main className="mx-auto max-w-3xl px-4 py-8"><p className="panel text-muted-foreground">This checklist isn't available.</p></main>;
  const c = q.data;
  return (
    <main className="mx-auto max-w-3xl px-4 pb-28 pt-6 sm:px-5 sm:pt-10">
      <PageTitle title={c.list.name} sub={c.list.venueName}>
        <div className="flex flex-wrap items-center gap-2">
          <Link to="/compliance" search={{ venue: `venue:${c.list.venueId}` }} className="btn-ghost">Compliance</Link>
          <button className="btn-ghost" onClick={() => setShowHistory(true)}>Past checklists</button>
        </div>
      </PageTitle>
      <Body c={c} onPickDate={pickDate} />
      <History listId={listId} open={showHistory} onClose={() => setShowHistory(false)} onPick={(d) => { setShowHistory(false); pickDate(d); }} />
    </main>
  );
}

function Body({ c, onPickDate }: { c: Checklist; onPickDate: (d: string) => void }) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ["checklist"] });
  const [editing, setEditing] = useState<ItemView | "new" | null>(null);
  const [setup, setSetup] = useState(false);
  const recordFn = useServerFn(recordChecklistItem);
  const current = currentEntries(c.entries);
  const daily = dailyItems(c.items.filter((i) => !i.archivedAt || current.has(i.id)));
  const locked = !!c.submission?.managerSignedAt;

  const record = async (item: ItemView, d: { reading?: number | null; initials?: string | null; cleared: boolean }) => {
    try {
      await recordFn({ data: { checkId: item.id, reading: d.reading ?? null, initials: d.initials ?? null, note: null, cleared: d.cleared } });
      refresh();
    } catch (e) {
      toast.error("Not saved", { description: (e as Error).message });
      throw e;
    }
  };

  return (
    <>
      <section className="panel mb-4" aria-label="Checklist details">
        <p className="label mb-2 uppercase tracking-wide">{c.list.name}</p>
        <dl className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="label">Date</dt>
            <dd><input type="date" className="field mt-1 w-full" value={c.date} max={c.today} onChange={(e) => e.target.value && onPickDate(e.target.value)} aria-label="Checklist date" /></dd>
          </div>
          <div><dt className="label">Opening staff member</dt><dd className="mt-1 break-words">{c.submission?.staffSignedEmail ?? <span className="text-muted-foreground">Not signed yet</span>}</dd></div>
          <div><dt className="label">Manager on duty</dt><dd className="mt-1 break-words">{c.submission?.managerSignedEmail ?? <span className="text-muted-foreground">Not signed off yet</span>}</dd></div>
        </dl>
        {c.list.instruction && <p className="mt-3 text-sm">{c.list.instruction}</p>}
        {!c.isToday && <p className="mt-3 text-sm text-muted-foreground">You're looking at {dayLabel(c.date)}. <button className="underline" onClick={() => onPickDate(c.today)}>Back to today</button></p>}
        {locked && <p className="mt-3 rounded-md bg-muted p-2 text-sm">Signed off by {c.submission!.managerSignedEmail} at {when(c.submission!.managerSignedAt!)}. This checklist can't be changed.</p>}
        {!c.isToday && !c.submission && <p className="mt-3 text-sm text-destructive">No checklist was recorded on this day.</p>}
      </section>

      {c.me.canManage && c.isToday && (
        <div className="mb-4 flex flex-wrap gap-2">
          <button className="btn-ghost" aria-pressed={setup} onClick={() => setSetup(!setup)}>{setup ? "Done editing" : "Edit items"}</button>
          {setup && <button className="btn-ghost" onClick={() => setEditing("new")}>Add item</button>}
          {setup && <TurnOff c={c} />}
        </div>
      )}

      <div className="space-y-4">
        {sectionsOf(daily).map(([section, items], i) => (
          <section key={section} className="panel" aria-label={section}>
            <h2 className="font-display text-lg">{i + 1}. {section}</h2>
            <ul className="mt-2 divide-y divide-border">
              {items.filter((x) => x.kind === "tick").map((item) => (
                <TickRow key={item.id} item={item} entry={current.get(item.id) ?? null} canRecord={c.me.canRecord}
                  optionalDay={!isRequiredOn(item, c.date) && item.optionalWeekdays.includes(dayOfWeek(c.date)) ? WEEKDAYS[dayOfWeek(c.date)]! : null}
                  onToggle={(done) => record(item, { cleared: !done })} onEdit={setup ? () => setEditing(item) : null} />
              ))}
            </ul>
            {items.some((x) => x.kind === "reading") && (
              <>
                <h3 className="label mt-4">Temperature recording (°C and staff initials)</h3>
                <ul className="mt-1 divide-y divide-border">
                  {items.filter((x) => x.kind === "reading").map((item) => (
                    <ReadingRow key={item.id} item={item} entry={current.get(item.id) ?? null} canRecord={c.me.canRecord} defaultInitials={c.me.initials}
                      onSave={(reading, initials) => record(item, { reading, initials, cleared: false })} onClear={() => record(item, { cleared: true })} onEdit={setup ? () => setEditing(item) : null} />
                  ))}
                </ul>
              </>
            )}
          </section>
        ))}
        {daily.length === 0 && <p className="panel text-muted-foreground">No items on this checklist yet.{c.me.canManage ? " Use Edit items to add them." : ""}</p>}

        {c.weekly && c.weekly.items.length > 0 && <Weekly c={c} onRecord={record} onEdit={setup ? setEditing : null} />}

        <SignOff c={c} />
      </div>

      <div className="fixed inset-x-0 bottom-0 z-10 border-t border-border bg-background/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 text-sm">
          <span>{c.completion.done} of {c.completion.required} required done{c.completion.outOfRange.length ? ` · ${c.completion.outOfRange.length} temperature${c.completion.outOfRange.length === 1 ? "" : "s"} out of range` : ""}</span>
          <span className={c.completion.completed ? "font-medium text-primary" : "font-medium text-destructive"}>Completed: {c.completion.completed ? "YES" : "NO"}</span>
        </div>
      </div>

      {editing && (
        <ItemEditor c={c} item={editing === "new" ? null : editing} onClose={() => setEditing(null)} onDone={() => { setEditing(null); refresh(); }} />
      )}
    </>
  );
}

function TickRow({ item, entry, canRecord, optionalDay, onToggle, onEdit }: {
  item: ItemView; entry: ChecklistEntry | null; canRecord: boolean; optionalDay: string | null; onToggle: (done: boolean) => Promise<void>; onEdit: (() => void) | null;
}) {
  const [busy, setBusy] = useState(false);
  const done = !!entry;
  const toggle = async () => {
    setBusy(true);
    try { await onToggle(!done); } catch { /* shown as a toast */ } finally { setBusy(false); }
  };
  return (
    <li className="flex items-start gap-3 py-2">
      <button type="button" role="checkbox" aria-checked={done} aria-label={item.name} disabled={!canRecord || busy} onClick={() => void toggle()}
        className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-md border-2 text-lg ${done ? "border-primary bg-primary text-primary-foreground" : "border-border"} disabled:opacity-60`}>
        {done ? "✓" : ""}
      </button>
      <div className="min-w-0 flex-1 pt-1">
        <p>{item.name}</p>
        {optionalDay && <p className="text-xs text-muted-foreground">Not required on {optionalDay}s. You can still tick it.</p>}
        {item.howTo && <p className="text-xs text-muted-foreground">{item.howTo}</p>}
        {entry && <p className="text-xs text-muted-foreground">{entry.doneByEmail} at {time(entry.doneAt)}</p>}
      </div>
      {onEdit && <button className="btn-ghost py-1 text-xs" onClick={onEdit}>Edit</button>}
    </li>
  );
}

function ReadingRow({ item, entry, canRecord, defaultInitials, onSave, onClear, onEdit }: {
  item: ItemView; entry: ChecklistEntry | null; canRecord: boolean; defaultInitials: string;
  onSave: (reading: number, initials: string) => Promise<void>; onClear: () => Promise<void>; onEdit: (() => void) | null;
}) {
  const [reading, setReading] = useState("");
  const [initials, setInitials] = useState(defaultInitials);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [changing, setChanging] = useState(false);
  const typed = parseReading(reading);
  const flaggedTyped = typed !== null && readingResult(item, typed) === "failed";
  const flagged = entry?.reading != null && (entry.result === "failed" || readingResult(item, entry.reading) === "failed");
  const save = async () => {
    const p = itemProblem(item, reading, initials);
    if (p) { setProblem(p); return; }
    setBusy(true);
    try { await onSave(typed!, initials.trim().toUpperCase()); setReading(""); setChanging(false); } catch { /* shown as a toast */ } finally { setBusy(false); }
  };
  const showForm = canRecord && (!entry || changing);
  return (
    <li className="py-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">{item.name}</p>
          <p className="text-xs text-muted-foreground">Limit: {rangeLabel(item)}</p>
        </div>
        {onEdit && <button className="btn-ghost py-1 text-xs" onClick={onEdit}>Edit</button>}
      </div>
      {entry && !changing && (
        <div className={`mt-1 flex flex-wrap items-center gap-2 text-sm ${flagged ? "text-destructive" : ""}`}>
          <span className="font-medium">{entry.reading}{item.unit ? ` ${item.unit}` : ""}</span>
          <span>· {entry.initials}</span>
          <span className="text-xs text-muted-foreground">{entry.doneByEmail} at {time(entry.doneAt)}</span>
          {flagged && <span className="rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium">Out of range: tell the manager</span>}
          {canRecord && <button className="btn-ghost py-1 text-xs" onClick={() => { setChanging(true); setReading(String(entry.reading)); }}>Change</button>}
          {canRecord && <button className="btn-ghost py-1 text-xs" disabled={busy} onClick={() => void onClear().catch(() => undefined)}>Clear</button>}
        </div>
      )}
      {!entry && !canRecord && <p className="mt-1 text-sm text-destructive">Not recorded</p>}
      {showForm && (
        <form className="mt-2 flex flex-wrap items-end gap-2" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} onChange={() => setProblem(null)}>
          <label className="block"><span className="label">°C</span><input className={`field mt-1 w-24 ${flaggedTyped ? "border-destructive" : ""}`} inputMode="decimal" enterKeyHint="next" value={reading} onChange={(e) => setReading(e.target.value)} aria-label={`${item.name} temperature`} /></label>
          <label className="block"><span className="label">Initials</span><input className="field mt-1 w-20 uppercase" maxLength={5} autoCapitalize="characters" value={initials} onChange={(e) => setInitials(e.target.value)} aria-label={`${item.name} initials`} /></label>
          <button type="submit" className="btn min-h-11 px-4" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          {changing && <button type="button" className="btn-ghost min-h-11" onClick={() => setChanging(false)}>Cancel</button>}
          {flaggedTyped && <p className="w-full text-sm text-destructive">That's outside the limit. It will be flagged to the manager.</p>}
          {problem && <p className="w-full text-sm text-destructive" role="alert">{problem}</p>}
        </form>
      )}
    </li>
  );
}

function Weekly({ c, onRecord, onEdit }: { c: Checklist; onRecord: (item: ItemView, d: { cleared: boolean }) => Promise<void>; onEdit: ((i: ItemView) => void) | null }) {
  const w = c.weekly!;
  const byId = new Map(c.items.map((i) => [i.id, i]));
  const doneCount = w.items.filter((x) => x.doneAt).length;
  return (
    <section className="panel" aria-label="Weekly tasks">
      <h2 className="font-display text-lg">Weekly bar opening / preparation tasks</h2>
      <p className="text-xs text-muted-foreground">Once a week, {dayLabel(w.week.start)} to {dayLabel(w.week.end)}. Ticked off when done. Not part of the daily checklist.</p>
      <p className={`mt-2 text-sm ${w.allDone ? "text-primary" : ""}`}>
        {w.allDone ? "All done this week." : `${doneCount} of ${w.items.length} done this week.`}
        {w.lastDoneAt && ` Weekly tasks completed by: ${w.lastDoneByEmail}. Date: ${dayLabel(w.lastDoneAt.slice(0, 10))}.`}
      </p>
      <ul className="mt-2 divide-y divide-border">
        {w.items.map((x) => {
          const item = byId.get(x.item.id)!;
          return (
            <WeeklyRow key={x.item.id} item={item} doneAt={x.doneAt} doneBy={x.doneByEmail} canRecord={c.me.canRecordWeekly}
              onToggle={(done) => onRecord(item, { cleared: !done })} onEdit={onEdit ? () => onEdit(item) : null} />
          );
        })}
      </ul>
    </section>
  );
}

function WeeklyRow({ item, doneAt, doneBy, canRecord, onToggle, onEdit }: { item: ItemView; doneAt: string | null; doneBy: string | null; canRecord: boolean; onToggle: (done: boolean) => Promise<void>; onEdit: (() => void) | null }) {
  const [busy, setBusy] = useState(false);
  const done = !!doneAt;
  return (
    <li className="flex items-start gap-3 py-2">
      <button type="button" role="checkbox" aria-checked={done} aria-label={item.name} disabled={!canRecord || busy}
        onClick={() => { setBusy(true); void onToggle(!done).catch(() => undefined).finally(() => setBusy(false)); }}
        className={`mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-md border-2 text-lg ${done ? "border-primary bg-primary text-primary-foreground" : "border-border"} disabled:opacity-60`}>
        {done ? "✓" : ""}
      </button>
      <div className="min-w-0 flex-1 pt-1">
        <p>{item.name}</p>
        {done && <p className="text-xs text-muted-foreground">Done by {doneBy} on {when(doneAt!)}</p>}
      </div>
      {onEdit && <button className="btn-ghost py-1 text-xs" onClick={onEdit}>Edit</button>}
    </li>
  );
}

function SignOff({ c }: { c: Checklist }) {
  const qc = useQueryClient();
  const staffFn = useServerFn(staffSignChecklist), managerFn = useServerFn(managerSignChecklist);
  const [issues, setIssues] = useState(c.submission?.issues ?? "");
  const [busy, setBusy] = useState(false);
  const s = c.submission;
  const locked = !!s?.managerSignedAt;
  // Once signed off, the stored answer stands; before that it is worked out live from the items.
  const completed = locked ? !!s!.completed : c.completion.completed;
  const hasIssues = locked ? !!s!.hasIssues : c.completion.hasIssues;
  const run = async (f: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await f(); toast.success(ok); void qc.invalidateQueries({ queryKey: ["checklist"] }); void qc.invalidateQueries({ queryKey: ["compliance"] }); }
    catch (e) { toast.error("Not signed", { description: (e as Error).message }); }
    finally { setBusy(false); }
  };
  return (
    <section className="panel" aria-label="Opening sign-off">
      <h2 className="font-display text-lg">Opening sign-off</h2>
      <p className="mt-2 text-sm">Opening checks completed: <strong className={completed ? "text-primary" : "text-destructive"}>{completed ? "YES" : "NO"}</strong>
        {hasIssues && <span className="ml-2 rounded bg-destructive/10 px-1.5 py-0.5 text-xs font-medium text-destructive">Has issues</span>}</p>
      <p className="text-xs text-muted-foreground">Worked out from the items required today, not typed in.</p>
      {c.completion.incomplete.length > 0 && (
        <div className="mt-3">
          <p className="label text-destructive">Not done ({c.completion.incomplete.length})</p>
          <ul className="mt-1 list-disc pl-5 text-sm">{c.completion.incomplete.map((i) => <li key={i.id}>{i.name}</li>)}</ul>
        </div>
      )}
      {c.completion.outOfRange.length > 0 && (
        <div className="mt-3">
          <p className="label text-destructive">Temperatures out of range</p>
          <ul className="mt-1 list-disc pl-5 text-sm text-destructive">{c.completion.outOfRange.map((o) => <li key={o.item.id}>{o.item.name}: {o.reading}{o.item.unit ? ` ${o.item.unit}` : ""} (limit {rangeLabel(o.item)})</li>)}</ul>
        </div>
      )}
      <label className="mt-4 block">
        <span className="label">Any shortages, issues or maintenance required</span>
        {c.me.canRecord
          ? <textarea className="field mt-1 w-full" rows={3} maxLength={2000} value={issues} onChange={(e) => setIssues(e.target.value)} />
          : <p className="mt-1 whitespace-pre-wrap break-words text-sm">{s?.issues || <span className="text-muted-foreground">None written</span>}</p>}
      </label>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-md border border-border p-3">
          <p className="label">Staff signature</p>
          {s?.staffSignedAt ? <p className="mt-1 break-words text-sm">{s.staffSignedEmail}<br /><span className="text-xs text-muted-foreground">{when(s.staffSignedAt)}</span></p> : <p className="mt-1 text-sm text-muted-foreground">Not signed</p>}
          {c.me.canRecord && (
            <button className="btn mt-2 min-h-11 w-full" disabled={busy} onClick={() => void run(() => staffFn({ data: { listId: c.list.id, issues: issues || null } }), "Signed")}>
              {s?.staffSignedAt ? "Sign again as " : "Sign as "}{c.me.email}
            </button>
          )}
        </div>
        <div className="rounded-md border border-border p-3">
          <p className="label">Manager sign-off</p>
          {s?.managerSignedAt ? <p className="mt-1 break-words text-sm">{s.managerSignedEmail}<br /><span className="text-xs text-muted-foreground">{when(s.managerSignedAt)}</span></p> : <p className="mt-1 text-sm text-muted-foreground">Not signed off</p>}
          {c.me.canSignOff && (
            <button className="btn mt-2 min-h-11 w-full" disabled={busy} onClick={() => { if (window.confirm("Sign off this checklist? It can't be changed afterwards.")) void run(() => managerFn({ data: { submissionId: s!.id } }), "Signed off"); }}>
              Sign off as {c.me.email}
            </button>
          )}
          {!s?.managerSignedAt && s?.staffSignedAt && s.staffSignedBy === c.me.userId && <p className="mt-2 text-xs text-muted-foreground">A manager other than you signs this off.</p>}
        </div>
      </div>
    </section>
  );
}

function TurnOff({ c }: { c: Checklist }) {
  const qc = useQueryClient();
  const archiveFn = useServerFn(archiveChecklist);
  const navigate = Route.useNavigate();
  return (
    <button className="btn-ghost text-destructive" onClick={async () => {
      if (!window.confirm(`Turn off ${c.list.name} at ${c.list.venueName}? Past checklists stay.`)) return;
      try {
        await archiveFn({ data: { listId: c.list.id } });
        toast.success(`${c.list.name} turned off`);
        void qc.invalidateQueries({ queryKey: ["compliance"] });
        void navigate({ to: "/compliance", search: { venue: `venue:${c.list.venueId}` } });
      } catch (e) { toast.error("Not turned off", { description: (e as Error).message }); }
    }}>Turn off checklist</button>
  );
}

function ItemEditor({ c, item, onClose, onDone }: { c: Checklist; item: ItemView | null; onClose: () => void; onDone: () => void }) {
  const addFn = useServerFn(addChecklistItem), placeFn = useServerFn(placeChecklistItem), saveFn = useServerFn(saveComplianceCheck), archiveFn = useServerFn(archiveComplianceCheck);
  const active = c.items.filter((i) => !i.archivedAt);
  const sections = sectionsOf(active).map(([s]) => s);
  const nextPosition = active.reduce((m, i) => Math.max(m, i.position), 0) + 10;
  const save = async (d: ChecklistItemInput) => {
    if (item) {
      await saveFn({ data: { checkId: item.id, venueId: null, fields: d.fields } });
      await placeFn({ data: { checkId: item.id, section: d.section, position: d.position, optionalWeekdays: d.optionalWeekdays } });
    } else {
      await addFn({ data: { listId: c.list.id, fields: d.fields, section: d.section, position: d.position, optionalWeekdays: d.optionalWeekdays } });
    }
    toast.success(item ? "Item saved" : "Item added");
    onDone();
  };
  const remove = item ? async () => {
    if (!window.confirm(`Remove "${item.name}" from this checklist? Its history stays.`)) return;
    await archiveFn({ data: { checkId: item.id, archived: true } });
    toast.success("Item removed");
    onDone();
  } : null;
  return <ChecklistItemForm initial={item} sections={sections} nextPosition={nextPosition} onClose={onClose} onSave={save} onRemove={remove} />;
}

function History({ listId, open, onClose, onPick }: { listId: string; open: boolean; onClose: () => void; onPick: (date: string) => void }) {
  const historyFn = useServerFn(getChecklistHistory);
  const q = useQuery({ queryKey: ["checklist", listId, "history"], enabled: open, queryFn: () => historyFn({ data: { listId } }) });
  return (
    <Panel open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="font-display">Past checklists</SheetTitle>
          <SheetDescription>Newest first. A signed-off checklist can't be changed.</SheetDescription>
        </SheetHeader>
        <div className="mt-4 space-y-2">
          {q.isLoading && <p className="text-muted-foreground">Loading…</p>}
          {q.isError && <p className="text-destructive">Couldn't load past checklists. {(q.error as Error).message}</p>}
          {q.data?.length === 0 && <p className="text-muted-foreground">None recorded yet.</p>}
          {q.data?.map((s) => (
            <button key={s.id} className="block w-full rounded-md border border-border p-3 text-left text-sm hover:bg-muted" onClick={() => onPick(s.onDate)}>
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{dayLabel(s.onDate)}</span>
                <span className={s.managerSignedAt ? (s.completed ? "text-primary" : "text-destructive") : "text-muted-foreground"}>
                  {s.managerSignedAt ? `Completed: ${s.completed ? "YES" : "NO"}` : "Not signed off"}{s.hasIssues ? " · has issues" : ""}
                </span>
              </span>
              <span className="block break-words text-xs text-muted-foreground">Staff: {s.staffSignedEmail ?? "not signed"} · Manager: {s.managerSignedEmail ?? "not signed off"}</span>
            </button>
          ))}
        </div>
      </SheetContent>
    </Panel>
  );
}
