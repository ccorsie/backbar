import { checkStatus, latestEntry, type CheckSchedule, type StatusEntry } from "./compliance";
import { scopeParam } from "./inventory";
import { can, type Role } from "./permissions";
import type { OrderStatus } from "./purchasing";

// The bell's alerts, built from raw reads. Pure: no database, no browser. The server (Task 4) reads rows the caller may see and passes them in; nothing here
// holds a price, cost or supplier, so an alert can never leak one. Dates are "YYYY-MM-DD"; timestamps are ISO strings, and both sort as text.

export type AlertType = "check_overdue" | "check_failed" | "low_stock" | "order_late" | "request_waiting";
export type Alert = { key: string; type: AlertType; severity: "red" | "amber"; venueId: string; venueName: string; title: string; href: string; since: string };

export type AlertSource = "compliance" | "stock" | "orders" | "requests";
/** A check entry with when it was done (timestamp), so a failed check can say how long it has been failed. */
export type AlertEntry = StatusEntry & { doneAt: string };
export type AlertCheck = { id: string; venueId: string; name: string; archivedAt: string | null; schedule: CheckSchedule; entries: readonly AlertEntry[] };
/** An active-or-removed venue ingredient. countedAt: when it was last counted (venue_ingredients.counted_at), null if never. */
export type AlertStock = { id: string; venueId: string; name: string; qty: number | null; minQty: number | null; removedAt: string | null; countedAt: string | null };
/** label: a short reference for the order (e.g. the first 8 characters of its id). No supplier, price or total. */
export type AlertOrder = { id: string; venueId: string; status: OrderStatus; expectedDate: string | null; label: string };
/** One request line; status "pending" is waiting for review (venue_request_lines.status). createdAt: when the request was made. */
export type AlertRequest = { id: string; venueId: string; name: string; status: string; createdAt: string };
export type AlertVenue = { id: string; name: string; active: boolean };
/** failed: the sources that didn't load; their alerts are left out (the bell says so). */
export type AlertInput = { checks: readonly AlertCheck[]; stock: readonly AlertStock[]; orders: readonly AlertOrder[]; requests: readonly AlertRequest[]; venues: readonly AlertVenue[]; failed: readonly AlertSource[] };

const SEVERITY: Record<AlertType, Alert["severity"]> = { check_overdue: "red", check_failed: "red", order_late: "red", low_stock: "amber", request_waiting: "amber" };
// Singular and plural nouns for a head office summary title: "2 checks overdue", "1 item low on stock".
const SUMMARY: Record<AlertType, (n: number) => string> = {
  check_overdue: (n) => `${n} ${n === 1 ? "check" : "checks"} overdue`,
  check_failed: (n) => `${n} ${n === 1 ? "check" : "checks"} failed`,
  low_stock: (n) => `${n} ${n === 1 ? "item" : "items"} low on stock`,
  order_late: (n) => `${n} ${n === 1 ? "order" : "orders"} late`,
  request_waiting: (n) => `${n} ${n === 1 ? "request" : "requests"} waiting`,
};

/** Late: sent or part received and past its expected date. No expected date is never late. (Moves to purchasing.ts in Task 6.) */
export const isLate = (o: { status: OrderStatus; expectedDate: string | null }, today: string): boolean =>
  (o.status === "sent" || o.status === "part_received") && o.expectedDate !== null && o.expectedDate < today;

const venueHref = (path: string, venueId: string) => `${path}?venue=${scopeParam({ kind: "venue", id: venueId })}`;

/** Alerts at venue level, before roles and summaries. */
function venueAlerts(input: AlertInput, today: string, venueName: (id: string) => string | null): Alert[] {
  const out: Alert[] = [];
  const add = (a: Omit<Alert, "severity" | "venueName">) => {
    const name = venueName(a.venueId);
    if (name !== null) out.push({ ...a, severity: SEVERITY[a.type], venueName: name });
  };
  if (!input.failed.includes("compliance")) {
    for (const c of input.checks) {
      if (c.archivedAt) continue;
      const s = checkStatus(c.schedule, c.entries, today);
      const href = venueHref("/compliance", c.venueId);
      if (s.status === "overdue" && s.missed) {
        // The period owed (missed), not the current one: when a daily check is missed again the next day, the owed period moves on and the key changes.
        add({ key: `check_overdue:${c.id}:${s.missed.start}`, type: "check_overdue", venueId: c.venueId, title: `${c.name} is overdue`, href, since: s.missed.dueBy });
      } else if (s.status === "failed" && s.period) {
        const p = s.period;
        const decider = latestEntry(c.entries.filter((e) => e.periodStart >= p.start && e.periodStart <= p.end));
        if (decider) add({ key: `check_failed:${c.id}:${decider.id}`, type: "check_failed", venueId: c.venueId, title: `${c.name} failed`, href, since: decider.doneAt });
      }
    }
  }
  if (!input.failed.includes("stock")) {
    for (const s of input.stock) {
      if (s.removedAt || s.qty === null || s.minQty === null || !(s.qty < s.minQty)) continue;
      add({ key: `low_stock:${s.id}`, type: "low_stock", venueId: s.venueId, title: `${s.name} is running low (${s.qty} left, minimum ${s.minQty})`, href: venueHref("/stock", s.venueId), since: s.countedAt ?? today });
    }
  }
  if (!input.failed.includes("orders")) {
    for (const o of input.orders) {
      if (!isLate(o, today)) continue;
      add({ key: `order_late:${o.id}:${o.expectedDate}`, type: "order_late", venueId: o.venueId, title: `Order ${o.label} is late (expected ${o.expectedDate})`, href: `/orders/${o.id}`, since: o.expectedDate! });
    }
  }
  if (!input.failed.includes("requests")) {
    for (const r of input.requests) {
      if (r.status !== "pending") continue;
      add({ key: `request_waiting:${r.id}`, type: "request_waiting", venueId: r.venueId, title: `${r.name} is waiting for review`, href: "/requests", since: r.createdAt });
    }
  }
  return out;
}

const SUMMARY_PATH: Record<AlertType, string> = { check_overdue: "/compliance", check_failed: "/compliance", low_stock: "/stock", order_late: "/orders", request_waiting: "/requests" };

/** One summary per venue and type for head office: the count in the title and key, since the oldest in the group. */
function summarise(alerts: readonly Alert[]): Alert[] {
  const groups = new Map<string, Alert[]>();
  for (const a of alerts) groups.set(`${a.venueId}|${a.type}`, [...(groups.get(`${a.venueId}|${a.type}`) ?? []), a]);
  return [...groups.values()].map((g) => {
    const first = g[0]!;
    return {
      key: `ho:${first.venueId}:${first.type}:${g.length}`, type: first.type, severity: first.severity, venueId: first.venueId, venueName: first.venueName,
      title: `${first.venueName}: ${SUMMARY[first.type](g.length)}`, href: venueHref(SUMMARY_PATH[first.type], first.venueId),
      since: g.reduce((m, a) => (a.since < m ? a.since : m), first.since),
    };
  });
}

/**
 * What a role's bell shows. The caller passes only rows the role may read (a venue role's own venue). Bartender: overdue checks. Venue Manager and Supervisor: all
 * five types. Head office (admin, user_admin): a summary per venue and type. Viewer: nothing. Inactive venues give nothing. Red first, then oldest first.
 */
export function buildAlerts(input: AlertInput, role: Role, today: string): Alert[] {
  if (!can(role, "seeNotifications")) return [];
  const names = new Map(input.venues.filter((v) => v.active).map((v) => [v.id, v.name]));
  let alerts = venueAlerts(input, today, (id) => names.get(id) ?? null);
  if (role === "bartender") alerts = alerts.filter((a) => a.type === "check_overdue");
  else if (can(role, "anyVenue")) alerts = summarise(alerts);
  const rank = (a: Alert) => (a.severity === "red" ? 0 : 1);
  return alerts.sort((a, b) => rank(a) - rank(b) || (a.since < b.since ? -1 : a.since > b.since ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** How many alerts the person hasn't seen: those whose key isn't in seen. */
export const countNew = (alerts: readonly Alert[], seen: readonly string[]): number => {
  const s = new Set(seen);
  return alerts.filter((a) => !s.has(a.key)).length;
};

