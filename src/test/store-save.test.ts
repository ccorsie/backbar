import { afterEach, describe, expect, it, vi } from "vitest";

// An old bar_state document that still carries ingredients and stock; the admin's ingredients come from the inventory records instead.
const db = vi.hoisted(() => ({
  doc: { cocktails: [], ingredients: [{ name: "Old Gin", category: "Spirit", abv: 40, price: 99, bottleMl: 700 }], stock: [{ venueId: "v1", asOf: "2026-11-01", items: { "Old Gin": { qty: 3 } } }], shelf: ["Gin"] } as Record<string, unknown>,
  fail: false,
  rpc: vi.fn(async (fn: string) => (db.fail && fn === "bar_state_for_editing" ? { data: null, error: { message: "network down" } } : { data: null, error: null })),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => (db.fail ? { data: null, error: { message: "network down" } } : { data: { data: db.doc }, error: null }) }) }) }),
    rpc: db.rpc,
    channel: () => ({ on: () => ({ subscribe: () => ({ send: async () => {} }) }) }),
  },
}));
vi.mock("@/lib/inventory.functions", () => ({ getIngredients: vi.fn(async () => [{ id: "i1", name: "Gin", category: "Spirit", abv: 40, price: 28, bottleMl: 700 }]) }));

import { loadBar, resetBar, setState, useAccess, useStore } from "@/lib/store";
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
  it.each([["Super Admin", false], ["User Admin", true]] as const)("%s: a first load that fails turns read-only and never saves or seeds over the real bar", async (_, priceFree) => {
    resetBar();
    db.rpc.mockClear();
    db.fail = true;
    try {
      await loadBar(true, { priceFree });
      const { result } = renderHook(() => useAccess());
      expect(result.current).toBe("viewer");
      vi.useFakeTimers();
      setState(() => ({ shelf: ["Overwrite"] }));
      await vi.advanceTimersByTimeAsync(700);
      expect(db.rpc.mock.calls.filter((c) => (c as unknown[])[0] === "save_bar_state")).toEqual([]);
    } finally {
      db.fail = false;
      resetBar();
    }
  });
});