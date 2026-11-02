import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { Menu as MenuIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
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

const adminLinks = [
  ...links,
  { to: "/venues", label: "Venues" },
  { to: "/requests", label: "Venue requests" },
  { to: "/users", label: "Accounts" },
] as const;

const linkClass = "whitespace-nowrap rounded-full px-3 py-1.5 text-sm text-muted-foreground transition hover:text-foreground";

/** True when the full row of links doesn't fit in `slot`. `row` is an invisible copy, so its width
 *  doesn't change with the mode and the bar can't flip back and forth. Admin and staff have
 *  different links, so this measures them rather than using a fixed screen size. */
function useTooNarrow() {
  const slot = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const a = slot.current, b = row.current;
    if (!a || !b) return;
    const check = () => setNarrow(b.offsetWidth > a.clientWidth);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(check);
    watch.observe(a);
    watch.observe(b); // the row changes size when fonts load or the signed-in role is known
    return () => watch.disconnect();
  }, []);
  return { slot, row, narrow };
}

export function AppNav() {
  const access = useAccess();
  const venue = useVenue();
  const nav = useNavigate();
  const qc = useQueryClient();
  const path = useRouterState({ select: (r) => r.location.pathname });
  const { slot, row, narrow } = useTooNarrow();
  const items = access === "viewer" ? venueLinks : access === "admin" ? adminLinks : links;
  const current = items.find((l) => path === l.to || path.startsWith(`${l.to}/`))?.label ?? "Menu";
  const venueLabel = `${venue ? venue.name : "No venue"} · Read-only`;
  const signOut = async () => {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    nav({ to: "/auth", replace: true });
  };
  return (
    <header className="no-print sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-[96rem] items-center gap-6 px-5 py-3">
        <Link to="/cocktails" className="font-display text-2xl text-primary shrink-0">Back Bar</Link>
        <div ref={slot} className="relative min-w-0 flex-1">
          <div aria-hidden className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
            <div ref={row} className="flex w-max gap-1">{items.map((l) => <span key={l.to} className={linkClass}>{l.label}</span>)}</div>
          </div>
          {narrow ? (
            <DropdownMenu>
              <DropdownMenuTrigger className="btn-ghost max-w-full" aria-label={`Menu, current page ${current}`}>
                <MenuIcon className="h-4 w-4 shrink-0" /><span className="truncate">{current}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-[75vh] overflow-y-auto">
                {access === "viewer" && <DropdownMenuLabel className="md:hidden">{venueLabel}</DropdownMenuLabel>}
                {items.map((l) => (
                  <DropdownMenuItem key={l.to} asChild>
                    <Link to={l.to} className="cursor-pointer" activeProps={{ className: "text-primary" }}>{l.label}</Link>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <nav className="flex gap-1">
              {items.map((l) => (
                <Link key={l.to} to={l.to} activeOptions={{ exact: false }} className={linkClass} activeProps={{ className: "bg-primary/15 text-primary" }}>
                  {l.label}
                </Link>
              ))}
            </nav>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {access === "viewer" && <span className="chip hidden md:inline-flex">{venueLabel}</span>}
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
