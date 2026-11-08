import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Compliance sheet with the server functions mocked: what each role is offered, grouping and status lines, and Do it sending the entry.

const context = vi.hoisted(() => ({ role: "bartender", isAdmin: false }));
const fns = vi.hoisted(() => ({
  getComplianceOverview: vi.fn(), getComplianceSheet: vi.fn(), getComplianceHistory: vi.fn(), saveComplianceCheck: vi.fn(), archiveComplianceCheck: vi.fn(), completeComplianceCheck: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/compliance.functions", () => fns);
vi.mock("@/lib/checklist.functions", () => ({ getVenueChecklists: vi.fn().mockResolvedValue({ lists: [], templates: [] }), enableChecklist: vi.fn() }));
vi.mock("@/lib/compliance-photos", () => ({ uploadCompliancePhoto: vi.fn() }));
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useVenue: () => ({ id: "v1", name: "Test One" }) }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useSearch: () => ({}), useNavigate: () => vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route } from "@/routes/_authenticated/compliance.index";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};
const base = { venueId: "v1", howTo: null, unit: null, min: null, max: null, weekday: null, dayOfMonth: null, everyN: null, startDate: "2026-01-01", archivedAt: null, templateCheckId: null, createdByEmail: "m@x" };
const sheet = {
  venueId: "v1", venueName: "Test One", today: "2026-11-06", archived: [],
  checks: [
    { ...base, id: "c1", name: "Fridge 1", kind: "reading", unit: "°C", min: 0, max: 5, schedule: "daily", status: { status: "due", dueToday: true, period: { start: "2026-11-06", end: "2026-11-06", dueBy: "2026-11-06" } }, last: null },
    { ...base, id: "c2", name: "Deep clean", kind: "tick", schedule: "weekly", weekday: 0, status: { status: "overdue", dueToday: false, period: { start: "2026-11-02", end: "2026-11-08", dueBy: "2026-11-08" }, missed: { start: "2026-10-26", end: "2026-11-01", dueBy: "2026-11-01" } }, last: { id: "e1", seq: 1, checkId: "c2", venueId: "v1", doneAt: "2026-10-20T09:00:00Z", doneByEmail: "bar@x", periodStart: "2026-10-19", reading: null, result: "ok", note: null, photoPath: null, correctsEntryId: null } },
  ],
};

beforeEach(() => {
  for (const f of Object.values(fns)) f.mockReset();
  fns.getComplianceSheet.mockResolvedValue(sheet);
  fns.completeComplianceCheck.mockResolvedValue("e2");
});

describe("Compliance sheet", () => {
  it("groups by schedule with status lines; a Bartender can do checks but not add, edit or archive", async () => {
    context.role = "bartender";
    show();
    const daily = await screen.findByRole("region", { name: "Daily" });
    expect(within(daily).getByText("Fridge 1")).toBeInTheDocument();
    expect(within(daily).getByText("Daily · 0 to 5 °C")).toBeInTheDocument();
    expect(within(daily).getByText("Due today")).toBeInTheDocument();
    const weekly = screen.getByRole("region", { name: "Weekly" });
    expect(within(weekly).getByText("Overdue: missed Mon 26 Oct to Sun 1 Nov")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Do it" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Add check" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
    expect(fns.getComplianceSheet).toHaveBeenCalledWith({ data: { venueId: "v1" } });
  });
  it("a Supervisor also adds, edits and archives", async () => {
    context.role = "supervisor";
    show();
    expect(await screen.findByRole("button", { name: "Add check" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: "Archive" })).toHaveLength(2);
  });
  it("Do it sends the reading for the check, then reloads the sheet", async () => {
    context.role = "viewer";
    show();
    fireEvent.click((await screen.findAllByRole("button", { name: "Do it" }))[0]!);
    fireEvent.change(screen.getByLabelText("Reading"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Save reading" }));
    await waitFor(() => expect(fns.completeComplianceCheck).toHaveBeenCalledWith({ data: { checkId: "c1", reading: 4, note: null, photoPath: null, correctsEntryId: null } }));
    await waitFor(() => expect(fns.getComplianceSheet).toHaveBeenCalledTimes(2));
  });
  it("says so when the sheet can't load", async () => {
    fns.getComplianceSheet.mockRejectedValue(new Error("Something went wrong loading that. Try again."));
    show();
    expect(await screen.findByText(/Couldn't load this venue's checks/)).toBeInTheDocument();
  });
});
