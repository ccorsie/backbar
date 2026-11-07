import { DENIED_MESSAGE, mapInventoryError, ORDER_CONFLICT_MESSAGE, type VenueScope } from "./inventory";
import { effectiveScope, fetchAll, num } from "./inventory.server";
import { can, type Role } from "./permissions";
import { orderTotals, outstanding, suggestLines, type ApprovedRequestLine, type OrderLineInput, type OrderStatus, type ReceiveLineInput, type RequestLineStatus, type SpendLine, type SuggestedLine, type SuggestItem } from "./purchasing";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

// The handler logic behind purchasing.functions.ts, which stays a thin wrapper. Server only.
// Every read goes through the caller's own client, so row-level security decides what comes back. On top of that, every read is refused outright for roles that can't place orders
// (Bartender, Viewer): prices, supplier account details and spend never reach them from the server. Everyone but head office (Super Admin, User Admin) is limited to their own venue whatever scope is sent.
// Writes call the security-definer database functions, which take the person and role from the session; an order function's BB409 says the order changed.

const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));

/** effectiveScope, refused for roles that can't place orders. */
async function purchasingScope(ctx: AuthContext, scope: VenueScope): Promise<{ scope: VenueScope | null; role: Role }> {
  const r = await effectiveScope(ctx, scope);
  if (!can(r.role, "placeOrders")) throw new Error(DENIED_MESSAGE);
  return r;
}
/** The one venue a single-venue read may use: the one asked for (head office), else the caller's own active venue; null when they have none. */
async function purchasingVenue(ctx: AuthContext, venueId: string): Promise<string | null> {
  const { scope } = await purchasingScope(ctx, { kind: "venue", id: venueId });
  return scope?.kind === "venue" ? scope.id : null;
}
/** The venues in a scope, or null for every venue. */
async function venueIdsIn(ctx: AuthContext, scope: VenueScope): Promise<string[] | null> {
  if (scope.kind === "all") return null;
  if (scope.kind === "venue") return [scope.id];
  return (await fetchAll<{ id: string }>((from, to) => ctx.supabase.from("venues").select("id").eq("organisation_id", scope.id).order("id").range(from, to))).map((v) => v.id);
}
/** The venue filter for a scope's reads: null = no filter, [] = nothing to read. */
async function scopeVenues(ctx: AuthContext, requested: VenueScope): Promise<string[] | null> {
  const { scope } = await purchasingScope(ctx, requested);
  return scope ? venueIdsIn(ctx, scope) : [];
}
const inVenues = <Q extends { in: (col: string, v: string[]) => Q }>(q: Q, ids: string[] | null): Q => (ids === null ? q : q.in("venue_id", ids));

// ---- Reads ----

export type OrderSummary = {
  id: string; venueId: string; venueName: string; supplierId: string; supplierName: string; status: OrderStatus; notes: string | null; version: number;
  createdByEmail: string; createdAt: string; sentByEmail: string | null; sentAt: string | null; closedByEmail: string | null; closedAt: string | null;
  /** The date the supplier is expected to deliver by ("YYYY-MM-DD"), set when the order is sent; null when none was given. */
  expectedDate: string | null;
  /** Number of lines; value is the expected total from the lines' expected prices (null when none is priced), unpriced the lines without one. */
  lines: number; value: number | null; unpriced: number;
};

const ORDER_SELECT = "id, venue_id, supplier_id, status, notes, version, created_by_email, created_at, sent_by_email, sent_at, closed_by_email, closed_at, expected_date, venues(name), suppliers(name), purchase_order_lines(qty_ordered, expected_price, unit)";
function toSummary(o: any): OrderSummary {
  const lines = (o.purchase_order_lines ?? []) as any[];
  const totals = orderTotals(lines.map((l) => ({ qty: Number(l.qty_ordered), unit: l.unit ?? null, price: num(l.expected_price) })));
  return {
    id: o.id, venueId: o.venue_id, venueName: one<any>(o.venues)?.name ?? "", supplierId: o.supplier_id, supplierName: one<any>(o.suppliers)?.name ?? "", status: o.status, notes: o.notes, version: o.version,
    createdByEmail: o.created_by_email, createdAt: o.created_at, sentByEmail: o.sent_by_email, sentAt: o.sent_at, closedByEmail: o.closed_by_email, closedAt: o.closed_at, expectedDate: o.expected_date ?? null,
    lines: lines.length, ...totals,
  };
}

/** Orders in scope, newest first. Archived venues' orders are kept: they are history and spend. */
export async function getOrdersAs(ctx: AuthContext, requested: VenueScope): Promise<OrderSummary[]> {
  const ids = await scopeVenues(ctx, requested);
  if (ids?.length === 0) return [];
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("purchase_orders").select(ORDER_SELECT), ids).order("created_at", { ascending: false }).order("id").range(from, to));
  return rows.map(toSummary);
}

export type OrderLine = {
  id: string; venueIngredientId: string; name: string; product: string | null; itemCode: string | null; unit: string | null;
  /** The item's unit now, which may differ from the unit copied onto the line (Ruling 25): the Receive delivery dialog shows both so nobody adds cases as bottles. */
  itemUnit: string | null;
  qtyOrdered: number; expectedPrice: number | null; qtyReceived: number; outstanding: number;
  /** The approved request lines this line fills (Ruling 23), and their requesters' emails, each once. */
  requestLineIds: string[]; requestedBy: string[];
};
export type Receipt = { id: string; receivedAt: string; receivedByEmail: string; note: string | null; lines: { orderLineId: string; qtyReceived: number; invoicePrice: number | null }[] };
export type VenueSupplier = { venueId: string; supplierId: string; supplierName: string; archived: boolean; accountNumber: string | null; contact: string | null; orderCutoff: string | null; deliveryDays: string | null; notes: string | null };
export type OrderDetail = { order: OrderSummary; lines: OrderLine[]; receipts: Receipt[]; venueSupplier: VenueSupplier | null };

const VENUE_SUPPLIER_SELECT = "venue_id, supplier_id, account_number, contact, order_cutoff, delivery_days, notes, suppliers(name, archived_at)";
const toVenueSupplier = (r: any): VenueSupplier => {
  const s = one<any>(r.suppliers);
  return { venueId: r.venue_id, supplierId: r.supplier_id, supplierName: s?.name ?? "", archived: !!s?.archived_at, accountNumber: r.account_number, contact: r.contact, orderCutoff: r.order_cutoff, deliveryDays: r.delivery_days, notes: r.notes };
};

/** One order with its lines (by name), deliveries (oldest first) and the venue's account details with its supplier. Null when it doesn't exist or is another venue's. */
export async function getOrderAs(ctx: AuthContext, orderId: string): Promise<OrderDetail | null> {
  const { scope } = await purchasingScope(ctx, { kind: "all" });
  if (!scope) return null;
  let q = ctx.supabase.from("purchase_orders").select(ORDER_SELECT).eq("id", orderId);
  if (scope.kind === "venue") q = q.eq("venue_id", scope.id);
  const { data: o, error } = await q.maybeSingle();
  if (error) throw mapInventoryError(error, "read");
  if (!o) return null;
  const [lines, receipts, vs] = await Promise.all([
    fetchAll<any>((from, to) => ctx.supabase.from("purchase_order_lines")
      .select("id, venue_ingredient_id, qty_ordered, expected_price, product, item_code, unit, venue_ingredients(unit, ingredients(name)), goods_receipt_lines(qty_received), venue_request_lines(id, position, venue_requests(user_email))")
      .eq("order_id", orderId).order("id").range(from, to)),
    fetchAll<any>((from, to) => ctx.supabase.from("goods_receipts").select("id, received_at, received_by_email, note, goods_receipt_lines(order_line_id, qty_received, invoice_price)").eq("order_id", orderId).order("received_at").order("id").range(from, to)),
    ctx.supabase.from("venue_suppliers").select(VENUE_SUPPLIER_SELECT).eq("venue_id", o.venue_id).eq("supplier_id", o.supplier_id).maybeSingle(),
  ]);
  if (vs.error) throw mapInventoryError(vs.error, "read");
  return {
    order: toSummary(o),
    lines: lines
      .map((l): OrderLine => {
        const item = one<any>(l.venue_ingredients);
        const qtyOrdered = Number(l.qty_ordered);
        const qtyReceived = ((l.goods_receipt_lines ?? []) as any[]).reduce((n, g) => n + Number(g.qty_received), 0);
        const reqs = ((l.venue_request_lines ?? []) as any[]).sort((a, b) => a.id.localeCompare(b.id));
        return {
          id: l.id, venueIngredientId: l.venue_ingredient_id, name: one<any>(item?.ingredients)?.name ?? "", product: l.product, itemCode: l.item_code, unit: l.unit ?? null, itemUnit: item?.unit ?? null,
          qtyOrdered, expectedPrice: num(l.expected_price), qtyReceived, outstanding: outstanding({ qtyOrdered, qtyReceived }),
          requestLineIds: reqs.map((r) => r.id as string), requestedBy: [...new Set(reqs.map((r) => one<any>(r.venue_requests)?.user_email as string | undefined).filter((e): e is string => !!e))],
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)),
    receipts: receipts.map((r) => ({ id: r.id, receivedAt: r.received_at, receivedByEmail: r.received_by_email, note: r.note, lines: ((r.goods_receipt_lines ?? []) as any[]).map((g) => ({ orderLineId: g.order_line_id, qtyReceived: Number(g.qty_received), invoicePrice: num(g.invoice_price) })) })),
    venueSupplier: vs.data ? toVenueSupplier(vs.data) : null,
  };
}

/** Quantity still due per venue item on the venue's sent and part-received orders (ordered − received, never below 0). */
async function onOrderFor(ctx: AuthContext, venueId: string): Promise<Record<string, number>> {
  const rows = await fetchAll<any>((from, to) => ctx.supabase.from("purchase_order_lines")
    .select("id, venue_ingredient_id, qty_ordered, purchase_orders!inner(status), goods_receipt_lines(qty_received)")
    .eq("venue_id", venueId).in("purchase_orders.status", ["sent", "part_received"]).order("id").range(from, to));
  const out: Record<string, number> = {};
  for (const l of rows) {
    const due = outstanding({ qtyOrdered: Number(l.qty_ordered), qtyReceived: ((l.goods_receipt_lines ?? []) as any[]).reduce((n, g) => n + Number(g.qty_received), 0) });
    if (due > 0) out[l.venue_ingredient_id] = (out[l.venue_ingredient_id] ?? 0) + due;
  }
  return out;
}

/** The Stock page's "On order" figure: venue item id → quantity still due. */
export async function getOnOrderAs(ctx: AuthContext, venueId: string): Promise<Record<string, number>> {
  const v = await purchasingVenue(ctx, venueId);
  return v ? onOrderFor(ctx, v) : {};
}

/** A new or draft order's suggestions for one supplier: every active item that supplier supplies at the venue (for adding any other item), and the suggested lines from suggestLines. Prices are the venue's own, as set_order_lines copies them. */
export async function getSuggestionsAs(ctx: AuthContext, d: { venueId: string; supplierId: string }): Promise<{ items: SuggestItem[]; lines: SuggestedLine[] }> {
  const v = await purchasingVenue(ctx, d.venueId);
  if (!v) return { items: [], lines: [] };
  const [rows, onOrder, approved] = await Promise.all([
    fetchAll<any>((from, to) => ctx.supabase.from("venue_ingredients")
      .select("id, product, unit, qty, min_qty, par_qty, ingredients!inner(name), venue_ingredient_costs!inner(price, item_code, supplier_id)")
      .eq("venue_id", v).is("removed_at", null).eq("venue_ingredient_costs.supplier_id", d.supplierId).order("id").range(from, to)),
    onOrderFor(ctx, v),
    fetchAll<any>((from, to) => ctx.supabase.from("venue_request_lines")
      .select("id, venue_ingredient_id, qty_approved, venue_requests(user_email)")
      .eq("venue_id", v).eq("status", "approved").is("order_line_id", null).not("venue_ingredient_id", "is", null).order("id").range(from, to)),
  ]);
  const items = rows
    .map((r): SuggestItem => {
      const c = one<any>(r.venue_ingredient_costs);
      return { venueIngredientId: r.id, name: one<any>(r.ingredients)?.name ?? "", product: r.product, unit: r.unit, itemCode: c?.item_code ?? null, qty: num(r.qty), minQty: num(r.min_qty), parQty: num(r.par_qty), price: num(c?.price) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  const requests: ApprovedRequestLine[] = approved.map((r) => ({ id: r.id, venueIngredientId: r.venue_ingredient_id, qtyApproved: Number(r.qty_approved), requesterEmail: one<any>(r.venue_requests)?.user_email ?? "" }));
  return { items, lines: suggestLines(items, new Map(Object.entries(onOrder)), requests) };
}

export type SupplierRow = { id: string; organisationId: string; name: string; phone: string | null; email: string | null; website: string | null; notes: string | null; archivedAt: string | null; items: number | null };

/** The brand supplier list, by name. Head office: one organisation's, or every one's with no organisationId; staff: their own organisation's, whatever is sent.
 *  items counts the active venue items each supplies at one venue: the caller's own, or for head office the venueId sent (null without one). */
export async function getSuppliersAs(ctx: AuthContext, d: { organisationId?: string | undefined; venueId?: string | undefined } = {}): Promise<SupplierRow[]> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "placeOrders")) throw new Error(DENIED_MESSAGE);
  let org: string | null | undefined = d.organisationId;
  let venue: string | null | undefined = d.venueId;
  if (!can(role, "anyVenue")) {
    const [o, v] = await Promise.all([ctx.supabase.rpc("my_org_id"), ctx.supabase.rpc("my_venue_id")]);
    if (o.error) throw mapInventoryError(o.error, "read");
    if (v.error) throw mapInventoryError(v.error, "read");
    org = typeof o.data === "string" && o.data ? o.data : null;
    venue = typeof v.data === "string" && v.data ? v.data : null;
    if (!org || !venue) return [];
  }
  const rows = await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("suppliers").select("id, organisation_id, name, phone, email, website, notes, archived_at");
    if (org) q = q.eq("organisation_id", org);
    return q.order("name").order("id").range(from, to);
  });
  let counts: Map<string, number> | null = null;
  if (venue) {
    const links = await fetchAll<any>((from, to) => ctx.supabase.from("venue_ingredient_costs")
      .select("venue_ingredient_id, supplier_id, venue_ingredients!inner(venue_id, removed_at)")
      .eq("venue_ingredients.venue_id", venue).is("venue_ingredients.removed_at", null).not("supplier_id", "is", null).order("venue_ingredient_id").range(from, to));
    counts = new Map();
    for (const l of links) counts.set(l.supplier_id, (counts.get(l.supplier_id) ?? 0) + 1);
  }
  return rows.map((s) => ({ id: s.id, organisationId: s.organisation_id, name: s.name, phone: s.phone, email: s.email, website: s.website, notes: s.notes, archivedAt: s.archived_at, items: counts ? (counts.get(s.id) ?? 0) : null }));
}

/** A venue's account details with its suppliers (only those it has filled in), by supplier name. */
export async function getVenueSuppliersAs(ctx: AuthContext, venueId: string): Promise<VenueSupplier[]> {
  const v = await purchasingVenue(ctx, venueId);
  if (!v) return [];
  const rows = await fetchAll<any>((from, to) => ctx.supabase.from("venue_suppliers").select(VENUE_SUPPLIER_SELECT).eq("venue_id", v).order("supplier_id").range(from, to));
  return rows.map(toVenueSupplier).sort((a, b) => a.supplierName.localeCompare(b.supplierName));
}

export type RequestLine = {
  id: string; requestId: string; venueId: string; venueName: string; kind: "ingredient" | "wine" | "cocktail"; name: string; position: number; venueIngredientId: string | null;
  qtyRequested: number; qtyApproved: number | null; status: RequestLineStatus; note: string | null; reason: string | null;
  reviewerEmail: string | null; reviewedAt: string | null; orderLineId: string | null; createdAt: string;
  /** The item's supplier now (for "Order now"); null when the line has no item or the item none. */
  supplierId: string | null; supplierName: string | null; supplierArchived: boolean;
  request: { status: string; requesterEmail: string; createdAt: string; notes: string | null };
};

/** Request lines in scope with their request: grouped by request, each request's lines in basket order (position, then id; Ruling 21). Head office reads and reviews every venue's. */
export async function getRequestLinesAs(ctx: AuthContext, requested: VenueScope): Promise<RequestLine[]> {
  const ids = await scopeVenues(ctx, requested);
  if (ids?.length === 0) return [];
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("venue_request_lines")
    .select("id, request_id, venue_id, kind, name, position, venue_ingredient_id, qty_requested, qty_approved, status, note, reason, reviewer_email, reviewed_at, order_line_id, created_at, venue_requests(status, user_email, created_at, notes, venue_name), venue_ingredients(venue_ingredient_costs(supplier_id, suppliers(name, archived_at)))"), ids)
    .order("request_id").order("position").order("id").range(from, to));
  return rows.map((r) => {
    const q = one<any>(r.venue_requests);
    const cost = one<any>(one<any>(r.venue_ingredients)?.venue_ingredient_costs), sup = one<any>(cost?.suppliers);
    return {
      id: r.id, requestId: r.request_id, venueId: r.venue_id, venueName: q?.venue_name ?? "", kind: r.kind, name: r.name, position: r.position, venueIngredientId: r.venue_ingredient_id,
      qtyRequested: Number(r.qty_requested), qtyApproved: num(r.qty_approved), status: r.status, note: r.note, reason: r.reason,
      reviewerEmail: r.reviewer_email, reviewedAt: r.reviewed_at, orderLineId: r.order_line_id, createdAt: r.created_at,
      supplierId: cost?.supplier_id ?? null, supplierName: sup?.name ?? null, supplierArchived: !!sup?.archived_at,
      request: { status: q?.status ?? "", requesterEmail: q?.user_email ?? "", createdAt: q?.created_at ?? "", notes: q?.notes ?? null },
    };
  });
}

/** Every delivered line in scope, for spendBy: the invoice price (the receipt stores the expected one when none was entered) and the order line's unit (Ruling 25). */
export async function getSpendAs(ctx: AuthContext, requested: VenueScope): Promise<SpendLine[]> {
  const ids = await scopeVenues(ctx, requested);
  if (ids?.length === 0) return [];
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("goods_receipt_lines")
    .select("id, venue_id, qty_received, invoice_price, goods_receipts!inner(received_at, purchase_orders!inner(supplier_id, suppliers(name), venues(name))), purchase_order_lines!inner(unit)"), ids)
    .order("id").range(from, to));
  return rows.map((l) => {
    const r = one<any>(l.goods_receipts), o = one<any>(r?.purchase_orders);
    return {
      venueId: l.venue_id, venueName: one<any>(o?.venues)?.name ?? "", supplierId: o?.supplier_id ?? "", supplierName: one<any>(o?.suppliers)?.name ?? "", receivedAt: r?.received_at ?? "",
      qty: Number(l.qty_received), unit: one<any>(l.purchase_order_lines)?.unit ?? null, price: num(l.invoice_price),
    };
  });
}

// ---- Writes: each calls one database function. Order functions map BB409 to ORDER_CONFLICT_MESSAGE; the rest as inventory (42501 denied, 22023 the database's message). ----

async function call<T = unknown>(ctx: AuthContext, fn: string, args: Record<string, unknown>, conflict?: string): Promise<T> {
  const { data, error } = await ctx.supabase.rpc(fn, args);
  if (error) throw mapInventoryError(error, "save", conflict);
  return data as T;
}
const order = <T,>(ctx: AuthContext, fn: string, args: Record<string, unknown>) => call<T>(ctx, fn, args, ORDER_CONFLICT_MESSAGE);

/** Head office. A null supplierId creates one in organisationId. Fields: name, phone, email, website, notes. Returns the id. */
export const saveSupplierAs = (ctx: AuthContext, d: { supplierId: string | null; organisationId: string | null; fields: Record<string, string | null> }) =>
  call<string>(ctx, "save_supplier", { _id: d.supplierId, _org: d.organisationId, _fields: d.fields });
export const archiveSupplierAs = (ctx: AuthContext, d: { supplierId: string; archived: boolean }) => call<void>(ctx, "archive_supplier", { _id: d.supplierId, _archived: d.archived });
/** Venue Manager at the venue, or head office. Fields: account_number, contact, order_cutoff, delivery_days, notes. */
export const saveVenueSupplierAs = (ctx: AuthContext, d: { venueId: string; supplierId: string; fields: Record<string, string | null> }) =>
  call<void>(ctx, "save_venue_supplier", { _venue: d.venueId, _supplier: d.supplierId, _fields: d.fields });
/** Supervisor and above. null clears the par. */
export const setStockParAs = (ctx: AuthContext, d: { venueIngredientId: string; par: number | null }) => call<void>(ctx, "set_stock_par", { _vi: d.venueIngredientId, _par: d.par });
/** Venue Manager and above: links an item to one of its organisation's active suppliers, or unlinks it (null). */
export const setItemSupplierAs = (ctx: AuthContext, d: { venueIngredientId: string; supplierId: string | null }) => call<void>(ctx, "update_venue_ingredient", { _vi: d.venueIngredientId, _fields: { supplier_id: d.supplierId } });

/** Supervisor and above at the venue. A new draft; returns its id (version 1). */
export const createPurchaseOrderAs = (ctx: AuthContext, d: { venueId: string; supplierId: string; notes?: string | null | undefined }) =>
  order<string>(ctx, "create_purchase_order", { _venue: d.venueId, _supplier: d.supplierId, _notes: d.notes ?? null });
/** Replaces a draft's lines. Returns the new version. */
export const setOrderLinesAs = (ctx: AuthContext, d: { orderId: string; lines: OrderLineInput[]; version: number }) =>
  order<number>(ctx, "set_order_lines", { _order: d.orderId, _lines: d.lines.map((l) => ({ vi: l.venueIngredientId, qty: l.qty, ...(l.requestLineIds.length ? { request_lines: l.requestLineIds } : {}) })), _version: d.version });
/** Marks a draft as sent. expectedDate ("YYYY-MM-DD") is optional; the database refuses one before today (London). Returns the new version. */
export const sendPurchaseOrderAs = (ctx: AuthContext, d: { orderId: string; version: number; expectedDate?: string | null | undefined }) =>
  order<number>(ctx, "send_purchase_order", { _order: d.orderId, _version: d.version, ...(d.expectedDate ? { _expected: d.expectedDate } : {}) });
export const cancelPurchaseOrderAs = (ctx: AuthContext, d: { orderId: string; version: number }) => order<number>(ctx, "cancel_purchase_order", { _order: d.orderId, _version: d.version });
/** "The rest isn't coming": a part-received order becomes received. */
export const closePurchaseOrderAs = (ctx: AuthContext, d: { orderId: string; version: number }) => order<number>(ctx, "close_purchase_order", { _order: d.orderId, _version: d.version });
/** Receives a delivery in one transaction (stock, price changes, statuses). A line with no price (null) is received at its expected price; a price given that differs from the item's updates it. A repeated clientKey returns the first receipt. Returns the receipt id. */
export const receivePurchaseOrderAs = (ctx: AuthContext, d: { orderId: string; lines: ReceiveLineInput[]; clientKey: string; version: number; note?: string | null | undefined }) =>
  order<string>(ctx, "receive_purchase_order", { _order: d.orderId, _lines: d.lines.map((l) => ({ line: l.orderLineId, qty: l.qty, ...(l.price !== null ? { price: l.price } : {}) })), _client_key: d.clientKey, _version: d.version, _note: d.note ?? null });

/** Venue Manager or Supervisor at the line's own venue, or head office at any venue: approve (at the asked quantity, or an amended whole number) or reject one request line. The database decides who may. */
export async function reviewRequestLineAs(ctx: AuthContext, d: { lineId: string; approve: boolean; quantity?: number | null | undefined; reason?: string | null | undefined }) {
  await call<void>(ctx, "review_request_line", { _line: d.lineId, _approve: d.approve, _quantity: d.quantity ?? null, _reason: d.reason ?? null });
}
