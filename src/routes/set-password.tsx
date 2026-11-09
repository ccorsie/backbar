import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { meta } from "@/lib/meta";

export const Route = createFileRoute("/set-password")({
  ssr: false,
  head: () => meta("Choose your password", "Finish setting up your Back Bar account."),
  component: SetPassword,
});

function SetPassword() {
  const nav = useNavigate();
  const [ready, setReady] = useState<boolean | null>(null);
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { if (s) setReady(true); });
    supabase.auth.getSession().then(({ data }) => setReady((r) => r || !!data.session || (window.location.hash.includes("access_token") ? null : false)));
    return () => sub.subscription.unsubscribe();
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg("");
    const { error } = await supabase.auth.updateUser({ password });
    setBusy(false);
    if (error) setMsg(error.message); else nav({ to: "/home" });
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-5">
      <form onSubmit={submit} className="panel w-full max-w-sm space-y-4">
        <p className="label text-primary">Back Bar</p>
        <h1 className="font-display text-3xl">Choose your password</h1>
        {ready === false ? (
          <p className="text-sm text-muted-foreground">This link has expired or was already used. Use "Forgot password?" on the sign-in page for a new one, or ask the bar admin to send a new invite.</p>
        ) : (
          <>
            <input className="field w-full" type="password" required minLength={6} placeholder="New password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            <button className="btn w-full" disabled={busy || !ready}>{ready ? "Save and open the bar" : "Checking your link…"}</button>
          </>
        )}
        {msg && <p className="text-sm text-primary">{msg}</p>}
      </form>
    </main>
  );
}
