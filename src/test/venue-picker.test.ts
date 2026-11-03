import { describe, expect, it } from "vitest";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { filterPicker, pickerGroups, scopeLabel, venueRowsOf } from "@/lib/venue-picker";
import { can } from "@/lib/permissions";

const A = "11111111-1111-4111-8111-111111111111", B = "22222222-2222-4222-8222-222222222222", V1 = "33333333-3333-4333-8333-333333333333", V2 = "44444444-4444-4444-8444-444444444444", V3 = "55555555-5555-4555-8555-555555555555";
const orgs = [{ id: B, name: "Somewhere" }, { id: A, name: "Six by Nico" }];
const venues = [{ id: V2, name: "Six by Nico Leeds", organisationId: A }, { id: V1, name: "Six by Nico Aberdeen", organisationId: A }, { id: V3, name: "Somewhere Bar", organisationId: B }, { id: "x", name: "No brand", organisationId: null }];

describe("scope round trips", () => {
  it.each<VenueScope>([{ kind: "all" }, { kind: "org", id: A }, { kind: "venue", id: V1 }])("%j survives scopeParam then parseScope", (s) => {
    expect(parseScope(scopeParam(s))).toEqual(s);
  });
  it("an old bare venue id still means that venue", () => expect(parseScope(V1)).toEqual({ kind: "venue", id: V1 }));
  it("anything unreadable means all", () => expect(parseScope("org:nope")).toEqual({ kind: "all" }));
});

describe("pickerGroups", () => {
  it("groups venues under their brand, brands and venues in name order, and drops venues with no brand", () => {
    const g = pickerGroups(orgs, venues);
    expect(g.map((x) => x.org.name)).toEqual(["Six by Nico", "Somewhere"]);
    expect(g[0]!.venues.map((v) => v.name)).toEqual(["Six by Nico Aberdeen", "Six by Nico Leeds"]);
  });
});

describe("filterPicker (what typing in the dropdown does)", () => {
  const groups = pickerGroups(orgs, venues);
  it("shows everything for no text", () => {
    const f = filterPicker(groups, "  ");
    expect(f.showAll).toBe(true);
    expect(f.groups.map((x) => x.venues.length)).toEqual([2, 1]);
  });
  it("matches venue names ignoring case and spacing", () => {
    const f = filterPicker(groups, "  LEEDS ");
    expect(f.showAll).toBe(false);
    expect(f.groups).toHaveLength(1);
    expect(f.groups[0]!.venues.map((v) => v.id)).toEqual([V2]);
    expect(f.groups[0]!.showOrg).toBe(false);
  });
  it("a brand match keeps the brand option and all its venues", () => {
    const f = filterPicker(groups, "somewhere");
    expect(f.groups).toHaveLength(1);
    expect(f.groups[0]!.showOrg).toBe(true);
    expect(f.groups[0]!.venues.map((v) => v.id)).toEqual([V3]);
  });
  it("finds All Venues by typing all", () => expect(filterPicker(groups, "all").showAll).toBe(true));
  it("nothing matches nothing", () => {
    const f = filterPicker(groups, "zzz");
    expect(f.showAll).toBe(false);
    expect(f.groups).toEqual([]);
  });
});

describe("scopeLabel", () => {
  it("names each scope, and falls back plainly for an unknown id", () => {
    expect(scopeLabel({ kind: "all" }, orgs, venues)).toBe("All Venues");
    expect(scopeLabel({ kind: "org", id: A }, orgs, venues)).toBe("All Six by Nico");
    expect(scopeLabel({ kind: "venue", id: V1 }, orgs, venues)).toBe("Six by Nico Aberdeen");
    expect(scopeLabel({ kind: "venue", id: "gone" }, orgs, venues)).toBe("Unknown venue");
  });
});

describe("venueRowsOf", () => {
  it("summarises each venue separately, so Not counted and 0 stay apart", () => {
    const row = (venueId: string, venueName: string, qty: number | null) => ({ id: venueId + qty, venueId, venueName, organisationId: A, organisationName: "Six by Nico", ingredientId: "i", name: "Gin", category: null, product: null, unit: "bottle", qty, minQty: null });
    const out = venueRowsOf([row(V1, "Aberdeen", 0), row(V1, "Aberdeen", 4), row(V2, "Leeds", null)]);
    expect(out.map((v) => v.venueName)).toEqual(["Aberdeen", "Leeds"]);
    expect(out[0]!.totals).toMatchObject({ items: 2, counted: 2, outOfStock: 1, notCounted: 0 });
    expect(out[1]!.totals).toMatchObject({ items: 1, counted: 0, notCounted: 1, outOfStock: 0 });
  });
});

describe("stock permissions", () => {
  it("quantities, minimums and approval: Super Admin, Venue Manager, Supervisor only", () => {
    for (const a of ["editStock", "reviewRequests"] as const) {
      expect(["admin", "venue_manager", "supervisor", "bartender", "viewer"].map((r) => can(r as never, a))).toEqual([true, true, true, false, false]);
    }
  });
});
