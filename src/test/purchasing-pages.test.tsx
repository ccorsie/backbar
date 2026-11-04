import { render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { describe, expect, it, vi } from "vitest";

const context = vi.hoisted(() => ({ role: "bartender", isAdmin: false }));
const reads = vi.hoisted(() => ({ called: 0 }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));
vi.mock("@tanstack/react-router", async (real) => ({
  ...(await real<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opts: object) => ({ ...opts, useRouteContext: () => context }),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}));
// Any purchasing read or write reaching the server would be a leak: count them.
vi.mock("@/lib/purchasing.functions", () => new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : () => { reads.called++; return Promise.resolve(null); }) }));

import { PURCHASING_REFUSAL } from "@/components/PurchasingGate";
import { Route as Orders } from "@/routes/_authenticated/orders.index";
import { Route as NewOrder } from "@/routes/_authenticated/orders.new";
import { Route as Order } from "@/routes/_authenticated/orders.$id";
import { Route as Suppliers } from "@/routes/_authenticated/suppliers";

const page = (r: unknown) => (r as { component: ComponentType }).component;
const pages = [["orders", page(Orders)], ["new order", page(NewOrder)], ["order", page(Order)], ["suppliers", page(Suppliers)]] as const;

describe("purchasing pages", () => {
  for (const role of ["bartender", "viewer"] as const) {
    it.each(pages)(`the %s page refuses a ${role} before asking the server for anything`, (_, Page) => {
      context.role = role;
      reads.called = 0;
      render(<Page />);
      expect(screen.getByText(PURCHASING_REFUSAL)).toBeInTheDocument();
      expect(reads.called).toBe(0);
    });
  }
});

import { changedPrice } from "@/components/ReceiveDelivery";
import { draftInput, qtyProblem } from "@/components/OrderLines";

describe("receive delivery prices", () => {
  it("sends an invoice price only when one is typed and it differs from the expected price", () => {
    expect(changedPrice("", 12.5)).toBeNull();
    expect(changedPrice("  ", null)).toBeNull();
    expect(changedPrice("12.5", 12.5)).toBeNull();
    expect(changedPrice("12.50", 12.5)).toBeNull();
    expect(changedPrice("13", 12.5)).toBe(13);
    expect(changedPrice("0", null)).toBe(0);
    expect(changedPrice("abc", 1)).toBeNull();
  });
});

describe("draft lines", () => {
  it("accept only whole quantities of 1 or more", () => {
    expect(["1", "12"].map(qtyProblem)).toEqual(["", ""]);
    for (const v of ["", "0", "-1", "1.5", "x"]) expect(qtyProblem(v)).not.toBe("");
  });
  it("turn into order line input with their request lines", () => {
    expect(draftInput([{ venueIngredientId: "vi", name: "Gin", product: null, unit: null, itemCode: null, price: null, qty: "3", requestLineIds: ["r1"], requestedBy: ["a@b"] }]))
      .toEqual([{ venueIngredientId: "vi", qty: 3, requestLineIds: ["r1"] }]);
  });
});
