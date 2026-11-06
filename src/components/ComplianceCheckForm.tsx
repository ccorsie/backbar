import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { londonDate, validateCheckFields, WEEKDAYS, type CheckKind, type Schedule } from "@/lib/compliance";

export type CheckFormValue = { name: string; howTo: string | null; kind: CheckKind; unit: string | null; min: number | null; max: number | null; schedule: Schedule; weekday: number | null; dayOfMonth: number | null; everyN: number | null; startDate?: string | undefined };
/** What the form sends: the camelCase fields validateCheckFields (and the server wrappers) take. */
export type CheckFormInput = Record<string, unknown>;

const numOrNull = (t: string) => (t.trim() === "" ? null : Number(t));

/** Add or edit a check (withStart) or a template check (no start date). Validated here exactly as on the server; the server's message is shown if it still refuses. */
export function ComplianceCheckForm({ initial, withStart, title, onClose, onSave }: { initial: CheckFormValue | null; withStart: boolean; title: string; onClose: () => void; onSave: (fields: CheckFormInput) => Promise<void> }) {
  const [name, setName] = useState(initial?.name ?? "");
  const [howTo, setHowTo] = useState(initial?.howTo ?? "");
  const [kind, setKind] = useState<CheckKind>(initial?.kind ?? "tick");
  const [unit, setUnit] = useState(initial?.unit ?? "");
  const [min, setMin] = useState(initial?.min?.toString() ?? "");
  const [max, setMax] = useState(initial?.max?.toString() ?? "");
  const [schedule, setSchedule] = useState<Schedule>(initial?.schedule ?? "daily");
  const [weekday, setWeekday] = useState(initial?.weekday ?? 0);
  const [dayOfMonth, setDayOfMonth] = useState(initial?.dayOfMonth?.toString() ?? "1");
  const [everyN, setEveryN] = useState(initial?.everyN?.toString() ?? "2");
  const [startDate, setStartDate] = useState(initial?.startDate ?? londonDate());
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const fields: CheckFormInput = {
      name, howTo: howTo || null, kind, unit: unit || null, min: numOrNull(min), max: numOrNull(max), schedule,
      weekday, dayOfMonth: Number(dayOfMonth), everyN: Number(everyN), ...(withStart ? { startDate } : {}),
    };
    try {
      validateCheckFields(fields, { requireStart: withStart });
    } catch (e) {
      setProblem((e as Error).message);
      return;
    }
    setBusy(true);
    try {
      await onSave(fields);
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const field = "field mt-1 w-full";
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">{title}</DialogTitle>
          <DialogDescription>A tick is done or not; a reading is checked against its range, and out of range needs a note.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} onChange={() => setProblem(null)}>
          <label className="block"><span className="label">Name</span><input className={field} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block"><span className="label">How to (optional)</span><textarea className={field} rows={2} maxLength={1000} value={howTo} onChange={(e) => setHowTo(e.target.value)} /></label>
          <fieldset>
            <legend className="label">Kind</legend>
            <div className="mt-1 flex gap-2">
              {(["tick", "reading"] as const).map((k) => <button key={k} type="button" className={`chip ${kind === k ? "chip-on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === "tick" ? "Tick" : "Reading"}</button>)}
            </div>
          </fieldset>
          {kind === "reading" && (
            <div className="grid grid-cols-3 gap-2">
              <label className="block"><span className="label">Minimum</span><input className={field} inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></label>
              <label className="block"><span className="label">Maximum</span><input className={field} inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></label>
              <label className="block"><span className="label">Unit</span><input className={field} maxLength={20} placeholder="°C" value={unit} onChange={(e) => setUnit(e.target.value)} /></label>
            </div>
          )}
          <label className="block">
            <span className="label">Schedule</span>
            <select className={field} value={schedule} onChange={(e) => setSchedule(e.target.value as Schedule)}>
              <option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="every_n_days">Every few days</option>
            </select>
          </label>
          {schedule === "weekly" && <label className="block"><span className="label">Due by</span><select className={field} value={weekday} onChange={(e) => setWeekday(Number(e.target.value))}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>}
          {schedule === "monthly" && <label className="block"><span className="label">Due by day of the month (31 = last day)</span><input className={field} inputMode="numeric" value={dayOfMonth} onChange={(e) => setDayOfMonth(e.target.value)} /></label>}
          {schedule === "every_n_days" && <label className="block"><span className="label">Every how many days</span><input className={field} inputMode="numeric" value={everyN} onChange={(e) => setEveryN(e.target.value)} /></label>}
          {withStart && <label className="block"><span className="label">Starts</span><input type="date" className={field} value={startDate} onChange={(e) => setStartDate(e.target.value)} /></label>}
          {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
          <DialogFooter className="gap-2">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
