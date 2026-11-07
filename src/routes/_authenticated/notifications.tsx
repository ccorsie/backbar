import { createFileRoute } from "@tanstack/react-router";
import { PageTitle } from "@/components/AppNav";
import { AlertGroups, useNotifications } from "@/components/NotificationBell";
import { usePickerData, VenuePicker } from "@/components/VenuePicker";
import { meta } from "@/lib/meta";
import { parseScope, scopeParam, type VenueScope } from "@/lib/inventory";
import { can } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated/notifications")({
  head: () => meta("Notifications", "Checks, stock, orders and requests that need attention."),
  // The venue filter, as Stock: all, org:<id> or venue:<id>. Only head office can choose; staff always get their own venue.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Notifications,
});

function Notifications() {
  const { role } = Route.useRouteContext();
  const allowed = can(role, "seeNotifications");
  const headOffice = can(role, "anyVenue");
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { q: pickerQ, orgs, venues } = usePickerData(headOffice);
  const scope: VenueScope = headOffice ? parseScope(search.venue) : { kind: "all" };
  const venueId = scope.kind === "venue" ? scope.id : undefined;
  const q = useNotifications(venueId, allowed);
  if (!allowed) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Notifications aren't available for your account.</p></main>;
  const orgVenues = scope.kind === "org" ? new Set(venues.filter((v) => v.organisationId === scope.id).map((v) => v.id)) : null;
  const alerts = (q.data?.alerts ?? []).filter((a) => !orgVenues || orgVenues.has(a.venueId));
  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-5 sm:py-10">
      <PageTitle title="Notifications" sub="What needs attention">
        {headOffice && <VenuePicker value={scope} onChange={(s) => void navigate({ search: { venue: scopeParam(s) } })} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
      </PageTitle>
      {q.isLoading ? <p className="panel text-muted-foreground">Loading alerts…</p>
        : q.isError ? <p className="panel text-destructive">Couldn't load alerts. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>
        : (
          <>
            {q.data?.partial && <p className="panel mb-4 text-muted-foreground">Some alerts couldn't load.</p>}
            {alerts.length === 0 ? <p className="panel text-muted-foreground">No alerts</p> : <div className="panel"><AlertGroups alerts={alerts} showVenue={headOffice} /></div>}
          </>
        )}
    </main>
  );
}
