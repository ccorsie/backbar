import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Basket per role, with the server functions mocked: head office picks a venue and sends for it (its basket kept per venue); staff send for their own venue only.

const V1 = "11111111-1111-4111-8111-111111111111";
const context = vi.hoisted(() => ({ role: "user_admin", isAdmin: false, user: { id: "u1" } }));
const search = vi.hoisted(() => ({ value: {} as Record<string, string> }));
const fns = vi.hoisted(() => ({ getVenueBar: vi.fn(), submitRequest: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/venues.functions", () => fns);
vi.mock("@/lib/live", () => ({ announceBarChange: vi.fn() }));
vi.mock("@/components/VenuePicker", () => ({
  usePickerData: () => ({ q: { isLoading: false, isError: false }, orgs: [], venues: [{ id: "11111111-1111-4111-8111-111111111111", name: "Test One", organisationId: "o", active: true }, { id: "33333333-3333-4333-8333-333333333333", name: "Test Three (inactive)", organisationId: "o", active: false }] }),
  VenuePicker: ({ venues }: { venues: { name: string }[] }) => <button title={venues.map((v) => v.name).join(", ")}>Venue picker</button>,
}));
const own = { cocktails: [{ id: "own-sour", name: "Own Sour", section: "Classics", glass: "Coupe", method: "Shake", tags: [], ingredients: [], steps: "" }], ingredients: [], wines: [], sections: ["Classics"] };
vi.mock("@/lib/store", async (real) => {
  const r = await real<typeof import("@/lib/store")>();
  return { ...r, useStore: () => r.normalize(own as never), useVenue: () => (context.role === "bartender" ? { id: "v-own", name: "Own Venue" } : null) };
});
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useSearch: () => search.value, useNavigate: () => vi.fn() }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route } from "@/routes/_authenticated/basket";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};
const venueState = { cocktails: [{ id: "test-sour", name: "Test Sour", section: "Test Menu", glass: "Coupe", method: "Shake", tags: [], ingredients: [], steps: "" }], ingredients: [{ name: "Test Gin", category: "Spirit", abv: 40, price: null, bottleMl: 700 }], wines: [], sections: ["Test Menu"] };

beforeEach(() => {
  localStorage.clear();
  fns.getVenueBar.mockReset().mockResolvedValue({ venue: { id: V1, name: "Test One" }, role: "user_admin", state: venueState });
  fns.submitRequest.mockReset().mockResolvedValue({ id: "r1", duplicate: false });
  search.value = {};
});

for (const role of ["user_admin", "admin"] as const) {
  describe(`head office: ${role}`, () => {
    beforeEach(() => { context.role = role; });
    it("asks for a venue first, without loading any", () => {
      show();
      // Inactive venues can't take a request, so they aren't offered.
      expect(screen.getByRole("button", { name: "Venue picker" })).toHaveAttribute("title", "Test One");
      expect(screen.getByText("Choose a single venue above: a request is for one venue.")).toBeInTheDocument();
      expect(fns.getVenueBar).not.toHaveBeenCalled();
    });
    it("shows the chosen venue's menus and sends the basket for that venue, kept under that venue", async () => {
      search.value = { venue: `venue:${V1}` };
      show();
      fireEvent.click(await screen.findByRole("button", { name: "Add Test Sour" }));
      expect(fns.getVenueBar).toHaveBeenCalledWith({ data: { venueId: V1 } });
      expect(screen.queryByText("Own Sour")).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Add Test Gin" }));
      await waitFor(() => expect(JSON.parse(localStorage.getItem(`backbar-basket-u1-${V1}`)!).lines).toHaveLength(2));
      expect(localStorage.getItem("backbar-basket-u1")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
      await waitFor(() => expect(fns.submitRequest).toHaveBeenCalled());
      expect(fns.submitRequest.mock.calls[0]![0].data).toMatchObject({ lines: [{ kind: "cocktail", id: "test-sour", qty: 1 }, { kind: "ingredient", id: "Test Gin", qty: 1 }], venueId: V1 });
    });
  });
}

describe("a Bartender", () => {
  beforeEach(() => { context.role = "bartender"; });
  it("gets no venue dropdown and sends for their own venue, naming none", async () => {
    show();
    expect(screen.queryByRole("button", { name: "Venue picker" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add Own Sour" }));
    fireEvent.click(screen.getByRole("button", { name: "Submit request" }));
    await waitFor(() => expect(fns.submitRequest).toHaveBeenCalled());
    expect(fns.submitRequest.mock.calls[0]![0].data).not.toHaveProperty("venueId");
    expect(fns.getVenueBar).not.toHaveBeenCalled();
  });
});

describe("a Viewer", () => {
  it("is told they can't submit requests", () => {
    context.role = "viewer";
    show();
    expect(screen.getByText("Your role can view menus but can't submit requests.")).toBeInTheDocument();
  });
});
