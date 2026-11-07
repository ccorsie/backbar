import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { usePickerData } from "@/components/VenuePicker";
import { parseScope } from "@/lib/inventory";
import { can, type Role } from "@/lib/permissions";
import { normalize, type State } from "@/lib/store";
import { getVenueBar } from "@/lib/venues.functions";

/** Head office's "View as venue" on Cocktails and Wines: the chosen venue's bar exactly as its staff see it, worked out on the server (getVenueBar with the venue,
 *  head office only). The choice lives in the `venue` search param (venue:<id>); none means the whole bar. Everyone else gets nothing here. */
export function useViewAsVenue(role: Role, param: string | undefined) {
  const headOffice = can(role, "anyVenue");
  const { venues: all } = usePickerData(headOffice);
  // An inactive venue's staff see nothing (my_venue_id is null for them), so it isn't offered.
  const venues = all.filter((v) => v.active !== false);
  const scope = parseScope(param);
  const venueId = headOffice && scope.kind === "venue" ? scope.id : null;
  const barFn = useServerFn(getVenueBar);
  const q = useQuery({ queryKey: ["venueView", venueId], enabled: !!venueId, queryFn: () => barFn({ data: { venueId: venueId! } }) });
  const state: State | null = venueId && q.data?.state ? normalize(q.data.state) : null;
  const venueName = q.data?.venue?.name ?? venues.find((v) => v.id === venueId)?.name ?? "";
  return { headOffice, venues, venueId, state, venueName, q };
}

/** The dropdown and, while viewing as a venue, what it shows. */
export function ViewAsVenue({ view, onChange, what }: { view: ReturnType<typeof useViewAsVenue>; onChange: (venue: string | undefined) => void; what: string }) {
  if (!view.headOffice) return null;
  return (
    <div className="mb-6">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span className="label">View as venue</span>
        <select className="field" aria-label="View as venue" value={view.venueId ?? ""} onChange={(e) => onChange(e.target.value ? `venue:${e.target.value}` : undefined)}>
          <option value="">Whole bar (head office)</option>
          {[...view.venues].sort((a, b) => a.name.localeCompare(b.name)).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
      </label>
      {view.venueId && view.q.isLoading && <p className="mt-2 text-sm text-muted-foreground">Loading {view.venueName || "the venue"}…</p>}
      {view.venueId && view.q.isError && <p className="mt-2 text-sm text-destructive">Couldn't load this venue. {(view.q.error as Error).message} <button className="underline" onClick={() => void view.q.refetch()}>Try again</button></p>}
      {view.state && <p className="panel mt-3 text-primary">Viewing as {view.venueName}: exactly the {what} its staff see. Editing is off while viewing; choose Whole bar to edit.</p>}
    </div>
  );
}
