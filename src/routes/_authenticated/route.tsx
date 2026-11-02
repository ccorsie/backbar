import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { AppNav } from "@/components/AppNav";
import { hasPendingSave, loadBar, useAccess } from "@/lib/store";
import { onBarChange } from "@/lib/live";

export const Route = createFileRoute("/_authenticated")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    const { data: isAdmin } = await supabase.rpc("has_role", { _user_id: data.user.id, _role: "admin" });
    return { user: data.user, isAdmin: !!isAdmin };
  },
  component: Layout,
});

function Layout() {
  const { isAdmin } = Route.useRouteContext();
  const access = useAccess();
  const qc = useQueryClient();

  useEffect(() => {
    loadBar(isAdmin);
    // Live updates: when any screen saves, every other open screen re-reads what it may see.
    // An admin's own unsaved edit is never overwritten by a reload.
    const refresh = () => {
      qc.invalidateQueries({ queryKey: ["venue_requests"] });
      qc.invalidateQueries({ queryKey: ["venues"] });
      qc.invalidateQueries({ queryKey: ["venue_members"] });
      if (isAdmin && hasPendingSave()) return;
      loadBar(isAdmin);
    };
    const stop = onBarChange(refresh);
    // Fallbacks if a live ping is missed: on returning to the tab, and every minute while visible.
    const visible = () => document.visibilityState === "visible";
    const onFocus = () => { if (visible()) refresh(); };
    document.addEventListener("visibilitychange", onFocus);
    const timer = setInterval(() => { if (visible()) refresh(); }, 60_000);
    return () => { stop(); document.removeEventListener("visibilitychange", onFocus); clearInterval(timer); };
  }, [isAdmin, qc]);

  return (
    <>
      <AppNav />
      {access === "loading" ? <p className="p-10 text-center text-muted-foreground">Opening the bar…</p> : <Outlet />}
    </>
  );
}
