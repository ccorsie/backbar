import { describe, expect, it } from "vitest";
import { addLine } from "@/lib/basket";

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
