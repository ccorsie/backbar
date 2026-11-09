import { act, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SipGroup } from "@/lib/more-to-sip";

type Page = { venue: string; currency: string; menus: string[]; groups: SipGroup[] } | null;
const h = vi.hoisted(() => ({ page: null as unknown, invalidate: vi.fn(), ping: null as null | (() => void) }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@/lib/venues.functions", () => ({ getPublicMoreToSip: vi.fn() }));
vi.mock("@/lib/live", () => ({ onBarChange: (cb: () => void) => { h.ping = cb; return () => { h.ping = null; }; } }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useLoaderData: () => h.page, useParams: () => ({ token: "tok" }) }),
  useRouter: () => ({ invalidate: h.invalidate }),
  Link: ({ to, params, children, ...p }: { to: string; params: { token: string }; children: ReactNode }) => <a href={to.replace("$token", params.token)} {...p}>{children}</a>,
}));

import { Route } from "@/routes/m.$token_.more-to-sip";

const Sip = (Route as unknown as { component: ComponentType }).component;
const groups: SipGroup[] = [
  { category: "Beer & Cider", items: [{ name: "Asahi", price: null, menus: [] }, { name: "Peroni", price: 5.5, menus: ["Classics"] }] },
  { category: "Wine · Red", items: [{ name: "Pinotage", price: 28, menus: ["Guilty Pleasures"] }] },
];

describe("More to Sip page", () => {
  beforeEach(() => { h.page = { venue: "Test Venue", currency: "£", menus: ["Classics", "Guilty Pleasures"], groups } satisfies Page; h.invalidate.mockClear(); });

  it("has a clear way back to the cocktail menu", () => {
    render(<Sip />);
    expect(screen.getByRole("link", { name: /Back to Cocktails/ })).toHaveAttribute("href", "/m/tok");
    expect(screen.getByRole("heading", { level: 1, name: "More to Sip" })).toBeInTheDocument();
  });

  it("lists what's available by category, with a price only where one is set and no quantities", () => {
    render(<Sip />);
    const beer = screen.getByRole("heading", { level: 2, name: "Beer & Cider" }).closest("section")!;
    expect(within(beer).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Asahi", "Peroni£5.50"]);
    expect(screen.getByText("Pinotage").closest("li")).toHaveTextContent("£28.00");
    expect(document.body.textContent).not.toMatch(/qty|in stock|×/i);
  });

  it("has the cocktail page's menu pills: All first and on, then each menu with drinks", () => {
    render(<Sip />);
    const nav = screen.getByRole("navigation");
    expect(within(nav).getAllByRole("button").map((b) => [b.textContent, b.className.includes("chip-on")])).toEqual([["All", true], ["Classics", false], ["Guilty Pleasures", false]]);
  });

  it("a menu pill shows only that menu's drinks, and All shows every one again", async () => {
    render(<Sip />);
    await act(async () => screen.getByRole("button", { name: "Classics" }).click());
    expect(screen.getByRole("button", { name: "Classics" }).className).toContain("chip-on");
    expect(screen.getAllByRole("listitem").map((li) => li.firstChild!.textContent)).toEqual(["Peroni"]);
    expect(screen.queryByRole("heading", { level: 2, name: "Wine · Red" })).not.toBeInTheDocument();
    await act(async () => screen.getByRole("button", { name: "All" }).click());
    expect(screen.getAllByRole("listitem").map((li) => li.firstChild!.textContent)).toEqual(["Asahi", "Peroni", "Pinotage"]);
  });

  it("is one selector: All and every menu the venue has, even one with no drink assigned yet, which says so", async () => {
    h.page = { venue: "Test Venue", currency: "£", menus: ["Classics", "Guilty Pleasures", "Christmas"], groups } satisfies Page;
    render(<Sip />);
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(within(screen.getByRole("navigation")).getAllByRole("button").map((b) => b.textContent)).toEqual(["All", "Classics", "Guilty Pleasures", "Christmas"]);
    await act(async () => screen.getByRole("button", { name: "Christmas" }).click());
    expect(screen.queryAllByRole("listitem")).toHaveLength(0);
    expect(screen.getByText(/No drinks on the Christmas menu right now/)).toBeInTheDocument();
    await act(async () => screen.getByRole("button", { name: "All" }).click());
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("says so when nothing is available", () => {
    h.page = { venue: "Test Venue", currency: "£", menus: [], groups: [] } satisfies Page;
    render(<Sip />);
    expect(screen.getByText(/Nothing else is available right now/)).toBeInTheDocument();
  });

  it("re-reads when stock changes elsewhere, when the guest comes back, and every minute", async () => {
    vi.useFakeTimers();
    try {
      render(<Sip />);
      act(() => h.ping!());
      expect(h.invalidate).toHaveBeenCalledTimes(1);
      act(() => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(h.invalidate).toHaveBeenCalledTimes(2);
      await act(async () => { vi.advanceTimersByTime(60_000); });
      expect(h.invalidate).toHaveBeenCalledTimes(3);
    } finally { vi.useRealTimers(); }
  });

  it("shows an unavailable page for an inactive or unknown menu", () => {
    h.page = null;
    render(<Sip />);
    expect(screen.getByRole("heading", { name: "Menu unavailable" })).toBeInTheDocument();
  });
});
