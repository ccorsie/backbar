import { describe, expect, it } from "vitest";
import { navSections, venueChipLabel } from "@/lib/nav";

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
    expect(navSections("admin")[2]!.links.map((l) => l.to)).toEqual(["/stock", "/shopping", "/requests"]);
  });
  const paths = (role: Parameters<typeof navSections>[0]) => navSections(role).map((s) => s.links.map((l) => l.to));
  const staffPaths = ["/cocktails", "/wines", "/ingredients", "/calculators"];
  it("venue_manager links go to the expected paths", () => {
    expect(paths("venue_manager")).toEqual([["/home"], staffPaths, ["/stock", "/basket", "/requests"], ["/users"]]);
  });
  it("supervisor and bartender links go to the expected paths", () => {
    for (const r of ["supervisor", "bartender"] as const) expect(paths(r)).toEqual([["/home"], staffPaths, ["/stock", "/basket", "/requests"]]);
  });
  it("viewer links go to the expected paths, with no way to the basket", () => {
    expect(paths("viewer")).toEqual([["/home"], staffPaths, ["/stock", "/requests"]]);
  });
});

describe("venueChipLabel", () => {
  it("shows the venue and the role", () => {
    expect(venueChipLabel("Test One", "bartender")).toBe("Test One · Bartender");
    expect(venueChipLabel("Test One", "venue_manager")).toBe("Test One · Venue Manager");
    expect(venueChipLabel("Test One", "viewer")).toBe("Test One · Viewer");
  });
  it("says so when there is no venue", () => {
    expect(venueChipLabel(null, "supervisor")).toBe("No venue · Supervisor");
  });
});
