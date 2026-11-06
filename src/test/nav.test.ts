import { describe, expect, it } from "vitest";
import { navSections, venueChipLabel } from "@/lib/nav";

const shape = (role: Parameters<typeof navSections>[0]) => navSections(role).map((s) => [s.label, s.links.map((l) => l.label)]);
const staffBar = ["Our menu", "Wines", "Ingredients", "Calculators"];
const purchasing = ["Purchasing", ["Orders", "Suppliers"]];
const compliance = ["Compliance", ["Checks"]];
const headOffice = ["Compliance", ["Checks", "Templates"]];

describe("navSections", () => {
  it("admin", () => {
    expect(shape("admin")).toEqual([
      ["Home", ["Home"]],
      ["Bar", ["Cocktails", "Wines", "Ingredients", "Collections", "Planner", "Price list", "Calculators"]],
      ["Stock & orders", ["Stock", "Shopping", "Basket", "Venue requests"]],
      purchasing,
      headOffice,
      ["Admin", ["Venues", "Accounts", "Import / Export"]],
    ]);
  });
  it("venue_manager", () => {
    expect(shape("venue_manager")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Basket", "Requests"]], purchasing, compliance, ["Admin", ["Accounts"]]]);
  });
  it("supervisor has Purchasing and no Admin section", () => {
    expect(shape("supervisor")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Basket", "Requests"]], purchasing, compliance]);
  });
  it("bartender has neither Purchasing nor Admin", () => {
    expect(shape("bartender")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Basket", "Requests"]], compliance]);
  });
  it("viewer has no Basket and no Purchasing", () => {
    expect(shape("viewer")).toEqual([["Home", ["Home"]], ["Bar", staffBar], ["Stock & orders", ["Stock", "Requests"]], compliance]);
  });
  it("user_admin edits recipes and accounts, and has stock, the basket, requests and purchasing, with no ingredients, price list or venues", () => {
    expect(shape("user_admin")).toEqual([
      ["Home", ["Home"]],
      ["Bar", ["Cocktails", "Wines", "Collections"]],
      ["Stock & orders", ["Stock", "Basket", "Venue requests"]],
      purchasing,
      headOffice,
      ["Admin", ["Accounts", "Import / Export"]],
    ]);
    const to = navSections("user_admin").flatMap((s) => s.links.map((l) => l.to));
    for (const p of ["/ingredients", "/venues", "/menu", "/planner", "/shopping", "/calculators"]) expect(to).not.toContain(p);
  });
  it("only Supervisor and above get a link to orders or suppliers", () => {
    const reaches = (role: Parameters<typeof navSections>[0]) => navSections(role).some((s) => s.links.some((l) => l.to === "/orders" || l.to === "/suppliers"));
    expect((["admin", "user_admin", "venue_manager", "supervisor", "bartender", "viewer"] as const).filter(reaches)).toEqual(["admin", "user_admin", "venue_manager", "supervisor"]);
  });
  it("links go to the expected paths", () => {
    expect(navSections("admin")[2]!.links.map((l) => l.to)).toEqual(["/stock", "/shopping", "/basket", "/requests"]);
    expect(navSections("admin")[3]!.links.map((l) => l.to)).toEqual(["/orders", "/suppliers"]);
  });
  const paths = (role: Parameters<typeof navSections>[0]) => navSections(role).map((s) => s.links.map((l) => l.to));
  const staffPaths = ["/cocktails", "/wines", "/ingredients", "/calculators"];
  it("venue_manager links go to the expected paths", () => {
    expect(paths("venue_manager")).toEqual([["/home"], staffPaths, ["/stock", "/basket", "/requests"], ["/orders", "/suppliers"], ["/compliance"], ["/users"]]);
  });
  it("supervisor and bartender links go to the expected paths", () => {
    expect(paths("supervisor")).toEqual([["/home"], staffPaths, ["/stock", "/basket", "/requests"], ["/orders", "/suppliers"], ["/compliance"]]);
    expect(paths("bartender")).toEqual([["/home"], staffPaths, ["/stock", "/basket", "/requests"], ["/compliance"]]);
  });
  it("viewer links go to the expected paths, with no way to the basket", () => {
    expect(paths("viewer")).toEqual([["/home"], staffPaths, ["/stock", "/requests"], ["/compliance"]]);
  });
  it("Compliance is its own section for every role; templates only for head office", () => {
    const to = (role: Parameters<typeof navSections>[0]) => navSections(role).find((s) => s.label === "Compliance")?.links.map((l) => l.to);
    expect(to("admin")).toEqual(["/compliance", "/compliance/templates"]);
    expect(to("user_admin")).toEqual(["/compliance", "/compliance/templates"]);
    for (const r of ["venue_manager", "supervisor", "bartender", "viewer"] as const) expect(to(r)).toEqual(["/compliance"]);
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
    expect(venueChipLabel(null, "user_admin")).toBe("No venue · User Admin");
  });
});
