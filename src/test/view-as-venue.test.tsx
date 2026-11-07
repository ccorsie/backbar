import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// "View as venue" on Cocktails and Wines, with the server mocked: head office picks a venue and sees exactly that venue's bar (from getVenueBar with the venue), with editing off.

const V1 = "11111111-1111-4111-8111-111111111111";
const context = vi.hoisted(() => ({ role: "user_admin" }));
const search = vi.hoisted(() => ({ value: {} as Record<string, string> }));
const navigate = vi.hoisted(() => vi.fn());
const fns = vi.hoisted(() => ({ getVenueBar: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/venues.functions", () => fns);
vi.mock("@/lib/images", () => ({ useCocktailImage: () => null }));
vi.mock("@/components/VenuePicker", () => ({ usePickerData: (on: boolean) => ({ q: {}, orgs: [], venues: on ? [{ id: "11111111-1111-4111-8111-111111111111", name: "Test One", organisationId: "o", active: true }, { id: "33333333-3333-4333-8333-333333333333", name: "Test Three (inactive)", organisationId: "o", active: false }] : [] }) }));
const wine = (id: string, name: string) => ({ id, name, producer: "P", region: "R", country: "UK", tags: [], pairings: [], section: "Classics", abv: 12, price: null, bottleMl: 750 });
const cocktail = (id: string, name: string) => ({ id, name, section: "Classics", glass: "Coupe", method: "Shake", tags: [], ingredients: [], steps: "" });
const whole = { cocktails: [cocktail("all-1", "Whole Bar Sour"), cocktail("test-sour", "Test Sour")], wines: [wine("w-all", "Whole Bar White"), wine("w-test", "Test White")], ingredients: [], sections: ["Classics"] };
vi.mock("@/lib/store", async (real) => {
  const r = await real<typeof import("@/lib/store")>();
  return { ...r, useStore: () => r.normalize(whole as never), useAccess: () => (context.role === "bartender" ? "viewer" : context.role === "admin" ? "admin" : "editor"), useVenue: () => null };
});
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context, useSearch: () => search.value, useNavigate: () => navigate }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route as Cocktails } from "@/routes/_authenticated/cocktails.index";
import { Route as Wines } from "@/routes/_authenticated/wines.index";

const show = (r: unknown) => {
  const P = (r as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};

beforeEach(() => {
  navigate.mockReset();
  search.value = {};
  fns.getVenueBar.mockReset().mockResolvedValue({ venue: { id: V1, name: "Test One" }, role: "user_admin", state: { cocktails: [cocktail("test-sour", "Test Sour")], wines: [wine("w-test", "Test White")], ingredients: [], sections: ["Classics"] } });
});

for (const role of ["user_admin", "admin"] as const) {
  describe(`head office: ${role}`, () => {
    beforeEach(() => { context.role = role; });
    it("shows the whole bar with a View as venue dropdown, and choosing a venue puts it in the address", () => {
      show(Cocktails);
      expect(screen.getByText("Whole Bar Sour")).toBeInTheDocument();
      expect(screen.getByText("+ New cocktail")).toBeInTheDocument();
      // Inactive venues' staff see nothing, so they aren't offered.
      expect(within(screen.getByRole("combobox", { name: "View as venue" })).getAllByRole("option").map((o) => o.textContent)).toEqual(["Whole bar (head office)", "Test One"]);
      fireEvent.change(screen.getByRole("combobox", { name: "View as venue" }), { target: { value: V1 } });
      expect(navigate).toHaveBeenCalledWith({ search: { venue: `venue:${V1}` } });
      expect(fns.getVenueBar).not.toHaveBeenCalled();
    });
    it("views Cocktails as the venue: only its drinks, with editing off", async () => {
      search.value = { venue: `venue:${V1}` };
      show(Cocktails);
      expect(await screen.findByText(/Viewing as Test One/)).toBeInTheDocument();
      expect(fns.getVenueBar).toHaveBeenCalledWith({ data: { venueId: V1 } });
      expect(screen.getByText("Test Sour")).toBeInTheDocument();
      expect(screen.queryByText("Whole Bar Sour")).not.toBeInTheDocument();
      expect(screen.queryByText("+ New cocktail")).not.toBeInTheDocument();
      fireEvent.change(screen.getByRole("combobox", { name: "View as venue" }), { target: { value: "" } });
      expect(navigate).toHaveBeenCalledWith({ search: {} });
    });
    it("views Wines as the venue", async () => {
      search.value = { venue: `venue:${V1}` };
      show(Wines);
      expect(await screen.findByText(/Viewing as Test One/)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByText("Test White")).toBeInTheDocument());
      expect(screen.queryByText("Whole Bar White")).not.toBeInTheDocument();
      expect(screen.queryByText("+ New wine")).not.toBeInTheDocument();
    });
  });
}

describe("venue staff", () => {
  it("get no View as venue dropdown, and a venue in the address is ignored", () => {
    context.role = "bartender";
    search.value = { venue: `venue:${V1}` };
    show(Cocktails);
    expect(screen.queryByRole("combobox", { name: "View as venue" })).not.toBeInTheDocument();
    expect(fns.getVenueBar).not.toHaveBeenCalled();
    expect(screen.getByText("Whole Bar Sour")).toBeInTheDocument();
  });
});
