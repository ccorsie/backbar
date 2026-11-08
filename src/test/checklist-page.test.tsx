import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checklistCompletion } from "@/lib/checklist";
import type { Checklist, ItemView } from "@/lib/checklist.server";

// The checklist page with the server functions mocked: sections, the Sunday rule, temperature flags and initials, weekly tasks kept apart, the derived
// YES/NO, and who is offered which signature. The database decides again (checklist.integration and the 0036 checks).

const fns = vi.hoisted(() => ({
  getChecklist: vi.fn(), getChecklistHistory: vi.fn(), recordChecklistItem: vi.fn(), staffSignChecklist: vi.fn(), managerSignChecklist: vi.fn(),
  addChecklistItem: vi.fn(), placeChecklistItem: vi.fn(), archiveChecklist: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/checklist.functions", () => fns);
vi.mock("@/lib/compliance.functions", () => ({ saveComplianceCheck: vi.fn(), archiveComplianceCheck: vi.fn() }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useParams: () => ({ listId: "l1" }), useSearch: () => ({}), useNavigate: () => vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route } from "@/routes/_authenticated/compliance.checklist.$listId";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};

const SUNDAY = "2026-11-08";
const item = (id: string, name: string, extra: Partial<ItemView> = {}): ItemView => ({
  id, name, section: "Stock & preparation", position: 10, kind: "tick", unit: null, min: null, max: null, schedule: "daily", weekday: null, optionalWeekdays: [],
  startDate: "2026-01-01", howTo: null, archivedAt: null, ...extra,
});
const items = [
  item("i1", "Turn on coffee machine", { section: "Equipment & temperatures", position: 10 }),
  item("i2", "Bar fridge 1", { section: "Equipment & temperatures", position: 20, kind: "reading", unit: "°C", max: 5 }),
  item("i3", "Fill glass juice bottles (minimum 2 at all times, except Sundays)", { position: 30, optionalWeekdays: [0] }),
  item("i4", "Beer lines cleaned", { section: "Weekly bar opening / preparation tasks", position: 40, schedule: "weekly", weekday: 0 }),
];
const entry = (checkId: string, extra: object = {}) => ({ id: `e-${checkId}`, seq: 1, checkId, periodStart: SUNDAY, reading: null, initials: null, cleared: false, result: "ok" as const, doneAt: "2026-11-08T09:05:00Z", doneByEmail: "sam@bar.test", note: null, ...extra });

function checklist(over: { entries?: ReturnType<typeof entry>[]; submission?: Checklist["submission"]; me?: Partial<Checklist["me"]> } = {}): Checklist {
  const entries = over.entries ?? [];
  const daily = items.filter((i) => i.schedule === "daily");
  return {
    list: { id: "l1", venueId: "v1", venueName: "Test One", name: "Bar Opening Checklist", instruction: "Please complete every check before service begins. Report any issues or shortages to the manager.", archivedAt: null },
    today: SUNDAY, date: SUNDAY, isToday: true, items,
    weekly: { week: { start: "2026-11-02", end: SUNDAY, dueBy: SUNDAY }, items: [{ item: items[3]!, doneAt: "2026-11-04T10:00:00Z", doneByEmail: "ali@bar.test" }], allDone: true, lastDoneAt: "2026-11-04T10:00:00Z", lastDoneByEmail: "ali@bar.test" },
    submission: over.submission ?? null, entries, completion: checklistCompletion(daily, entries, SUNDAY, over.submission?.issues ?? null),
    me: { userId: "u-sam", email: "sam@bar.test", initials: "S", canRecord: true, canRecordWeekly: true, canSignOff: false, canManage: false, ...over.me },
  };
}

beforeEach(() => {
  for (const f of Object.values(fns)) f.mockReset();
  fns.recordChecklistItem.mockResolvedValue("e9");
  fns.getChecklistHistory.mockResolvedValue([]);
});

describe("Checklist page", () => {
  it("numbers the sections, shows the instruction and keeps weekly tasks out of the daily sections", async () => {
    fns.getChecklist.mockResolvedValue(checklist());
    show();
    const eq = await screen.findByRole("region", { name: "Equipment & temperatures" });
    expect(within(eq).getByText("1. Equipment & temperatures")).toBeInTheDocument();
    expect(screen.getByText("2. Stock & preparation")).toBeInTheDocument();
    expect(screen.getByText(/Please complete every check before service begins/)).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "Stock & preparation" })).queryByText("Beer lines cleaned")).toBeNull();
    const weekly = screen.getByRole("region", { name: "Weekly tasks" });
    expect(within(weekly).getByText("Beer lines cleaned")).toBeInTheDocument();
    expect(within(weekly).getByText(/Weekly tasks completed by: ali@bar.test/)).toBeInTheDocument();
  });

  it("on a Sunday the juice bottles aren't required, so two required items are done with them unticked", async () => {
    fns.getChecklist.mockResolvedValue(checklist({ entries: [entry("i1"), entry("i2", { reading: 4, initials: "SM" })] }));
    show();
    expect(await screen.findByText("Not required on Sundays. You can still tick it.")).toBeInTheDocument();
    const signOff = screen.getByRole("region", { name: "Opening sign-off" });
    expect(within(signOff).getByText("YES")).toBeInTheDocument();
    expect(screen.getByText("2 of 2 required done")).toBeInTheDocument();
  });

  it("is NO with the incomplete items listed, and flags an out-of-range temperature", async () => {
    fns.getChecklist.mockResolvedValue(checklist({ entries: [entry("i2", { reading: 8, initials: "SM", result: "failed" })] }));
    show();
    const signOff = await screen.findByRole("region", { name: "Opening sign-off" });
    expect(within(signOff).getByText("NO")).toBeInTheDocument();
    expect(within(signOff).getByText("Has issues")).toBeInTheDocument();
    expect(within(signOff).getByText("Turn on coffee machine")).toBeInTheDocument();
    expect(within(signOff).getByText("Bar fridge 1: 8 °C (limit at most 5 °C)")).toBeInTheDocument();
    expect(screen.getByText("Out of range: tell the manager")).toBeInTheDocument();
  });

  it("ticking an item records it for today", async () => {
    fns.getChecklist.mockResolvedValue(checklist());
    show();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Turn on coffee machine" }));
    await waitFor(() => expect(fns.recordChecklistItem).toHaveBeenCalledWith({ data: { checkId: "i1", reading: null, initials: null, note: null, cleared: false } }));
  });

  it("a temperature needs initials, and is sent in capitals with the reading", async () => {
    fns.getChecklist.mockResolvedValue(checklist());
    show();
    fireEvent.change(await screen.findByLabelText("Bar fridge 1 temperature"), { target: { value: "6" } });
    expect(screen.getByText("That's outside the limit. It will be flagged to the manager.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Bar fridge 1 initials"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Enter your initials.")).toBeInTheDocument();
    expect(fns.recordChecklistItem).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Bar fridge 1 initials"), { target: { value: "sm" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fns.recordChecklistItem).toHaveBeenCalledWith({ data: { checkId: "i2", reading: 6, initials: "SM", note: null, cleared: false } }));
  });

  it("staff sign as their own account with the shortages written; no manager sign-off is offered to them", async () => {
    fns.getChecklist.mockResolvedValue(checklist());
    fns.staffSignChecklist.mockResolvedValue("s1");
    show();
    fireEvent.change(await screen.findByRole("textbox", { name: "Any shortages, issues or maintenance required" }), { target: { value: "Out of oat milk" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign as sam@bar.test" }));
    await waitFor(() => expect(fns.staffSignChecklist).toHaveBeenCalledWith({ data: { listId: "l1", issues: "Out of oat milk" } }));
    expect(screen.queryByRole("button", { name: /Sign off as/ })).toBeNull();
  });

  it("a manager signs off a staff-signed checklist; once signed off nothing can be recorded and the stored answer shows", async () => {
    const signed = { id: "s1", onDate: SUNDAY, startedByEmail: "sam@bar.test", issues: null, staffSignedEmail: "sam@bar.test", staffSignedAt: "2026-11-08T09:30:00Z", staffSignedBy: "u-sam", managerSignedEmail: null, managerSignedAt: null, completed: null, hasIssues: null };
    fns.getChecklist.mockResolvedValue(checklist({ submission: signed, me: { userId: "u-mgr", email: "mgr@bar.test", canSignOff: true } }));
    fns.managerSignChecklist.mockResolvedValue(undefined);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Sign off as mgr@bar.test" }));
    await waitFor(() => expect(fns.managerSignChecklist).toHaveBeenCalledWith({ data: { submissionId: "s1" } }));

    fns.getChecklist.mockResolvedValue(checklist({
      submission: { ...signed, managerSignedEmail: "mgr@bar.test", managerSignedAt: "2026-11-08T09:45:00Z", completed: false, hasIssues: false },
      me: { canRecord: false, canSignOff: false },
    }));
    const { container } = show();
    expect(await within(container).findByText(/This checklist can't be changed/)).toBeInTheDocument();
    expect(within(container).getByRole("checkbox", { name: "Turn on coffee machine" })).toBeDisabled();
    expect(within(container).queryByRole("button", { name: /Sign as/ })).toBeNull();
    expect(within(within(container).getByRole("region", { name: "Opening sign-off" })).getByText("NO")).toBeInTheDocument();
  });
});
