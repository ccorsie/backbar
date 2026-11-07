import { londonDate, scheduleOf, statusWindowStart } from "./compliance";
import { mapInventoryError } from "./inventory";
import { fetchAll, num } from "./inventory.server";
import { buildAlerts, type Alert, type AlertCheck, type AlertEntry, type AlertOrder, type AlertRequest, type AlertSource, type AlertStock, type AlertVenue } from "./notifications";
import { can } from "./permissions";
import type { AuthContext } from "./users.server";
import { myRole } from "./venue";

// The handler logic behind notifications.functions.ts, which stays a thin wrapper. Server only.
// Every read goes through the caller's own client, so row-level security decides what comes back. On top of that everyone but head office (Super Admin, User Admin: anyVenue)
// is limited to their own active venue whatever venue id is sent, because buildAlerts does not filter by venue itself. Only the columns the builder needs are selected:
// no price, cost, supplier or item code, so an alert can never carry one. Bartenders read compliance only (the other reads are not even issued); Viewers read nothing.
//
// Failure handling: each of the four sources is read on its own. A source that fails is named in `failed` and `partial` is true; the other sources still come back.
// The seen keys are read on their own too: if that read fails the alerts are kept, `seen` is [] and `partial` is true (everything shows as new rather than hiding alerts).
// The venues read names the alerts and says which venues are active: if it fails nothing can be shown, so the result is alerts [] with `partial` true.

export type NotificationsResult = { alerts: Alert[]; seen: string[]; partial: boolean };
/** Test seam only, never reachable from the browser (the createServerFn wrapper passes nothing): called before each read, and a throw there fails that read. */
export type NotificationsHooks = { beforeRead?: (read: AlertSource | "venues" | "seen") => void | Promise<void> };

const SOURCES: readonly AlertSource[] = ["compliance", "stock", "orders", "requests"];
const one = <T,>(x: T | T[] | null | undefined): T | null => (Array.isArray(x) ? (x[0] ?? null) : (x ?? null));
const inVenues = <Q extends { in: (col: string, v: string[]) => Q }>(q: Q, ids: string[] | null): Q => (ids === null ? q : q.in("venue_id", ids));

async function readChecks(ctx: AuthContext, ids: string[] | null, today: string): Promise<AlertCheck[]> {
  const checks = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("compliance_checks").select("id, venue_id, name, archived_at, schedule, weekday, day_of_month, every_n, start_date"), ids).is("archived_at", null).order("id").range(from, to));
  if (!checks.length) return [];
  const since = statusWindowStart(checks.map(scheduleOf), today);
  const byCheck = new Map<string, AlertEntry[]>();
  if (since) {
    const entries = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("compliance_entries").select("id, check_id, done_at, period_start, result, seq, corrects_entry_id"), ids).gte("period_start", since).order("seq").range(from, to));
    for (const e of entries) {
      const entry: AlertEntry = { id: e.id, periodStart: e.period_start, result: e.result, seq: Number(e.seq), correctsEntryId: e.corrects_entry_id, doneAt: e.done_at };
      const list = byCheck.get(e.check_id);
      if (list) list.push(entry); else byCheck.set(e.check_id, [entry]);
    }
  }
  return checks.map((c) => ({ id: c.id, venueId: c.venue_id, name: c.name, archivedAt: c.archived_at, schedule: scheduleOf(c), entries: byCheck.get(c.id) ?? [] }));
}

async function readStock(ctx: AuthContext, ids: string[] | null): Promise<AlertStock[]> {
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("venue_ingredients").select("id, venue_id, qty, min_qty, removed_at, counted_at, ingredients(name)"), ids)
    .is("removed_at", null).not("qty", "is", null).not("min_qty", "is", null).order("id").range(from, to));
  return rows.map((r) => ({ id: r.id, venueId: r.venue_id, name: one<any>(r.ingredients)?.name ?? "", qty: num(r.qty), minQty: num(r.min_qty), removedAt: r.removed_at, countedAt: r.counted_at }));
}

async function readOrders(ctx: AuthContext, ids: string[] | null, today: string): Promise<AlertOrder[]> {
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("purchase_orders").select("id, venue_id, status, expected_date"), ids)
    .in("status", ["sent", "part_received"]).lt("expected_date", today).order("id").range(from, to));
  // Orders have no number: the label is the start of the id. No supplier, total or price is read.
  return rows.map((r) => ({ id: r.id, venueId: r.venue_id, status: r.status, expectedDate: r.expected_date, label: String(r.id).slice(0, 8) }));
}

async function readRequests(ctx: AuthContext, ids: string[] | null): Promise<AlertRequest[]> {
  const rows = await fetchAll<any>((from, to) => inVenues(ctx.supabase.from("venue_request_lines").select("id, venue_id, name, status, created_at"), ids).eq("status", "pending").order("id").range(from, to));
  return rows.map((r) => ({ id: r.id, venueId: r.venue_id, name: r.name, status: r.status, createdAt: r.created_at }));
}

async function readVenues(ctx: AuthContext, ids: string[] | null): Promise<AlertVenue[]> {
  const rows = await fetchAll<any>((from, to) => {
    let q = ctx.supabase.from("venues").select("id, name, active").is("deleted_at", null);
    if (ids !== null) q = q.in("id", ids);
    return q.order("id").range(from, to);
  });
  return rows.map((v) => ({ id: v.id, name: v.name, active: !!v.active }));
}

async function readSeen(ctx: AuthContext): Promise<string[]> {
  const { data, error } = await ctx.supabase.from("notification_seen").select("keys").maybeSingle();
  if (error) throw error;
  return (data?.keys ?? []) as string[];
}

/**
 * The bell's alerts, the keys the caller has already seen, and whether anything failed to load. Role and venue come from the verified session. Head office may narrow
 * to one venue with venueId (otherwise it sees every venue); everyone else always gets their own venue. A Viewer gets nothing without any read.
 */
export async function getNotificationsAs(ctx: AuthContext, venueId?: string, hooks: NotificationsHooks = {}): Promise<NotificationsResult> {
  const role = await myRole(ctx.supabase);
  if (!can(role, "seeNotifications")) return { alerts: [], seen: [], partial: false };
  const today = londonDate();

  let ids: string[] | null; // null = every venue head office can read
  if (can(role, "anyVenue")) ids = venueId ? [venueId] : null;
  else {
    const { data: own, error } = await ctx.supabase.rpc("my_venue_id");
    if (error) throw mapInventoryError(error, "read");
    ids = typeof own === "string" && own ? [own] : [];
  }

  const guarded = async <T,>(name: AlertSource | "venues" | "seen", fn: () => Promise<T>): Promise<T> => { await hooks.beforeRead?.(name); return fn(); };
  const wanted: readonly AlertSource[] = role === "bartender" ? ["compliance"] : SOURCES;
  const reads: Record<AlertSource, () => Promise<any[]>> = {
    compliance: () => readChecks(ctx, ids, today),
    stock: () => readStock(ctx, ids),
    orders: () => readOrders(ctx, ids, today),
    requests: () => readRequests(ctx, ids),
  };

  const seenP = guarded("seen", () => readSeen(ctx));
  // No venue (or an inactive one, which my_venue_id treats as none): nothing to read for the four sources.
  if (ids !== null && ids.length === 0) {
    const [s] = await Promise.allSettled([seenP]);
    return { alerts: [], seen: s.status === "fulfilled" ? s.value : [], partial: s.status === "rejected" };
  }
  const [seen, venues, ...results] = await Promise.allSettled([seenP, guarded("venues", () => readVenues(ctx, ids)), ...wanted.map((s) => guarded(s, reads[s]))]);
  const seenKeys = seen.status === "fulfilled" ? seen.value : [];
  if (venues.status === "rejected") return { alerts: [], seen: seenKeys, partial: true };

  const failed = wanted.filter((_, i) => results[i]!.status === "rejected");
  const rows = (s: AlertSource): any[] => {
    const i = wanted.indexOf(s);
    const r = i < 0 ? undefined : results[i];
    return r?.status === "fulfilled" ? (r.value as any[]) : [];
  };
  // A source that was never asked for (Bartender: stock, orders, requests) is simply empty, not failed.
  const alerts = buildAlerts({ checks: rows("compliance"), stock: rows("stock"), orders: rows("orders"), requests: rows("requests"), venues: venues.value, failed }, role, today);
  return { alerts, seen: seenKeys, partial: failed.length > 0 || seen.status === "rejected" };
}

/** Records which alert keys the caller has seen (replaces their list). The database function takes the person from the session and refuses a Viewer (42501). */
export async function markNotificationsSeenAs(ctx: AuthContext, keys: string[]): Promise<void> {
  const { error } = await ctx.supabase.rpc("mark_notifications_seen", { _keys: keys });
  if (error) throw mapInventoryError(error, "save");
}
