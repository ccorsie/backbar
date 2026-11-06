import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const context = vi.hoisted(() => ({ isAdmin: false, role: "viewer" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));

import { Route as Collections } from "@/routes/_authenticated/collections";
import { Route as Menu } from "@/routes/_authenticated/menu";
import { Route as Planner } from "@/routes/_authenticated/planner";
import { Route as Shopping } from "@/routes/_authenticated/shopping";

const page = (r: unknown) => (r as { component: ComponentType }).component;
const pages = [
  ["price list", page(Menu), "Only the bar admin can manage the price list.", /Price list/],
  ["party planner", page(Planner), "Only the bar admin can use the party planner.", /Party planner/],
  ["shopping list", page(Shopping), "Only the bar admin can use the shopping list.", /Shopping list/],
  ["collections", page(Collections), "Only the bar admin can manage collections.", /Collections/],
] as const;
// Prices and the Super Admin's own lists stay admin-only; collections are recipe editing, which a User Admin may do.
const priced = pages.filter(([name]) => name !== "collections");

describe("admin-only pages", () => {
  beforeEach(() => { context.isAdmin = false; context.role = "viewer"; });
  it.each(pages)("the %s refuses non-admins clearly", (_, Page, refusal) => {
    render(<Page />);
    expect(screen.getByText(refusal)).toBeInTheDocument();
  });
  it.each(pages)("the %s still opens for the admin", (_, Page, refusal, title) => {
    context.isAdmin = true; context.role = "admin";
    render(<Page />);
    expect(screen.queryByText(refusal)).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: title })).toBeInTheDocument();
  });
  it.each(priced)("the %s refuses a User Admin", (_, Page, refusal) => {
    context.role = "user_admin";
    render(<Page />);
    expect(screen.getByText(refusal)).toBeInTheDocument();
  });
  it("collections open for a User Admin", () => {
    context.role = "user_admin";
    const Page = page(Collections);
    render(<Page />);
    expect(screen.getByRole("heading", { level: 1, name: /Collections/ })).toBeInTheDocument();
  });
});
