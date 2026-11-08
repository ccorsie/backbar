import { londonDate } from "@/lib/compliance";
import { dateLabel } from "@/lib/purchasing";

/** Same wording as the database's refusal. The pages check before saving anything, so a past date stops the save and the send together. */
export const EXPECTED_PAST_MESSAGE = "The expected date can't be in the past.";
/** True when a typed expected date ("" is none) is before today (London). */
export const expectedInPast = (v: string): boolean => v !== "" && v < londonDate();

/** The optional expected delivery date beside Mark as sent. value "" is no date. It can't be set before today (London); the database refuses one anyway. */
export function ExpectedDateField({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <label className="block text-sm">
      <span className="label">Expected delivery date (optional)</span>
      <input type="date" className="field mt-1 block" value={value} min={londonDate()} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export { dateLabel };

/** The red "Late" mark beside a late order. */
export const LateBadge = () => <span className="font-medium text-destructive">Late</span>;
