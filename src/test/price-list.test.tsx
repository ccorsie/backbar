import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State } from "@/lib/store";

const h = vi.hoisted(() => ({ state: null as unknown as State, setState: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => ({ isAdmin: true, role: "admin" }) }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
vi.mock("@/lib/store", async (real) => ({
  ...(await real<typeof import("@/lib/store")>()),
  useStore: () => h.state,
  setState: (fn: (s: State) => Partial<State>) => { h.setState(fn(h.state)); },
}));

import { initialState, normalize } from "@/lib/store";
import { Route } from "@/routes/_authenticated/menu";

const Menu = (Route as unknown as { component: ComponentType }).component;
const negroni = initialState.cocktails.find((c) => c.id === "negroni")!;
const daiquiri = initialState.cocktails.find((c) => c.id === "daiquiri")!;

describe("price list by menu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.state = normalize({
      ...initialState,
      cocktails: [{ ...negroni, menus: ["Classics", "Seasonal"] }, daiquiri],
      sections: ["Classics", "Seasonal"],
      // An old menu-less price: it becomes the price on each of the Negroni's menus.
      menu: [{ cocktailId: "negroni", price: 11 }, { cocktailId: "negroni", menu: "Seasonal", price: 13.5 }],
    });
  });

  it("shows every menu with its cocktails and each one's price on that menu", () => {
    render(<Menu />);
    const classics = screen.getByRole("region", { name: "Classics" });
    const seasonal = screen.getByRole("region", { name: "Seasonal" });
    expect(within(classics).getByLabelText("Negroni price on Classics")).toHaveValue("11");
    expect(within(classics).getByLabelText("Daiquiri price on Classics")).toHaveValue("");
    expect(within(seasonal).getByLabelText("Negroni price on Seasonal")).toHaveValue("13.50");
    expect(within(seasonal).queryByText("Daiquiri")).not.toBeInTheDocument();
    expect(within(classics).getByText("1 of 2 priced")).toBeInTheDocument();
  });

  it("changing a price on one menu leaves the same cocktail's other menu alone", () => {
    render(<Menu />);
    fireEvent.change(screen.getByLabelText("Negroni price on Seasonal"), { target: { value: "14" } });
    expect((h.setState.mock.calls.at(-1)![0] as Partial<State>).menu).toEqual([
      { cocktailId: "negroni", menu: "Seasonal", price: 14 },
      { cocktailId: "negroni", menu: "Classics", price: 11 },
    ]);
  });

  it("sets a first price for an unpriced cocktail, and refuses text that isn't a price", () => {
    render(<Menu />);
    const box = screen.getByLabelText("Daiquiri price on Classics");
    fireEvent.change(box, { target: { value: "abc" } });
    expect(h.setState).not.toHaveBeenCalled();
    expect(box).toHaveAttribute("aria-invalid", "true");
    fireEvent.change(box, { target: { value: "9.5" } });
    expect((h.setState.mock.calls.at(-1)![0] as Partial<State>).menu).toContainEqual({ cocktailId: "daiquiri", menu: "Classics", price: 9.5 });
  });
});
