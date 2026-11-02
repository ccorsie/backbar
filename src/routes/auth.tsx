import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { meta } from "@/lib/meta";

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => meta("Sign in", "Sign in to your bar."),
  component: Auth,
});

function Auth() {
  const nav = useNavigate();
  const go = () => nav({ to: "/cocktails" });
  const [adminExists, setAdminExists] = useState<boolean | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => { if (data.user) go(); });
    supabase.rpc("admin_exists").then(({ data }) => setAdminExists(!!data));
  }, [nav]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setMsg("");
    if (adminExists === false) {
      const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/cocktails" } });
      if (error) setMsg(error.message);
      else if (!data.session) setMsg("Check your email to confirm your admin account, then sign in.");
      else go();
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setMsg(error.message); else go();
    }
    setBusy(false);
  };

  const setup = adminExists === false;
  return (
    <main className="flex min-h-screen items-center justify-center px-5">
      <form onSubmit={submit} className="panel w-full max-w-sm space-y-4">
        <div>
          <p className="label text-primary">Back Bar</p>
          <h1 className="font-display text-4xl">{setup ? "Create the admin account" : "Sign in"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">{setup ? "This first account controls the bar. Everyone else gets read-only accounts from you." : "Accounts are created by the bar admin."}</p>
        </div>
        <input className="field w-full" type="email" required placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        <input className="field w-full" type="password" required minLength={6} placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} />
        <button className="btn w-full" disabled={busy || adminExists === null}>{setup ? "Create admin account" : "Sign in"}</button>
        {msg && <p className="text-sm text-primary">{msg}</p>}
      </form>
    </main>
  );
}
