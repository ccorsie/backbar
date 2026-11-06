import { describe, expect, it } from "vitest";
import {
  addDays, checkStatus, dayLabel, latestEntry, parseReading, statusWindowStart, dayOfWeek, periodLabel, statusText, doItProblem, groupBySchedule, londonDate, periodOf, previousPeriod, rangeLabel, readingResult, scheduleLabel, summariseStatuses, validateCheckFields,
  type CheckSchedule, type StatusEntry,
} from "@/lib/compliance";

const daily = (startDate = "2026-01-01"): CheckSchedule => ({ schedule: "daily", weekday: null, dayOfMonth: null, everyN: null, startDate });
const weekly = (weekday: number, startDate = "2026-01-01"): CheckSchedule => ({ schedule: "weekly", weekday, dayOfMonth: null, everyN: null, startDate });
const monthly = (dayOfMonth: number, startDate = "2026-01-01"): CheckSchedule => ({ schedule: "monthly", weekday: null, dayOfMonth, everyN: null, startDate });
const everyN = (n: number, startDate: string): CheckSchedule => ({ schedule: "every_n_days", weekday: null, dayOfMonth: null, everyN: n, startDate });
let seq = 0;
const e = (periodStart: string, result: "ok" | "failed" = "ok"): StatusEntry => ({ id: `e${++seq}`, periodStart, result, seq, correctsEntryId: null });
/** A correction of x: a later entry for x's period. */
const fix = (x: StatusEntry, result: "ok" | "failed"): StatusEntry => ({ id: `e${++seq}`, periodStart: x.periodStart, result, seq, correctsEntryId: x.id });

describe("London dates", () => {
  it("is the Europe/London calendar date, through both UK clock changes", () => {
    expect(londonDate(new Date("2026-01-31T23:30:00Z"))).toBe("2026-01-31"); // GMT
    expect(londonDate(new Date("2026-06-30T23:30:00Z"))).toBe("2026-07-01"); // BST: 00:30 next day
    expect(londonDate(new Date("2026-03-28T23:59:00Z"))).toBe("2026-03-28"); // last minute before the spring change's day
    expect(londonDate(new Date("2026-03-29T00:30:00Z"))).toBe("2026-03-29"); // 00:30 GMT, clocks go forward at 01:00
    expect(londonDate(new Date("2026-03-29T23:30:00Z"))).toBe("2026-03-30"); // now BST
    expect(londonDate(new Date("2026-10-24T23:30:00Z"))).toBe("2026-10-25"); // still BST
    expect(londonDate(new Date("2026-10-25T23:30:00Z"))).toBe("2026-10-25"); // back to GMT
  });
  it("adds whole calendar days whatever the clocks do", () => {
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
    expect(addDays("2026-03-29", 1)).toBe("2026-03-30");
    expect(addDays("2026-10-24", 2)).toBe("2026-10-26");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
    expect(dayOfWeek("2026-11-06")).toBe(5); // Friday; 0 is Sunday, as Postgres
    expect(dayOfWeek("2026-11-08")).toBe(0);
  });
});

describe("periods", () => {
  it("daily is the day", () => {
    expect(periodOf(daily(), "2026-11-06")).toEqual({ start: "2026-11-06", end: "2026-11-06", dueBy: "2026-11-06" });
    expect(periodOf(daily(), "2026-03-29")).toEqual({ start: "2026-03-29", end: "2026-03-29", dueBy: "2026-03-29" });
  });
  it("weekly is the 7 days ending on the chosen weekday", () => {
    expect(periodOf(weekly(0), "2026-11-06")).toEqual({ start: "2026-11-02", end: "2026-11-08", dueBy: "2026-11-08" });
    expect(periodOf(weekly(0), "2026-11-08")).toEqual({ start: "2026-11-02", end: "2026-11-08", dueBy: "2026-11-08" });
    expect(periodOf(weekly(0), "2026-11-09")).toEqual({ start: "2026-11-09", end: "2026-11-15", dueBy: "2026-11-15" });
    expect(periodOf(weekly(5), "2026-11-06")).toEqual({ start: "2026-10-31", end: "2026-11-06", dueBy: "2026-11-06" });
    // Across the autumn change, still seven calendar days.
    expect(periodOf(weekly(3), "2026-10-26")).toEqual({ start: "2026-10-22", end: "2026-10-28", dueBy: "2026-10-28" });
  });
  it("monthly is the calendar month, due by the day (31 means the month's last day)", () => {
    expect(periodOf(monthly(15), "2026-11-06")).toEqual({ start: "2026-11-01", end: "2026-11-30", dueBy: "2026-11-15" });
    expect(periodOf(monthly(31), "2026-02-10")).toEqual({ start: "2026-02-01", end: "2026-02-28", dueBy: "2026-02-28" });
    expect(periodOf(monthly(31), "2028-02-10")).toEqual({ start: "2028-02-01", end: "2028-02-29", dueBy: "2028-02-29" }); // leap year
    expect(periodOf(monthly(30), "2028-02-29")).toEqual({ start: "2028-02-01", end: "2028-02-29", dueBy: "2028-02-29" });
    expect(periodOf(monthly(31), "2026-04-30")).toEqual({ start: "2026-04-01", end: "2026-04-30", dueBy: "2026-04-30" }); // 30-day month
    expect(periodOf(monthly(31), "2026-12-31")).toEqual({ start: "2026-12-01", end: "2026-12-31", dueBy: "2026-12-31" });
  });
  it("every N days repeats N-day blocks from the start date", () => {
    expect(periodOf(everyN(3, "2026-11-01"), "2026-11-01")).toEqual({ start: "2026-11-01", end: "2026-11-03", dueBy: "2026-11-03" });
    expect(periodOf(everyN(3, "2026-11-01"), "2026-11-06")).toEqual({ start: "2026-11-04", end: "2026-11-06", dueBy: "2026-11-06" });
    expect(periodOf(everyN(2, "2026-03-27"), "2026-03-30")).toEqual({ start: "2026-03-29", end: "2026-03-30", dueBy: "2026-03-30" }); // across the spring change
    expect(periodOf(everyN(1, "2026-11-01"), "2026-11-06")).toEqual({ start: "2026-11-06", end: "2026-11-06", dueBy: "2026-11-06" });
  });
  it("a check starting mid-period counts from its start date", () => {
    expect(periodOf(weekly(0, "2026-11-04"), "2026-11-06")).toEqual({ start: "2026-11-04", end: "2026-11-08", dueBy: "2026-11-08" });
    expect(periodOf(monthly(10, "2026-11-05"), "2026-11-06")).toEqual({ start: "2026-11-05", end: "2026-11-30", dueBy: "2026-11-10" });
    // Started after this month's due day: due by the month's end instead of already late.
    expect(periodOf(monthly(15, "2026-11-20"), "2026-11-21")).toEqual({ start: "2026-11-20", end: "2026-11-30", dueBy: "2026-11-30" });
  });
  it("the previous period, none before the start", () => {
    expect(previousPeriod(daily(), periodOf(daily(), "2026-03-01"))).toEqual({ start: "2026-02-28", end: "2026-02-28", dueBy: "2026-02-28" });
    expect(previousPeriod(monthly(31), periodOf(monthly(31), "2026-03-05"))).toEqual({ start: "2026-02-01", end: "2026-02-28", dueBy: "2026-02-28" });
    expect(previousPeriod(weekly(0, "2026-11-04"), periodOf(weekly(0, "2026-11-04"), "2026-11-06"))).toBeNull();
    expect(previousPeriod(everyN(3, "2026-11-01"), periodOf(everyN(3, "2026-11-01"), "2026-11-06"))).toEqual({ start: "2026-11-01", end: "2026-11-03", dueBy: "2026-11-03" });
  });
});

describe("status", () => {
  it("not started before the start date", () => {
    expect(checkStatus(daily("2026-11-10"), [], "2026-11-06")).toMatchObject({ status: "not_started", startsOn: "2026-11-10" });
  });
  it("due when nothing is done this period and the due day hasn't passed", () => {
    expect(checkStatus(daily("2026-11-06"), [], "2026-11-06")).toMatchObject({ status: "due", dueToday: true, period: { start: "2026-11-06" } });
    expect(checkStatus(weekly(0, "2026-11-02"), [], "2026-11-06")).toMatchObject({ status: "due", dueToday: false });
    expect(checkStatus(weekly(0, "2026-11-02"), [], "2026-11-08")).toMatchObject({ status: "due", dueToday: true });
  });
  it("done with an ok entry this period", () => {
    expect(checkStatus(daily(), [e("2026-11-06")], "2026-11-06").status).toBe("done");
    expect(checkStatus(weekly(0), [e("2026-11-03")], "2026-11-06").status).toBe("done");
  });
  it("the latest entry decides: failed then ok is done, ok then failed is failed", () => {
    expect(checkStatus(daily(), [e("2026-11-06", "failed"), e("2026-11-06", "ok")], "2026-11-06").status).toBe("done");
    expect(checkStatus(daily(), [e("2026-11-06", "ok"), e("2026-11-06", "failed")], "2026-11-06").status).toBe("failed");
    // Order of the list doesn't matter, seq does.
    const a = e("2026-11-06", "failed"), b = e("2026-11-06", "ok");
    expect(checkStatus(daily(), [b, a], "2026-11-06").status).toBe("done");
  });
  it("overdue when the previous period ended with no entry, showing that period", () => {
    const s = checkStatus(daily(), [e("2026-11-04")], "2026-11-06");
    expect(s).toMatchObject({ status: "overdue", missed: { start: "2026-11-05", end: "2026-11-05" } });
    // A failed entry last period is not a missed one.
    expect(checkStatus(daily(), [e("2026-11-05", "failed")], "2026-11-06").status).toBe("due");
    // Done now wins over a miss before.
    expect(checkStatus(daily(), [e("2026-11-06")], "2026-11-06").status).toBe("done");
  });
  it("monthly is overdue once this month's due day has passed", () => {
    expect(checkStatus(monthly(5), [e("2026-10-01")], "2026-11-06")).toMatchObject({ status: "overdue", missed: { start: "2026-11-01", dueBy: "2026-11-05" } });
    expect(checkStatus(monthly(10), [e("2026-10-01")], "2026-11-06")).toMatchObject({ status: "due", dueToday: false });
    expect(checkStatus(monthly(10), [], "2026-11-06")).toMatchObject({ status: "overdue", missed: { start: "2026-10-01" } });
  });
  it("a late start has no previous period to miss", () => {
    expect(checkStatus(weekly(0, "2026-11-04"), [], "2026-11-06").status).toBe("due");
    expect(checkStatus(daily("2026-11-06"), [], "2026-11-06").status).toBe("due");
    expect(checkStatus(daily("2026-11-05"), [], "2026-11-06").status).toBe("overdue");
  });
  it("corrections count for the period of the entry they correct", () => {
    // Yesterday's failed entry corrected to ok today: yesterday is fine, today still needs doing.
    const y = e("2026-11-05", "failed");
    expect(checkStatus(daily(), [y, fix(y, "ok")], "2026-11-06").status).toBe("due");
    // Today's ok entry corrected to failed.
    const t = e("2026-11-06");
    expect(checkStatus(daily(), [e("2026-11-05"), t, fix(t, "failed")], "2026-11-06").status).toBe("failed");
  });
  it("a correction replaces the entry it corrects and ranks where that entry was", () => {
    // failed, then ok, then a correction of the failed one: the ok entry is still the latest, so Done.
    const failed = e("2026-11-06", "failed"), ok = e("2026-11-06", "ok");
    expect(checkStatus(daily(), [failed, ok, fix(failed, "failed")], "2026-11-06").status).toBe("done");
    expect(checkStatus(daily(), [failed, ok, fix(failed, "ok")], "2026-11-06").status).toBe("done");
    // ok, then a correction of it to failed: failed (the original is ignored).
    const a = e("2026-11-06");
    expect(checkStatus(daily(), [a, fix(a, "failed")], "2026-11-06").status).toBe("failed");
    // A chain follows to the original: ok -> corrected to failed -> corrected back to ok.
    const b = e("2026-11-06"), b1 = fix(b, "failed"), b2 = fix(b1, "ok");
    expect(checkStatus(daily(), [b, b1, b2], "2026-11-06").status).toBe("done");
    // Two corrections of one entry: the later one wins.
    const c = e("2026-11-06");
    expect(checkStatus(daily(), [c, fix(c, "ok"), fix(c, "failed")], "2026-11-06").status).toBe("failed");
  });
  it("last done uses the same ranking", () => {
    const first = e("2026-11-05", "failed"), second = e("2026-11-06", "ok"), correction = fix(first, "ok");
    expect(latestEntry([first, second, correction])).toBe(second);
    expect(latestEntry([first, correction])).toBe(correction);
    const only = e("2026-11-06");
    const f2 = fix(only, "failed");
    expect(latestEntry([only, f2])).toBe(f2);
    expect(latestEntry([])).toBeNull();
  });
  it("across the spring clock change a daily check needs each calendar day", () => {
    expect(checkStatus(daily(), [e("2026-03-28")], londonDate(new Date("2026-03-29T23:30:00Z")))).toMatchObject({ status: "overdue", missed: { start: "2026-03-29" } });
    expect(checkStatus(daily(), [e("2026-03-29")], londonDate(new Date("2026-03-29T22:59:00Z"))).status).toBe("done");
  });
  it("reads entries only as far back as a status needs", () => {
    expect(statusWindowStart([daily(), weekly(0)], "2026-11-06")).toBe("2026-10-26");
    expect(statusWindowStart([monthly(31)], "2026-11-06")).toBe("2026-10-01");
    expect(statusWindowStart([everyN(30, "2026-01-01")], "2026-11-06")).toBe(periodOf(everyN(30, "2026-01-01"), "2026-10-01").start);
    expect(statusWindowStart([daily("2026-11-06")], "2026-11-06")).toBe("2026-11-06");
    expect(statusWindowStart([daily("2026-12-01")], "2026-11-06")).toBeNull();
    expect(statusWindowStart([], "2026-11-06")).toBeNull();
  });
  it("summarises a venue's sheet", () => {
    const st = [
      checkStatus(daily("2026-11-06"), [], "2026-11-06"),
      checkStatus(weekly(0, "2026-11-02"), [], "2026-11-06"),
      checkStatus(daily(), [], "2026-11-06"),
      checkStatus(daily(), [e("2026-11-06", "failed")], "2026-11-06"),
      checkStatus(daily("2026-12-01"), [], "2026-11-06"),
    ];
    expect(summariseStatuses(st)).toEqual({ dueToday: 1, overdue: 1, failed: 1, checks: 5 });
  });
});

describe("page helpers", () => {
  it("labels schedules and ranges", () => {
    expect(scheduleLabel(daily())).toBe("Daily");
    expect(scheduleLabel(weekly(0))).toBe("Weekly, by Sunday");
    expect(scheduleLabel(monthly(31))).toBe("Monthly, by the last day");
    expect(scheduleLabel(monthly(2))).toBe("Monthly, by the 2nd");
    expect(scheduleLabel(everyN(3, "2026-01-01"))).toBe("Every 3 days");
    expect(rangeLabel({ min: 0, max: 5, unit: "°C" })).toBe("0 to 5 °C");
    expect(rangeLabel({ min: 75, max: null, unit: "°C" })).toBe("at least 75 °C");
    expect(rangeLabel({ min: null, max: 8, unit: null })).toBe("at most 8");
  });
  it("words a status for the sheet", () => {
    expect(dayLabel("2026-11-06")).toBe("Fri 6 Nov");
    expect(periodLabel({ start: "2026-11-02", end: "2026-11-08" })).toBe("Mon 2 Nov to Sun 8 Nov");
    expect(statusText(checkStatus(daily("2026-11-10"), [], "2026-11-06"))).toBe("Starts Tue 10 Nov");
    expect(statusText(checkStatus(daily("2026-11-06"), [], "2026-11-06"))).toBe("Due today");
    expect(statusText(checkStatus(weekly(0, "2026-11-02"), [], "2026-11-06"))).toBe("Due by Sun 8 Nov");
    expect(statusText(checkStatus(daily(), [], "2026-11-06"))).toBe("Overdue: missed Thu 5 Nov");
    expect(statusText(checkStatus(daily(), [e("2026-11-06")], "2026-11-06"))).toBe("Done");
    expect(statusText(checkStatus(daily(), [e("2026-11-06", "failed")], "2026-11-06"))).toBe("Failed: needs doing again");
  });
  it("groups a sheet by schedule, in a fixed order, by name", () => {
    const g = groupBySchedule([{ name: "b", ...weekly(1) }, { name: "a", ...daily() }, { name: "c", ...daily() }, { name: "z", ...monthly(1) }]);
    expect(g.map(([s, cs]) => [s, cs.map((c) => c.name)])).toEqual([["daily", ["a", "c"]], ["weekly", ["b"]], ["monthly", ["z"]]]);
  });
  it("reads a reading against its range", () => {
    expect(readingResult({ min: 0, max: 5 }, 5)).toBe("ok");
    expect(readingResult({ min: 0, max: 5 }, 5.1)).toBe("failed");
    expect(readingResult({ min: 75, max: null }, 74)).toBe("failed");
    expect(readingResult({ min: null, max: 8 }, -20)).toBe("ok");
  });
  it("Do it: a reading is needed, and a note when out of range", () => {
    const fridge = { kind: "reading" as const, min: 0, max: 5 };
    expect(doItProblem(fridge, "", "")).toBe("Enter the reading.");
    expect(doItProblem(fridge, "abc", "")).toBe("Enter the reading as a number.");
    expect(doItProblem(fridge, "4", "")).toBeNull();
    expect(doItProblem(fridge, "9", "")).toBe("That's out of range. Add a note saying what you did.");
    expect(doItProblem(fridge, "9", "  ")).toBe("That's out of range. Add a note saying what you did.");
    expect(doItProblem(fridge, "9", "Moved stock to the other fridge")).toBeNull();
    expect(doItProblem(fridge, "4", "x".repeat(1001))).toBe("Note must be 1000 characters or fewer.");
    expect(doItProblem({ kind: "tick", min: null, max: null }, "", "")).toBeNull();
    // Plain decimals only: no hex, exponent, comma or Infinity.
    for (const bad of ["0x10", "1e3", "4,5", "Infinity", "1.2.3", "--1", "4 5"]) expect(doItProblem(fridge, bad, "")).toBe("Enter the reading as a number.");
    for (const [t, n] of [["4", 4], [" -2.5 ", -2.5], [".5", 0.5], ["3.", 3], ["+1", 1]] as const) expect(parseReading(t)).toBe(n);
    expect(parseReading("0x10")).toBeNull();
  });
  it("validates check fields as the database does", () => {
    const base = { name: " Fridge  1 ", kind: "reading", unit: "°C", min: 0, max: 5, schedule: "daily", startDate: "2026-11-06" };
    expect(validateCheckFields(base)).toEqual({ name: "Fridge 1", how_to: null, kind: "reading", unit: "°C", min: 0, max: 5, schedule: "daily", weekday: null, day_of_month: null, every_n: null, start_date: "2026-11-06" });
    expect(validateCheckFields({ name: "Floor", kind: "tick", schedule: "weekly", weekday: 0, startDate: "2026-11-06" })).toMatchObject({ kind: "tick", unit: null, min: null, max: null, weekday: 0 });
    const bad = (d: object, msg: string) => expect(() => validateCheckFields({ ...base, ...d })).toThrow(msg);
    bad({ name: " " }, "Name must be 1 to 200 characters.");
    bad({ name: "x".repeat(201) }, "Name must be 1 to 200 characters.");
    bad({ howTo: "x".repeat(1001) }, "How to must be 1000 characters or fewer.");
    bad({ kind: "photo" }, "Choose tick or reading.");
    bad({ min: null, max: null }, "A reading needs a minimum, a maximum or both.");
    bad({ min: 6, max: 5 }, "The minimum can't be above the maximum.");
    bad({ min: Infinity }, "Minimum must be a number.");
    bad({ unit: "x".repeat(21) }, "Unit must be 20 characters or fewer.");
    bad({ schedule: "yearly" }, "Choose a schedule.");
    bad({ schedule: "weekly", weekday: 7 }, "Choose a day of the week.");
    bad({ schedule: "monthly", dayOfMonth: 0 }, "Day of the month must be 1 to 31.");
    bad({ schedule: "every_n_days", everyN: 366 }, "Every how many days must be 1 to 365.");
    bad({ schedule: "every_n_days", everyN: 1.5 }, "Every how many days must be 1 to 365.");
    bad({ startDate: "2026-02-30" }, "Choose a start date.");
    // A tick check carries no unit or range, and only the fields its schedule uses are kept.
    expect(validateCheckFields({ ...base, kind: "tick", schedule: "monthly", dayOfMonth: 31, weekday: 3 })).toMatchObject({ unit: null, min: null, max: null, weekday: null, day_of_month: 31 });
  });
});
