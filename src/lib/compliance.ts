// Compliance status rules and page helpers. Pure: no database, no browser. The database's compliance_period_start (migration 0030) mirrors periodOf's start,
// and the server (compliance.server.ts) uses checkStatus for every sheet and count, so the page, Home and the server always agree.
// Dates are calendar dates as "YYYY-MM-DD" strings. "Today" is the Europe/London date; day arithmetic is done on UTC midnights, so clock changes never shift a day.

export const SCHEDULES = ["daily", "weekly", "monthly", "every_n_days"] as const;
export type Schedule = (typeof SCHEDULES)[number];
export type CheckKind = "tick" | "reading";
export type CheckSchedule = { schedule: Schedule; weekday: number | null; dayOfMonth: number | null; everyN: number | null; startDate: string };
/** A period's first and last day, and the day it is due by (the last day, except monthly checks, which are due by their day of the month). */
export type Period = { start: string; end: string; dueBy: string };
/** correctsEntryId: the entry this one corrects (same check, same period), or null. */
export type StatusEntry = { id: string; periodStart: string; result: "ok" | "failed"; seq: number; correctsEntryId: string | null };
export type Status = "not_started" | "done" | "failed" | "due" | "overdue";
export type CheckStatus = { status: Status; period: Period | null; dueToday: boolean; missed?: Period; startsOn?: string };

export const statusLabel: Record<Status, string> = { not_started: "Not started", done: "Done", failed: "Failed", due: "Due", overdue: "Overdue" };
export const scheduleHeading: Record<Schedule, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly", every_n_days: "Every few days" };
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

const DAY = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ms = (d: string) => {
  const m = DATE.exec(d);
  if (!m) throw new Error(`Not a date: ${d}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
export const isDate = (d: unknown): d is string => typeof d === "string" && DATE.test(d) && iso(ms(d)) === d;

const london = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" });
/** The Europe/London calendar date at that moment. */
export const londonDate = (at: Date = new Date()): string => london.format(at);
export const addDays = (d: string, n: number): string => iso(ms(d) + n * DAY);
const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY);
/** 0 is Sunday, as Postgres extract(dow). */
export const dayOfWeek = (d: string): number => new Date(ms(d)).getUTCDay();
const lastDayOfMonth = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
const maxDate = (a: string, b: string) => (a > b ? a : b);

/** The period containing a date, starting no earlier than the check's start date. */
export function periodOf(c: CheckSchedule, date: string): Period {
  let start: string, end: string, dueBy: string;
  switch (c.schedule) {
    case "daily":
      start = end = dueBy = date;
      break;
    case "weekly":
      end = addDays(date, (((c.weekday ?? 0) - dayOfWeek(date)) % 7 + 7) % 7);
      start = addDays(end, -6);
      dueBy = end;
      break;
    case "monthly": {
      const t = new Date(ms(date)), y = t.getUTCFullYear(), m0 = t.getUTCMonth(), last = lastDayOfMonth(y, m0);
      start = iso(Date.UTC(y, m0, 1));
      end = iso(Date.UTC(y, m0, last));
      dueBy = iso(Date.UTC(y, m0, Math.min(c.dayOfMonth ?? last, last)));
      break;
    }
    case "every_n_days": {
      const n = c.everyN ?? 1;
      start = addDays(c.startDate, Math.floor(daysBetween(c.startDate, date) / n) * n);
      end = dueBy = addDays(start, n - 1);
      break;
    }
  }
  start = maxDate(start, c.startDate);
  // Started after this period's due day (a monthly check begun late in the month): due by the period's end rather than late from day one.
  if (dueBy < start) dueBy = end;
  return { start, end, dueBy };
}

/** The period before this one, or null when it would begin before the check started. */
export function previousPeriod(c: CheckSchedule, p: Period): Period | null {
  const before = addDays(p.start, -1);
  return before < c.startDate ? null : periodOf(c, before);
}

const inPeriod = (e: StatusEntry, p: Period) => e.periodStart >= p.start && e.periodStart <= p.end;
/**
 * The entries that count, each ranked where its original stands: an entry replaced by a later correction is ignored, and a correction takes the place of the
 * entry it corrects (followed back through any chain of corrections to the original). In each chain the latest correction (highest seq) is the one that counts.
 */
function effective<E extends StatusEntry>(entries: readonly E[]): { entry: E; rank: number }[] {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const rootOf = (e: E): E => {
    let r = e;
    for (let guard = 0; r.correctsEntryId && byId.has(r.correctsEntryId) && guard < entries.length; guard++) r = byId.get(r.correctsEntryId)!;
    return r;
  };
  const chains = new Map<string, { entry: E; rank: number }>();
  for (const e of entries) {
    const root = rootOf(e);
    const cur = chains.get(root.id);
    if (!cur || e.seq > cur.entry.seq) chains.set(root.id, { entry: e, rank: root.seq });
  }
  return [...chains.values()];
}
const latestOf = <E extends StatusEntry>(xs: { entry: E; rank: number }[]): E | null =>
  xs.reduce<{ entry: E; rank: number } | null>((a, x) => (!a || x.rank > a.rank || (x.rank === a.rank && x.entry.seq > a.entry.seq) ? x : a), null)?.entry ?? null;
const latestIn = <E extends StatusEntry>(entries: readonly E[], p: Period): E | null => latestOf(effective(entries).filter((x) => inPeriod(x.entry, p)));
/** The entry that decides a period's status (done or failed), exactly as checkStatus reads it: null when the period has no entry. */
export const latestInPeriod = <E extends StatusEntry>(entries: readonly E[], p: Period): E | null => latestIn(entries, p);
/** "Last done": the latest entry by the same ranking as the status (a correction stands where the entry it corrects stood). */
export const latestEntry = <E extends StatusEntry>(entries: readonly E[]): E | null => latestOf(effective(entries));

/**
 * Done: the latest entry this period is ok. Failed: it is failed. Otherwise overdue when this period's due day has passed, or the previous period ended with
 * no entry at all (missed is that period); else due. Corrections count for their corrected entry's period, so they are just entries with that period start.
 */
export function checkStatus(c: CheckSchedule, entries: readonly StatusEntry[], today: string): CheckStatus {
  if (today < c.startDate) return { status: "not_started", period: null, dueToday: false, startsOn: c.startDate };
  const period = periodOf(c, today);
  const latest = latestIn(entries, period);
  if (latest) return { status: latest.result === "ok" ? "done" : "failed", period, dueToday: false };
  if (period.dueBy < today) return { status: "overdue", period, dueToday: false, missed: period };
  const prev = previousPeriod(c, period);
  if (prev && !entries.some((e) => inPeriod(e, prev))) return { status: "overdue", period, dueToday: false, missed: prev };
  return { status: "due", period, dueToday: period.dueBy === today };
}

const SHORT = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
/** "Fri 6 Nov" for a calendar date. */
export const dayLabel = (d: string): string => SHORT.format(new Date(ms(d)));
/** One day, or "Mon 2 Nov to Sun 8 Nov". */
export const periodLabel = (p: Pick<Period, "start" | "end">): string => (p.start === p.end ? dayLabel(p.start) : `${dayLabel(p.start)} to ${dayLabel(p.end)}`);
/** The status line on the sheet. */
export function statusText(s: CheckStatus): string {
  switch (s.status) {
    case "not_started": return `Starts ${dayLabel(s.startsOn!)}`;
    case "done": return "Done";
    case "failed": return "Failed: needs doing again";
    case "due": return s.dueToday ? "Due today" : `Due by ${dayLabel(s.period!.dueBy)}`;
    case "overdue": return `Overdue: missed ${periodLabel(s.missed!)}`;
  }
}

/** The earliest day any of these checks' statuses depend on: each started check's previous period start (or its current one's when it has none). Null when none has started. */
export function statusWindowStart(checks: readonly CheckSchedule[], today: string): string | null {
  let since: string | null = null;
  for (const c of checks) {
    if (today < c.startDate) continue;
    const cur = periodOf(c, today);
    const from = previousPeriod(c, cur)?.start ?? cur.start;
    if (since === null || from < since) since = from;
  }
  return since;
}

export type ComplianceCounts = { dueToday: number; overdue: number; failed: number; checks: number };
/** Counts for the All Venues and brand views and Home: due today, overdue, failed, and every active check set up. */
export function summariseStatuses(statuses: readonly CheckStatus[]): ComplianceCounts {
  return {
    dueToday: statuses.filter((s) => s.status === "due" && s.dueToday).length,
    overdue: statuses.filter((s) => s.status === "overdue").length,
    failed: statuses.filter((s) => s.status === "failed").length,
    checks: statuses.length,
  };
}

const ordinal = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
export function scheduleLabel(c: Pick<CheckSchedule, "schedule" | "weekday" | "dayOfMonth" | "everyN">): string {
  switch (c.schedule) {
    case "daily": return "Daily";
    case "weekly": return `Weekly, by ${WEEKDAYS[c.weekday ?? 0]}`;
    case "monthly": return `Monthly, by the ${(c.dayOfMonth ?? 31) >= 31 ? "last day" : ordinal(c.dayOfMonth ?? 31)}`;
    case "every_n_days": return c.everyN === 1 ? "Every day" : `Every ${c.everyN} days`;
  }
}

export type Range = { min: number | null; max: number | null };
export function rangeLabel(r: Range & { unit: string | null }): string {
  const u = r.unit ? ` ${r.unit}` : "";
  if (r.min !== null && r.max !== null) return `${r.min} to ${r.max}${u}`;
  if (r.min !== null) return `at least ${r.min}${u}`;
  return `at most ${r.max}${u}`;
}
/** What the database will record for a reading (it decides; this is for the page). */
export const readingResult = (r: Range, reading: number): "ok" | "failed" => ((r.min !== null && reading < r.min) || (r.max !== null && reading > r.max) ? "failed" : "ok");

/** Checks grouped by schedule (daily, weekly, monthly, every N days), each group by name. Empty groups are left out. */
export function groupBySchedule<T extends { name: string; schedule: Schedule }>(checks: readonly T[]): [Schedule, T[]][] {
  return SCHEDULES.map((s): [Schedule, T[]] => [s, checks.filter((c) => c.schedule === s).sort((a, b) => a.name.localeCompare(b.name))]).filter(([, cs]) => cs.length > 0);
}

export const NOTE_MAX = 1000;
const PLAIN_DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;
/** A typed reading as a number: plain decimals only (no hex, exponent, comma or Infinity), else null. */
export const parseReading = (t: string): number | null => {
  const s = t.trim();
  if (!PLAIN_DECIMAL.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};
/** Why Do it can't be sent yet, or null. A reading must be a number; out of range needs a note (the database refuses one without). */
export function doItProblem(c: { kind: CheckKind } & Range, readingText: string, note: string): string | null {
  if (note.length > NOTE_MAX) return `Note must be ${NOTE_MAX} characters or fewer.`;
  if (c.kind === "tick") return null;
  if (!readingText.trim()) return "Enter the reading.";
  const n = parseReading(readingText);
  if (n === null) return "Enter the reading as a number.";
  if (readingResult(c, n) === "failed" && !note.trim()) return "That's out of range. Add a note saying what you did.";
  return null;
}

// ---- Check fields, validated as the database does (save_compliance_check and the template checks), for the server wrappers and the form ----

export type CheckFields = {
  name: string; how_to: string | null; kind: CheckKind; unit: string | null; min: number | null; max: number | null;
  schedule: Schedule; weekday: number | null; day_of_month: number | null; every_n: number | null; start_date: string | null;
};
const wholeIn = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const optNumber = (v: unknown, what: string): number | null => {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${what} must be a number.`);
  return v;
};
const optString = (v: unknown, what: string, max: number): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new Error(`${what} must be text.`);
  const t = v.trim();
  if (t.length > max) throw new Error(`${what} must be ${max} characters or fewer.`);
  return t || null;
};
export const cleanName = (v: unknown): string => {
  const n = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (!n || n.length > 200) throw new Error("Name must be 1 to 200 characters.");
  return n;
};

/** A whole check (camelCase in, the database's field names out). A template check has no start date (pass requireStart false). Throws the message to show. */
export function validateCheckFields(d: any, opts: { requireStart?: boolean } = {}): CheckFields {
  const name = cleanName(d?.name);
  const how_to = optString(d?.howTo, "How to", 1000);
  const kind = d?.kind;
  if (kind !== "tick" && kind !== "reading") throw new Error("Choose tick or reading.");
  let unit: string | null = null, min: number | null = null, max: number | null = null;
  if (kind === "reading") {
    unit = optString(d?.unit, "Unit", 20);
    min = optNumber(d?.min, "Minimum");
    max = optNumber(d?.max, "Maximum");
    if (min === null && max === null) throw new Error("A reading needs a minimum, a maximum or both.");
    if (min !== null && max !== null && min > max) throw new Error("The minimum can't be above the maximum.");
  }
  const schedule = d?.schedule;
  if (!(SCHEDULES as readonly unknown[]).includes(schedule)) throw new Error("Choose a schedule.");
  let weekday: number | null = null, day_of_month: number | null = null, every_n: number | null = null;
  if (schedule === "weekly") { if (!wholeIn(d?.weekday, 0, 6)) throw new Error("Choose a day of the week."); weekday = d.weekday; }
  if (schedule === "monthly") { if (!wholeIn(d?.dayOfMonth, 1, 31)) throw new Error("Day of the month must be 1 to 31."); day_of_month = d.dayOfMonth; }
  if (schedule === "every_n_days") { if (!wholeIn(d?.everyN, 1, 365)) throw new Error("Every how many days must be 1 to 365."); every_n = d.everyN; }
  let start_date: string | null = null;
  if (opts.requireStart !== false) {
    if (!isDate(d?.startDate)) throw new Error("Choose a start date.");
    start_date = d.startDate;
  }
  return { name, how_to, kind, unit, min, max, schedule, weekday, day_of_month, every_n, start_date };
}

/** A check's schedule from its database row. */
export const scheduleOf = (r: { schedule: Schedule; weekday: number | null; day_of_month: number | null; every_n: number | null; start_date: string }): CheckSchedule =>
  ({ schedule: r.schedule, weekday: r.weekday, dayOfMonth: r.day_of_month, everyN: r.every_n, startDate: r.start_date });

/** Photos: the compliance-photos bucket takes JPG, PNG or WebP up to 2 MiB, stored under the venue's id. */
export const PHOTO_BUCKET = "compliance-photos";
export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const photoPath = (venueId: string, fileId: string, type: string) => `${venueId}/${fileId}.${type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg"}`;
