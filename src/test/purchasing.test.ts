import { describe, expect, it } from "vitest";

import { CONFLICT_MESSAGE, DENIED_MESSAGE, mapInventoryError } from "@/lib/inventory";
import {
  belowMinimum, dash, expectedDateInput, groupRequests, isLate, tomorrowLondon, orderNow, supplierChoices, isOrderConflict, lineValue, orderAsText, ORDER_CONFLICT_MESSAGE, ORDER_STATUSES, orderStatusLabel, orderTotals, outstanding, requestLineStatusLabel, reviewQuantity, spendBy, suggestLines, validateOrderLines, validateReceiveLines, validateSupplierFields, validateVenueSupplierFields, waitingDelivery,
  type ApprovedRequestLine, type SpendLine, type SuggestItem,
} from "@/lib/purchasing";
import { stockValue } from "@/lib/stock";

const item = (name: string, o: Partial<SuggestItem> = {}): SuggestItem => ({ venueIngredientId: `vi-${name}`, name, product: null, unit: "700ml", itemCode: null, qty: 0, minQty: null, parQty: null, price: null, ...o });
const req = (vi: string, qty: number, email: string, id = `rl-${vi}-${email}`): ApprovedRequestLine => ({ id, venueIngredientId: vi, qtyApproved: qty, requesterEmail: email });
const none = new Map<string, number>();

describe("order statuses", () => {
  it("has the five statuses in order, each labelled", () => {
    expect([...ORDER_STATUSES]).toEqual(["draft", "sent", "part_received", "received", "cancelled"]);
    expect(orderStatusLabel).toEqual({ draft: "Draft", sent: "Sent", part_received: "Part received", received: "Received", cancelled: "Cancelled" });
  });
});

describe("suggestLines", () => {
  it("suggests par − in stock for an item below its minimum", () => {
    const [l] = suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], none, []);
    expect(l).toMatchObject({ venueIngredientId: "vi-Gin", qty: 5, suggested: 5, requested: 0, requestedBy: [], requestLines: [] });
  });
  it("rounds a fractional gap up to whole units", () => {
    expect(suggestLines([item("Gin", { qty: 2.3, minQty: 3, parQty: 5 })], none, [])[0]!.qty).toBe(3);
    expect(suggestLines([item("Gin", { qty: 4.7, minQty: 5, parQty: 5 })], none, [])[0]!.qty).toBe(1);
  });
  it("is not thrown a whole unit by floating-point noise", () => {
    // 1.1 − 0.1 is 1.0000000000000002 in floating point; the gap is exactly 1.
    expect(suggestLines([item("Gin", { qty: 0.1, minQty: 0.5, parQty: 1.1 })], none, [])[0]!.qty).toBe(1);
  });
  it("takes off what is already on order, and never suggests below 1", () => {
    expect(suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], new Map([["vi-Gin", 3]]), [])[0]!.qty).toBe(2);
    expect(suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], new Map([["vi-Gin", 4.5]]), [])[0]!.qty).toBe(1);
  });
  it("gives no line when what is on order already covers the gap", () => {
    expect(suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], new Map([["vi-Gin", 5]]), [])).toEqual([]);
    expect(suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], new Map([["vi-Gin", 9]]), [])).toEqual([]);
  });
  it("suggests nothing at or above the minimum, or with no minimum", () => {
    expect(suggestLines([item("At", { qty: 2, minQty: 2, parQty: 6 }), item("Above", { qty: 3, minQty: 2, parQty: 6 }), item("NoMin", { qty: 0, parQty: 6 })], none, [])).toEqual([]);
  });
  it("suggests an item with no par only when it is requested", () => {
    expect(suggestLines([item("Gin", { qty: 0, minQty: 2 })], none, [])).toEqual([]);
    const [l] = suggestLines([item("Gin", { qty: 0, minQty: 2 })], none, [req("vi-Gin", 3, "bar@x.invalid")]);
    expect(l).toMatchObject({ qty: 3, suggested: 0, requested: 3, requestedBy: ["bar@x.invalid"] });
  });
  it("never suggests a Not counted item unless requested", () => {
    expect(suggestLines([item("Gin", { qty: null, minQty: 2, parQty: 6 })], none, [])).toEqual([]);
    expect(suggestLines([item("Gin", { qty: null, minQty: 2, parQty: 6 })], none, [req("vi-Gin", 2, "a@x.invalid")])[0]).toMatchObject({ qty: 2, suggested: 0, requested: 2 });
  });
  it("adds requested quantities to the par suggestion and labels the line with each requester once", () => {
    const [l] = suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], none, [req("vi-Gin", 2, "b@x.invalid", "r1"), req("vi-Gin", 1, "a@x.invalid", "r2"), req("vi-Gin", 4, "b@x.invalid", "r3")]);
    expect(l).toMatchObject({ qty: 12, suggested: 5, requested: 7, requestedBy: ["b@x.invalid", "a@x.invalid"] });
    expect(l!.requestLines).toEqual([{ id: "r1", qty: 2, requesterEmail: "b@x.invalid" }, { id: "r2", qty: 1, requesterEmail: "a@x.invalid" }, { id: "r3", qty: 4, requesterEmail: "b@x.invalid" }]);
  });
  it("adds a request even when what is on order covers the par gap", () => {
    expect(suggestLines([item("Gin", { qty: 1, minQty: 2, parQty: 6 })], new Map([["vi-Gin", 5]]), [req("vi-Gin", 2, "a@x.invalid")])[0]).toMatchObject({ qty: 2, suggested: 0, requested: 2 });
  });
  it("ignores requests for items that aren't this supplier's", () => {
    expect(suggestLines([item("Gin", { qty: 5, minQty: 2, parQty: 6 })], none, [req("vi-Other", 2, "a@x.invalid")])).toEqual([]);
  });
  it("counts a pack item in packs, as counted", () => {
    const [l] = suggestLines([item("Lager", { unit: "24x330ml", qty: 1, minQty: 2, parQty: 4, price: 0.9 })], none, []);
    expect(l).toMatchObject({ qty: 3, unit: "24x330ml" });
    expect(lineValue(l!.qty, l!.unit, l!.price)).toBeCloseTo(3 * 24 * 0.9);
  });
  it("keeps the item's details and lists lines by name", () => {
    const lines = suggestLines([item("Rum", { qty: 0, minQty: 1, parQty: 2, product: "Brand R", itemCode: "R-1", price: 4 }), item("Gin", { qty: 0, minQty: 1, parQty: 1 })], none, []);
    expect(lines.map((l) => l.name)).toEqual(["Gin", "Rum"]);
    expect(lines[1]).toMatchObject({ product: "Brand R", itemCode: "R-1", price: 4, unit: "700ml" });
  });
});

describe("values", () => {
  it("lineValue of a pack item equals the Stock page value (packs × pack size × price)", () => {
    expect(lineValue(2, "24x330ml", 0.85)).toBe(stockValue({ qty: 2, unit: "24x330ml" }, 0.85));
    expect(lineValue(2, "24x330ml", 0.85)).toBeCloseTo(40.8);
    expect(lineValue(3, "700ml", 10)).toBe(30);
    expect(lineValue(3, null, 10)).toBe(30);
  });
  it("lineValue is unknown without a price, never 0", () => {
    expect(lineValue(3, "700ml", null)).toBeNull();
    expect(lineValue(3, "700ml", 0)).toBe(0);
  });
  it("orderTotals keeps unpriced lines out of the value and counts them", () => {
    expect(orderTotals([{ qty: 2, unit: "700ml", price: 10 }, { qty: 1, unit: "24x330ml", price: 1 }, { qty: 5, unit: "700ml", price: null }])).toEqual({ value: 44, unpriced: 1 });
    expect(orderTotals([{ qty: 5, unit: "700ml", price: null }])).toEqual({ value: null, unpriced: 1 });
    expect(orderTotals([])).toEqual({ value: null, unpriced: 0 });
  });
  it("outstanding is what is still due, never below 0", () => {
    expect(outstanding({ qtyOrdered: 6, qtyReceived: 2 })).toBe(4);
    expect(outstanding({ qtyOrdered: 6, qtyReceived: 0 })).toBe(6);
    expect(outstanding({ qtyOrdered: 6, qtyReceived: 8 })).toBe(0);
  });
});

describe("spendBy", () => {
  const line = (o: Partial<SpendLine>): SpendLine => ({ venueId: "v1", venueName: "One", supplierId: "s1", supplierName: "Sup A", receivedAt: "2026-10-15T12:00:00Z", qty: 1, unit: "700ml", price: 10, ...o });
  const lines = [
    line({}),
    line({ qty: 2, unit: "24x330ml", price: 1, supplierId: "s2", supplierName: "Sup B" }),
    line({ venueId: "v2", venueName: "Two", receivedAt: "2026-11-02T09:00:00Z", price: null }),
    line({ venueId: "v2", venueName: "Two", receivedAt: "2026-11-03T09:00:00Z", qty: 3, price: 5 }),
    line({ qty: 0, price: null }), // a missing line: no spend, not unpriced
  ];
  it("by venue", () => {
    expect(spendBy(lines, "venue")).toEqual([
      { key: "v1", label: "One", value: 58, unpriced: 0 },
      { key: "v2", label: "Two", value: 15, unpriced: 1 },
    ]);
  });
  it("by supplier", () => {
    expect(spendBy(lines, "supplier")).toEqual([
      { key: "s1", label: "Sup A", value: 25, unpriced: 1 },
      { key: "s2", label: "Sup B", value: 48, unpriced: 0 },
    ]);
  });
  it("by month, newest first, in UK time", () => {
    // 23:30 UTC on 31 Oct is 23:30 GMT, still October.
    expect(spendBy([...lines, line({ receivedAt: "2026-10-31T23:30:00Z" })], "month")).toEqual([
      { key: "2026-11", label: "November 2026", value: 15, unpriced: 1 },
      { key: "2026-10", label: "October 2026", value: 68, unpriced: 0 },
    ]);
    // BST: 23:30 UTC on 31 May is 00:30 on 1 June in the UK.
    expect(spendBy([line({ receivedAt: "2026-05-31T23:30:00Z" })], "month")[0]!.key).toBe("2026-06");
  });
  it("a group with only unpriced lines has no value", () => {
    expect(spendBy([line({ price: null })], "venue")).toEqual([{ key: "v1", label: "One", value: null, unpriced: 1 }]);
  });
});

describe("errors", () => {
  it("an order's BB409 says the order changed; stock keeps its own message", () => {
    expect(mapInventoryError({ code: "BB409", message: "x" }, "save", ORDER_CONFLICT_MESSAGE).message).toBe("This order changed. Reload and try again.");
    expect(isOrderConflict(new Error(ORDER_CONFLICT_MESSAGE))).toBe(true);
    expect(mapInventoryError({ code: "BB409", message: "x" }).message).toBe(CONFLICT_MESSAGE);
    expect(mapInventoryError({ code: "42501" }, "save", ORDER_CONFLICT_MESSAGE).message).toBe(DENIED_MESSAGE);
  });
});

describe("input validation", () => {
  const v = "00000000-0000-4000-8000-000000000001";
  it("order lines need an item and a whole quantity above 0", () => {
    const w = "00000000-0000-4000-8000-000000000002";
    expect(validateOrderLines([{ venueIngredientId: v, qty: 2 }, { venueIngredientId: v, qty: 1, requestLineIds: [v, w] }])).toEqual([{ venueIngredientId: v, qty: 2, requestLineIds: [] }, { venueIngredientId: v, qty: 1, requestLineIds: [v, w] }]);
    expect(() => validateOrderLines([{ venueIngredientId: v, qty: 1, requestLineIds: v }])).toThrow();
    expect(() => validateOrderLines([{ venueIngredientId: v, qty: 1, requestLineIds: ["x"] }])).toThrow();
    expect(() => validateOrderLines([{ venueIngredientId: v, qty: 1, requestLineIds: [v, v] }])).toThrow();
    for (const qty of [0, -1, 1.5, NaN, Infinity, "2"]) expect(() => validateOrderLines([{ venueIngredientId: v, qty }])).toThrow();
    expect(() => validateOrderLines([{ venueIngredientId: "x", qty: 1 }])).toThrow();
    expect(() => validateOrderLines("x")).toThrow();
  });
  it("receive lines need an order line, a whole quantity of 0 or more, and an optional price of 0 or more", () => {
    expect(validateReceiveLines([{ orderLineId: v, qty: 0 }, { orderLineId: v, qty: 3, price: 1.25 }])).toEqual([{ orderLineId: v, qty: 0, price: null }, { orderLineId: v, qty: 3, price: 1.25 }]);
    for (const qty of [-1, 1.5, NaN]) expect(() => validateReceiveLines([{ orderLineId: v, qty }])).toThrow();
    expect(() => validateReceiveLines([{ orderLineId: v, qty: 1, price: -1 }])).toThrow();
    expect(() => validateReceiveLines([])).toThrow();
  });
  it("supplier and venue supplier fields allow only their own keys, as text or null", () => {
    expect(validateSupplierFields({ name: "A", phone: null })).toEqual({ name: "A", phone: null });
    expect(validateSupplierFields({ phone: "  ", website: "" })).toEqual({ phone: null, website: null });
    expect(validateSupplierFields({ name: "" })).toEqual({ name: "" });
    expect(() => validateSupplierFields({ archived_at: null })).toThrow();
    expect(() => validateSupplierFields({ name: 5 })).toThrow();
    expect(() => validateSupplierFields({ notes: "x".repeat(1001) })).toThrow();
    expect(validateVenueSupplierFields({ account_number: "1", delivery_days: "Wed" })).toEqual({ account_number: "1", delivery_days: "Wed" });
    expect(() => validateVenueSupplierFields({ name: "A" })).toThrow();
  });
});

describe("orderAsText", () => {
  const line = (o: Partial<{ itemCode: string | null; product: string | null; name: string; qtyOrdered: number; unit: string | null }> = {}) => ({ itemCode: null, product: null, name: "Gin", qtyOrdered: 1, unit: null, ...o });
  it("heads with the supplier and the venue's account number, then one line per item: code, product, quantity and unit", () => {
    expect(orderAsText({ supplierName: "Tan&Ns", accountNumber: "AC-42", venueName: "Test One", lines: [
      line({ itemCode: "HG70", product: "Hendrick's 70cl", name: "Gin", qtyOrdered: 6, unit: "700ml" }),
      line({ itemCode: "CB24", product: "Coke 24 pack", name: "Coca-Cola", qtyOrdered: 2, unit: "24x330ml" }),
    ] })).toBe([
      "Order for Tan&Ns",
      "Account number: AC-42",
      "From: Test One",
      "",
      "HG70 · Hendrick's 70cl · 6 × 700ml",
      "CB24 · Coke 24 pack · 2 × 24x330ml",
    ].join("\n"));
  });
  it("shows — for a missing item code, the ingredient name when there is no product, and no unit when there is none", () => {
    expect(orderAsText({ supplierName: "Tan&Ns", lines: [line({ name: "Lime juice", qtyOrdered: 3 }), line({ itemCode: "  ", product: "", name: "Mint", qtyOrdered: 1, unit: "" })] }))
      .toBe(["Order for Tan&Ns", "", "— · Lime juice · 3", "— · Mint · 1"].join("\n"));
  });
  it("leaves out an account number or venue that isn't known (null or blank)", () => {
    expect(orderAsText({ supplierName: "S", accountNumber: "", venueName: "  ", lines: [] })).toBe("Order for S\n");
    expect(orderAsText({ supplierName: "S", accountNumber: null, lines: [line()] })).toBe("Order for S\n\n— · Gin · 1");
  });
});

describe("dash", () => {
  it("shows — for null, undefined and blank text, else the text", () => {
    expect([dash(null), dash(undefined), dash(""), dash("  "), dash("Wed")]).toEqual(["—", "—", "—", "—", "Wed"]);
  });
});


describe("reviewQuantity", () => {
  it("is null (as asked) when blank, else a whole number from 1 to 999", () => {
    expect(reviewQuantity("")).toEqual({ qty: null });
    expect(reviewQuantity("  ")).toEqual({ qty: null });
    expect(reviewQuantity("3")).toEqual({ qty: 3 });
    expect(reviewQuantity(" 999 ")).toEqual({ qty: 999 });
    for (const v of ["0", "-1", "1.5", "1000", "x", "1e2"]) expect(reviewQuantity(v)).toEqual({ error: "Enter a whole number from 1 to 999, or leave it blank for the quantity asked." });
  });
});

describe("groupRequests", () => {
  const line = (requestId: string, position: number, createdAt: string) => ({ id: `${requestId}-${position}`, requestId, venueId: "v", venueName: "Leeds", position, request: { createdAt, status: "submitted", requesterEmail: "a@b", notes: null } });
  it("groups lines by request, keeps their order, newest request first", () => {
    const g = groupRequests([line("r1", 0, "2026-11-01T10:00:00Z"), line("r1", 1, "2026-11-01T10:00:00Z"), line("r2", 0, "2026-11-03T10:00:00Z")]);
    expect(g.map((r) => [r.requestId, r.lines.map((l) => l.id)])).toEqual([["r2", ["r2-0"]], ["r1", ["r1-0", "r1-1"]]]);
    expect(g[0]).toMatchObject({ venueId: "v", venueName: "Leeds", request: { createdAt: "2026-11-03T10:00:00Z" } });
  });
});

describe("requestLineStatusLabel", () => {
  it("names each status, and a rejected note-only line as dismissed", () => {
    expect(["pending", "approved", "rejected", "ordered", "received"].map((s) => requestLineStatusLabel(s as never, "vi"))).toEqual(["Pending", "Approved", "Rejected", "Ordered", "Received"]);
    expect(requestLineStatusLabel("rejected", null)).toBe("Dismissed");
    expect(requestLineStatusLabel("pending", null)).toBe("Note");
  });
});

describe("home purchasing figures", () => {
  it("counts counted items below a minimum that is set", () => {
    expect(belowMinimum([{ qty: 1, minQty: 2 }, { qty: 0, minQty: 1 }, { qty: 2, minQty: 2 }, { qty: null, minQty: 5 }, { qty: 0, minQty: null }, { qty: 1, minQty: undefined }])).toBe(2);
  });
  it("counts orders waiting to be received: sent or part received", () => {
    expect(waitingDelivery([{ status: "draft" }, { status: "sent" }, { status: "part_received" }, { status: "received" }, { status: "cancelled" }])).toBe(2);
  });
});

describe("supplierChoices", () => {
  const s = (id: string, name: string, archivedAt: string | null = null) => ({ id, name, archivedAt });
  const list = [s("a", "Tan&Ns"), s("b", "Old Co", "2026-10-01T00:00:00Z"), s("c", "Bibendum")];
  it("offers the brand's active suppliers in the order given, never an archived one", () => {
    expect(supplierChoices(list, null, null)).toEqual([{ id: "a", label: "Tan&Ns" }, { id: "c", label: "Bibendum" }]);
    expect(supplierChoices(list, "a", "Tan&Ns")).toEqual([{ id: "a", label: "Tan&Ns" }, { id: "c", label: "Bibendum" }]);
  });
  it("keeps an item's archived supplier as the current choice, marked archived, first", () => {
    expect(supplierChoices(list, "b", "Old Co")).toEqual([{ id: "b", label: "Old Co (archived)" }, { id: "a", label: "Tan&Ns" }, { id: "c", label: "Bibendum" }]);
  });
  it("keeps a current supplier missing from the list, by its name alone", () => {
    expect(supplierChoices([], "z", "Gone Ltd")).toEqual([{ id: "z", label: "Gone Ltd" }]);
  });
});

describe("orderNow", () => {
  const l = (id: string, status: "pending" | "approved" | "rejected" | "ordered" | "received", supplierId: string | null, supplierName: string | null, extra: Partial<{ venueIngredientId: string | null; orderLineId: string | null; supplierArchived: boolean }> = {}) =>
    ({ id, name: `Item ${id}`, status, venueIngredientId: "vi-" + id, orderLineId: null, supplierId, supplierName, supplierArchived: false, ...extra });
  it("groups approved lines not yet on an order by their item's supplier, in name order", () => {
    const r = orderNow([l("1", "approved", "s2", "Zed Drinks"), l("2", "approved", "s1", "Acme"), l("3", "approved", "s2", "Zed Drinks"), l("4", "pending", "s1", "Acme"), l("5", "ordered", "s1", "Acme", { orderLineId: "ol" }), l("6", "rejected", "s1", "Acme")]);
    expect(r.suppliers).toEqual([{ supplierId: "s1", supplierName: "Acme", lines: ["2"] }, { supplierId: "s2", supplierName: "Zed Drinks", lines: ["1", "3"] }]);
    expect(r.noSupplier).toEqual([]);
  });
  it("lists approved lines whose item has no supplier, or an archived one, separately", () => {
    const r = orderNow([l("1", "approved", null, null), l("2", "approved", "s1", "Acme", { supplierArchived: true }), l("3", "approved", "s1", "Acme")]);
    expect(r.suppliers).toEqual([{ supplierId: "s1", supplierName: "Acme", lines: ["3"] }]);
    expect(r.noSupplier).toEqual([{ id: "1", name: "Item 1", archived: false }, { id: "2", name: "Item 2", archived: true }]);
  });
  it("ignores an approved line already linked to an order line and a note line", () => {
    expect(orderNow([l("1", "approved", "s1", "Acme", { orderLineId: "ol" }), l("2", "approved", null, null, { venueIngredientId: null })])).toEqual({ suppliers: [], noSupplier: [] });
  });
});

describe("isLate", () => {
  const TODAY = "2026-11-06";
  it("is a sent or part received order whose expected date is before today", () => {
    expect(isLate({ status: "sent", expectedDate: "2026-11-05" }, TODAY)).toBe(true);
    expect(isLate({ status: "part_received", expectedDate: "2026-11-05" }, TODAY)).toBe(true);
  });
  it("is not late on the day itself, with no date, in the future, or in any other status", () => {
    expect(isLate({ status: "sent", expectedDate: TODAY }, TODAY)).toBe(false);
    expect(isLate({ status: "sent", expectedDate: null }, TODAY)).toBe(false);
    expect(isLate({ status: "sent", expectedDate: "2026-11-07" }, TODAY)).toBe(false);
    for (const status of ["draft", "received", "cancelled"] as const) expect(isLate({ status, expectedDate: "2026-01-01" }, TODAY)).toBe(false);
  });
});

describe("tomorrowLondon", () => {
  it("is the next London calendar date", () => {
    expect(tomorrowLondon(new Date("2026-11-06T12:00:00Z"))).toBe("2026-11-07");
  });
  it("rolls over a month and a year end", () => {
    expect(tomorrowLondon(new Date("2026-11-30T12:00:00Z"))).toBe("2026-12-01");
    expect(tomorrowLondon(new Date("2026-12-31T12:00:00Z"))).toBe("2027-01-01");
    expect(tomorrowLondon(new Date("2028-02-28T12:00:00Z"))).toBe("2028-02-29");
  });
  it("uses London's date, not UTC's, in summer time (23:30 UTC is already the next day in London)", () => {
    expect(tomorrowLondon(new Date("2026-06-15T23:30:00Z"))).toBe("2026-06-17");
  });
  it("is right through both UK clock changes", () => {
    expect(tomorrowLondon(new Date("2026-03-28T23:30:00Z"))).toBe("2026-03-29"); // GMT: still the 28th in London
    expect(tomorrowLondon(new Date("2026-03-29T23:30:00Z"))).toBe("2026-03-31"); // BST: already the 30th
    expect(tomorrowLondon(new Date("2026-10-24T23:30:00Z"))).toBe("2026-10-26"); // BST: already the 25th
    expect(tomorrowLondon(new Date("2026-10-25T23:30:00Z"))).toBe("2026-10-26"); // GMT again: still the 25th
  });
});

describe("expectedDateInput", () => {
  it("is null for nothing, and a real date as given", () => {
    for (const v of [undefined, null, ""]) expect(expectedDateInput(v)).toBeNull();
    expect(expectedDateInput("2026-11-07")).toBe("2026-11-07");
  });
  it("refuses anything that isn't a real date", () => {
    for (const v of ["2026-02-30", "07/11/2026", "2026-1-1", 5, {}, "tomorrow"]) expect(() => expectedDateInput(v)).toThrow("Invalid expected date.");
  });
});
