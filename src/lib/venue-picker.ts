import { normName, summarise, type OverviewRow, type OverviewTotals, type VenueScope } from "./inventory";

// Pure helpers behind the venue dropdown and the Stock overview. No database, no browser.

export type PickerOrg = { id: string; name: string };
export type PickerVenue = { id: string; name: string; organisationId: string | null; active?: boolean | undefined };
export type PickerGroup = { org: PickerOrg; venues: PickerVenue[] };

/** Brands in name order, each with its venues in name order. A venue with no brand can't be scoped to, so it is left out. */
export function pickerGroups(orgs: readonly PickerOrg[], venues: readonly PickerVenue[]): PickerGroup[] {
  return [...orgs].sort((a, b) => a.name.localeCompare(b.name)).map((org) => ({ org, venues: venues.filter((v) => v.organisationId === org.id).sort((a, b) => a.name.localeCompare(b.name)) }));
}

export type PickerFiltered = { showAll: boolean; groups: (PickerGroup & { showOrg: boolean })[] };

/** What the dropdown lists for the typed text (ignoring case and spacing). A brand that matches keeps its "all" option and every venue; otherwise only matching venues show, under their brand. */
export function filterPicker(groups: readonly PickerGroup[], text: string): PickerFiltered {
  const t = normName(text);
  if (!t) return { showAll: true, groups: groups.map((g) => ({ ...g, showOrg: true })) };
  const out: PickerFiltered["groups"] = [];
  for (const g of groups) {
    const brand = normName(g.org.name).includes(t);
    const venues = brand ? g.venues : g.venues.filter((v) => normName(v.name).includes(t));
    if (brand || venues.length) out.push({ org: g.org, venues, showOrg: brand });
  }
  return { showAll: normName("All Venues").includes(t), groups: out };
}

/** The dropdown button's text. */
export function scopeLabel(scope: VenueScope, orgs: readonly PickerOrg[], venues: readonly PickerVenue[]): string {
  if (scope.kind === "all") return "All Venues";
  if (scope.kind === "org") { const o = orgs.find((x) => x.id === scope.id); return o ? `All ${o.name}` : "Unknown brand"; }
  return venues.find((v) => v.id === scope.id)?.name ?? "Unknown venue";
}

export type VenueSummary = { venueId: string; venueName: string; organisationId: string; organisationName: string; totals: OverviewTotals };

/** One summary per venue, in name order. Each is summed on its own, so one venue's Not counted never turns into another's 0. */
export function venueRowsOf(rows: readonly OverviewRow[]): VenueSummary[] {
  const by = new Map<string, OverviewRow[]>();
  for (const r of rows) by.set(r.venueId, [...(by.get(r.venueId) ?? []), r]);
  return [...by.values()].map((g) => ({ venueId: g[0]!.venueId, venueName: g[0]!.venueName, organisationId: g[0]!.organisationId, organisationName: g[0]!.organisationName, totals: summarise(g) })).sort((a, b) => a.venueName.localeCompare(b.venueName));
}
