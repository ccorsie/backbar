import { afterEach, describe, expect, it, vi } from "vitest";

// An old bar_state document that still carries ingredients and stock; the admin's ingredients come from the inventory records instead.
const db = vi.hoisted(() => ({
  doc: { cocktails: [], ingredients: [{ name: "Old Gin", category: "Spirit", abv: 40, price: 99, bottleMl: 700 }], stock: [{ venueId: "v1", asOf: "2026-11-01", items: { "Old Gin": { qty: 3 } } }], shelf: ["Gin"] } as Record<string, unknown>,
  rpc: vi.fn(async () => ({ data: null, error: null })),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: db.doc }, error: null }) }) }) }),
    rpc: db.rpc,
    channel: () => ({ on: () => ({ subscribe: () => ({ send: async () => {} }) }) }),
  },
}));
vi.mock("@/lib/inventory.functions", () => ({ getIngredients: vi.fn(async () => [{ id: "i1", name: "Gin", category: "Spirit", abv: 40, price: 28, bottleMl: 700 }]) }));

import { loadBar, setState, useStore } from "@/lib/store";
import { renderHook } from "@testing-library/react";

describe("admin saves", () => {
  afterEach(() => vi.useRealTimers());
  it("load the inventory records, ignore the old document's lists, and never write ingredients or stock", async () => {
    await loadBar(true);
    const { result } = renderHook(() => useStore());
    expect(result.current.ingredients.map((i) => i.name)).toEqual(["Gin"]);
    expect(result.current).not.toHaveProperty("stock");
    vi.useFakeTimers();
    setState(() => ({ shelf: ["Gin", "Campari"] }));
    await vi.advanceTimersByTimeAsync(700);
    expect(db.rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = db.rpc.mock.calls[0] as unknown as [string, { _data: Record<string, unknown> }];
    expect(fn).toBe("save_bar_state");
    expect(args._data["shelf"]).toEqual(["Gin", "Campari"]);
    for (const k of ["ingredients", "stock", "venueStock"]) expect(args._data).not.toHaveProperty(k);
  });
});
