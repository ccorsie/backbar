import { addDays, isDate, londonDate } from "./compliance";
import { id, ORDER_CONFLICT_MESSAGE, optText } from "./inventory";
import { stockValue } from "./stock";

// Pure purchasing helpers, shared by the server layer and the pages. No database, no browser.
// Quantities are in the item's stock unit, as counted: a pack item ("24x330ml") is ordered, received and suggested in packs. Values go through stockValue, so they match the Stock page.

export { ORDER_CONFLICT_MESSAGE };
export const isOrderConflict = (e: unknown): boolean => e instanceof Error && e.message === ORDER_CONFLICT_MESSAGE;

export const ORDER_STATUSES = ["draft", "sent", "part_received", "received", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export const orderStatusLabel: Record<OrderStatus, string> = { draft: "Draft", sent: "Sent", part_received: "Part received", received: "Received", cancelled: "Cancelled" };

/** Late: sent or part received and past its expected date ("YYYY-MM-DD", compared as text against today's London date). No expected date is never late. The one rule: the order pages and the bell both use it. */
export const isLate = (o: { status: OrderStatus; expectedDate: string | null }, today: string): boolean =>
  (o.status === "sent" || o.status === "part_received") && o.expectedDate !== null && o.expectedDate < today;

const day = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
/** A "YYYY-MM-DD" calendar date as "5 Jan 2020". */
export const dateLabel = (d: string): string => day.format(new Date(`${d}T00:00:00Z`));

/** The default expected delivery date offered when sending: tomorrow, by the Europe/London calendar (day arithmetic on dates, so clock changes never shift it). */
export const tomorrowLondon = (at: Date = new Date()): string => addDays(londonDate(at), 1);

/** The optional expected date a send carries: nothing (undefined, null or "") is null; otherwise it must be a real "YYYY-MM-DD" date. The database refuses a date before today. */
export const expectedDateInput = (v: unknown): string | null => {
  if (v === undefined || v === null || v === "") return null;
  if (!isDate(v)) throw new Error("Invalid expected date.");
  return v;
};

/** One active item from the order's supplier, as suggestions read it. qty null is Not counted. */
export type SuggestItem = { venueIngredientId: string; name: string; product: string | null; unit: string | null; itemCode: string | null; qty: number | null; minQty: number | null; parQty: number | null; price: number | null };
/** An approved request line not yet on an order, for an item on the venue's list. */
export type ApprovedRequestLine = { id: string; venueIngredientId: string; qtyApproved: number; requesterEmail: string };
/** A suggested order line. qty = suggested (from par) + requested, with every approved request line for the item in requestLines; all of them go on the order line (Ruling 23). */
export type SuggestedLine = Omit<SuggestItem, "qty" | "minQty" | "parQty"> & {
  inStock: number | null; minQty: number | null; parQty: number | null; onOrder: number;
  qty: number; suggested: number; requested: number; requestedBy: string[];
  requestLines: { id: string; qty: number; requesterEmail: string }[];
};

/** Floating-point noise off (1.1 − 0.1 is 1.0000000000000002), then up to whole units. */
const ceilWhole = (n: number) => Math.ceil(Math.round(n * 1e6) / 1e6);

/** The par part of a suggestion: an item counted below a minimum that exists, with a par, gets par − in stock − on order rounded up, at least 1; nothing when what is on order covers the gap. Not counted, no minimum, at or above the minimum, or no par: 0. */
function parSuggestion(i: SuggestItem, onOrder: number): number {
  if (i.qty === null || i.minQty === null || i.parQty === null || !(i.qty < i.minQty)) return 0;
  const gap = ceilWhole(i.parQty - i.qty - onOrder);
  return gap > 0 ? Math.max(1, gap) : 0;
}

/** Suggested lines for one supplier's items, by name. Requested quantities (approved lines for these items) are added and labelled with the requesters' emails, each once. Items with no par, and Not counted items, appear only when requested. */
export function suggestLines(items: readonly SuggestItem[], onOrder: ReadonlyMap<string, number>, approved: readonly ApprovedRequestLine[]): SuggestedLine[] {
  const requests = new Map<string, ApprovedRequestLine[]>();
  for (const r of approved) requests.set(r.venueIngredientId, [...(requests.get(r.venueIngredientId) ?? []), r]);
  const out: SuggestedLine[] = [];
  for (const i of items) {
    const on = onOrder.get(i.venueIngredientId) ?? 0;
    const reqs = requests.get(i.venueIngredientId) ?? [];
    const suggested = parSuggestion(i, on);
    const requested = reqs.reduce((n, r) => n + r.qtyApproved, 0);
    if (suggested + requested <= 0) continue;
    out.push({
      venueIngredientId: i.venueIngredientId, name: i.name, product: i.product, unit: i.unit, itemCode: i.itemCode, price: i.price,
      inStock: i.qty, minQty: i.minQty, parQty: i.parQty, onOrder: on,
      qty: suggested + requested, suggested, requested,
      requestedBy: [...new Set(reqs.map((r) => r.requesterEmail))],
      requestLines: reqs.map((r) => ({ id: r.id, qty: r.qtyApproved, requesterEmail: r.requesterEmail })),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || (a.product ?? "").localeCompare(b.product ?? ""));
}

/** A line's value: quantity (packs for a pack item) × pack size × price, exactly as the Stock page values stock. Null when the price isn't known, never 0. */
export const lineValue = (qty: number, unit: string | null, price: number | null): number | null => stockValue({ qty, unit: unit ?? undefined }, price);

/** An order's expected total: priced lines added; unpriced lines counted, never as £0. value is null when no line has a price. */
export function orderTotals(lines: readonly { qty: number; unit: string | null; price: number | null }[]): { value: number | null; unpriced: number } {
  let value = 0, valued = 0, unpriced = 0;
  for (const l of lines) {
    const v = lineValue(l.qty, l.unit, l.price);
    if (v === null) unpriced++;
    else { value += v; valued++; }
  }
  return { value: valued ? value : null, unpriced };
}

/** What is still due on an order line. Over-receipt leaves nothing due. */
export const outstanding = (l: { qtyOrdered: number; qtyReceived: number }): number => Math.max(0, l.qtyOrdered - l.qtyReceived);

/** One delivered line, as getSpend returns it: the invoice price (the expected one when none was entered) and the item's stock unit. */
export type SpendLine = { venueId: string; venueName: string; supplierId: string; supplierName: string; receivedAt: string; qty: number; unit: string | null; price: number | null };
export type SpendRow = { key: string; label: string; value: number | null; unpriced: number };

const monthParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit" });
const monthName = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", year: "numeric", month: "long" });
/** The UK calendar month of a time, as "2026-11" and "November 2026". */
function ukMonth(iso: string): { key: string; label: string } {
  const p = Object.fromEntries(monthParts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  const key = `${p["year"]}-${p["month"]}`;
  return { key, label: monthName.format(new Date(`${key}-15T00:00:00Z`)) };
}

/** Actual spend grouped by venue or supplier (by name) or UK month (newest first). A line received as 0 spends nothing; a line with no price is counted as unpriced, never £0. */
export function spendBy(lines: readonly SpendLine[], key: "venue" | "supplier" | "month"): SpendRow[] {
  const groups = new Map<string, SpendRow & { valued: number }>();
  for (const l of lines) {
    if (l.qty === 0) continue;
    const g = key === "venue" ? { key: l.venueId, label: l.venueName } : key === "supplier" ? { key: l.supplierId, label: l.supplierName } : ukMonth(l.receivedAt);
    const row = groups.get(g.key) ?? { ...g, value: 0, unpriced: 0, valued: 0 };
    const v = lineValue(l.qty, l.unit, l.price);
    if (v === null) row.unpriced++;
    else { row.value = (row.value ?? 0) + v; row.valued++; }
    groups.set(g.key, row);
  }
  const rows = [...groups.values()].map(({ valued, ...r }) => ({ ...r, value: valued ? r.value : null }));
  return key === "month" ? rows.sort((a, b) => b.key.localeCompare(a.key)) : rows.sort((a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key));
}

// ---- Input validation for the server function wrappers (pure, so it can be tested). The database checks all of this again. ----

const whole = (v: unknown, min: number, what: string): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min) throw new Error(`${what} must be ${min === 0 ? "a whole number, zero or more" : "a whole number above zero"}.`);
  return v;
};
const list = (v: unknown, what: string, max = 500): unknown[] => {
  if (!Array.isArray(v) || v.length > max) throw new Error(`Invalid ${what}.`);
  return v;
};

export const version = (v: unknown): number => {
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw new Error("Invalid order version.");
  return v;
};
export const clientKey = (v: unknown): string => {
  if (typeof v !== "string" || !/^[\w-]{8,200}$/.test(v)) throw new Error("Invalid request.");
  return v;
};

/** One order line: an item, a whole quantity and the approved request lines it fills (any number, each once). */
export type OrderLineInput = { venueIngredientId: string; qty: number; requestLineIds: string[] };
export const validateOrderLines = (v: unknown): OrderLineInput[] =>
  list(v, "order lines").map((l: any) => {
    const ids = l?.requestLineIds == null ? [] : list(l.requestLineIds, "request lines").map((r) => id(r, "request line"));
    if (new Set(ids).size !== ids.length) throw new Error("A request line can only go on one order line.");
    return { venueIngredientId: id(l?.venueIngredientId), qty: whole(l?.qty, 1, "Quantity"), requestLineIds: ids };
  });

export type ReceiveLineInput = { orderLineId: string; qty: number; price: number | null };
export function validateReceiveLines(v: unknown): ReceiveLineInput[] {
  const lines = list(v, "delivery lines");
  if (!lines.length) throw new Error("Enter at least one line to receive.");
  return lines.map((l: any) => {
    const price = l?.price ?? null;
    if (price !== null && (typeof price !== "number" || !Number.isFinite(price) || price < 0)) throw new Error("Invoice prices must be numbers, zero or more.");
    return { orderLineId: id(l?.orderLineId, "order line"), qty: whole(l?.qty, 0, "Quantity received"), price };
  });
}

/** A field map of text-or-null values with only the given keys (each capped). A blank optional field is stored as null, not ""; a blank name goes on, for the database to refuse. */
function textFields(v: unknown, caps: Record<string, number>): Record<string, string | null> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Invalid fields.");
  const out: Record<string, string | null> = {};
  for (const [k, x] of Object.entries(v)) {
    const cap = caps[k];
    if (cap === undefined) throw new Error(`Unknown field ${k}.`);
    if (x !== null && typeof x !== "string") throw new Error(`Invalid ${k}.`);
    if (x === null) { out[k] = null; continue; }
    optText(x, k, cap); // the length cap
    // A blank name is passed on for the database to refuse; any other blank field is stored as null.
    out[k] = k !== "name" && !x.trim() ? null : x;
  }
  return out;
}
export const validateSupplierFields = (v: unknown) => textFields(v, { name: 200, phone: 200, email: 200, website: 200, notes: 1000 });
export const validateVenueSupplierFields = (v: unknown) => textFields(v, { account_number: 200, contact: 200, order_cutoff: 200, delivery_days: 200, notes: 1000 });

// ---- Display ----

/** Blank optional text (null, or "" as save_supplier stores it) shows as "—". */
export const dash = (v: string | null | undefined): string => (v && v.trim() ? v : "—");
const known = (v: string | null | undefined): string | null => (v && v.trim() ? v.trim() : null);

/** One order as plain text for pasting into a supplier's portal or a message: a header (supplier, the venue's account number and the venue, when known),
 *  a blank line, then one line per item: item code (or "—"), product (or the ingredient name) and quantity with the line's unit. */
export type OrderText = {
  supplierName: string; accountNumber?: string | null | undefined; venueName?: string | null | undefined;
  lines: readonly { itemCode: string | null; product: string | null; name: string; qtyOrdered: number; unit: string | null }[];
};
export function orderAsText(o: OrderText): string {
  const head = [`Order for ${o.supplierName}`];
  const account = known(o.accountNumber), venue = known(o.venueName);
  if (account) head.push(`Account number: ${account}`);
  if (venue) head.push(`From: ${venue}`);
  const body = o.lines.map((l) => `${dash(l.itemCode)} · ${known(l.product) ?? l.name} · ${l.qtyOrdered}${known(l.unit) ? ` × ${known(l.unit)}` : ""}`);
  return [...head, "", ...body].join("\n");
}

// ---- Requests and Home ----

export type RequestLineStatus = "pending" | "approved" | "rejected" | "ordered" | "received";
const lineStatusLabel: Record<RequestLineStatus, string> = { pending: "Pending", approved: "Approved", rejected: "Rejected", ordered: "Ordered", received: "Received" };
/** A line's status for the Requests page. A line with no item on the venue's list is a note: pending shows as "Note", rejected as "Dismissed". */
export const requestLineStatusLabel = (status: RequestLineStatus, venueIngredientId: string | null): string =>
  venueIngredientId === null && status === "pending" ? "Note" : venueIngredientId === null && status === "rejected" ? "Dismissed" : lineStatusLabel[status];

/** The quantity typed when approving: blank approves the quantity asked (null); otherwise a whole number from 1 to 999, the basket's limit. */
export function reviewQuantity(v: string): { qty: number | null } | { error: string } {
  const t = v.trim();
  if (t === "") return { qty: null };
  const n = /^\d+$/.test(t) ? Number(t) : NaN;
  return n >= 1 && n <= 999 ? { qty: n } : { error: "Enter a whole number from 1 to 999, or leave it blank for the quantity asked." };
}

/** Request lines (as getRequestLines returns them, each request's lines in basket order) grouped by request, newest request first. */
export function groupRequests<L extends { requestId: string; venueId: string; venueName: string; request: { createdAt: string } }>(lines: readonly L[]): { requestId: string; venueId: string; venueName: string; request: L["request"]; lines: L[] }[] {
  const groups = new Map<string, { requestId: string; venueId: string; venueName: string; request: L["request"]; lines: L[] }>();
  for (const l of lines) {
    const g = groups.get(l.requestId);
    if (g) g.lines.push(l);
    else groups.set(l.requestId, { requestId: l.requestId, venueId: l.venueId, venueName: l.venueName, request: l.request, lines: [l] });
  }
  return [...groups.values()].sort((a, b) => b.request.createdAt.localeCompare(a.request.createdAt) || a.requestId.localeCompare(b.requestId));
}

export type OrderNowLine = { id: string; name: string; status: RequestLineStatus; venueIngredientId: string | null; orderLineId: string | null; supplierId: string | null; supplierName: string | null; supplierArchived: boolean };
/** A request's "Order now" choices: its approved lines not yet on an order, grouped by their item's supplier (each opens New order for that supplier, where the
 *  approved lines start on the draft), and those whose item has no supplier, or an archived one, which can't be ordered until it is linked to an active one. */
export function orderNow(lines: readonly OrderNowLine[]): { suppliers: { supplierId: string; supplierName: string; lines: string[] }[]; noSupplier: { id: string; name: string; archived: boolean }[] } {
  const by = new Map<string, { supplierId: string; supplierName: string; lines: string[] }>();
  const noSupplier: { id: string; name: string; archived: boolean }[] = [];
  for (const l of lines) {
    if (l.status !== "approved" || l.orderLineId !== null || l.venueIngredientId === null) continue;
    if (!l.supplierId || l.supplierArchived) { noSupplier.push({ id: l.id, name: l.name, archived: !!l.supplierId }); continue; }
    const g = by.get(l.supplierId) ?? { supplierId: l.supplierId, supplierName: l.supplierName ?? "", lines: [] };
    g.lines.push(l.id);
    by.set(l.supplierId, g);
  }
  return { suppliers: [...by.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName)), noSupplier };
}

/** Items counted below a minimum that is set. Not counted items and items without a minimum never count. */
export const belowMinimum = (rows: readonly { qty: number | null; minQty?: number | null | undefined }[]): number =>
  rows.filter((r) => r.qty !== null && r.minQty != null && r.qty < r.minQty).length;
/** Orders waiting to be received: sent or part received. */
export const waitingDelivery = (orders: readonly { status: string }[]): number => orders.filter((o) => o.status === "sent" || o.status === "part_received").length;

/** The Ingredients page's Supplier choices: the brand's active suppliers (in the order given), with the item's current supplier first when it isn't one of them,
 *  marked "(archived)" when the list says so. A new link can only be to an active supplier; the current one stays shown so the editor can see it and pick another. */
export function supplierChoices(suppliers: readonly { id: string; name: string; archivedAt: string | null }[], currentId: string | null | undefined, currentName: string | null | undefined): { id: string; label: string }[] {
  const active = suppliers.filter((s) => !s.archivedAt).map((s) => ({ id: s.id, label: s.name }));
  if (!currentId || active.some((s) => s.id === currentId)) return active;
  const known = suppliers.find((s) => s.id === currentId);
  return [{ id: currentId, label: known ? `${known.name} (archived)` : currentName ?? "Unknown supplier" }, ...active];
}
