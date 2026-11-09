import { render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CustomerDrink } from "@/lib/venue";

type Menu = { venue: string; sections: string[]; currency: string; menuPrices: Record<string, number>; drinks: CustomerDrink[]; hasMoreToSip?: boolean };
const h = vi.hoisted(() => ({ menu: null as unknown as Menu }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/venues.functions", () => ({ getPublicMenu: vi.fn() }));
vi.mock("@/components/CocktailImage", () => ({ CocktailImage: () => <div /> }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useLoaderData: () => h.menu, useParams: () => ({ token: "tok" }) }),
  Link: ({ to, params, children, ...p }: { to: string; params: { token: string }; children: ReactNode }) => <a href={to.replace("$token", params.token)} {...p}>{children}</a>,
}));

import { Route } from "@/routes/m.$token";

const Page = (Route as unknown as { component: ComponentType }).component;
const drink = (id: string, section: string, price: number | null, course: string | null = null): CustomerDrink =>
  ({ id, name: id, section, course, nonAlcoholic: false, alternativeFor: null, hasAlternative: false, glass: "Coupe", garnish: "", ingredients: ["Gin"], price, creator: null });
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

  it("keeps an aperitif in its own menu, under that menu's Aperitifs heading, before its cocktails", () => {
    render(<Page />);
    expect(screen.queryByRole("heading", { level: 2, name: "Aperitifs" })).not.toBeInTheDocument();
    const classics = screen.getByRole("heading", { level: 2, name: "Classics" }).closest("section")!;
    expect(within(classics).getByRole("heading", { level: 3, name: "Aperitifs" })).toBeInTheDocument();
    const names = within(classics).getAllByRole("heading", { level: 4 }).map((x) => x.textContent);
    expect(names).toEqual(["Spritz", "Negroni", "Unpriced"]);
  });

  it("credits a Bartenders' Favourites drink to its creator and title, and no other drink", () => {
    h.menu.sections = ["Classics", "Bartenders' Favourites"];
    h.menu.drinks = [...h.menu.drinks, { ...drink("Garden Fizz", "Bartenders' Favourites", null), creator: { name: "Sam", title: "Head Bartender" } }];
    render(<Page />);
    expect(within(card("Garden Fizz")).getByText("Created by Sam · Head Bartender")).toBeInTheDocument();
    expect(screen.getAllByText(/^Created by/)).toHaveLength(1);
  });

  it("shows the glass but never the preparation method", () => {
    h.menu.drinks = h.menu.drinks.map((d) => ({ ...d, method: "Shake" }) as CustomerDrink);
    render(<Page />);
    expect(within(card("Negroni")).getByText("Coupe glass")).toHaveClass("text-glass");
    expect(screen.queryByText(/shake|stir|build/i)).not.toBeInTheDocument();
  });

  it("the menu pills are a size up: bigger text and padding, the same on every pill", () => {
    render(<Page />);
    const pills = ["All", "Classics", "Tasting"].map((name) => screen.getByRole("button", { name }));
    for (const p of pills) for (const c of ["chip", "text-sm", "px-4", "py-1.5"]) expect(p.classList.contains(c)).toBe(true);
    const sizing = (p: HTMLElement) => [...p.classList].filter((c) => c !== "chip-on").sort().join(" ");
    expect(new Set(pills.map(sizing)).size).toBe(1);
  });

  it("shows each menu's heading, even when only one menu is chosen", () => {

    render(<Page />);
    screen.getByRole("button", { name: "Tasting" }).click();
    expect(screen.getByRole("heading", { level: 2, name: "Tasting" })).toBeInTheDocument();
  });
});

describe("QR menu non-alcoholic options", () => {
  beforeEach(() => {
    h.menu = {
      venue: "Test Venue", sections: ["Tasting"], currency: "£", menuPrices: {},
      drinks: [
        { ...drink("Cold Pizza", "Tasting", 12, "Cocktail 1"), hasAlternative: true },
        { ...drink("Cold Pizza (Non-Alc)", "Tasting", 9, "Cocktail 1"), nonAlcoholic: true, alternativeFor: "Cold Pizza" },
        { ...drink("Lone NA", "Tasting", null, "Cocktail 2"), nonAlcoholic: true },
      ],
    };
  });

  it("has no global non-alcoholic toggle", () => {
    render(<Page />);
    expect(screen.queryByRole("button", { name: /non-alcoholic/i })).not.toBeInTheDocument();
  });

  it("labels a drink that has a non-alcoholic option and shows the option, with its own price, in the same card", () => {
    render(<Page />);
    const c = card("Cold Pizza");
    expect(within(c).getByText("Non-alcoholic option available")).toBeInTheDocument();
    expect(within(c).getByRole("heading", { level: 5, name: "Cold Pizza (Non-Alc)" })).toBeInTheDocument();
    expect(within(c).getByText("£9.00")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 4, name: "Cold Pizza (Non-Alc)" })).not.toBeInTheDocument();
  });

  it("a non-alcoholic drink with no matching drink stays on its own, labelled non-alcoholic", () => {
    render(<Page />);
    expect(within(card("Lone NA")).getByText("Non-alcoholic")).toBeInTheDocument();
  });
});

describe("QR menu More to Sip button", () => {
  beforeEach(() => {
    h.menu = { venue: "Test Venue", sections: ["Classics"], currency: "£", menuPrices: {}, drinks: [drink("Negroni", "Classics", 11)], hasMoreToSip: true };
  });

  it("links to the More to Sip page and keeps the cocktail menu as it is, with no toggle", () => {
    render(<Page />);
    expect(screen.getByRole("link", { name: /More to Sip/ })).toHaveAttribute("href", "/m/tok/more-to-sip");
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(card("Negroni")).toBeInTheDocument();
  });

  it("the More to Sip button keeps its pill style with the menu headings' gold text", () => {
    render(<Page />);
    const button = screen.getByRole("link", { name: /More to Sip/ });
    expect(button.classList.contains("chip")).toBe(true);
    expect(button.classList.contains("text-primary")).toBe(true);
  });

  it("has no button when the venue has nothing to list", () => {

    h.menu.hasMoreToSip = false;
    render(<Page />);
    expect(screen.queryByRole("link", { name: /More to Sip/ })).not.toBeInTheDocument();
  });
});

describe("QR menu ingredients and garnish", () => {
  beforeEach(() => {
    h.menu = {
      venue: "Test Venue", sections: ["Classics"], currency: "£", menuPrices: {},
      drinks: [
        { ...drink("Negroni", "Classics", 11), ingredients: ["Gin", "Campari", "Sweet Vermouth"], garnish: "Orange peel", hasAlternative: true },
        { ...drink("Negroni (Non-Alc)", "Classics", 8), nonAlcoholic: true, alternativeFor: "Negroni", ingredients: ["Botanical spirit", "Bitter aperitivo"], garnish: "Lemon twist" },
        { ...drink("Daiquiri", "Classics", 10), ingredients: ["Rum", "Lime", "Sugar"], garnish: "  " },
      ],
    };
  });

  it("puts the ingredients and the garnish on their own labelled lines", () => {
    render(<Page />);
    const lines = [...card("Negroni").querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toContain("Ingredients: Gin, Campari, Sweet Vermouth");
    expect(lines).toContain("Garnish: Orange peel");
    expect(card("Negroni").textContent).not.toMatch(/· garnish/i);
  });

  it("has no garnish line when none is set", () => {
    render(<Page />);
    expect(within(card("Daiquiri")).getByText("Ingredients:").parentElement).toHaveTextContent("Ingredients: Rum, Lime, Sugar");
    expect(within(card("Daiquiri")).queryByText("Garnish:")).not.toBeInTheDocument();
  });

  it("the non-alcoholic option in the same card gets the same two lines", () => {
    render(<Page />);
    const option = card("Negroni").querySelector('[aria-label="Non-alcoholic option: Negroni (Non-Alc)"]')!;
    const lines = [...option.querySelectorAll("p")].map((p) => p.textContent);
    expect(lines).toEqual(expect.arrayContaining(["Ingredients: Botanical spirit, Bitter aperitivo", "Garnish: Lemon twist"]));
  });
});
