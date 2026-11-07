import { describe, expect, it } from "vitest";

import { buildAlerts, countNew, isLate, type Alert, type AlertInput, type AlertType } from "@/lib/notifications";
import { ROLES, type Role } from "@/lib/permissions";

const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const V3 = "33333333-3333-4333-8333-333333333333";
const TODAY = "2026-11-06"; // a Friday
const venues = [{ id: V1, name: "Six by Nico Leeds", active: true }, { id: V2, name: "Six by Nico Bath", active: true }, { id: V3, name: "Closed Bar", active: false }];

const daily = { schedule: "daily", weekday: null, dayOfMonth: null, everyN: null, startDate: "2026-10-01" } as const;
const entry = (id: string, periodStart: string, result: "ok" | "failed", seq: number, doneAt = `${periodStart}T09:00:00Z`) => ({ id, periodStart, result, seq, correctsEntryId: null, doneAt });
const check = (id: string, over: Partial<AlertInput["checks"][number]> = {}): AlertInput["checks"][number] => ({
  id, venueId: V1, name: `Check ${id}`, archivedAt: null, schedule: daily, entries: [], ...over,
});
const empty = (): AlertInput => ({ venues, checks: [], stock: [], orders: [], requests: [], failed: [] });
const withInput = (over: Partial<AlertInput>): AlertInput => ({ ...empty(), ...over });

// Done yesterday and today: nothing owed.
const upToDate = (id: string) => check(id, { entries: [entry(`${id}-a`, "2026-11-05", "ok", 1), entry(`${id}-b`, TODAY, "ok", 2)] });
// Nothing yesterday: overdue, missed 5 Nov.
const overdue = (id: string, venueId = V1) => check(id, { venueId, entries: [entry(`${id}-a`, "2026-11-04", "ok", 1)] });
const failedCheck = (id: string, venueId = V1) => check(id, { venueId, entries: [entry(`${id}-a`, "2026-11-05", "ok", 1), entry(`${id}-f`, TODAY, "failed", 2, "2026-11-06T10:30:00Z")] });
const stock = (id: string, over: Partial<AlertInput["stock"][number]> = {}): AlertInput["stock"][number] => ({
  id, venueId: V1, name: `Item ${id}`, qty: 1, minQty: 5, removedAt: null, countedAt: "2026-11-03T08:00:00Z", ...over,
});
const order = (id: string, over: Partial<AlertInput["orders"][number]> = {}): AlertInput["orders"][number] => ({
  id, venueId: V1, status: "sent", expectedDate: "2026-11-04", label: id.slice(0, 8), ...over,
});
const request = (id: string, over: Partial<AlertInput["requests"][number]> = {}): AlertInput["requests"][number] => ({
  id, venueId: V1, name: `Lemons ${id}`, status: "pending", createdAt: "2026-11-05T12:00:00Z", ...over,
});
const types = (a: Alert[]) => a.map((x) => x.type);

describe("buildAlerts: each type at a venue", () => {
  it("overdue check: red, keyed by check and the period owed, linked to the venue's compliance sheet", () => {
    const [a] = buildAlerts(withInput({ checks: [overdue("c1")] }), "venue_manager", TODAY);
    expect(a).toMatchObject({ key: "check_overdue:c1:2026-11-05", type: "check_overdue", severity: "red", venueId: V1, venueName: "Six by Nico Leeds", href: `/compliance?venue=venue:${V1}`, since: "2026-11-05" });
    expect(a!.title).toContain("Check c1");
  });
  it("the overdue key changes when a new overdue period begins", () => {
    const c = overdue("c1");
    const next = buildAlerts(withInput({ checks: [c] }), "venue_manager", "2026-11-07");
    expect(next[0]!.key).toBe("check_overdue:c1:2026-11-06");
  });
  it("a check that is due, done or not started gives nothing", () => {
    expect(buildAlerts(withInput({ checks: [upToDate("c1"), check("c2", { schedule: { ...daily, startDate: "2026-12-01" } })] }), "venue_manager", TODAY)).toEqual([]);
  });
  it("failed check: red, keyed by the entry that decided it, since is when it was done", () => {
    const [a] = buildAlerts(withInput({ checks: [failedCheck("c1")] }), "supervisor", TODAY);
    expect(a).toMatchObject({ key: "check_failed:c1:c1-f", type: "check_failed", severity: "red", since: "2026-11-06T10:30:00Z", href: `/compliance?venue=venue:${V1}` });
  });
  it("failed then ok in the same period clears it", () => {
    const c = check("c1", { entries: [entry("a", "2026-11-05", "ok", 1), entry("f", TODAY, "failed", 2), entry("o", TODAY, "ok", 3)] });
    expect(buildAlerts(withInput({ checks: [c] }), "venue_manager", TODAY)).toEqual([]);
  });
  it("an archived check gives nothing", () => {
    expect(buildAlerts(withInput({ checks: [{ ...overdue("c1"), archivedAt: "2026-11-01T00:00:00Z" }, { ...failedCheck("c2"), archivedAt: "2026-11-01T00:00:00Z" }] }), "venue_manager", TODAY)).toEqual([]);
  });
  it("low stock: amber, keyed by the venue ingredient, linked to Stock, since the last count", () => {
    const [a] = buildAlerts(withInput({ stock: [stock("s1", { qty: 2, minQty: 5 })] }), "venue_manager", TODAY);
    expect(a).toMatchObject({ key: "low_stock:s1", type: "low_stock", severity: "amber", href: `/stock?venue=venue:${V1}`, since: "2026-11-03T08:00:00Z" });
    expect(a!.title).toContain("Item s1");
  });
  it("low stock since falls back to today when there is no count time", () => {
    expect(buildAlerts(withInput({ stock: [stock("s1", { countedAt: null })] }), "venue_manager", TODAY)[0]!.since).toBe(TODAY);
  });
  it("not counted, no minimum, qty equal to the minimum, and a removed item give no low stock; zero is low", () => {
    const s = [stock("a", { qty: null }), stock("b", { minQty: null }), stock("c", { qty: 5, minQty: 5 }), stock("d", { removedAt: "2026-11-01T00:00:00Z" })];
    expect(buildAlerts(withInput({ stock: s }), "venue_manager", TODAY)).toEqual([]);
    expect(types(buildAlerts(withInput({ stock: [stock("z", { qty: 0 })] }), "venue_manager", TODAY))).toEqual(["low_stock"]);
  });
  it("late order: red, keyed by order and expected date, linked to the order, since the expected date", () => {
    const [a] = buildAlerts(withInput({ orders: [order("abcdef12-0000")] }), "venue_manager", TODAY);
    expect(a).toMatchObject({ key: "order_late:abcdef12-0000:2026-11-04", type: "order_late", severity: "red", href: "/orders/abcdef12-0000", since: "2026-11-04" });
    expect(a!.title).toContain("abcdef12");
    expect(a!.title).toContain("2026-11-04");
  });
  it("part received orders are late too", () => {
    expect(types(buildAlerts(withInput({ orders: [order("o1", { status: "part_received" })] }), "supervisor", TODAY))).toEqual(["order_late"]);
  });
  it("draft, received and cancelled orders are never late, nor a sent order with no date or one that is not yet past", () => {
    const o = [order("a", { status: "draft" }), order("b", { status: "received" }), order("c", { status: "cancelled" }), order("d", { expectedDate: null }), order("e", { expectedDate: TODAY }), order("f", { expectedDate: "2026-11-07" })];
    expect(buildAlerts(withInput({ orders: o }), "venue_manager", TODAY)).toEqual([]);
  });
  it("isLate is the one rule", () => {
    expect(isLate({ status: "sent", expectedDate: "2026-11-05" }, TODAY)).toBe(true);
    expect(isLate({ status: "sent", expectedDate: TODAY }, TODAY)).toBe(false);
    expect(isLate({ status: "sent", expectedDate: null }, TODAY)).toBe(false);
    expect(isLate({ status: "draft", expectedDate: "2026-01-01" }, TODAY)).toBe(false);
  });
  it("waiting request: amber, only pending lines, linked to Requests, since it was made", () => {
    const [a] = buildAlerts(withInput({ requests: [request("r1"), request("r2", { status: "approved" }), request("r3", { status: "rejected" })] }), "venue_manager", TODAY);
    expect(a).toMatchObject({ key: "request_waiting:r1", type: "request_waiting", severity: "amber", href: "/requests", since: "2026-11-05T12:00:00Z" });
  });
  it("a failed source gives none of its alerts", () => {
    const input = withInput({ checks: [overdue("c1")], stock: [stock("s1")], orders: [order("o1")], requests: [request("r1")], failed: ["stock", "orders"] });
    expect(types(buildAlerts(input, "venue_manager", TODAY)).sort()).toEqual(["check_overdue", "request_waiting"]);
  });
  it("inactive venues give nothing", () => {
    expect(buildAlerts(withInput({ checks: [overdue("c1", V3)] }), "venue_manager", TODAY)).toEqual([]);
  });
});

describe("buildAlerts: roles", () => {
  const all = (): AlertInput => withInput({ checks: [overdue("c1"), failedCheck("c2")], stock: [stock("s1")], orders: [order("o1")], requests: [request("r1")] });
  const ALL_TYPES: AlertType[] = ["check_failed", "check_overdue", "low_stock", "order_late", "request_waiting"];
  it("Viewer gets nothing", () => expect(buildAlerts(all(), "viewer", TODAY)).toEqual([]));
  it("Bartender gets overdue checks only", () => expect(types(buildAlerts(all(), "bartender", TODAY))).toEqual(["check_overdue"]));
  for (const role of ["venue_manager", "supervisor"] as Role[]) {
    it(`${role} gets all five types`, () => expect(types(buildAlerts(all(), role, TODAY)).sort()).toEqual(ALL_TYPES));
  }
  for (const role of ["admin", "user_admin"] as Role[]) {
    it(`${role} gets all five types as summaries`, () => {
      const a = buildAlerts(all(), role, TODAY);
      expect(types(a).sort()).toEqual(ALL_TYPES);
      for (const x of a) expect(x.key.startsWith(`ho:${V1}:${x.type}:`)).toBe(true);
    });
  }
  it("every role gets exactly its type set", () => {
    const expected: Record<Role, AlertType[]> = { admin: ALL_TYPES, user_admin: ALL_TYPES, venue_manager: ALL_TYPES, supervisor: ALL_TYPES, bartender: ["check_overdue"], viewer: [] };
    for (const r of ROLES) expect(types(buildAlerts(all(), r, TODAY)).sort(), r).toEqual(expected[r]);
  });
});

describe("buildAlerts: head office summaries", () => {
  const input = withInput({
    checks: [overdue("c1"), overdue("c2"), overdue("c3", V2)],
    stock: [stock("s1", { countedAt: "2026-11-02T00:00:00Z" }), stock("s2", { countedAt: "2026-11-01T00:00:00Z" }), stock("s3", { venueId: V3 })],
    orders: [order("o1", { expectedDate: "2026-11-03" }), order("o2", { expectedDate: "2026-11-01" })],
    requests: [request("r1"), request("r2", { venueId: V2 })],
  });
  const a = buildAlerts(input, "admin", TODAY);
  const find = (v: string, t: AlertType) => a.find((x) => x.venueId === v && x.type === t);
  it("one per venue and type, with the count in the key and title", () => {
    expect(find(V1, "check_overdue")).toMatchObject({ key: `ho:${V1}:check_overdue:2`, title: "Six by Nico Leeds: 2 checks overdue", severity: "red", venueName: "Six by Nico Leeds", href: `/compliance?venue=venue:${V1}` });
    expect(find(V2, "check_overdue")).toMatchObject({ key: `ho:${V2}:check_overdue:1`, title: "Six by Nico Bath: 1 check overdue" });
    expect(find(V1, "low_stock")).toMatchObject({ key: `ho:${V1}:low_stock:2`, title: "Six by Nico Leeds: 2 items low on stock", severity: "amber", href: `/stock?venue=venue:${V1}` });
    expect(find(V1, "order_late")).toMatchObject({ title: "Six by Nico Leeds: 2 orders late", href: `/orders?venue=venue:${V1}` });
    expect(find(V1, "request_waiting")).toMatchObject({ title: "Six by Nico Leeds: 1 request waiting", href: `/requests?venue=venue:${V1}` });
    expect(a.filter((x) => x.venueId === V1 && x.type === "check_overdue")).toHaveLength(1);
  });
  it("since is the oldest in the group", () => {
    expect(find(V1, "low_stock")!.since).toBe("2026-11-01T00:00:00Z");
    expect(find(V1, "order_late")!.since).toBe("2026-11-01");
  });
  it("inactive venues are left out", () => expect(a.some((x) => x.venueId === V3)).toBe(false));
  it("the key changes when the count changes", () => {
    const more = buildAlerts({ ...input, checks: [...input.checks, overdue("c4")] }, "admin", TODAY);
    expect(more.find((x) => x.venueId === V1 && x.type === "check_overdue")!.key).toBe(`ho:${V1}:check_overdue:3`);
  });
  it("failed checks summarise too", () => {
    const f = buildAlerts(withInput({ checks: [failedCheck("c1"), failedCheck("c2")] }), "user_admin", TODAY);
    expect(f[0]).toMatchObject({ type: "check_failed", title: "Six by Nico Leeds: 2 checks failed" });
  });
});

describe("buildAlerts: order and stability", () => {
  it("sorts red first, then oldest since first", () => {
    const input = withInput({
      checks: [overdue("c1")], // red, since 2026-11-05
      stock: [stock("s1", { countedAt: "2026-10-01T00:00:00Z" })], // amber, oldest of all
      orders: [order("o1", { expectedDate: "2026-11-01" })], // red, older than the check
      requests: [request("r1", { createdAt: "2026-10-15T00:00:00Z" })], // amber
    });
    expect(buildAlerts(input, "venue_manager", TODAY).map((x) => x.key)).toEqual(["order_late:o1:2026-11-01", "check_overdue:c1:2026-11-05", "low_stock:s1", "request_waiting:r1"]);
  });
  it("keys are the same across two builds, whatever the input order", () => {
    const input = withInput({ checks: [overdue("c1"), failedCheck("c2")], stock: [stock("s1")], orders: [order("o1")], requests: [request("r1")] });
    const rev: AlertInput = { ...input, checks: [...input.checks].reverse() };
    const keys = (i: AlertInput) => buildAlerts(i, "venue_manager", TODAY).map((x) => x.key);
    expect(keys(input)).toEqual(keys(input));
    expect(keys(rev)).toEqual(keys(input));
  });
});

describe("key changes", () => {
  it("a head-office count going down gives a new key", () => {
    const two = buildAlerts(withInput({ checks: [overdue("c1"), overdue("c2")] }), "admin", TODAY)[0]!.key;
    const one = buildAlerts(withInput({ checks: [overdue("c1")] }), "admin", TODAY)[0]!.key;
    expect([two, one]).toEqual([`ho:${V1}:check_overdue:2`, `ho:${V1}:check_overdue:1`]);
  });
  it("a changed expected date gives a new order_late key", () => {
    const k = (d: string) => buildAlerts(withInput({ orders: [order("o1", { expectedDate: d })] }), "venue_manager", TODAY)[0]!.key;
    expect(k("2026-11-04")).toBe("order_late:o1:2026-11-04");
    expect(k("2026-11-05")).toBe("order_late:o1:2026-11-05");
  });
  const corr = (id: string, result: "ok" | "failed", seq: number, corrects: string) => ({ ...entry(id, TODAY, result, seq), correctsEntryId: corrects });
  it("a failed entry corrected to ok clears the failed alert", () => {
    const c = check("c1", { entries: [entry("a", "2026-11-05", "ok", 1), entry("f", TODAY, "failed", 2), corr("fix", "ok", 3, "f")] });
    expect(buildAlerts(withInput({ checks: [c] }), "venue_manager", TODAY)).toEqual([]);
  });
  it("a failed entry corrected to another failure is keyed on the correction", () => {
    const c = check("c1", { entries: [entry("a", "2026-11-05", "ok", 1), entry("f", TODAY, "failed", 2), corr("fix", "failed", 3, "f")] });
    expect(buildAlerts(withInput({ checks: [c] }), "venue_manager", TODAY).map((x) => x.key)).toEqual(["check_failed:c1:fix"]);
  });
});

describe("countNew", () => {
  const a = buildAlerts(withInput({ stock: [stock("s1"), stock("s2")], orders: [order("o1")] }), "venue_manager", TODAY);
  it("counts alerts whose key has not been seen", () => {
    expect(countNew(a, [])).toBe(3);
    expect(countNew(a, ["low_stock:s1", "gone:key"])).toBe(2);
    expect(countNew(a, a.map((x) => x.key))).toBe(0);
    expect(countNew([], ["x"])).toBe(0);
  });
});

describe("alerts never carry prices, costs or suppliers", () => {
  it("has exactly the Alert keys and no supplier text in titles", () => {
    const input = withInput({
      checks: [overdue("c1"), failedCheck("c2")], stock: [stock("s1")], requests: [request("r1")],
      orders: [{ ...order("o1"), supplier: "Booker Wholesale", supplierName: "Booker Wholesale", total: 123.45, price: 9.99 } as AlertInput["orders"][number]],
    });
    for (const role of ["admin", "venue_manager"] as Role[]) {
      for (const x of buildAlerts(input, role, TODAY)) {
        expect(Object.keys(x).sort()).toEqual(["href", "key", "severity", "since", "title", "type", "venueId", "venueName"]);
        expect(JSON.stringify(x)).not.toMatch(/Booker|123\.45|9\.99|price|cost|supplier/i);
      }
    }
  });
});
