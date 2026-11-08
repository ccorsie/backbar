import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The order pages' write sequencing, with the server functions mocked: which version each write sends, the reload after success, conflict and partial success.

const context = vi.hoisted(() => ({ role: "supervisor", isAdmin: false }));
const navigate = vi.hoisted(() => vi.fn());
const search = vi.hoisted(() => ({ value: { supplier: "s1" } as Record<string, string> }));
const fns = vi.hoisted(() => ({
  getOrder: vi.fn(), getSuggestions: vi.fn(), getOnOrder: vi.fn(), getSuppliers: vi.fn(), getVenueSuppliers: vi.fn(),
  getOrders: vi.fn(), getSpend: vi.fn(),
  setOrderLines: vi.fn(), sendPurchaseOrder: vi.fn(), cancelPurchaseOrder: vi.fn(), closePurchaseOrder: vi.fn(), receivePurchaseOrder: vi.fn(), createPurchaseOrder: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/purchasing.functions", () => fns);
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useVenue: () => (context.role === "user_admin" || context.role === "admin" ? null : { id: "v1", name: "Test One" }) }));
// Head office's venue list (the dropdown's data); the dropdown itself is a stub.
vi.mock("@/components/VenuePicker", () => ({
  usePickerData: () => ({ q: { isLoading: false, isError: false, data: {} }, orgs: [{ id: "org", name: "Test Org" }], venues: [{ id: "v1", name: "Test One", organisationId: "org" }, { id: "22222222-2222-4222-8222-222222222222", name: "Test Two", organisationId: "org" }] }),
  VenuePicker: () => <button>Venue picker</button>,
}));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useParams: () => ({ id: "o1" }), useSearch: () => search.value, useNavigate: () => navigate }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { londonDate } from "@/lib/compliance";
import { ORDER_CONFLICT_MESSAGE, tomorrowLondon } from "@/lib/purchasing";
import { Route as OrdersRoute } from "@/routes/_authenticated/orders.index";
import { Route as OrderRoute } from "@/routes/_authenticated/orders.$id";
import { Route as NewRoute } from "@/routes/_authenticated/orders.new";

const page = (r: unknown) => (r as { component: ComponentType }).component;
const show = (r: unknown) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{(() => { const P = page(r); return <P />; })()}</QueryClientProvider>);

const item = { venueIngredientId: "vi1", name: "Gin", product: "Gin 70cl", unit: "700ml", itemCode: "G1", qty: 1, minQty: 2, parQty: 6, price: 10 };
let stored = 3;
let orderOverride: Record<string, unknown> = {};
const detail = () => ({
  order: { id: "o1", venueId: "v1", venueName: "Test One", supplierId: "s1", supplierName: "Tan&Ns", status: "draft", notes: null, version: stored, createdByEmail: "a@b", createdAt: "2026-11-01T10:00:00Z", sentByEmail: null, sentAt: null, closedByEmail: null, closedAt: null, expectedDate: null, lines: 1, value: 20, unpriced: 0, ...orderOverride },
  lines: [{ id: "l1", venueIngredientId: "vi1", name: "Gin", product: "Gin 70cl", itemCode: "G1", unit: "700ml", itemUnit: "700ml", qtyOrdered: 2, expectedPrice: 10, qtyReceived: 0, outstanding: 2, requestLineIds: [], requestedBy: [] }],
  receipts: [], venueSupplier: null,
});

beforeEach(() => {
  for (const f of Object.values(fns)) f.mockReset();
  navigate.mockReset();
  context.role = "supervisor";
  search.value = { supplier: "s1" };
  stored = 3;
  orderOverride = {};
  fns.getOrders.mockResolvedValue([]);
  fns.getSpend.mockResolvedValue([]);
  fns.getOrder.mockImplementation(async () => detail());
  fns.getSuggestions.mockResolvedValue({ items: [item], lines: [] });
  fns.getOnOrder.mockResolvedValue({});
  fns.getSuppliers.mockResolvedValue([{ id: "s1", organisationId: "org", name: "Tan&Ns", phone: null, email: null, website: null, notes: null, archivedAt: null, items: 1 }]);
  fns.getVenueSuppliers.mockResolvedValue([]);
});

const versions = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => (c[0] as { data: { version: number } }).data.version);

describe("draft order writes", () => {
  it("Save sends the loaded version, then reloads the order", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    show(OrderRoute);
    fireEvent.click(await screen.findByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fns.getOrder).toHaveBeenCalledTimes(2));
    expect(versions(fns.setOrderLines)).toEqual([3]);
    expect(fns.setOrderLines.mock.calls[0]![0].data.lines).toEqual([{ venueIngredientId: "vi1", qty: 2, requestLineIds: [] }]);
  });

  it("Mark as sent sends with the version the line save returned", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    fns.sendPurchaseOrder.mockImplementation(async () => ++stored);
    show(OrderRoute);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.sendPurchaseOrder).toHaveBeenCalled());
    expect(versions(fns.setOrderLines)).toEqual([3]);
    expect(versions(fns.sendPurchaseOrder)).toEqual([4]);
    await waitFor(() => expect(fns.getOrder).toHaveBeenCalledTimes(2));
  });

  it("a conflict reloads the order", async () => {
    fns.setOrderLines.mockImplementation(async () => { stored = 7; throw new Error(ORDER_CONFLICT_MESSAGE); });
    show(OrderRoute);
    fireEvent.click(await screen.findByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fns.getOrder).toHaveBeenCalledTimes(2));
    // The next save starts from the reloaded version.
    fns.setOrderLines.mockImplementation(async () => ++stored);
    await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(versions(fns.setOrderLines)).toEqual([3, 7]));
  });

  it("when the lines save but sending is refused, the order reloads at the new version and the next save uses it (no false conflict)", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    fns.sendPurchaseOrder.mockRejectedValue(new Error("Gin is no longer supplied by Tan&Ns."));
    show(OrderRoute);
    fireEvent.click(await screen.findByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.getOrder).toHaveBeenCalledTimes(2));
    expect(versions(fns.sendPurchaseOrder)).toEqual([4]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(versions(fns.setOrderLines)).toEqual([3, 4]));
  });

  it("an error before anything is written keeps the page as typed, without a reload", async () => {
    fns.setOrderLines.mockRejectedValue(new Error("Quantity must be a whole number above zero."));
    show(OrderRoute);
    const qty = await screen.findByRole("spinbutton", { name: "Quantity of Gin" });
    fireEvent.change(qty, { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fns.setOrderLines).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
    expect(fns.getOrder).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("spinbutton", { name: "Quantity of Gin" })).toHaveValue(5);
  });
});

describe("new order writes", () => {
  it("if the draft is made but its lines aren't saved, the lines stay and the retry saves them onto that draft", async () => {
    fns.getSuggestions.mockResolvedValue({ items: [item], lines: [{ ...item, inStock: 1, onOrder: 0, qty: 5, suggested: 5, requested: 0, requestedBy: [], requestLines: [] }] });
    fns.createPurchaseOrder.mockResolvedValue("new1");
    fns.setOrderLines.mockRejectedValueOnce(new Error("Network error")).mockResolvedValueOnce(2);
    show(NewRoute);
    const qty = await screen.findByRole("spinbutton", { name: "Quantity of Gin" });
    expect(qty).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fns.setOrderLines).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "Save draft" })).toBeEnabled());
    expect(navigate).not.toHaveBeenCalledWith(expect.objectContaining({ to: "/orders/$id" }));
    expect(screen.getByRole("spinbutton", { name: "Quantity of Gin" })).toHaveValue(5);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: "/orders/$id", params: { id: "new1" } }));
    expect(fns.createPurchaseOrder).toHaveBeenCalledTimes(1);
    expect(fns.setOrderLines.mock.calls.map((c) => c[0].data)).toEqual([
      { orderId: "new1", version: 1, lines: [{ venueIngredientId: "vi1", qty: 5, requestLineIds: [] }] },
      { orderId: "new1", version: 1, lines: [{ venueIngredientId: "vi1", qty: 5, requestLineIds: [] }] },
    ]);
  });
});

describe("a supplier with none of the venue's items", () => {
  it("says to link items on the Ingredients page instead of offering to add any", async () => {
    fns.getSuggestions.mockResolvedValue({ items: [], lines: [] });
    show(NewRoute);
    expect(await screen.findByText("This supplier has no items on this venue's list. Link them on the Ingredients page.")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Find an item to add" })).not.toBeInTheDocument();
  });
});

// "Order now" from Requests opens New order for the request's venue and the item's supplier: the draft starts with the approved lines, linked to their request lines.
describe("Order now prefill", () => {
  const approved = { ...item, inStock: 1, onOrder: 0, qty: 3, suggested: 0, requested: 3, requestedBy: ["bar@test"], requestLines: [{ id: "rl1", qty: 3, requesterEmail: "bar@test" }] };
  it.each(["user_admin", "admin"])("%s gets the chosen venue's draft with the approved lines in, and Mark as sent sends them linked", async (role) => {
    context.role = role;
    search.value = { venue: "venue:22222222-2222-4222-8222-222222222222", supplier: "s1" };
    fns.getSuggestions.mockResolvedValue({ items: [item], lines: [approved] });
    fns.createPurchaseOrder.mockResolvedValue("new2");
    fns.setOrderLines.mockResolvedValue(2);
    fns.sendPurchaseOrder.mockResolvedValue(3);
    show(NewRoute);
    expect(await screen.findByRole("spinbutton", { name: "Quantity of Gin" })).toHaveValue(3);
    expect(fns.getSuggestions).toHaveBeenCalledWith({ data: { venueId: "22222222-2222-4222-8222-222222222222", supplierId: "s1" } });
    expect(fns.getSuppliers).toHaveBeenCalledWith({ data: { organisationId: "org", venueId: "22222222-2222-4222-8222-222222222222" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.sendPurchaseOrder).toHaveBeenCalledWith({ data: { orderId: "new2", version: 2, expectedDate: tomorrowLondon() } }));
    expect(fns.createPurchaseOrder).toHaveBeenCalledWith({ data: { venueId: "22222222-2222-4222-8222-222222222222", supplierId: "s1" } });
    expect(fns.setOrderLines.mock.calls[0]![0].data).toEqual({ orderId: "new2", version: 1, lines: [{ venueIngredientId: "vi1", qty: 3, requestLineIds: ["rl1"] }] });
  });
});

// The optional expected delivery date: Mark as sent offers it (tomorrow by default, nothing before today), sends it, and the order pages show it and mark late orders.
describe("expected date", () => {
  const field = () => screen.getByLabelText(/Expected delivery date/) as HTMLInputElement;

  it("Mark as sent on a draft offers tomorrow, not before today, and sends the date", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    fns.sendPurchaseOrder.mockImplementation(async () => ++stored);
    show(OrderRoute);
    await screen.findByRole("button", { name: "Mark as sent" });
    expect(field().value).toBe(tomorrowLondon());
    expect(field().min).toBe(londonDate());
    fireEvent.change(field(), { target: { value: "2030-01-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.sendPurchaseOrder).toHaveBeenCalledWith({ data: { orderId: "o1", version: 4, expectedDate: "2030-01-02" } }));
  });

  it("a date before today is refused in the browser: nothing is saved or sent (order page)", async () => {
    show(OrderRoute);
    await screen.findByRole("button", { name: "Mark as sent" });
    fireEvent.change(field(), { target: { value: "2020-01-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Not sent", { description: "The expected date can't be in the past." }));
    expect(fns.setOrderLines).not.toHaveBeenCalled();
    expect(fns.sendPurchaseOrder).not.toHaveBeenCalled();
  });

  it("a date before today is refused in the browser: no draft, lines or send (new order page)", async () => {
    fns.getSuggestions.mockResolvedValue({ items: [item], lines: [{ ...item, inStock: 1, onOrder: 0, qty: 5, suggested: 5, requested: 0, requestedBy: [], requestLines: [] }] });
    show(NewRoute);
    await screen.findByRole("spinbutton", { name: "Quantity of Gin" });
    fireEvent.change(field(), { target: { value: "2020-01-02" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Not sent", { description: "The expected date can't be in the past." }));
    expect(fns.createPurchaseOrder).not.toHaveBeenCalled();
    expect(fns.setOrderLines).not.toHaveBeenCalled();
    expect(fns.sendPurchaseOrder).not.toHaveBeenCalled();
  });

  it("a cleared date is sent as none", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    fns.sendPurchaseOrder.mockImplementation(async () => ++stored);
    show(OrderRoute);
    await screen.findByRole("button", { name: "Mark as sent" });
    fireEvent.change(field(), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.sendPurchaseOrder).toHaveBeenCalledWith({ data: { orderId: "o1", version: 4, expectedDate: null } }));
  });

  it("Save draft doesn't send the date", async () => {
    fns.setOrderLines.mockImplementation(async () => ++stored);
    show(OrderRoute);
    fireEvent.click(await screen.findByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(fns.setOrderLines).toHaveBeenCalled());
    expect(fns.sendPurchaseOrder).not.toHaveBeenCalled();
  });

  it("New order's Mark as sent has the same field, with the same default and minimum", async () => {
    fns.getSuggestions.mockResolvedValue({ items: [item], lines: [{ ...item, inStock: 1, onOrder: 0, qty: 5, suggested: 5, requested: 0, requestedBy: [], requestLines: [] }] });
    fns.createPurchaseOrder.mockResolvedValue("new3");
    fns.setOrderLines.mockResolvedValue(2);
    fns.sendPurchaseOrder.mockResolvedValue(3);
    show(NewRoute);
    await screen.findByRole("spinbutton", { name: "Quantity of Gin" });
    expect(field().value).toBe(tomorrowLondon());
    expect(field().min).toBe(londonDate());
    fireEvent.click(screen.getByRole("button", { name: "Mark as sent" }));
    await waitFor(() => expect(fns.sendPurchaseOrder).toHaveBeenCalledWith({ data: { orderId: "new3", version: 2, expectedDate: tomorrowLondon() } }));
  });

  it("a sent order shows its expected date, red Late once it has passed", async () => {
    orderOverride = { status: "sent", sentByEmail: "a@b", sentAt: "2026-11-02T10:00:00Z", expectedDate: "2020-01-05" };
    show(OrderRoute);
    expect(await screen.findByText(/Expected 5 Jan 2020/)).toBeInTheDocument();
    const late = screen.getByText("Late");
    expect(late.className).toMatch(/destructive/);
    expect(screen.queryByLabelText(/Expected delivery date/)).not.toBeInTheDocument();
  });

  it("a sent order not yet due shows the date without Late; one with no date shows neither", async () => {
    orderOverride = { status: "sent", sentByEmail: "a@b", sentAt: "2026-11-02T10:00:00Z", expectedDate: "2099-01-05" };
    const { unmount } = show(OrderRoute);
    expect(await screen.findByText(/Expected 5 Jan 2099/)).toBeInTheDocument();
    expect(screen.queryByText("Late")).not.toBeInTheDocument();
    unmount();
    orderOverride = { status: "sent", sentByEmail: "a@b", sentAt: "2026-11-02T10:00:00Z", expectedDate: null };
    show(OrderRoute);
    await screen.findByText(/Sent by a@b/);
    expect(screen.queryByText(/Expected \d/)).not.toBeInTheDocument();
    expect(screen.queryByText("Late")).not.toBeInTheDocument();
  });

  it("the orders list marks a late order next to its status, and only that one", async () => {
    context.role = "supervisor";
    const base = { ...detail().order, id: "a", status: "sent", sentByEmail: "a@b", sentAt: "2026-11-02T10:00:00Z" };
    fns.getOrders.mockResolvedValue([
      { ...base, id: "a", supplierName: "Late Co", expectedDate: "2020-01-05" },
      { ...base, id: "b", supplierName: "Soon Co", expectedDate: "2099-01-05" },
      { ...base, id: "c", supplierName: "Draft Co", status: "draft", expectedDate: "2020-01-05" },
    ]);
    show(OrdersRoute);
    await screen.findAllByText("Late Co");
    const rowOf = (name: string) => screen.getAllByText(name).map((e) => e.closest("tr")).find(Boolean)!;
    const row = rowOf("Late Co");
    expect(row.textContent).toContain("Sent");
    expect(within(row).getByText("Late")).toBeInTheDocument();
    expect(within(rowOf("Soon Co")).queryByText("Late")).not.toBeInTheDocument();
    expect(within(rowOf("Draft Co")).queryByText("Late")).not.toBeInTheDocument();
  });
});
