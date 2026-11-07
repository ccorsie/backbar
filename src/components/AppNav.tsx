import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Menu as MenuIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NotificationBell } from "@/components/NotificationBell";
import { supabase } from "@/integrations/supabase/client";
import { navSections, venueChipLabel } from "@/lib/nav";
import type { Role } from "@/lib/permissions";
import { useAccess, useVenue } from "@/lib/store";

const linkClass = "inline-flex items-center gap-1 whitespace-nowrap rounded-full px-3 py-1.5 text-sm text-muted-foreground transition hover:text-foreground";
const activeClass = "bg-primary/15 text-primary";
const isHere = (path: string, to: string) => path === to || path.startsWith(`${to}/`);

/** True when the full row of sections doesn't fit in `slot`. `row` is an invisible copy, so its width
 *  doesn't change with the mode and the bar can't flip back and forth. Admin and staff have
 *  different sections, so this measures them rather than using a fixed screen size. */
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

export function AppNav({ role }: { role: Role }) {
  const access = useAccess();
  const venue = useVenue();
  const nav = useNavigate();
  const qc = useQueryClient();
  const path = useRouterState({ select: (r) => r.location.pathname });
  const { slot, row, narrow } = useTooNarrow();
  const sections = navSections(role);
  const current = sections.flatMap((s) => s.links).find((l) => isHere(path, l.to))?.label ?? "Menu";
  const venueLabel = venueChipLabel(venue?.name, role);
  const signOut = async () => {
    await qc.cancelQueries(); qc.clear();
    await supabase.auth.signOut();
    nav({ to: "/auth", replace: true });
  };
  return (
    <header className="no-print sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-[96rem] items-center gap-6 px-5 py-3">
        <Link to="/home" className="font-display text-2xl text-primary shrink-0">Back Bar</Link>
        <div ref={slot} className="relative min-w-0 flex-1">
          <div aria-hidden className="invisible absolute inset-x-0 top-0 h-0 overflow-hidden">
            <div ref={row} className="flex w-max gap-1">{sections.map((s) => <span key={s.label} className={linkClass}>{s.label}{s.links.length > 1 && <ChevronDown className="h-3.5 w-3.5" />}</span>)}</div>
          </div>
          {narrow ? (
            <DropdownMenu>
              <DropdownMenuTrigger className="btn-ghost max-w-full" aria-label={`Menu, current page ${current}`}>
                <MenuIcon className="h-4 w-4 shrink-0" /><span className="truncate">{current}</span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-[75vh] overflow-y-auto">
                {access === "viewer" && <DropdownMenuLabel className="md:hidden">{venueLabel}</DropdownMenuLabel>}
                {sections.map((s, i) => (
                  <div key={s.label}>
                    {i > 0 && <DropdownMenuSeparator />}
                    {s.links.length > 1 && <DropdownMenuLabel>{s.label}</DropdownMenuLabel>}
                    {s.links.map((l) => (
                      <DropdownMenuItem key={l.to} asChild>
                        <Link to={l.to} className="cursor-pointer" activeProps={{ className: "text-primary" }}>{l.label}</Link>
                      </DropdownMenuItem>
                    ))}
                  </div>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <nav className="flex gap-1">
              {sections.map((s) => {
                const active = s.links.some((l) => isHere(path, l.to));
                const [l] = s.links;
                if (l && s.links.length === 1) {
                  return <Link key={s.label} to={l.to} activeOptions={{ exact: false }} className={linkClass} activeProps={{ className: activeClass }}>{l.label}</Link>;
                }
                return (
                  <DropdownMenu key={s.label}>
                    <DropdownMenuTrigger className={`${linkClass} ${active ? activeClass : ""}`}>{s.label}<ChevronDown className="h-3.5 w-3.5" /></DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="max-h-[75vh] overflow-y-auto">
                      {s.links.map((l) => (
                        <DropdownMenuItem key={l.to} asChild>
                          <Link to={l.to} className="cursor-pointer" activeProps={{ className: "text-primary" }}>{l.label}</Link>
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
              })}
            </nav>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {access === "viewer" && <span className="chip hidden md:inline-flex">{venueLabel}</span>}
          <NotificationBell role={role} />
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
