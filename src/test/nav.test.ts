import { describe, expect, it } from "vitest";
import { navSections } from "@/lib/nav";

const shape = (role: Parameters<typeof navSections>[0]) => navSections(role).map((s) => [s.label, s.links.map((l) => l.label)]);
const staffBar = ["Our menu", "Wines", "Ingredients", "Calculators"];

describe("navSections", () => {
  it("admin", () => {
    expect(shape("admin")).toEqual([
      ["Home", ["Home"]],
      ["Bar", ["Cocktails", "Wines", "Ingredients", "Collections", "Planner", "Price list", "Calculators"]],
      ["Stock & orders", ["Stock", "Shopping", "Venue requests"]],
      ["Admin", ["Venues", "Accounts", "Import / Export"]],
    ]);
  });
  it("venue_manager", () => {
    expect(shape("venue_manager")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Basket", "Requests"]], ["Admin", ["Accounts"]]]);
  });
  it("supervisor and bartender have no Admin section", () => {
    for (const r of ["supervisor", "bartender"] as const) expect(shape(r)).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Basket", "Requests"]]]);
  });
  it("viewer has no Basket", () => {
    expect(shape("viewer")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Requests"]]]);
  });
  it("links go to the expected paths", () => {
    expect(navSections("admin")[3]!.links.map((l) => l.to)).toEqual(["/stock", "/shopping", "/requests"]);
  });
});
