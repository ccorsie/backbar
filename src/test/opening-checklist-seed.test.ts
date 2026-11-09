// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { seedRows, seedSql, type ChecklistSeed } from "../../scripts/seed-opening-checklist";

// The Bar Opening Checklist seed (supabase/seed/bar-opening-checklist.json): exactly the agreed wording, daily and weekly apart, the fridge and freezer
// limits, the Sunday rule, and SQL that only adds what is missing so it can be run again.
const seed = JSON.parse(readFileSync(new URL("../../supabase/seed/bar-opening-checklist.json", import.meta.url), "utf8")) as ChecklistSeed;
const rows = seedRows(seed);
const names = (pred: (r: (typeof rows)[number]) => boolean) => rows.filter(pred).map((r) => r.name);

describe("Bar Opening Checklist seed", () => {
  it("has the title, instruction and sections as agreed", () => {
    expect(seed.name).toBe("Bar Opening Checklist");
    expect(seed.instruction).toBe("Please complete every check before service begins. Report any issues or shortages to the manager.");
    expect(seed.sections.map((s) => [s.name, s.items.length])).toEqual([
      ["Equipment & temperatures", 12], ["Stock & preparation", 11], ["Coffee station", 6], ["Bar setup & presentation", 15], ["Bar areas & cellar", 5],
      ["Weekly bar opening / preparation tasks", 7],
    ]);
    expect(rows).toHaveLength(56);
  });

  it("keeps weekly tasks (Beer lines cleaned among them) out of the daily checklist", () => {
    expect(names((r) => r.schedule === "weekly")).toEqual([
      "Cut fresh fruit for the dehydrator", "Prepare and replenish dehydrated fruit stock", "Check all dehydrated stock dates and quality", "Deep clean and check dehydrator",
      "Check cocktail bottle stock and identify items needing replenishment", "Deep clean and organise back bar storage", "Beer lines cleaned",
    ]);
    expect(rows.filter((r) => r.name === "Beer lines cleaned")).toEqual([expect.objectContaining({ schedule: "weekly", weekday: 0 })]);
    expect(names((r) => r.schedule === "daily")).toHaveLength(49);
  });

  it("records each fridge at 5 °C or below and each freezer at -18 °C or below", () => {
    expect(rows.filter((r) => r.kind === "reading").map((r) => [r.name, r.unit, r.min, r.max])).toEqual([
      ["Bar fridge 1", "°C", null, 5], ["Bar fridge 2", "°C", null, 5], ["Bar fridge 3", "°C", null, 5],
      ["Bar freezer 1", "°C", null, -18], ["Bar freezer 2", "°C", null, -18], ["Bar freezer 3", "°C", null, -18], ["Back bar fridge", "°C", null, 5],
    ]);
  });

  it("makes only the juice bottles optional, and only on Sundays", () => {
    expect(rows.filter((r) => r.optionalWeekdays.length).map((r) => [r.name, r.optionalWeekdays])).toEqual([["Fill glass juice bottles (minimum 2 at all times, except Sundays)", [0]]]);
  });

  it("orders items through the sections", () => {
    expect(rows.map((r) => r.position)).toEqual(rows.map((_, i) => (i + 1) * 10));
  });

  it("prints SQL that only adds what's missing, for the brand named", () => {
    const sql = seedSql(seed, "Six by Nico");
    expect(sql).toContain("WHERE name = 'Six by Nico'");
    expect(sql.match(/ON CONFLICT \([^)]*\)+ DO NOTHING/g)).toHaveLength(2);
    expect(sql).not.toMatch(/DO UPDATE|DELETE|TRUNCATE/);
    expect(sql).toContain("'Check milk stock: 2 regular, 1 oat, 1 soy and 1 almond'");
    expect(seedSql(seed, "O'Neill's")).toContain("'O''Neill''s'");
  });

  it("refuses duplicate items", () => {
    expect(() => seedRows({ name: "x", instruction: "", sections: [{ name: "s", items: ["A", " a "] }] })).toThrow("Duplicate item:  a ");
  });
});

// The Bar Closing Checklist (supabase/seed/bar-closing-checklist.json): its own template, every item a daily tick in the agreed wording and order,
// nothing shared with the opening checklist.
const closing = JSON.parse(readFileSync(new URL("../../supabase/seed/bar-closing-checklist.json", import.meta.url), "utf8")) as ChecklistSeed;
const closingRows = seedRows(closing);

describe("Bar Closing Checklist seed", () => {
  it("is its own checklist with its own title and instruction", () => {
    expect(closing.name).toBe("Bar Closing Checklist");
    expect(closing.name).not.toBe(seed.name);
    expect(closing.instruction).toBe("Please complete every check after service ends. Report any issues or shortages to the manager.");
  });

  it("has exactly the agreed checks, in order, each a daily tick required every day", () => {
    expect(closingRows.map((r) => r.name)).toEqual([
      "Cover and refrigerate retained juices, garnishes, and other prepared ingredients",
      "Empty, wash, and dry ice buckets and scoops",
      "Wash, dry, and store shakers, strainers, and bar tools",
      "Clear and clean glassware from the bar; run the final dishwasher cycle",
      "Take the glass bins to the back",
      "Clean and store any prep equipment used during service",
      "Close the till according to venue procedure",
      "Sweep and mop the bar and back-bar floors",
      "Switch off the coffee machine, lights, and other equipment according to closing procedure; leave refrigeration running",
    ]);
    for (const r of closingRows) expect(r).toMatchObject({ kind: "tick", schedule: "daily", weekday: null, unit: null, min: null, max: null, optionalWeekdays: [] });
    expect(closingRows.map((r) => r.position)).toEqual(closingRows.map((_, i) => (i + 1) * 10));
  });

  it("repeats no opening task", () => {
    const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
    const opening = new Set(rows.map((r) => norm(r.name)));
    expect(closingRows.filter((r) => opening.has(norm(r.name)))).toEqual([]);
  });

  it("prints SQL for its own template that only adds what's missing and never touches the opening one", () => {
    const sql = seedSql(closing, "Six by Nico", "bar-closing-checklist.json");
    expect(sql).toContain("from supabase/seed/bar-closing-checklist.json");
    expect(sql).toContain("'Bar Closing Checklist'");
    expect(sql).not.toContain("Bar Opening Checklist");
    expect(sql.match(/ON CONFLICT \([^)]*\)+ DO NOTHING/g)).toHaveLength(2);
    expect(sql).not.toMatch(/DO UPDATE|DELETE|TRUNCATE/);
    expect(sql).toContain("'Wash, dry, and store shakers, strainers, and bar tools'");
  });
});
