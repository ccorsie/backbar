import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cocktail } from "@/lib/cocktails";

const drink = (id: string, section: string, menus?: string[]): Cocktail => ({ id, name: id, glass: "Rocks", method: "Stir", tags: [], ingredients: [], steps: "", section, ...(menus ? { menus } : {}) });
const h = vi.hoisted(() => ({ row: null as unknown, updates: [] as { values: unknown; id: string }[] }));
vi.mock("@/lib/live", () => ({ announceBarChange: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/lib/store", () => ({
  useStore: () => ({
    sections: ["Classics", "Guilty Pleasures", "Christmas"], currency: "£", menu: [],
    cocktails: [drink("Negroni", "Classics"), drink("Both", "Classics", ["Classics", "Guilty Pleasures"]), drink("Cold Pizza", "Guilty Pleasures"), drink("Pud", "Christmas")],
  }),
}));
// The venues table: one venue read, and every update recorded with the row it targets.
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ eq: () => ({ is: () => ({ maybeSingle: async () => ({ data: h.row, error: null }) }) }) }),
      update: (values: unknown) => ({ eq: async (_c: string, id: string) => { h.updates.push({ values, id }); return { error: null }; } }),
    }),
  },
}));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => ({ isAdmin: true }), useParams: () => ({ id: "v1" }) }),
  Link: ({ children, to: _to, ...p }: { children: ReactNode; to: string }) => <a {...p}>{children}</a>,
}));

import { Route } from "@/routes/_authenticated/venues_.$id.menu";

const Page = (Route as unknown as { component: ComponentType }).component;
const show = async () => {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Page /></QueryClientProvider>);
  await screen.findByRole("group", { name: "Menus" });
};
const cards = () => screen.queryAllByRole("heading", { level: 2 }).map((x) => x.textContent);

describe("venue Edit Menu page filters", () => {
  beforeEach(() => {
    h.row = { id: "v1", name: "Test One", menus: ["Classics", "Guilty Pleasures"], organisation_id: null, active: true, public_token: "t", menu_removed: [], menu_added: [] };
    h.updates = [];
  });

  it("has the Cocktails page's menu pills: All, then the venue's own menus in the bar's order, with what each lists here", async () => {
    await show();
    const group = screen.getByRole("group", { name: "Menus" });
    expect(within(group).getAllByRole("button").map((b) => [b.textContent, b.className.includes("chip-on")]))
      .toEqual([["All (3)", true], ["Classics (2)", false], ["Guilty Pleasures (2)", false]]);
    expect(cards()).toEqual(["Classics", "Guilty Pleasures"]);
  });

  it("a menu pill shows only that menu's drinks for editing, and All shows every menu again", async () => {
    await show();
    await act(async () => screen.getByRole("button", { name: "Guilty Pleasures (2)" }).click());
    expect(screen.getByRole("button", { name: "Guilty Pleasures (2)" })).toHaveAttribute("aria-pressed", "true");
    expect(cards()).toEqual(["Guilty Pleasures"]);
    await act(async () => screen.getByRole("button", { name: "All (3)" }).click());
    expect(cards()).toEqual(["Classics", "Guilty Pleasures"]);
  });

  it("removing under a filter saves to this venue only, for that menu only", async () => {
    await show();
    await act(async () => screen.getByRole("button", { name: "Guilty Pleasures (2)" }).click());
    const both = screen.getByText("Both").closest("li")!;
    await act(async () => within(both).getByRole("button", { name: "Remove" }).click());
    expect(h.updates).toEqual([{ id: "v1", values: { menu_removed: [{ cocktailId: "Both", menu: "Guilty Pleasures" }], menu_added: [] } }]);
  });

  it("a newly switched-on menu gets its pill from the venue's menus, with no change here", async () => {
    h.row = { ...(h.row as object), menus: ["Classics", "Guilty Pleasures", "Christmas"] };
    await show();
    expect(screen.getByRole("button", { name: "Christmas (1)" })).toBeInTheDocument();
  });
});
