import { Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAccess, useVenue } from "@/lib/store";

const venueLinks = [
  { to: "/cocktails", label: "Our menu" },
  { to: "/wines", label: "Wines" },
  { to: "/ingredients", label: "Ingredients" },
  { to: "/stock", label: "Stock" },
  { to: "/calculators", label: "Calculators" },
  { to: "/basket", label: "Basket" },
  { to: "/requests", label: "Requests" },
] as const;
const links = [
  { to: "/cocktails", label: "Cocktails" },
  { to: "/wines", label: "Wines" },
  { to: "/ingredients", label: "Ingredients" },
  { to: "/stock", label: "Stock" },
  { to: "/collections", label: "Collections" },
  { to: "/shopping", label: "Shopping" },
  { to: "/planner", label: "Planner" },
  { to: "/menu", label: "Price list" },
  { to: "/calculators", label: "Calculators" },
  { to: "/data", label: "Import / Export" },
] as const;

export function AppNav() {
  const access = useAccess();
  const venue = useVenue();
  const nav = useNavigate();
  const qc = useQueryClient();
  const signOut = async () => {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    nav({ to: "/auth", replace: true });
  };
  return (
    <header className="no-print sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center gap-6 px-5 py-3">
        <Link to="/cocktails" className="font-display text-2xl text-primary shrink-0">Back Bar</Link>
        <nav className="flex gap-1 overflow-x-auto">
          {(access === "viewer" ? venueLinks : links).map((l) => (
            <Link key={l.to} to={l.to} activeOptions={{ exact: false }}
              className="whitespace-nowrap rounded-full px-3 py-1.5 text-sm text-muted-foreground transition hover:text-foreground"
              activeProps={{ className: "bg-primary/15 text-primary" }}>
              {l.label}
            </Link>
          ))}
          {access === "admin" && (
            <>
              {([["/venues", "Venues"], ["/requests", "Venue requests"], ["/users", "Accounts"]] as const).map(([to, label]) => (
                <Link key={to} to={to} className="whitespace-nowrap rounded-full px-3 py-1.5 text-sm text-muted-foreground transition hover:text-foreground" activeProps={{ className: "bg-primary/15 text-primary" }}>{label}</Link>
              ))}
            </>
          )}
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {access === "viewer" && <span className="chip">{venue ? venue.name : "No venue"} · Read-only</span>}
          <button onClick={signOut} className="text-sm text-muted-foreground hover:text-primary">Sign out</button>
        </div>
      </div>
    </header>
  );
}

export function PageTitle({ title, sub, children }: { title: string; sub?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-display text-4xl md:text-5xl">{title}</h1>
        {sub && <p className="mt-2 text-muted-foreground">{sub}</p>}
      </div>
      {children}
    </div>
  );
}
