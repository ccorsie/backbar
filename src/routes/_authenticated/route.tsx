import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppNav } from "@/components/AppNav";
import { hasPendingSave, loadBar, useAccess } from "@/lib/store";
import { onBarChange } from "@/lib/live";
import { myRole } from "@/lib/venue";
import { can, hasFullAccess } from "@/lib/permissions";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    const role = await myRole(supabase);
    // isAdmin: full access (Super Admin, User Admin). Account rules on the Users page check the Super Admin itself.
    return { user: data.user, role, isAdmin: hasFullAccess(role) };
  },
  component: Layout,
});

function Layout() {
  const { role } = Route.useRouteContext();
  const access = useAccess();
  const qc = useQueryClient();
  // Keyed on what the role may do: Super Admin and User Admin edit the shared bar; a User Admin's comes without prices.
  const edit = can(role, "editRecipes");
  const priceFree = !can(role, "seeCosts");

  useEffect(() => {
    loadBar(edit, { priceFree });
    // Live updates: when any screen saves, every other open screen re-reads what it may see.
    // An admin's own unsaved edit is never overwritten by a reload.
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ["venue_requests"] });
      qc.invalidateQueries({ queryKey: ["venues"] });
      qc.invalidateQueries({ queryKey: ["venue_members"] });
      // Stock and Ingredients read the same inventory records: a count, removal or restore elsewhere shows on both.
      qc.invalidateQueries({ queryKey: ["inventory"] });
      if (edit && hasPendingSave()) return;
      loadBar(edit, { priceFree });
    };
    const stop = onBarChange(refresh);
    // Fallbacks if a live ping is missed: on returning to the tab, and every minute while visible.
    const visible = () => document.visibilityState === "visible";
    const onFocus = () => { if (visible()) refresh(); };
    document.addEventListener("visibilitychange", onFocus);
    const timer = setInterval(() => { if (visible()) refresh(); }, 60_000);
    return () => { stop(); document.removeEventListener("visibilitychange", onFocus); clearInterval(timer); };
  }, [edit, priceFree, qc]);

  return (
    <>
      <AppNav role={role} />
      {access === "loading" ? <p className="p-10 text-center text-muted-foreground">Opening the bar…</p> : <Outlet />}
    </>
  );
}
