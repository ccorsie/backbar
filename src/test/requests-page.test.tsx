import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Requests page per role, with the server functions mocked: who sees the per-line review actions, what each action sends, and who keeps the plain list.

const context = vi.hoisted(() => ({ role: "supervisor", isAdmin: false }));
const fns = vi.hoisted(() => ({ getRequestLines: vi.fn(), reviewRequestLine: vi.fn() }));
const plain = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: plain }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/purchasing.functions", () => fns);
// The Classics requests panel at the top of the page (0044): none here.
vi.mock("@/lib/classics.functions", () => ({ getClassicsRequests: async () => [], requestClassics: vi.fn(), reviewClassics: vi.fn() }));
vi.mock("@/lib/live", () => ({ announceBarChange: vi.fn() }));
vi.mock("@/components/VenuePicker", () => ({ usePickerData: () => ({ q: { isLoading: false, isError: false }, orgs: [], venues: [] }), VenuePicker: () => <button>Venue picker</button> }));
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useVenue: () => ({ id: "v1", name: "Test One" }) }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useSearch: () => ({}), useNavigate: () => vi.fn() }),
  Link: ({ children, to, search }: { children: React.ReactNode; to: string; search?: Record<string, string> }) => <a href={`${to}${search && Object.keys(search).length ? `?${new URLSearchParams(search)}` : ""}`}>{children}</a>,
}));

import { Route } from "@/routes/_authenticated/requests";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};

const request = { status: "submitted", requesterEmail: "bar@test", createdAt: "2026-11-02T10:00:00Z", notes: "For Friday" };
const line = (o: object) => ({
  requestId: "r1", venueId: "v1", venueName: "Test One", kind: "ingredient", position: 0, venueIngredientId: "vi1", qtyRequested: 2, qtyApproved: null, status: "pending", note: null, reason: null,
  reviewerEmail: null, reviewedAt: null, orderLineId: null, createdAt: request.createdAt, supplierId: "s1", supplierName: "Acme Drinks", supplierArchived: false, request, ...o,
});
const lines = () => [
  line({ id: "l1", name: "Gin" }),
  line({ id: "l2", name: "Negroni", kind: "cocktail", position: 1, venueIngredientId: null, qtyRequested: 1 }),
  line({ id: "l3", name: "Vodka", position: 2, venueIngredientId: "vi3", status: "approved", qtyApproved: 4, reviewerEmail: "boss@test" }),
];

beforeEach(() => {
  fns.getRequestLines.mockReset().mockImplementation(async () => lines());
  fns.reviewRequestLine.mockReset().mockResolvedValue(undefined);
  plain.from.mockReset().mockReturnValue({ select: () => ({ order: async () => ({ data: [{ id: "r1", venue_id: "v1", venue_name: "Test One", user_email: "bar@test", status: "submitted", notes: "", items: [{ kind: "ingredient", id: "Gin", name: "Gin", qty: 2, detail: "" }], created_at: request.createdAt }], error: null }) }) });
  context.isAdmin = false;
});

const openRequest = async () => fireEvent.click(await screen.findByRole("button", { name: /Test One/ }));
const sent = () => fns.reviewRequestLine.mock.calls.map((c) => c[0].data);

for (const role of ["supervisor", "venue_manager"] as const) {
  describe(`a ${role}`, () => {
    beforeEach(() => { context.role = role; });

    it("sees the venue's request with each line's status and the request status", async () => {
      show();
      await openRequest();
      expect(fns.getRequestLines).toHaveBeenCalledWith({ data: { scope: "venue:v1" } });
      expect(screen.getByRole("button", { name: /Test One/ })).toHaveTextContent("Submitted");
      expect(screen.getByText("2 to review")).toBeInTheDocument();
      expect(screen.getByText("Pending")).toBeInTheDocument();
      expect(screen.getByText("Note")).toBeInTheDocument();
      expect(screen.getByRole("row", { name: /Vodka/ })).toHaveTextContent(/Approvedby boss@test/);
      expect(screen.getByText(/For Friday/)).toBeInTheDocument();
    });

    it("approves a line at the quantity asked, then reloads", async () => {
      show();
      await openRequest();
      fireEvent.click(screen.getByRole("button", { name: "Approve Gin" }));
      await waitFor(() => expect(sent()).toEqual([{ lineId: "l1", approve: true, quantity: null, reason: null }]));
      await waitFor(() => expect(fns.getRequestLines).toHaveBeenCalledTimes(2));
    });

    it("approves an amended whole quantity, and refuses one outside 1 to 999 without asking the server", async () => {
      show();
      await openRequest();
      const qty = screen.getByRole("spinbutton", { name: "Approve quantity for Gin" });
      fireEvent.change(qty, { target: { value: "1000" } });
      fireEvent.click(screen.getByRole("button", { name: "Approve Gin" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("Enter a whole number from 1 to 999");
      expect(fns.reviewRequestLine).not.toHaveBeenCalled();
      fireEvent.change(qty, { target: { value: "5" } });
      fireEvent.click(screen.getByRole("button", { name: "Approve Gin" }));
      await waitFor(() => expect(sent()).toEqual([{ lineId: "l1", approve: true, quantity: 5, reason: null }]));
    });

    it("rejects a line with a reason", async () => {
      show();
      await openRequest();
      fireEvent.change(screen.getByRole("textbox", { name: "Reason for Gin" }), { target: { value: " Plenty in the cellar " } });
      fireEvent.click(screen.getByRole("button", { name: "Reject Gin" }));
      await waitFor(() => expect(sent()).toEqual([{ lineId: "l1", approve: false, quantity: null, reason: "Plenty in the cellar" }]));
    });

    it("can only dismiss a note-only line", async () => {
      show();
      await openRequest();
      expect(screen.queryByRole("button", { name: "Approve Negroni" })).not.toBeInTheDocument();
      expect(screen.queryByRole("spinbutton", { name: "Approve quantity for Negroni" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss Negroni" }));
      await waitFor(() => expect(sent()).toEqual([{ lineId: "l2", approve: false, quantity: null, reason: null }]));
    });

    it("offers nothing on a line already reviewed", async () => {
      show();
      await openRequest();
      expect(screen.queryByRole("button", { name: "Approve Vodka" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reject Vodka" })).not.toBeInTheDocument();
    });

    it("shows the server's refusal and keeps what was typed", async () => {
      fns.reviewRequestLine.mockRejectedValue(new Error("This line has already been reviewed."));
      show();
      await openRequest();
      fireEvent.change(screen.getByRole("spinbutton", { name: "Approve quantity for Gin" }), { target: { value: "3" } });
      fireEvent.click(screen.getByRole("button", { name: "Approve Gin" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("This line has already been reviewed.");
      expect(screen.getByRole("spinbutton", { name: "Approve quantity for Gin" })).toHaveValue(3);
      expect(fns.getRequestLines).toHaveBeenCalledTimes(1);
    });

    it("offers no actions on a cancelled request", async () => {
      fns.getRequestLines.mockImplementation(async () => lines().map((l) => ({ ...l, request: { ...request, status: "cancelled" } })));
      show();
      await openRequest();
      expect(screen.getByRole("button", { name: /Test One/ })).toHaveTextContent("Cancelled");
      expect(screen.queryByRole("button", { name: /^(Approve|Reject|Dismiss) / })).not.toBeInTheDocument();
    });
  });
}

// Head office (6 Nov 2026): the Super Admin and the User Admin review every venue's lines, with the venue dropdown, and order approved lines from here.
for (const [role, isAdmin] of [["admin", true], ["user_admin", false]] as const) {
  describe(`head office: ${role}`, () => {
    beforeEach(() => { context.role = role; context.isAdmin = isAdmin; });
    it("sees every venue's request lines with the venue dropdown, and approves, amends and rejects them", async () => {
      show();
      expect(screen.getByRole("button", { name: "Venue picker" })).toBeInTheDocument();
      await openRequest();
      expect(fns.getRequestLines).toHaveBeenCalledWith({ data: { scope: "all" } });
      expect(screen.getByText("2 to review")).toBeInTheDocument();
      fireEvent.change(screen.getByRole("spinbutton", { name: "Approve quantity for Gin" }), { target: { value: "6" } });
      fireEvent.click(screen.getByRole("button", { name: "Approve Gin" }));
      await waitFor(() => expect(sent()).toEqual([{ lineId: "l1", approve: true, quantity: 6, reason: null }]));
      fireEvent.click(screen.getByRole("button", { name: "Dismiss Negroni" }));
      await waitFor(() => expect(sent()[1]).toEqual({ lineId: "l2", approve: false, quantity: null, reason: null }));
      // The old direct status buttons are gone.
      expect(screen.queryByRole("button", { name: "Fulfilled" })).not.toBeInTheDocument();
    });
    it("offers Order now for approved lines, opening New order for that venue and supplier", async () => {
      show();
      await openRequest();
      const link = screen.getByRole("link", { name: "Order approved lines for Acme Drinks" });
      expect(link).toHaveAttribute("href", "/orders/new?venue=venue%3Av1&supplier=s1");
    });
  });
}

describe("Order now", () => {
  beforeEach(() => { context.role = "supervisor"; context.isAdmin = false; });
  it("is offered to a venue's reviewer too, for their own venue", async () => {
    show();
    await openRequest();
    expect(screen.getByRole("link", { name: "Order approved lines for Acme Drinks" })).toHaveAttribute("href", "/orders/new?venue=venue%3Av1&supplier=s1");
  });
  it("says when an approved line's item has no supplier, and links to Ingredients for those who can link one", async () => {
    fns.getRequestLines.mockImplementation(async () => lines().map((l) => ((l as { id?: string }).id === "l3" ? { ...l, supplierId: null, supplierName: null } : l)));
    context.role = "venue_manager";
    show();
    await openRequest();
    expect(screen.queryByRole("link", { name: /^Order approved lines/ })).not.toBeInTheDocument();
    expect(screen.getByText(/Vodka has no supplier yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Link a supplier on Ingredients" })).toHaveAttribute("href", "/ingredients");
  });
  it("a User Admin, with full access (0043), links the missing supplier on Ingredients itself", async () => {
    fns.getRequestLines.mockImplementation(async () => lines().map((l) => ((l as { id?: string }).id === "l3" ? { ...l, supplierId: null, supplierName: null } : l)));
    context.role = "user_admin";
    show();
    await openRequest();
    expect(screen.getByText(/Vodka has no supplier yet/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Link a supplier on Ingredients" })).toBeInTheDocument();
  });

  it("a Supervisor, who can't link suppliers, is still told who can", async () => {
    fns.getRequestLines.mockImplementation(async () => lines().map((l) => ((l as { id?: string }).id === "l3" ? { ...l, supplierId: null, supplierName: null } : l)));
    context.role = "supervisor";
    show();
    await openRequest();
    expect(screen.getByText(/Vodka has no supplier yet/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Link a supplier on Ingredients" })).not.toBeInTheDocument();
  });
  it("isn't offered once the approved lines are on an order", async () => {
    fns.getRequestLines.mockImplementation(async () => lines().map((l) => ((l as { id?: string }).id === "l3" ? { ...l, status: "ordered", orderLineId: "ol1" } : l)));
    show();
    await openRequest();
    expect(screen.queryByRole("link", { name: /^Order approved lines/ })).not.toBeInTheDocument();
  });
});

for (const role of ["bartender", "viewer"] as const) {
  describe(`a ${role}`, () => {
    beforeEach(() => { context.role = role; });
    it("keeps the plain read-only list of what the venue sent, without asking for request lines", async () => {
      show();
      await openRequest();
      expect(plain.from).toHaveBeenCalledWith("venue_requests");
      expect(fns.getRequestLines).not.toHaveBeenCalled();
      expect(screen.getByText("Gin")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^(Approve|Reject|Dismiss) / })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Fulfilled" })).not.toBeInTheDocument();
    });
  });
}
