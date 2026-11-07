import { describe, expect, it } from "vitest";
import { addLine, addToSavedBasket, basketKey } from "@/lib/basket";

describe("addLine", () => {
  it("adds a new line with quantity 1", () => {
    expect(addLine([], "ingredient", "Aperol")).toEqual([{ kind: "ingredient", id: "Aperol", qty: 1 }]);
  });
  it("adds one to a line already there, matching kind and id", () => {
    const lines = [{ kind: "ingredient" as const, id: "Aperol", qty: 2 }, { kind: "cocktail" as const, id: "Aperol", qty: 1 }];
    expect(addLine(lines, "ingredient", "Aperol")).toEqual([{ kind: "ingredient", id: "Aperol", qty: 3 }, { kind: "cocktail", id: "Aperol", qty: 1 }]);
  });
  it("never goes above 999", () => {
    expect(addLine([{ kind: "ingredient", id: "Aperol", qty: 999 }], "ingredient", "Aperol")[0]?.qty).toBe(999);
  });
});

describe("basketKey and addToSavedBasket", () => {
  it("keeps a staff member's basket under their own key, and head office's per venue", () => {
    expect(basketKey("u1")).toBe("backbar-basket-u1");
    expect(basketKey("u1", "v1")).toBe("backbar-basket-u1-v1");
  });
  it("adds to the chosen venue's basket only", () => {
    localStorage.clear();
    expect(addToSavedBasket("u1", "ingredient", "Gin", "v1")).toBe(1);
    expect(addToSavedBasket("u1", "ingredient", "Gin", "v1")).toBe(2);
    expect(addToSavedBasket("u1", "ingredient", "Gin", "v2")).toBe(1);
    expect(JSON.parse(localStorage.getItem("backbar-basket-u1-v1")!).lines).toEqual([{ kind: "ingredient", id: "Gin", qty: 2 }]);
    expect(localStorage.getItem("backbar-basket-u1")).toBeNull();
  });
});
