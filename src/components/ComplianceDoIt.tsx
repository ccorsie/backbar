import { useEffect, useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { doItProblem, rangeLabel, readingResult, type CheckKind } from "@/lib/compliance";

export type DoItCheck = { id: string; name: string; howTo: string | null; kind: CheckKind; unit: string | null; min: number | null; max: number | null };
export type DoItInput = { reading: number | null; note: string | null; photo: File | null };

/**
 * Do it: a tick is one tap; a reading shows its range, warns when out of range and then needs a note (the database refuses one without). Photo optional.
 * correcting names the entry being put right (a correction is a new entry for that entry's period). onSubmit does the upload and save; its error is shown here.
 */
export function ComplianceDoIt({ check, correcting, onClose, onSubmit }: { check: DoItCheck | null; correcting?: string | null | undefined; onClose: () => void; onSubmit: (d: DoItInput) => Promise<void> }) {
  const [reading, setReading] = useState("");
  const [note, setNote] = useState("");
  const [photo, setPhoto] = useState<File | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setReading(""); setNote(""); setPhoto(null); setProblem(null); setBusy(false); }, [check?.id, correcting]);
  if (!check) return null;
  const n = Number(reading);
  const out = check.kind === "reading" && reading.trim() !== "" && Number.isFinite(n) && readingResult(check, n) === "failed";
  const submit = async () => {
    const p = doItProblem(check, reading, note);
    setProblem(p);
    if (p) return;
    setBusy(true);
    try {
      await onSubmit({ reading: check.kind === "reading" ? n : null, note: note.trim() || null, photo });
    } catch (e) {
      setProblem((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="font-display">{correcting ? `Correct: ${check.name}` : check.name}</DialogTitle>
          <DialogDescription>{correcting ? `Putting right the entry from ${correcting}. The original stays in the history.` : check.howTo || (check.kind === "tick" ? "Tick it off when it's done." : "Enter what you read.")}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }} noValidate>
          {check.kind === "reading" && (
            <label className="block">
              <span className="label">Reading{check.unit ? ` (${check.unit})` : ""}</span>
              <input autoFocus type="text" inputMode="decimal" className="field mt-1 w-full text-2xl" aria-label="Reading" value={reading} onChange={(e) => { setReading(e.target.value); setProblem(null); }} />
              <span className="mt-1 block text-sm text-muted-foreground">Should be {rangeLabel(check)}</span>
              {out && <span className="mt-1 block text-sm text-destructive">Out of range: say what you did in the note.</span>}
            </label>
          )}
          <label className="block">
            <span className="label">Note{out ? "" : " (optional)"}</span>
            <textarea className="field mt-1 w-full" rows={out ? 3 : 2} maxLength={1000} aria-label="Note" value={note} onChange={(e) => { setNote(e.target.value); setProblem(null); }} />
          </label>
          <label className="block">
            <span className="label">Photo (optional)</span>
            <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" className="mt-1 block w-full text-sm" aria-label="Photo" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          </label>
          {problem && <p className="text-sm text-destructive" role="alert">{problem}</p>}
          <DialogFooter className="gap-2">
            <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
            <button type="submit" className="btn w-full py-3 text-base sm:w-auto" disabled={busy}>{busy ? "Saving…" : check.kind === "tick" ? "Done" : "Save reading"}</button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
