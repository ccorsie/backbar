import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SipGroup } from "@/lib/more-to-sip";

type Page = { venue: string; currency: string; groups: SipGroup[] } | null;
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
  beforeEach(() => { h.page = { venue: "Test Venue", currency: "£", groups } satisfies Page; h.invalidate.mockClear(); });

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

  it("has one section selector, a pill-styled dropdown whose options are the page's own headings, and no menu pills", () => {
    render(<Sip />);
    const select = screen.getByRole("combobox", { name: "Jump to a section" });
    expect(select.className).toContain("chip");
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect([...select.querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Jump to a section…", "Beer & Cider", "Wine · Red"]);
    expect(screen.getAllByRole("heading", { level: 2 }).map((x) => x.textContent)).toEqual(["Beer & Cider", "Wine · Red"]);
  });

  it("choosing a section takes the guest to it and keeps every drink on the page", async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { seen.push(this.id); } as typeof Element.prototype.scrollIntoView;
    render(<Sip />);
    const select = screen.getByRole("combobox", { name: "Jump to a section" }) as HTMLSelectElement;
    const wine = [...select.options].find((o) => o.textContent === "Wine · Red")!.value;
    await act(async () => { fireEvent.change(select, { target: { value: wine } }); });
    expect(seen).toEqual([wine]);
    expect(document.getElementById(wine)!.querySelector("h2")!.textContent).toBe("Wine · Red");
    expect(select.value).toBe(wine);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("the options follow the sections: a new heading appears, one with nothing left goes", () => {
    h.page = { venue: "Test Venue", currency: "£", groups: [groups[0]!, { category: "Water", items: [{ name: "Still", price: null, menus: [] }] }] } satisfies Page;
    render(<Sip />);
    expect([...screen.getByRole("combobox").querySelectorAll("option")].map((o) => o.textContent)).toEqual(["Jump to a section…", "Beer & Cider", "Water"]);
  });

  it("has no selector with only one section", () => {
    h.page = { venue: "Test Venue", currency: "£", groups: [groups[0]!] } satisfies Page;
    render(<Sip />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });

  it("says so when nothing is available", () => {
    h.page = { venue: "Test Venue", currency: "£", groups: [] } satisfies Page;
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
