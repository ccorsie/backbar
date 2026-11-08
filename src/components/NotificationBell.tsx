import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Bell } from "lucide-react";
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { getNotifications, markNotificationsSeen } from "@/lib/notifications.functions";
import { countNew, type Alert, type AlertType } from "@/lib/notifications";
import { can, type Role } from "@/lib/permissions";

// The bell in the top bar and the list shared with /notifications. Alerts carry no prices, costs or suppliers, so nothing here can show one.

export const POPOVER_LIMIT = 20;
const MAX_SEEN = 500; // the server takes at most 500 keys per call
const TYPE_ORDER: AlertType[] = ["check_failed", "check_overdue", "order_late", "low_stock", "request_waiting"];
const TYPE_LABEL: Record<AlertType, string> = { check_failed: "Checks failed", check_overdue: "Checks overdue", order_late: "Orders late", low_stock: "Low stock", request_waiting: "Requests waiting" };

/** Alerts in groups by type, keeping the order they came in within each group. */
export function groupAlerts(alerts: readonly Alert[]): { type: AlertType; label: string; alerts: Alert[] }[] {
  return TYPE_ORDER.map((type) => ({ type, label: TYPE_LABEL[type], alerts: alerts.filter((a) => a.type === type) })).filter((g) => g.alerts.length > 0);
}

/** "6 Nov 2026" from a plain date (YYYY-MM-DD) or an ISO timestamp (shown in London time). */
export function sinceLabel(since: string): string {
  const plain = /^\d{4}-\d{2}-\d{2}$/.test(since);
  const d = new Date(plain ? `${since}T12:00:00Z` : since);
  if (Number.isNaN(d.getTime())) return since;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: plain ? "UTC" : "Europe/London" });
}

/** Alert links are built as "/path?venue=venue:<id>"; hand the router the path and search so it keeps the search parameter without a page reload. */
function AlertLink({ href, className, children, onClick }: { href: string; className?: string; children: React.ReactNode; onClick?: (() => void) | undefined }) {
  const [path = "/", query = ""] = href.split("?");
  const search = Object.fromEntries(new URLSearchParams(query));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const L = Link as any;
  return <L to={path} search={search} className={className} onClick={onClick}>{children}</L>;
}

export function AlertGroups({ alerts, limit, showVenue, onNavigate }: { alerts: readonly Alert[]; limit?: number; showVenue?: boolean; onNavigate?: () => void }) {
  const shown = limit === undefined ? alerts : alerts.slice(0, limit);
  return (
    <div className="space-y-4">
      {groupAlerts(shown).map((g) => (
        <section key={g.type} aria-label={g.label}>
          <h3 className="label mb-1">{g.label}</h3>
          <ul className="divide-y divide-border">
            {g.alerts.map((a) => (
              <li key={a.key}>
                <AlertLink href={a.href} onClick={onNavigate} className="flex items-start gap-2 py-2 text-sm hover:text-primary">
                  <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.severity === "red" ? "bg-destructive" : "bg-amber-500"}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block">{a.title}</span>
                    <span className="block text-xs text-muted-foreground">{showVenue ? `${a.venueName} · ` : ""}since {sinceLabel(a.since)}</span>
                  </span>
                </AlertLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** Alerts and which of them this person has seen; refreshes on window focus and every two minutes. */
export function useNotifications(venueId?: string, enabled = true) {
  const fn = useServerFn(getNotifications);
  return useQuery({
    queryKey: ["notifications", venueId ?? "all"], enabled,
    queryFn: () => fn({ data: venueId ? { venueId } : {} }),
    refetchOnWindowFocus: true, refetchInterval: 120_000,
  });
}

/** The bell. Nothing at all for a role that can't see notifications (Viewer). */
export function NotificationBell({ role }: { role: Role }) {
  if (!can(role, "seeNotifications")) return null;
  return <BellButton />;
}

function BellButton() {
  const qc = useQueryClient();
  const markFn = useServerFn(markNotificationsSeen);
  const q = useNotifications();
  const [open, setOpen] = useState(false);
  const alerts = q.data?.alerts ?? [];
  const fresh = countNew(alerts, q.data?.seen ?? []);
  const mark = useMutation({
    mutationFn: (keys: string[]) => markFn({ data: { keys } }),
    onSuccess: (_r, keys) => qc.setQueryData<typeof q.data>(["notifications", "all"], (d) => (d ? { ...d, seen: [...new Set([...d.seen, ...keys])] } : d)),
  });
  const onOpenChange = (o: boolean) => {
    setOpen(o);
    if (o && fresh > 0) {
      const current = alerts.map((a) => a.key);
      // The server replaces the saved list. When a source failed to load its alerts are missing from `current`, so keep the keys seen before (after the current ones) or they would show as new again once it recovers.
      const keys = q.data?.partial ? [...new Set([...current, ...(q.data.seen ?? [])])] : current;
      mark.mutate(keys.slice(0, MAX_SEEN));
    }
  };
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <button type="button" className="btn-ghost relative !px-2" aria-label={fresh > 0 ? `Notifications, ${fresh} new` : "Notifications"}>
          <Bell className="h-4 w-4" />
          {fresh > 0 && <span data-testid="bell-badge" className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] font-medium leading-none text-destructive-foreground">{fresh > 99 ? "99+" : fresh}</span>}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="max-h-[75vh] w-[min(24rem,calc(100vw-2rem))] overflow-y-auto">
        {q.isLoading ? <p className="text-sm text-muted-foreground">Loading alerts…</p>
          : q.isError ? <p className="text-sm text-destructive">Couldn't load alerts. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
          : (
            <>
              {q.data?.partial && <p className="mb-3 text-sm text-muted-foreground">Some alerts couldn't load.</p>}
              {alerts.length === 0 ? <p className="text-sm text-muted-foreground">No alerts</p> : <AlertGroups alerts={alerts} limit={POPOVER_LIMIT} onNavigate={() => setOpen(false)} />}
              <div className="mt-3 border-t border-border pt-3 text-sm">
                <Link to="/notifications" className="text-primary hover:underline" onClick={() => setOpen(false)}>View all</Link>
              </div>
            </>
          )}
      </PopoverContent>
    </Popover>
  );
}
