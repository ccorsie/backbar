import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Cocktail } from "@/lib/cocktails";

const drink = (id: string, section: string, menus?: string[]): Cocktail => ({ id, name: id, glass: "Rocks", method: "Stir", tags: [], ingredients: [], steps: "", section, ...(menus ? { menus } : {}) });
const h = vi.hoisted(() => ({ role: "admin" as string, row: null as unknown, updates: [] as { values: unknown; id: string }[], stock: [] as unknown[] }));
const item = (ingredientId: string, name: string, category: string, o: object = {}) =>
  ({ id: `vi-${ingredientId}`, venueId: "v1", ingredientId, name, category, abv: null, substitutes: [], ingredientBottleMl: null, product: null, bottleMl: null, unit: null, qty: 4, minQty: null, parQty: null, countedAt: null, removedAt: null, onMoreToSip: null, sellPrice: null, sipMenus: [], ...o });
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/lib/inventory.functions", () => ({ getCatalogue: async () => h.stock }));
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
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => ({ role: h.role }), useParams: () => ({ id: "v1" }) }),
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
    h.role = "admin";
    h.updates = [];
    h.stock = [
      item("i-peroni", "Peroni", "Beer & Cider", { sipMenus: ["Guilty Pleasures"], sellPrice: 5.5 }), item("i-foamer", "Foamer", "Other", { onMoreToSip: false }),
      item("i-orgeat", "Orgeat", "Syrups"), item("i-out", "Asahi", "Beer & Cider", { qty: 0 }),
    ];
  });

  it("has the Cocktails page's menu pills: All, then the venue's own menus in the bar's order, with what each lists here", async () => {
    await show();
    const group = screen.getByRole("group", { name: "Menus" });
    expect(within(group).getAllByRole("button").map((b) => [b.textContent, b.className.includes("chip-on")]))
      .toEqual([["All (3)", true], ["Classics (2)", false], ["Guilty Pleasures (2)", false]]);
    expect(cards()).toEqual(["Classics", "Guilty Pleasures", "Other drinks"]);
  });

  it("a menu pill shows only that menu's drinks for editing, and All shows every menu again", async () => {
    await show();
    await act(async () => screen.getByRole("button", { name: "Guilty Pleasures (2)" }).click());
    expect(screen.getByRole("button", { name: "Guilty Pleasures (2)" })).toHaveAttribute("aria-pressed", "true");
    expect(cards()).toEqual(["Guilty Pleasures", "Other drinks"]);
    await act(async () => screen.getByRole("button", { name: "All (3)" }).click());
    expect(cards()).toEqual(["Classics", "Guilty Pleasures", "Other drinks"]);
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

  const other = async () => screen.findByRole("heading", { level: 2, name: "Other drinks" }).then((x) => x.closest("section")!);

  it("lists the venue's in-stock other drinks beside its cocktails: listed ones to remove, the rest to add, never syrups or out-of-stock items", async () => {
    await show();
    const card = await other();
    await within(card).findByText("Peroni");
    expect(within(card).getByText("Peroni").closest("li")).toHaveTextContent("£5.50");
    expect(within(within(card).getByText("Peroni").closest("li")!).getByRole("button")).toHaveTextContent("Remove");
    expect(within(within(card).getByText("Foamer").closest("li")!).getByRole("button")).toHaveTextContent("Add");
    expect(within(card).queryByText("Orgeat")).not.toBeInTheDocument();
    expect(within(card).queryByText("Asahi")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Classics" })).toBeInTheDocument();
  });

  it("removing and adding other drinks save to this venue's own lists only", async () => {
    await show();
    const card = await other();
    await act(async () => within(within(card).getByText("Peroni").closest("li")!).getByRole("button", { name: "Remove" }).click());
    await act(async () => within(within(card).getByText("Foamer").closest("li")!).getByRole("button", { name: "Add" }).click());
    expect(h.updates).toEqual([
      { id: "v1", values: { sip_removed: ["i-peroni"], sip_added: [] } },
      { id: "v1", values: { sip_removed: [], sip_added: ["i-foamer"] } },
    ]);
  });

  it("under a menu pill, other drinks are those assigned to that menu", async () => {
    await show();
    await act(async () => screen.getByRole("button", { name: "Classics (2)" }).click());
    const card = await other();
    expect(within(card).queryByText("Peroni")).not.toBeInTheDocument();
    await act(async () => screen.getByRole("button", { name: "Guilty Pleasures (2)" }).click());
    expect(within(await other()).getByText("Peroni")).toBeInTheDocument();
  });

  it("a User Admin manages every venue's menu here too, with prices (full access, 0043)", async () => {
    h.role = "user_admin";
    await show();
    expect(screen.getByRole("heading", { level: 2, name: "Classics" })).toBeInTheDocument();
    const card = await other();
    expect(await within(card).findByText("Peroni")).toBeInTheDocument();
    expect(within(card).getByText("Peroni").closest("li")).toHaveTextContent("£5.50");
    await act(async () => within(within(card).getByText("Peroni").closest("li")!).getByRole("button", { name: "Remove" }).click());
    expect(h.updates).toEqual([{ id: "v1", values: { sip_removed: ["i-peroni"], sip_added: [] } }]);
  });

  it("other roles can't open it", async () => {
    for (const role of ["venue_manager", "supervisor", "bartender", "viewer"]) {
      h.role = role;
      const { unmount } = render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
      expect(screen.getByText("Only head office can manage venues.")).toBeInTheDocument();
      unmount();
    }
  });
});
