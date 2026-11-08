import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { validateCheckFields, WEEKDAYS, type CheckKind } from "@/lib/compliance";
import type { ItemView } from "@/lib/checklist.server";

/** What the form sends: check fields (as validateCheckFields takes them) plus the item's place on the list. */
export type ChecklistItemInput = { fields: Record<string, unknown>; section: string | null; position: number | null; optionalWeekdays: number[] };

const numOrNull = (t: string) => (t.trim() === "" ? null : Number(t));

/** Add or edit a checklist item: tick or temperature, daily or weekly, its section, order and the days it isn't required. */
export function ChecklistItemForm({ initial, sections, nextPosition, onClose, onSave, onRemove }: {
  initial: ItemView | null; sections: string[]; nextPosition: number; onClose: () => void; onSave: (d: ChecklistItemInput) => Promise<void>; onRemove?: (() => Promise<void>) | null;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [howTo, setHowTo] = useState(initial?.howTo ?? "");
  const [kind, setKind] = useState<CheckKind>(initial?.kind ?? "tick");
  const [unit, setUnit] = useState(initial?.unit ?? "°C");
  const [min, setMin] = useState(initial?.min?.toString() ?? "");
  const [max, setMax] = useState(initial?.max?.toString() ?? "");
  const [weekly, setWeekly] = useState(initial?.schedule === "weekly");
  const [section, setSection] = useState(initial?.section ?? sections[0] ?? "");
  const [position, setPosition] = useState(String(initial?.position ?? nextPosition));
  const [optional, setOptional] = useState<number[]>(initial?.optionalWeekdays ?? []);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const fields: Record<string, unknown> = {
      name, howTo: howTo || null, kind, unit: kind === "reading" ? unit || null : null, min: numOrNull(min), max: numOrNull(max),
      schedule: weekly ? "weekly" : "daily", weekday: weekly ? 0 : null, ...(initial ? { startDate: initial.startDate } : {}),
    };
    const pos = Number(position);
    try {
      validateCheckFields(fields, { requireStart: !!initial });
      if (!Number.isInteger(pos) || pos < 0 || pos > 100000) throw new Error("Order must be a whole number from 0 to 100000.");
    } catch (e) {
      setProblem((e as Error).message);
      return;
    }
    setBusy(true);
    try {
      await onSave({ fields, section: section.trim() || null, position: pos, optionalWeekdays: weekly ? [] : optional });
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const field = "field mt-1 w-full";
  const toggleDay = (d: number) => setOptional((o) => (o.includes(d) ? o.filter((x) => x !== d) : [...o, d].sort()));
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="font-display">{initial ? `Edit ${initial.name}` : "Add item"}</DialogTitle>
          <DialogDescription>A tick is done or not. A temperature is recorded with initials and flagged when it's outside the limit.</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }} onChange={() => setProblem(null)}>
          <label className="block"><span className="label">Wording</span><input className={field} maxLength={200} value={name} onChange={(e) => setName(e.target.value)} /></label>
          <label className="block"><span className="label">How to (optional)</span><textarea className={field} rows={2} maxLength={1000} value={howTo} onChange={(e) => setHowTo(e.target.value)} /></label>
          <fieldset>
            <legend className="label">Kind</legend>
            <div className="mt-1 flex gap-2">
              {(["tick", "reading"] as const).map((k) => (
                <button key={k} type="button" disabled={!!initial} className={`chip ${kind === k ? "chip-on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === "tick" ? "Tick" : "Temperature"}</button>
              ))}
            </div>
          </fieldset>
          {kind === "reading" && (
            <div className="grid grid-cols-3 gap-2">
              <label className="block"><span className="label">Minimum</span><input className={field} inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></label>
              <label className="block"><span className="label">Maximum</span><input className={field} inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></label>
              <label className="block"><span className="label">Unit</span><input className={field} maxLength={20} value={unit} onChange={(e) => setUnit(e.target.value)} /></label>
            </div>
          )}
          <fieldset>
            <legend className="label">How often</legend>
            <div className="mt-1 flex gap-2">
              <button type="button" disabled={!!initial} className={`chip ${!weekly ? "chip-on" : ""}`} aria-pressed={!weekly} onClick={() => setWeekly(false)}>Every opening</button>
              <button type="button" disabled={!!initial} className={`chip ${weekly ? "chip-on" : ""}`} aria-pressed={weekly} onClick={() => setWeekly(true)}>Once a week</button>
            </div>
          </fieldset>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-2 block">
              <span className="label">Section</span>
              <input className={field} list="checklist-sections" maxLength={200} value={section} onChange={(e) => setSection(e.target.value)} />
              <datalist id="checklist-sections">{sections.map((s) => <option key={s} value={s} />)}</datalist>
            </label>
            <label className="block"><span className="label">Order</span><input className={field} inputMode="numeric" value={position} onChange={(e) => setPosition(e.target.value)} /></label>
          </div>
          {!weekly && (
            <fieldset>
              <legend className="label">Not required on (staff can still tick it)</legend>
              <div className="mt-1 flex flex-wrap gap-2">
                {WEEKDAYS.map((d, i) => <button key={d} type="button" className={`chip ${optional.includes(i) ? "chip-on" : ""}`} aria-pressed={optional.includes(i)} onClick={() => toggleDay(i)}>{d.slice(0, 3)}</button>)}
              </div>
            </fieldset>
          )}
          {initial && <p className="text-xs text-muted-foreground">Kind and how often can't change once an item has history. Archive it and add a new one instead.</p>}
          {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
          <DialogFooter className="gap-2">
            {onRemove && (
              <button type="button" className="btn-ghost text-destructive sm:mr-auto" disabled={busy} onClick={async () => {
                setBusy(true);
                try { await onRemove(); } catch (e) { setProblem((e as Error).message); } finally { setBusy(false); }
              }}>Remove item</button>
            )}
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
