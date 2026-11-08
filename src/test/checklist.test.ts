import { describe, expect, it } from "vitest";
import {
  checklistCompletion, cleanInitials, currentEntries, dailyItems, initialsFrom, isRequiredOn, itemProblem, sectionsOf, weekOf, weeklyItems, weeklyStatus,
  type ChecklistEntry, type ChecklistItem,
} from "@/lib/checklist";

let n = 0;
const item = (name: string, extra: Partial<ChecklistItem> = {}): ChecklistItem => ({
  id: `c${++n}`, name, section: "Stock & preparation", position: n, kind: "tick", unit: null, min: null, max: null,
  schedule: "daily", weekday: null, optionalWeekdays: [], startDate: "2026-01-01", ...extra,
});
const fridge = (name: string) => item(name, { kind: "reading", unit: "°C", max: 5, section: "Equipment & temperatures" });
const freezer = (name: string) => item(name, { kind: "reading", unit: "°C", max: -18, section: "Equipment & temperatures" });
const weekly = (name: string) => item(name, { schedule: "weekly", weekday: 0, section: "Weekly bar opening / preparation tasks" });
let seq = 0;
const entry = (c: ChecklistItem, extra: Partial<ChecklistEntry> = {}): ChecklistEntry => ({
  id: `e${++seq}`, seq, checkId: c.id, periodStart: "2026-11-09", reading: null, initials: null, cleared: false, result: "ok",
  doneAt: "2026-11-09T09:00:00Z", doneByEmail: "sam@bar.test", note: null, ...extra,
});

const MONDAY = "2026-11-09", SUNDAY = "2026-11-08";
const juice = item("Fill glass juice bottles (minimum 2 at all times, except Sundays)", { optionalWeekdays: [0] });
const dates = item("Check all dates on stock and ingredients");
const f1 = fridge("Bar fridge 1"), z1 = freezer("Bar freezer 1");
const beer = weekly("Beer lines cleaned"), fruit = weekly("Cut fresh fruit for the dehydrator");
const all = [juice, dates, f1, z1, beer, fruit];

describe("daily and weekly items", () => {
  it("keeps weekly items out of the daily checklist and daily items out of the weekly tasks", () => {
    expect(dailyItems(all).map((c) => c.name)).toEqual([juice.name, dates.name, f1.name, z1.name]);
    expect(weeklyItems(all).map((c) => c.name)).toEqual([beer.name, fruit.name]);
    expect(dailyItems(all)).not.toContain(beer);
  });
  it("never counts a weekly item towards the daily completion", () => {
    const es = [entry(juice), entry(dates), entry(f1, { reading: 3, initials: "SM" }), entry(z1, { reading: -20, initials: "SM" })];
    expect(checklistCompletion(all, es, MONDAY, null)).toMatchObject({ completed: true, required: 4, done: 4, hasIssues: false });
  });
  it("orders sections by their first item and items by position", () => {
    const a = item("A", { section: "Coffee station", position: 20 }), b = item("B", { section: "Stock & preparation", position: 10 }), c = item("C", { section: "Coffee station", position: 15 });
    expect(sectionsOf([a, b, c]).map(([s, xs]) => [s, xs.map((x) => x.name)])).toEqual([["Stock & preparation", ["B"]], ["Coffee station", ["C", "A"]]]);
  });
});

describe("the Sunday rule", () => {
  it("requires the juice bottles every day but Sunday", () => {
    expect(isRequiredOn(juice, MONDAY)).toBe(true);
    expect(isRequiredOn(juice, "2026-11-14")).toBe(true); // Saturday
    expect(isRequiredOn(juice, SUNDAY)).toBe(false);
    expect(isRequiredOn(dates, SUNDAY)).toBe(true);
  });
  it("completes on a Sunday without the juice bottles, and still counts them when ticked", () => {
    const es = [entry(dates), entry(f1, { reading: 4, initials: "SM" }), entry(z1, { reading: -19, initials: "SM" })];
    expect(checklistCompletion(all, es, SUNDAY, null)).toMatchObject({ completed: true, required: 3, done: 3 });
    expect(checklistCompletion(all, [...es, entry(juice)], SUNDAY, null)).toMatchObject({ completed: true, required: 3, done: 3 });
  });
  it("is not complete on a Monday without them", () => {
    const es = [entry(dates), entry(f1, { reading: 4, initials: "SM" }), entry(z1, { reading: -19, initials: "SM" })];
    const r = checklistCompletion(all, es, MONDAY, null);
    expect(r.completed).toBe(false);
    expect(r.incomplete.map((c) => c.name)).toEqual([juice.name]);
  });
  it("is never required weekly, whatever the day", () => {
    expect(isRequiredOn(beer, MONDAY)).toBe(false);
  });
});

describe("completion", () => {
  it("is NO with nothing done, listing every required item", () => {
    const r = checklistCompletion(all, [], MONDAY, null);
    expect(r).toMatchObject({ completed: false, required: 4, done: 0 });
    expect(r.incomplete).toHaveLength(4);
  });
  it("uses the latest entry per item: an untick makes it incomplete again, a re-tick completes it", () => {
    const es = [entry(juice), entry(f1, { reading: 3, initials: "SM" }), entry(z1, { reading: -20, initials: "SM" }), entry(dates), entry(dates, { cleared: true })];
    expect(checklistCompletion(all, es, MONDAY, null).incomplete.map((c) => c.name)).toEqual([dates.name]);
    expect(checklistCompletion(all, [...es, entry(dates)], MONDAY, null).completed).toBe(true);
    expect(currentEntries(es).has(dates.id)).toBe(false);
  });
  it("ignores items that hadn't started on that date", () => {
    const later = item("New task", { startDate: "2026-12-01" });
    expect(checklistCompletion([later], [], MONDAY, null)).toMatchObject({ completed: true, required: 0 });
  });
  it("counts an out-of-range reading as done but as an issue", () => {
    const es = [entry(juice), entry(dates), entry(f1, { reading: 7.5, initials: "SM", result: "failed" }), entry(z1, { reading: -20, initials: "SM" })];
    const r = checklistCompletion(all, es, MONDAY, null);
    expect(r.completed).toBe(true);
    expect(r.hasIssues).toBe(true);
    expect(r.outOfRange).toEqual([{ item: f1, reading: 7.5 }]);
  });
  it("counts written shortages or issues as an issue", () => {
    const es = [entry(juice), entry(dates), entry(f1, { reading: 3, initials: "SM" }), entry(z1, { reading: -20, initials: "SM" })];
    expect(checklistCompletion(all, es, MONDAY, "Out of oat milk").hasIssues).toBe(true);
    expect(checklistCompletion(all, es, MONDAY, "   ").hasIssues).toBe(false);
  });
});

describe("temperature flagging", () => {
  it("flags fridges above 5 °C and freezers above -18 °C, and accepts the limits themselves", () => {
    expect(itemProblem(f1, "5", "SM")).toBeNull();
    expect(itemProblem(f1, "5.1", "SM")).toBeNull(); // allowed, but flagged
    expect(checklistCompletion([f1], [entry(f1, { reading: 5, initials: "SM" })], MONDAY, null).hasIssues).toBe(false);
    expect(checklistCompletion([z1], [entry(z1, { reading: -18, initials: "SM" })], MONDAY, null).hasIssues).toBe(false);
    expect(checklistCompletion([z1], [entry(z1, { reading: -12, initials: "SM", result: "failed" })], MONDAY, null).outOfRange).toHaveLength(1);
  });
  it("needs a number and initials for a reading", () => {
    expect(itemProblem(f1, "", "SM")).toBe("Enter the temperature.");
    expect(itemProblem(f1, "cold", "SM")).toBe("Enter the temperature as a number.");
    expect(itemProblem(f1, "3", "")).toBe("Enter your initials.");
    expect(itemProblem(f1, "3", "S1")).toBe("Initials are 1 to 5 letters.");
    expect(itemProblem(dates, "", "")).toBeNull();
  });
});

describe("initials", () => {
  it("cleans typed initials to capitals, or null", () => {
    expect(cleanInitials(" sm ")).toBe("SM");
    expect(cleanInitials("")).toBeNull();
    expect(() => cleanInitials("ABCDEF")).toThrow("Initials are 1 to 5 letters.");
  });
  it("suggests initials from the account's email", () => {
    expect(initialsFrom("sam.morgan@bar.test")).toBe("SM");
    expect(initialsFrom("cam@bar.test")).toBe("C");
    expect(initialsFrom("")).toBe("");
  });
});

describe("weekly tasks", () => {
  it("runs Monday to Sunday", () => {
    expect(weekOf("2026-11-09")).toEqual({ start: "2026-11-09", end: "2026-11-15", dueBy: "2026-11-15" });
    expect(weekOf("2026-11-15")).toEqual({ start: "2026-11-09", end: "2026-11-15", dueBy: "2026-11-15" });
    expect(weekOf("2026-11-16").start).toBe("2026-11-16");
  });
  it("shows who did each task this week and when, and whether all are done", () => {
    const es = [entry(beer, { periodStart: "2026-11-09", doneByEmail: "ali@bar.test", doneAt: "2026-11-10T10:00:00Z" })];
    const s = weeklyStatus(all, es, "2026-11-12");
    expect(s.allDone).toBe(false);
    expect(s.items.find((x) => x.item.id === beer.id)).toMatchObject({ doneByEmail: "ali@bar.test", doneAt: "2026-11-10T10:00:00Z" });
    expect(s.items.find((x) => x.item.id === fruit.id)?.doneAt).toBeNull();
    const both = weeklyStatus(all, [...es, entry(fruit, { periodStart: "2026-11-09", doneByEmail: "jo@bar.test", doneAt: "2026-11-11T08:00:00Z" })], "2026-11-12");
    expect(both).toMatchObject({ allDone: true, lastDoneByEmail: "jo@bar.test", lastDoneAt: "2026-11-11T08:00:00Z" });
  });
  it("starts again each week: last week's ticks don't count", () => {
    const es = [entry(beer, { periodStart: "2026-11-02" })];
    expect(weeklyStatus(all, es, "2026-11-12").items.find((x) => x.item.id === beer.id)?.doneAt).toBeNull();
  });
});
