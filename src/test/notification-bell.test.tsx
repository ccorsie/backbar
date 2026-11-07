import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The bell with the server functions mocked: who gets one, the badge, the popover's groups, marking seen, and the bell surviving the nav's collapse.

const fns = vi.hoisted(() => ({ getNotifications: vi.fn(), markNotificationsSeen: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/notifications.functions", () => fns);
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useAccess: () => "viewer", useVenue: () => ({ id: "v1", name: "Test One" }) }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: () => "/home",
  Link: ({ children, to, search }: { children: React.ReactNode; to: string; search?: Record<string, string> }) => <a href={`${to}${search && Object.keys(search).length ? `?${new URLSearchParams(search)}` : ""}`}>{children}</a>,
}));

import { AppNav } from "@/components/AppNav";
import { NotificationBell, sinceLabel } from "@/components/NotificationBell";
import type { Alert } from "@/lib/notifications";

const alert = (n: number, over: Partial<Alert> = {}): Alert => ({ key: `low_stock:${n}`, type: "low_stock", severity: "amber", venueId: "v1", venueName: "Test One", title: `Item ${n} is running low`, href: "/stock?venue=venue:v1", since: "2026-11-01", ...over });
const checkAlert: Alert = { key: "check_overdue:c1:2026-11-01", type: "check_overdue", severity: "red", venueId: "v1", venueName: "Test One", title: "Fridge 1 is overdue", href: "/compliance?venue=venue:v1", since: "2026-11-02T09:00:00Z" };

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const open = async () => { fireEvent.click(await screen.findByRole("button", { name: /^Notifications/ })); };

beforeEach(() => {
  for (const f of Object.values(fns)) f.mockReset();
  fns.markNotificationsSeen.mockResolvedValue(undefined);
});

describe("Notification bell", () => {
  it("shows no bell for a Viewer and does not ask the server", () => {
    wrap(<NotificationBell role="viewer" />);
    expect(screen.queryByRole("button", { name: /Notifications/ })).toBeNull();
    expect(fns.getNotifications).not.toHaveBeenCalled();
  });
  it("badge counts unseen alerts; none at 0", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: [alert(1), alert(2), checkAlert], seen: ["low_stock:1"], partial: false });
    const { unmount } = wrap(<NotificationBell role="supervisor" />);
    expect((await screen.findByTestId("bell-badge")).textContent).toBe("2");
    unmount();
    fns.getNotifications.mockResolvedValue({ alerts: [alert(1)], seen: ["low_stock:1"], partial: false });
    wrap(<NotificationBell role="supervisor" />);
    await screen.findByRole("button", { name: "Notifications" });
    expect(screen.queryByTestId("bell-badge")).toBeNull();
  });
  it("opening lists up to 20 grouped by type with View all, marks every current key seen and clears the badge", async () => {
    const many = Array.from({ length: 25 }, (_, i) => alert(i + 1));
    fns.getNotifications.mockResolvedValue({ alerts: [checkAlert, ...many], seen: [], partial: false });
    wrap(<NotificationBell role="venue_manager" />);
    await screen.findByTestId("bell-badge");
    await open();
    const overdue = await screen.findByRole("region", { name: "Checks overdue" });
    expect(within(overdue).getByRole("link", { name: /Fridge 1 is overdue/ })).toHaveAttribute("href", "/compliance?venue=venue%3Av1");
    const low = screen.getByRole("region", { name: "Low stock" });
    expect(within(low).getAllByRole("link")).toHaveLength(19); // 20 in all: 1 check + 19 stock
    expect(screen.getByRole("link", { name: "View all" })).toHaveAttribute("href", "/notifications");
    expect(within(overdue).getByText("since 2 Nov 2026")).toBeInTheDocument();
    await waitFor(() => expect(fns.markNotificationsSeen).toHaveBeenCalledTimes(1));
    const keys = fns.markNotificationsSeen.mock.calls[0]![0].data.keys as string[];
    expect(keys).toHaveLength(26);
    await waitFor(() => expect(screen.queryByTestId("bell-badge")).toBeNull());
  });
  it("sends at most 500 keys", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: Array.from({ length: 600 }, (_, i) => alert(i)), seen: [], partial: false });
    wrap(<NotificationBell role="supervisor" />);
    await screen.findByTestId("bell-badge");
    await open();
    await waitFor(() => expect(fns.markNotificationsSeen).toHaveBeenCalled());
    expect(fns.markNotificationsSeen.mock.calls[0]![0].data.keys).toHaveLength(500);
  });
  it("says so when some alerts couldn't load, when there are none, and when the load fails", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: [], seen: [], partial: true });
    const first = wrap(<NotificationBell role="supervisor" />);
    await open();
    expect(await screen.findByText("Some alerts couldn't load.")).toBeInTheDocument();
    expect(screen.getByText("No alerts")).toBeInTheDocument();
    first.unmount();
    fns.getNotifications.mockRejectedValue(new Error("boom"));
    wrap(<NotificationBell role="supervisor" />);
    await open();
    expect(await screen.findByText(/Couldn't load alerts/)).toBeInTheDocument();
  });
  it("formats plain dates and timestamps", () => {
    expect(sinceLabel("2026-11-06")).toBe("6 Nov 2026");
    expect(sinceLabel("2026-11-06T23:30:00Z")).toBe("6 Nov 2026");
    expect(sinceLabel("2026-07-01T23:30:00Z")).toBe("2 Jul 2026"); // London summer time is already the next day
  });
});

describe("Top bar", () => {
  it("keeps the bell outside the collapsed menu", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: [alert(1)], seen: [], partial: false });
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    wrap(<AppNav role="supervisor" />);
    expect(screen.getByRole("button", { name: /^Menu, current page/ })).toBeInTheDocument(); // collapsed
    expect(await screen.findByRole("button", { name: "Notifications, 1 new" })).toBeInTheDocument();
    vi.restoreAllMocks();
  });
});
