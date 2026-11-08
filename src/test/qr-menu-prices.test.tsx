import { render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerDrink } from "@/lib/venue";

type Menu = { venue: string; sections: string[]; currency: string; menuPrices: Record<string, number>; drinks: CustomerDrink[] };
const h = vi.hoisted(() => ({ menu: null as unknown as Menu }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/venues.functions", () => ({ getPublicMenu: vi.fn() }));
vi.mock("@/components/CocktailImage", () => ({ CocktailImage: () => <div /> }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useLoaderData: () => h.menu }),
}));

import { Route } from "@/routes/m.$token";

const Page = (Route as unknown as { component: ComponentType }).component;
const drink = (id: string, section: string, price: number | null, course: string | null = null): CustomerDrink =>
  ({ id, name: id, section, course, nonAlcoholic: false, glass: "Coupe", method: "Shake", garnish: "", ingredients: ["Gin"], price });
const card = (name: string) => screen.getByRole("heading", { level: 4, name }).closest("li")!;

describe("QR menu prices", () => {
  beforeEach(() => {
    h.menu = {
      venue: "Test Venue", sections: ["Classics", "Tasting"], currency: "£", menuPrices: { Tasting: 45 },
      drinks: [drink("Spritz", "Classics", 8.5, "Aperitif"), drink("Negroni", "Classics", 11), drink("Unpriced", "Classics", null), drink("Course One", "Tasting", null, "Cocktail 1")],
    };
  });

  it("shows each drink's own price in the app's format, and nothing (never zero) where none is set", () => {
    render(<Page />);
    expect(within(card("Negroni")).getByText("£11.00")).toBeInTheDocument();
    expect(within(card("Spritz")).getByText("£8.50")).toBeInTheDocument();
    expect(within(card("Unpriced")).queryByText(/£|—/)).not.toBeInTheDocument();
  });

  it("a flat-priced menu shows its one price under its name and no drink prices", () => {
    render(<Page />);
    expect(screen.getByText("£45.00")).toBeInTheDocument();
    expect(screen.getByText("for the menu")).toBeInTheDocument();
    expect(within(card("Course One")).queryByText(/£/)).not.toBeInTheDocument();
  });

  it("keeps an aperitif in its own menu, under that menu's Aperitif course", () => {
    render(<Page />);
    expect(screen.queryByRole("heading", { level: 2, name: "Aperitifs" })).not.toBeInTheDocument();
    const classics = screen.getByRole("heading", { level: 2, name: "Classics" }).closest("section")!;
    expect(within(classics).getByRole("heading", { level: 3, name: "Aperitif" })).toBeInTheDocument();
    expect(within(classics).getByRole("heading", { level: 4, name: "Spritz" })).toBeInTheDocument();
  });
});
