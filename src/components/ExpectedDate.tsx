import { londonDate } from "@/lib/compliance";

/** The optional expected delivery date beside Mark as sent. value "" is no date. It can't be set before today (London); the database refuses one anyway. */
export function ExpectedDateField({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  return (
    <label className="block text-sm">
      <span className="label">Expected delivery date (optional)</span>
      <input type="date" className="field mt-1 block" value={value} min={londonDate()} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
/** A "YYYY-MM-DD" calendar date as "5 Jan 2020". */
export const dateLabel = (d: string): string => day.format(new Date(`${d}T00:00:00Z`));

/** The red "Late" mark beside a late order. */
export const LateBadge = () => <span className="font-medium text-destructive">Late</span>;
