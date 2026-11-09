import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { meta } from "@/lib/meta";
import { requestPasswordReset } from "@/lib/users.functions";

export const Route = createFileRoute("/auth")({
  ssr: false,
  head: () => meta("Sign in", "Sign in to your bar."),
  component: Auth,
});

/** Shown after any reset request, whatever happened, so the page never reveals whether an email has an account. */
export const RESET_SENT = "If that email has an account, a link to reset its password is on its way. It works once and expires soon.";

function Auth() {
  const nav = useNavigate();
  const go = () => nav({ to: "/home" });
  const sendReset = useServerFn(requestPasswordReset);
  const [adminExists, setAdminExists] = useState<boolean | null>(null);
  const [forgot, setForgot] = useState(false);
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
    if (forgot) {
      // Same message on success or failure; only an invalid email address is reported, which reveals nothing about accounts.
      try { await sendReset({ data: { email: email.trim(), origin: window.location.origin } }); setMsg(RESET_SENT); }
      catch (err) { setMsg((err as Error).message === "Enter a valid email." ? "Enter a valid email." : RESET_SENT); }
    } else if (adminExists === false) {
      const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: window.location.origin + "/home" } });
      if (error) setMsg(error.message);
      else if (!data.session) setMsg("Check your email to confirm your admin account, then sign in.");
      else go();
    } else {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setMsg(error.message); else go();
    }
    setBusy(false);
  };

  const switchTo = (f: boolean) => { setForgot(f); setMsg(""); setPassword(""); };
  const setup = adminExists === false;
  return (
    <main className="flex min-h-screen items-center justify-center px-5">
      <form onSubmit={submit} className="panel w-full max-w-sm space-y-4">
        <div>
          <p className="label text-primary">Back Bar</p>
          <h1 className="font-display text-4xl">{setup ? "Create the admin account" : forgot ? "Reset your password" : "Sign in"}</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {setup ? "This first account controls the bar. Everyone else gets read-only accounts from you." : forgot ? "Enter your email and we'll send you a link to choose a new password." : "Accounts are created by the bar admin."}
          </p>
        </div>
        <input className="field w-full" type="email" required placeholder="Email" aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        {!forgot && <input className="field w-full" type="password" required minLength={6} placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} />}
        <button className="btn w-full" disabled={busy || adminExists === null}>{forgot ? (busy ? "Sending…" : "Send reset link") : setup ? "Create admin account" : "Sign in"}</button>
        {!setup && adminExists !== null && (
          <button type="button" className="text-sm text-muted-foreground underline" onClick={() => switchTo(!forgot)}>
            {forgot ? "Back to sign in" : "Forgot password?"}
          </button>
        )}
        {msg && <p className="text-sm text-primary" role="status">{msg}</p>}
      </form>
    </main>
  );
}
