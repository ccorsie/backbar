import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Stock's Par and On order, and Ingredients' Supplier dropdown, per role, with the server functions mocked.

const context = vi.hoisted(() => ({ role: "supervisor", isAdmin: false }));
const inv = vi.hoisted(() => ({
  getCatalogue: vi.fn(), getOverview: vi.fn(), adjustStock: vi.fn(), setStockMinimum: vi.fn(),
  addLibraryIngredients: vi.fn(), removeVenueIngredient: vi.fn(), renameImpact: vi.fn(), renameIngredient: vi.fn(), restoreVenueIngredient: vi.fn(), updateIngredient: vi.fn(), updateVenueIngredient: vi.fn(),
}));
const pur = vi.hoisted(() => ({ getOnOrder: vi.fn(), setStockPar: vi.fn(), getSuppliers: vi.fn(), setItemSupplier: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/inventory.functions", () => inv);
vi.mock("@/lib/purchasing.functions", () => pur);
vi.mock("@/lib/live", () => ({ announceBarChange: vi.fn() }));
vi.mock("@/components/PendingRequests", () => ({ PendingRequests: () => null }));
vi.mock("@/components/StockHistory", () => ({ StockHistory: () => null }));
vi.mock("@/components/RequestItemDialog", () => ({ RequestItemDialog: () => null }));
vi.mock("@/lib/store", async (real) => ({ ...(await real<typeof import("@/lib/store")>()), useVenue: () => ({ id: "v1", name: "Test One" }), loadBar: vi.fn() }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useSearch: () => ({}), useNavigate: () => vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route as StockRoute } from "@/routes/_authenticated/stock";
import { Route as IngredientsRoute } from "@/routes/_authenticated/ingredients";
import type { CatalogueRow } from "@/lib/inventory";

const show = (r: unknown) => {
  const P = (r as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};
const row = (o: Partial<CatalogueRow>): CatalogueRow => ({
  id: "vi1", venueId: "v1", ingredientId: "i1", name: "Gin", category: "Spirit", abv: 40, substitutes: [], ingredientBottleMl: 700,
  product: "Gin 70cl", bottleMl: 700, unit: "700ml", qty: 1, minQty: 2, parQty: 6, countedAt: "2026-11-01T10:00:00Z", removedAt: null, ...o,
});
const costs = { price: 10, supplierId: "s-old", supplier: "Old Co", itemCode: "G1", referencePrice: 9 };

beforeEach(() => {
  for (const f of [...Object.values(inv), ...Object.values(pur)]) f.mockReset();
  context.isAdmin = false;
  pur.getOnOrder.mockResolvedValue({ vi1: 3 });
  pur.setStockPar.mockResolvedValue(undefined);
  pur.setItemSupplier.mockResolvedValue(undefined);
  pur.getSuppliers.mockResolvedValue([
    { id: "s-tan", organisationId: "o1", name: "Tan&Ns", phone: null, email: null, website: null, notes: null, archivedAt: null, items: 1 },
    { id: "s-old", organisationId: "o1", name: "Old Co", phone: null, email: null, website: null, notes: null, archivedAt: "2026-10-01T00:00:00Z", items: 1 },
  ]);
});

describe("Stock", () => {
  beforeEach(() => inv.getCatalogue.mockResolvedValue([row({})]));

  it("a Supervisor edits the par next to the minimum and sees what is on order", async () => {
    context.role = "supervisor";
    show(StockRoute);
    const par = await screen.findByRole("spinbutton", { name: "Par for Gin" });
    expect(par).toHaveValue(6);
    expect(screen.getByRole("columnheader", { name: "On order" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("row", { name: /Gin/ })).toHaveTextContent("3 × 700ml"));
    expect(pur.getOnOrder).toHaveBeenCalledWith({ data: { venueId: "v1" } });
    fireEvent.change(par, { target: { value: "8" } });
    fireEvent.blur(par, { target: { value: "8" } });
    await waitFor(() => expect(pur.setStockPar).toHaveBeenCalledWith({ data: { venueIngredientId: "vi1", par: 8 } }));
  });

  it("a blank par clears it", async () => {
    context.role = "venue_manager";
    show(StockRoute);
    const par = await screen.findByRole("spinbutton", { name: "Par for Gin" });
    fireEvent.change(par, { target: { value: "" } });
    fireEvent.blur(par, { target: { value: "" } });
    await waitFor(() => expect(pur.setStockPar).toHaveBeenCalledWith({ data: { venueIngredientId: "vi1", par: null } }));
  });

  it("shows the server's refusal of a par below the minimum", async () => {
    context.role = "supervisor";
    pur.setStockPar.mockRejectedValue(new Error("Par cannot be below the minimum."));
    show(StockRoute);
    const par = await screen.findByRole("spinbutton", { name: "Par for Gin" });
    fireEvent.change(par, { target: { value: "1" } });
    fireEvent.blur(par, { target: { value: "1" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Par cannot be below the minimum.");
  });

  for (const role of ["bartender", "viewer"] as const) {
    it(`a ${role} sees the par read-only and nothing on order`, async () => {
      context.role = role;
      show(StockRoute);
      const r = await screen.findByRole("row", { name: /Gin/ });
      expect(within(r).queryByRole("spinbutton", { name: "Par for Gin" })).not.toBeInTheDocument();
      expect(screen.getByRole("columnheader", { name: "Par" })).toBeInTheDocument();
      expect(screen.queryByRole("columnheader", { name: "On order" })).not.toBeInTheDocument();
      expect(pur.getOnOrder).not.toHaveBeenCalled();
    });
  }
});

describe("Ingredients", () => {
  beforeEach(() => inv.getCatalogue.mockResolvedValue([row(costs)]));

  it("a Venue Manager picks from the brand's active suppliers or No supplier; the archived current one stays shown", async () => {
    context.role = "venue_manager";
    show(IngredientsRoute);
    expect(await screen.findByText("Supplier: Old Co (archived) · G1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const pick = await screen.findByRole("combobox", { name: "Supplier" });
    expect(within(pick).getAllByRole("option").map((o) => o.textContent)).toEqual(["No supplier", "Old Co (archived)", "Tan&Ns"]);
    expect(pick).toHaveValue("s-old");
    fireEvent.change(pick, { target: { value: "s-tan" } });
    await waitFor(() => expect(pur.setItemSupplier).toHaveBeenCalledWith({ data: { venueIngredientId: "vi1", supplierId: "s-tan" } }));
    fireEvent.change(pick, { target: { value: "" } });
    await waitFor(() => expect(pur.setItemSupplier).toHaveBeenLastCalledWith({ data: { venueIngredientId: "vi1", supplierId: null } }));
  });

  it("a Supervisor sees the supplier name read-only, — when none", async () => {
    context.role = "supervisor";
    inv.getCatalogue.mockResolvedValue([row(costs), row({ ...costs, id: "vi2", name: "Rum", supplierId: null, supplier: null, itemCode: null })]);
    show(IngredientsRoute);
    expect(await screen.findByText("Supplier: Old Co (archived) · G1")).toBeInTheDocument();
    expect(screen.getByText("Supplier: —")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Supplier" })).not.toBeInTheDocument();
  });

  it("a Bartender gets no supplier at all and asks for none", async () => {
    context.role = "bartender";
    inv.getCatalogue.mockResolvedValue([row({})]);
    show(IngredientsRoute);
    expect(await screen.findByText("Gin")).toBeInTheDocument();
    expect(screen.queryByText(/^Supplier:/)).not.toBeInTheDocument();
    expect(pur.getSuppliers).not.toHaveBeenCalled();
  });
});
