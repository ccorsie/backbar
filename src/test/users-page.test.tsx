import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The Accounts page for head office: User Admin is listed directly under Super Admin, and offered only to a Super Admin.

const context = vi.hoisted(() => ({ role: "admin", isAdmin: true, user: { id: "me" } }));
const fns = vi.hoisted(() => ({ listUsers: vi.fn(), createStaff: vi.fn(), deleteUser: vi.fn(), setStaffRole: vi.fn() }));
const venues = [{ id: "v1", name: "Test One", active: true }];
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ select: () => ({ is: () => ({ order: async () => ({ data: venues, error: null }) }) }) }) } }));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (f: unknown) => f }));
vi.mock("@/lib/users.functions", () => fns);
vi.mock("@/lib/live", () => ({ announceBarChange: vi.fn() }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context }),
}));

import { Route } from "@/routes/_authenticated/users";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><P /></QueryClientProvider>);
};
const person = (id: string, role: string, venueId: string | null = null) => ({ id, email: `${id}@test`, role, venueId, lastSignIn: null });

beforeEach(() => {
  fns.listUsers.mockReset().mockResolvedValue([person("bar", "bartender", "v1"), person("ua", "user_admin"), person("vm", "venue_manager", "v1"), person("sa", "admin")]);
});

describe("Accounts page", () => {
  it("lists Super Admins first, then User Admins, then venue staff", async () => {
    show();
    await screen.findByText("bar@test");
    const emails = screen.getAllByText(/@test$/).map((e) => e.textContent);
    expect(emails).toEqual(["sa@test", "ua@test", "vm@test", "bar@test"]);
  });

  it("a Super Admin sees each account's last login date and time, or Never", async () => {
    fns.listUsers.mockResolvedValue([{ ...person("bar", "bartender", "v1"), lastSignIn: "2026-11-08T14:32:00Z" }, person("vm", "venue_manager", "v1")]);
    show();
    expect(await screen.findByText("Bartender · Last login: 8 Nov 2026, 14:32")).toBeInTheDocument();
    expect(screen.getByText("Venue Manager · Last login: Never")).toBeInTheDocument();
  });

  it.each(["user_admin", "venue_manager"])("a %s sees no last login at all", async (role) => {
    Object.assign(context, { role, isAdmin: false });
    try {
      fns.listUsers.mockResolvedValue([{ ...person("bar", "bartender", "v1"), lastSignIn: "2026-11-08T14:32:00Z" }]);
      show();
      await screen.findByText("bar@test");
      expect(screen.queryByText(/Last login|Never|last in|never signed in/)).not.toBeInTheDocument();
    } finally {
      Object.assign(context, { role: "admin", isAdmin: true });
    }
  });

  it("a Super Admin can give User Admin, listed directly under Super Admin's level", async () => {
    show();
    const role = await screen.findByRole("combobox", { name: "Role" });
    expect(within(role).getAllByRole("option").map((o) => o.textContent)).toEqual(["User Admin", "Venue Manager", "Supervisor", "Bartender", "Viewer"]);
  });

  it("a User Admin can give only venue roles, picks any venue, and can't touch a Super Admin or User Admin", async () => {
    Object.assign(context, { role: "user_admin", isAdmin: false });
    show();
    const role = await screen.findByRole("combobox", { name: "Role" });
    expect(within(role).getAllByRole("option").map((o) => o.textContent)).toEqual(["Venue Manager", "Supervisor", "Bartender", "Viewer"]);
    expect(await screen.findByRole("combobox", { name: "Venue" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox")).toBeInTheDocument(); // may create password accounts
    expect(screen.queryByRole("combobox", { name: "Role for sa@test" })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: "Role for ua@test" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Role for bar@test" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Role for vm@test" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Remove" })).toHaveLength(2);
    Object.assign(context, { role: "admin", isAdmin: true });
  });

  it("a User Admin may set a password only for a Bartender or Viewer; Venue Managers and Supervisors are invited", async () => {
    Object.assign(context, { role: "user_admin", isAdmin: false });
    try {
      show();
      const role = await screen.findByRole("combobox", { name: "Role" });
      for (const [r, password] of [["bartender", true], ["viewer", true], ["venue_manager", false], ["supervisor", false]] as const) {
        fireEvent.change(role, { target: { value: r } });
        if (password) {
          fireEvent.click(screen.getByRole("checkbox"));
          expect(screen.getByPlaceholderText("Starting password")).toBeInTheDocument();
          fireEvent.click(screen.getByRole("checkbox"));
        } else {
          expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
          expect(screen.queryByPlaceholderText("Starting password")).not.toBeInTheDocument();
          expect(screen.getByRole("button", { name: "Send invite" })).toBeInTheDocument();
        }
      }
    } finally {
      Object.assign(context, { role: "admin", isAdmin: true });
    }
  });
});
