// Checklists (Bar Opening Checklist and the like, migration 0036): a venue's list groups ordinary compliance checks into sections, recorded one day at a
// time as a submission that staff sign and a manager signs off. Pure: no database, no browser. The database's checklist_summary mirrors checklistCompletion,
// and works out the stored completed / has_issues itself at manager sign-off, so the page and the record always agree.
// Daily items make up the day's checklist. Weekly items are tracked on their own, Monday to Sunday, and are never part of a daily submission.

import { dayOfWeek, parseReading, periodOf, readingResult, type CheckKind, type Period, type Schedule } from "./compliance";

export type ChecklistItem = {
  id: string; name: string; section: string | null; position: number; kind: CheckKind; unit: string | null; min: number | null; max: number | null;
  schedule: Schedule; weekday: number | null; optionalWeekdays: number[]; startDate: string;
};
/** One recorded tick or reading. cleared: an untick (the item counts as not done again). Entries are append-only; the latest per item decides. */
export type ChecklistEntry = {
  id: string; seq: number; checkId: string; periodStart: string; reading: number | null; initials: string | null; cleared: boolean;
  result: "ok" | "failed"; doneAt: string; doneByEmail: string; note: string | null;
};

const byPosition = (a: ChecklistItem, b: ChecklistItem) => a.position - b.position || a.name.localeCompare(b.name);
export const dailyItems = <T extends ChecklistItem>(items: readonly T[]): T[] => items.filter((c) => c.schedule === "daily").sort(byPosition);
export const weeklyItems = <T extends ChecklistItem>(items: readonly T[]): T[] => items.filter((c) => c.schedule === "weekly").sort(byPosition);

/** Sections in the order of their first item, each with its items by position. Items with no section go under "Other". */
export function sectionsOf<T extends ChecklistItem>(items: readonly T[]): [string, T[]][] {
  const out = new Map<string, T[]>();
  for (const c of [...items].sort(byPosition)) {
    const s = c.section?.trim() || "Other";
    const list = out.get(s);
    if (list) list.push(c); else out.set(s, [c]);
  }
  return [...out];
}

/** Does this item have to be done on that date? Daily items only, from their start date, except on their optional weekdays (0 = Sunday). */
export const isRequiredOn = (c: ChecklistItem, date: string): boolean =>
  c.schedule === "daily" && c.startDate <= date && !c.optionalWeekdays.includes(dayOfWeek(date));

/** The latest entry per item, leaving out items whose latest entry is an untick. */
export function currentEntries<E extends ChecklistEntry>(entries: readonly E[]): Map<string, E> {
  const latest = new Map<string, E>();
  for (const e of entries) {
    const cur = latest.get(e.checkId);
    if (!cur || e.seq > cur.seq) latest.set(e.checkId, e);
  }
  for (const [k, e] of latest) if (e.cleared) latest.delete(k);
  return latest;
}

export type Completion = {
  /** "Opening checks completed": every required item done. Never typed in. */
  completed: boolean; required: number; done: number;
  incomplete: ChecklistItem[]; outOfRange: { item: ChecklistItem; reading: number }[];
  /** Any out-of-range reading, or shortages / issues written at sign-off. */
  hasIssues: boolean;
};
/** One day's completion from that day's submission entries. Weekly items never count. A reading counts as done when recorded, in range or not. */
export function checklistCompletion(items: readonly ChecklistItem[], entries: readonly ChecklistEntry[], date: string, issues: string | null): Completion {
  const current = currentEntries(entries);
  const daily = dailyItems(items);
  const required = daily.filter((c) => isRequiredOn(c, date));
  const incomplete = required.filter((c) => !current.has(c.id));
  const outOfRange = daily.flatMap((c) => {
    const e = current.get(c.id);
    return e && e.reading !== null && (e.result === "failed" || (c.kind === "reading" && readingResult(c, e.reading) === "failed")) ? [{ item: c, reading: e.reading }] : [];
  });
  return {
    completed: incomplete.length === 0, required: required.length, done: required.length - incomplete.length, incomplete, outOfRange,
    hasIssues: outOfRange.length > 0 || !!issues?.trim(),
  };
}

const INITIALS = /^[A-Z]{1,5}$/;
export const INITIALS_MESSAGE = "Initials are 1 to 5 letters.";
/** Typed initials in capitals, or null when blank. Throws the message to show. */
export function cleanInitials(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw new Error(INITIALS_MESSAGE);
  const t = v.trim().toUpperCase();
  if (!t) return null;
  if (!INITIALS.test(t)) throw new Error(INITIALS_MESSAGE);
  return t;
}
/** A suggestion from the signed-in account's email: "sam.morgan@…" gives "SM". */
export const initialsFrom = (email: string): string =>
  (email.split("@")[0] ?? "").split(/[._\-+\s]+/).map((p) => p.replace(/[^A-Za-z]/g, "").charAt(0)).join("").toUpperCase().slice(0, 5);

/** Why this item can't be recorded yet, or null. A temperature needs a number and initials (out of range is allowed, and flagged). */
export function itemProblem(c: Pick<ChecklistItem, "kind">, readingText: string, initials: string): string | null {
  if (c.kind === "tick") return null;
  if (!readingText.trim()) return "Enter the temperature.";
  if (parseReading(readingText) === null) return "Enter the temperature as a number.";
  if (!initials.trim()) return "Enter your initials.";
  try { cleanInitials(initials); } catch (e) { return (e as Error).message; }
  return null;
}

const WEEK = { schedule: "weekly" as const, weekday: 0, dayOfMonth: null, everyN: null, startDate: "2000-01-03" };
/** The Monday-to-Sunday week containing a date (weekly items end on Sunday). */
export const weekOf = (date: string): Period => periodOf(WEEK, date);

export type WeeklyItemStatus = { item: ChecklistItem; doneAt: string | null; doneByEmail: string | null };
export type WeeklyStatus = { week: Period; items: WeeklyItemStatus[]; allDone: boolean; lastDoneAt: string | null; lastDoneByEmail: string | null };
/** This week's weekly tasks: who did each and when (its latest entry this week, unless unticked). */
export function weeklyStatus(items: readonly ChecklistItem[], entries: readonly ChecklistEntry[], today: string): WeeklyStatus {
  const week = weekOf(today);
  const current = currentEntries(entries.filter((e) => e.periodStart >= week.start && e.periodStart <= week.end));
  const rows = weeklyItems(items).map((item): WeeklyItemStatus => {
    const e = current.get(item.id);
    return { item, doneAt: e?.doneAt ?? null, doneByEmail: e?.doneByEmail ?? null };
  });
  const last = rows.filter((r) => r.doneAt).sort((a, b) => (a.doneAt! < b.doneAt! ? 1 : -1))[0];
  return { week, items: rows, allDone: rows.length > 0 && rows.every((r) => r.doneAt), lastDoneAt: last?.doneAt ?? null, lastDoneByEmail: last?.doneByEmail ?? null };
}
