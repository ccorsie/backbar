import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ClassicsRequest } from "@/lib/classics";
import type { Cocktail } from "@/lib/cocktails";

const h = vi.hoisted(() => ({
  rows: [] as ClassicsRequest[],
  list: vi.fn(),
  request: vi.fn(async () => "new-id"),
  review: vi.fn(async () => undefined),
  success: vi.fn(),
  error: vi.fn(),
  ping: vi.fn(),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/classics.functions", () => ({ getClassicsRequests: "list", requestClassics: "request", reviewClassics: "review" }));
vi.mock("@tanstack/react-start", async (real) => ({
  ...(await real<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: string) => (fn === "list" ? async (a: unknown) => { h.list(a); return h.rows; } : fn === "request" ? h.request : h.review),
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: h.success, error: h.error }) }));
vi.mock("@/lib/live", () => ({ announceBarChange: h.ping }));

import { ClassicsRequestButton, ClassicsRequestsPanel } from "@/components/ClassicsRequests";
import { initialState, normalize, type State } from "@/lib/store";

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const row = (p: Partial<ClassicsRequest>): ClassicsRequest => ({
  id: "r1", venueId: "v1", venueName: "Six by Nico Aberdeen", cocktailId: "scrooge", cocktailName: "S-Pear Scrooge", inList: true, note: "Guests ask",
  status: "pending", requesterEmail: "manager@sbn.test", requesterRole: "venue_manager", createdAt: "2026-11-09T10:00:00Z", reviewerEmail: null, reviewedAt: null, reviewNote: null, ...p,
});
const scrooge: Cocktail = { id: "scrooge", name: "S-Pear Scrooge", glass: "", method: "", tags: [], ingredients: [], steps: "", section: "A Christmas Carol" };
const venueState = (sections: string[], cocktails: Cocktail[] = []): State => ({ ...normalize({ ...initialState, cocktails }), sections, library: [scrooge] });

describe("Classics requests panel", () => {
  beforeEach(() => { vi.clearAllMocks(); h.rows = []; });

  it("head office sees the venue, requester and status of what's waiting, and approves it", async () => {
    h.rows = [row({}), row({ id: "r2", cocktailName: "Old one", status: "approved", reviewedAt: "2026-11-08T10:00:00Z", reviewerEmail: "ua@hq.test" })];
    wrap(<ClassicsRequestsPanel role="user_admin" />);
    expect(await screen.findByText("S-Pear Scrooge")).toBeInTheDocument();
    expect(screen.getByText("Six by Nico Aberdeen")).toBeInTheDocument();
    expect(screen.getByText(/Requested by manager@sbn.test \(Venue Manager\)/)).toBeInTheDocument();
    expect(screen.getAllByText("Waiting for head office").length).toBeGreaterThan(0);
    // Pending only by default: the decided one is hidden until "All statuses".
    expect(screen.queryByText("Old one")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(h.review).toHaveBeenCalledWith({ data: { requestId: "r1", approve: true } }));
    expect(h.success).toHaveBeenCalledWith("S-Pear Scrooge is on Six by Nico Aberdeen's Classics menu", { description: "Its QR menu shows it now." });
    expect(h.ping).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Classics request status"), { target: { value: "" } });
    expect(screen.getByText("Old one")).toBeInTheDocument();
  });

  it("the Super Admin rejects with a note", async () => {
    h.rows = [row({})];
    wrap(<ClassicsRequestsPanel role="admin" venueId="11111111-1111-4111-8111-111111111111" />);
    fireEvent.change(await screen.findByLabelText("Note for Six by Nico Aberdeen"), { target: { value: "Not this season" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() => expect(h.review).toHaveBeenCalledWith({ data: { requestId: "r1", approve: false, note: "Not this season" } }));
    expect(h.list).toHaveBeenCalledWith({ data: { venueId: "11111111-1111-4111-8111-111111111111" } });
    expect(h.ping).not.toHaveBeenCalled();
  });

  it("a drink deleted from the list can only be rejected", async () => {
    h.rows = [row({ inList: false })];
    wrap(<ClassicsRequestsPanel role="admin" />);
    expect(await screen.findByText("No longer in the cocktail list")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
  });

  it("a Venue Manager sees their venue's requests but no approve or reject", async () => {
    h.rows = [row({})];
    wrap(<ClassicsRequestsPanel role="venue_manager" />);
    expect(await screen.findByText("S-Pear Scrooge")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(h.list).toHaveBeenCalledWith({ data: {} });
  });

  it("Bartenders and Viewers don't get the panel", () => {
    for (const role of ["bartender", "viewer"] as const) {
      const { container } = wrap(<ClassicsRequestsPanel role={role} />);
      expect(container).toBeEmptyDOMElement();
    }
    expect(h.list).not.toHaveBeenCalled();
  });
});

describe("asking from the recipe page", () => {
  beforeEach(() => { vi.clearAllMocks(); h.rows = []; });

  it("a Supervisor asks for a drink not on their menus, with a note", async () => {
    wrap(<ClassicsRequestButton c={scrooge} s={venueState(["Classics"])} role="supervisor" />);
    fireEvent.click(await screen.findByRole("button", { name: "Ask for it on our Classics menu" }));
    fireEvent.change(screen.getByLabelText(/Note for head office/), { target: { value: "Busy Fridays" } });
    fireEvent.click(screen.getByRole("button", { name: "Send request" }));
    await waitFor(() => expect(h.request).toHaveBeenCalledWith({ data: { cocktailId: "scrooge", note: "Busy Fridays" } }));
    expect(h.success).toHaveBeenCalled();
  });

  it("shows a pending request instead of the button", async () => {
    h.rows = [row({})];
    wrap(<ClassicsRequestButton c={scrooge} s={venueState(["Classics"])} role="venue_manager" />);
    expect(await screen.findByText("Waiting for head office")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Ask for it on our Classics menu" })).not.toBeInTheDocument();
  });

  it("says so when it's already on Classics, or the venue has no Classics menu", () => {
    wrap(<ClassicsRequestButton c={scrooge} s={venueState(["Classics"], [{ ...scrooge, section: "Classics" }])} role="venue_manager" />);
    expect(screen.getByText("On your Classics menu.")).toBeInTheDocument();
    wrap(<ClassicsRequestButton c={scrooge} s={venueState(["Guilty Pleasures"])} role="venue_manager" />);
    expect(screen.getByText(/doesn't have the Classics menu switched on/)).toBeInTheDocument();
  });

  it("isn't offered to Bartenders, Viewers or head office", () => {
    for (const role of ["bartender", "viewer", "admin", "user_admin"] as const) {
      const { container } = wrap(<ClassicsRequestButton c={scrooge} s={venueState(["Classics"])} role={role} />);
      expect(container).toBeEmptyDOMElement();
    }
  });
});
