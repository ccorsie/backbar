import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The sign-in page's "Forgot password?": sends through the server function and always answers the same way.

const h = vi.hoisted(() => ({ reset: vi.fn(), adminExists: true }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: { getUser: async () => ({ data: { user: null } }), signInWithPassword: vi.fn() },
    rpc: async () => ({ data: h.adminExists }),
  },
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: () => h.reset }));
vi.mock("@/lib/users.functions", () => ({ requestPasswordReset: "reset" }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  createFileRoute: () => (opts: object) => opts,
}));

import { Route, RESET_SENT } from "@/routes/auth";

const show = () => {
  const P = (Route as unknown as { component: ComponentType }).component;
  return render(<P />);
};

beforeEach(() => { h.reset.mockReset(); h.adminExists = true; });

describe("Forgot password", () => {
  it("asks only for an email, sends it with this site's origin, and shows the neutral message", async () => {
    h.reset.mockResolvedValue({ ok: true });
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Forgot password?" }));
    expect(screen.queryByLabelText("Password")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: " someone@test.uk " } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(RESET_SENT)).toBeInTheDocument();
    expect(h.reset).toHaveBeenCalledWith({ data: { email: "someone@test.uk", origin: window.location.origin } });
  });

  it("shows the same message when the request fails, so nothing reveals whether the account exists", async () => {
    h.reset.mockRejectedValue(new Error("User not found"));
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Forgot password?" }));
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "nobody@test.uk" } });
    fireEvent.click(screen.getByRole("button", { name: "Send reset link" }));
    expect(await screen.findByText(RESET_SENT)).toBeInTheDocument();
    expect(screen.queryByText(/not found/)).not.toBeInTheDocument();
  });

  it("goes back to sign in, and isn't offered while the first admin account is being made", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: "Forgot password?" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to sign in" }));
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    h.adminExists = false;
    show();
    expect(await screen.findByText("Create the admin account")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Forgot password?" })).toHaveLength(1); // only the first render's
  });
});
