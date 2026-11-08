import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cocktail } from "@/lib/cocktails";
import type { State } from "@/lib/store";

const h = vi.hoisted(() => ({
  state: null as unknown as State,
  setState: vi.fn(),
  saveNow: vi.fn(async () => true),
  nav: vi.fn(),
  success: vi.fn(),
  params: { id: "pancake" },
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useParams: () => h.params, useSearch: () => ({}) }),
  useNavigate: () => h.nav,
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@tanstack/react-start", async (real) => ({ ...(await real<typeof import("@tanstack/react-start")>()), useServerFn: () => vi.fn() }));
vi.mock("@/lib/inventory.functions", () => ({ addLibraryIngredients: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: h.success, error: vi.fn() }) }));
vi.mock("@/lib/store", async (real) => ({
  ...(await real<typeof import("@/lib/store")>()),
  useStore: () => h.state,
  useAccess: () => "admin",
  setState: (fn: (s: State) => Partial<State>) => { h.setState(fn(h.state)); },
  saveNow: h.saveNow,
  refreshIngredients: vi.fn(),
}));
vi.mock("@/components/MultiSelect", async (real) => ({
  ...(await real<typeof import("@/components/MultiSelect")>()),
  useRestaurants: () => ({
    q: { data: {}, isLoading: false, error: null },
    restaurants: [{ id: "org-beat", name: "Beat 6" }, { id: "org-sbn", name: "Six by Nico" }],
    venues: [
      { id: "abz", name: "Six by Nico Aberdeen", organisationId: "org-sbn", menus: ["Guilty Pleasures"], active: true },
      { id: "bel", name: "Six by Nico Belfast", organisationId: "org-sbn", menus: [], active: true },
    ],
  }),
}));

import { initialState, normalize } from "@/lib/store";
import { Route } from "@/routes/_authenticated/edit.$id";

const Editor = (Route as unknown as { component: ComponentType }).component;
const pancake: Cocktail = { id: "pancake", name: "Blueberry Pancake", glass: "Coupe", method: "Shake", tags: ["six-by-nico", "cocktail 2"], section: "Guilty Pleasures", ingredients: [{ name: "Gin", amount: 30, unit: "ml" }], steps: "" };
const saved = () => (h.setState.mock.calls.at(-1)![0] as Partial<State>).cocktails!.find((c) => c.id === "pancake")!;

describe("drink editor: where it belongs", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state = normalize({ ...initialState, cocktails: [pancake], sections: ["Classics", "Guilty Pleasures"] });
  });

  it("shows the current type, course, menu and where it's served", () => {
    render(<Editor />);
    expect(screen.getByLabelText("Type")).toHaveValue("cocktail");
    expect(screen.getByLabelText("Course")).toHaveValue("2");
    expect(screen.getByText("Guilty Pleasures", { selector: ".chip" })).toBeInTheDocument();
    expect(screen.getByText("Six by Nico Aberdeen")).toBeInTheDocument();
    expect(screen.getByLabelText(/All restaurants with these menus/)).toBeChecked();
  });

  it("switching to Aperitif keeps the menus, fills in today's restaurants and saves", async () => {
    render(<Editor />);
    fireEvent.change(screen.getByLabelText("Type"), { target: { value: "aperitif" } });
    expect(screen.queryByLabelText("Course")).not.toBeInTheDocument();
    expect(screen.getByText(/are kept and come back if you switch it to Cocktail/)).toBeInTheDocument();
    expect(await screen.findByText("Filled in from the restaurants serving it today.")).toBeInTheDocument();
    expect(screen.getByText("Six by Nico", { selector: ".chip" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect(saved()).toMatchObject({ tags: ["six-by-nico", "aperitif"], section: "Guilty Pleasures", brands: ["org-sbn"] });
    expect(h.success).toHaveBeenCalledWith("Blueberry Pancake saved", { description: "Served at 2 venues." });
  });

  it("refuses to save a restaurant list emptied by hand", async () => {
    render(<Editor />);
    fireEvent.click(screen.getByLabelText(/All restaurants with these menus/));
    fireEvent.click(screen.getByLabelText("Remove Beat 6"));
    fireEvent.click(screen.getByLabelText("Remove Six by Nico"));
    expect(screen.getByText("Choose at least one restaurant, or All restaurants.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save cocktail" })).toBeDisabled();
  });

  it("warns about a chosen restaurant that won't see it, and stays on the page if the save fails", async () => {
    h.saveNow.mockResolvedValueOnce(false);
    render(<Editor />);
    fireEvent.click(screen.getByLabelText(/All restaurants with these menus/));
    expect(screen.getByText(/No Beat 6 venue has the Guilty Pleasures menu switched on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.saveNow).toHaveBeenCalled());
    expect(h.nav).not.toHaveBeenCalled();
    expect(h.success).not.toHaveBeenCalled();
    expect(saved().brands).toEqual(["org-beat", "org-sbn"]);
  });
});

describe("drink editor: price on each menu", () => {
  const twoMenus: Cocktail = { ...pancake, menus: ["Guilty Pleasures", "Classics"] };
  beforeEach(() => {
    vi.clearAllMocks();
    h.state = normalize({ ...initialState, cocktails: [twoMenus], sections: ["Classics", "Guilty Pleasures"], menu: [{ cocktailId: "pancake", menu: "Guilty Pleasures", price: 12 }] });
  });

  it("shows the price list's price on each of its menus, blank where none is set", () => {
    render(<Editor />);
    expect(screen.getByLabelText("Price on Guilty Pleasures")).toHaveValue("12");
    expect(screen.getByLabelText("Price on Classics")).toHaveValue("");
  });

  it("saving writes the typed prices to the price list, a different one per menu", async () => {
    render(<Editor />);
    fireEvent.change(screen.getByLabelText("Price on Guilty Pleasures"), { target: { value: "12.50" } });
    fireEvent.change(screen.getByLabelText("Price on Classics"), { target: { value: "11" } });
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect((h.setState.mock.calls.at(-1)![0] as Partial<State>).menu).toEqual([
      { cocktailId: "pancake", menu: "Guilty Pleasures", price: 12.5 },
      { cocktailId: "pancake", menu: "Classics", price: 11 },
    ]);
  });

  it("leaves the price list alone when no price is touched, and clears a price emptied by hand", async () => {
    render(<Editor />);
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    expect((h.setState.mock.calls.at(-1)![0] as Partial<State>).menu).toBeUndefined();
    fireEvent.change(screen.getByLabelText("Price on Guilty Pleasures"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.setState).toHaveBeenCalledTimes(2));
    expect((h.setState.mock.calls.at(-1)![0] as Partial<State>).menu).toEqual([]);
  });

  it("a menu priced as one menu price shows that price instead of a box, and saving leaves it alone", async () => {
    h.state = { ...h.state, menu: [...h.state.menu, { menu: "Classics", flat: true, price: 30 }, { menu: "Guilty Pleasures", flat: true, price: 45 }] };
    render(<Editor />);
    expect(screen.queryByLabelText("Price on Guilty Pleasures")).not.toBeInTheDocument();
    expect(screen.getByText("£45.00")).toBeInTheDocument();
    // Classics is always priced drink by drink, whatever is stored.
    expect(screen.getByLabelText("Price on Classics")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Price on Classics"), { target: { value: "9" } });
    fireEvent.click(screen.getByRole("button", { name: "Save cocktail" }));
    await waitFor(() => expect(h.success).toHaveBeenCalled());
    const menu = (h.setState.mock.calls.at(-1)![0] as Partial<State>).menu!;
    expect(menu).toContainEqual({ menu: "Guilty Pleasures", flat: true, price: 45 });
    expect(menu).toContainEqual({ cocktailId: "pancake", menu: "Classics", price: 9 });
    expect(menu).toContainEqual({ cocktailId: "pancake", menu: "Guilty Pleasures", price: 12 });
  });
});
