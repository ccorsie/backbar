import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The bell with the server functions mocked: who gets one, the badge, the popover's groups, marking seen, and the bell surviving the nav's collapse.

const fns = vi.hoisted(() => ({ getNotifications: vi.fn(), markNotificationsSeen: vi.fn() }));
// The one real-router test below turns this on so Link is the router's own; every other test uses the stub.
const realRouter = vi.hoisted(() => ({ on: false }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/notifications.functions", () => fns);
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useAccess: () => "viewer", useVenue: () => ({ id: "v1", name: "Test One" }) }));
const actualRouter = vi.hoisted(() => ({ Link: null as unknown as React.ComponentType<object> }));
vi.mock("@tanstack/react-router", async (real) => {
  const actual = await real<typeof import("@tanstack/react-router")>();
  actualRouter.Link = actual.Link as unknown as React.ComponentType<object>;
  return {
  ...actual,
  useNavigate: () => vi.fn(),
  useRouterState: () => "/home",
  Link: (props: { children: React.ReactNode; to: string; search?: Record<string, string> }) => {
    if (realRouter.on) return <actualRouter.Link {...(props as object)} />;
    const { children, to, search } = props;
    return <a href={`${to}${search && Object.keys(search).length ? `?${new URLSearchParams(search)}` : ""}`}>{children}</a>;
  },
  };
});

import { AppNav } from "@/components/AppNav";
import { AlertGroups, NotificationBell, sinceLabel } from "@/components/NotificationBell";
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
  it("when a source failed to load, opening keeps the previously seen keys (current first, at most 500)", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: [alert(1), alert(2)], seen: ["check_overdue:old", "low_stock:1"], partial: true });
    wrap(<NotificationBell role="supervisor" />);
    await screen.findByTestId("bell-badge");
    await open();
    await waitFor(() => expect(fns.markNotificationsSeen).toHaveBeenCalledTimes(1));
    expect(fns.markNotificationsSeen.mock.calls[0]![0].data.keys).toEqual(["low_stock:1", "low_stock:2", "check_overdue:old"]);
  });
  it("when partial, the union is still capped at 500", async () => {
    fns.getNotifications.mockResolvedValue({ alerts: [alert(1)], seen: Array.from({ length: 600 }, (_, i) => `old:${i}`), partial: true });
    wrap(<NotificationBell role="supervisor" />);
    await screen.findByTestId("bell-badge");
    await open();
    await waitFor(() => expect(fns.markNotificationsSeen).toHaveBeenCalled());
    const keys = fns.markNotificationsSeen.mock.calls[0]![0].data.keys as string[];
    expect(keys).toHaveLength(500);
    expect(keys[0]).toBe("low_stock:1");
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

describe("Head office alert links, in a real router", () => {
  it("keep the venue search param on /stock and /compliance", async () => {
    realRouter.on = true;
    try {
      const venueId = "11111111-2222-3333-4444-555555555555";
      const alerts: Alert[] = [
        { key: `ho:${venueId}:low_stock:2`, type: "low_stock", severity: "amber", venueId, venueName: "Test One", title: "Test One: 2 items low on stock", href: `/stock?venue=venue:${venueId}`, since: "2026-11-01" },
        { key: `ho:${venueId}:check_overdue:1`, type: "check_overdue", severity: "red", venueId, venueName: "Test One", title: "Test One: 1 check overdue", href: `/compliance?venue=venue:${venueId}`, since: "2026-11-01" },
      ];
      const search = (q: Record<string, unknown>) => ({ venue: typeof q["venue"] === "string" ? q["venue"] : undefined });
      const root = createRootRoute({ component: () => <AlertGroups alerts={alerts} showVenue /> });
      const stock = createRoute({ getParentRoute: () => root, path: "/stock", validateSearch: search, component: () => null });
      const compliance = createRoute({ getParentRoute: () => root, path: "/compliance", validateSearch: search, component: () => null });
      const router = createRouter({ routeTree: root.addChildren([stock, compliance]), history: createMemoryHistory({ initialEntries: ["/"] }) });
      render(<RouterProvider router={router} />);
      const stockLink = await screen.findByRole("link", { name: /items low on stock/ });
      const complianceLink = screen.getByRole("link", { name: /1 check overdue/ });
      // The router encodes the colon the same way the stub does, and keeps the id.
      expect(stockLink.getAttribute("href")).toBe(`/stock?venue=venue%3A${venueId}`);
      expect(complianceLink.getAttribute("href")).toBe(`/compliance?venue=venue%3A${venueId}`);
      fireEvent.click(stockLink);
      await waitFor(() => expect(router.state.location.pathname).toBe("/stock"));
      expect(router.state.location.search).toEqual({ venue: `venue:${venueId}` });
    } finally {
      realRouter.on = false;
    }
  });
});
