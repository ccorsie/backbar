import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";
import { supabase } from "@/integrations/supabase/client";
import { AppNav } from "@/components/AppNav";
import { loadBar, useAccess } from "@/lib/store";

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

  useEffect(() => {
    loadBar(isAdmin);
    // Venue accounts can't read the full bar; refresh their menu slice when they return to the tab.
    if (isAdmin) return;
    const onFocus = () => { if (document.visibilityState === "visible") loadBar(false); };
    document.addEventListener("visibilitychange", onFocus);
    return () => document.removeEventListener("visibilitychange", onFocus);
  }, [isAdmin]);

  return (
    <>
      <AppNav />
      {access === "loading" ? <p className="p-10 text-center text-muted-foreground">Opening the bar…</p> : <Outlet />}
    </>
  );
}
