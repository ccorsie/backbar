import { createFileRoute } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { createViewer, deleteUser, listUsers } from "@/lib/users.functions";

export const Route = createFileRoute("/_authenticated/users")({
  head: () => meta("Accounts", "Create read-only accounts for your team."),
  component: Users,
});

function Users() {
  const { isAdmin, user } = Route.useRouteContext();
  const qc = useQueryClient();
  const list = useServerFn(listUsers);
  const create = useServerFn(createViewer);
  const del = useServerFn(deleteUser);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [invite, setInvite] = useState(true);
  const users = useQuery({ queryKey: ["users"], queryFn: () => list(), enabled: isAdmin });
  const add = useMutation({
    mutationFn: () => create({ data: { email: email.trim(), password: invite ? "" : password, invite, origin: window.location.origin } }),
    onSuccess: (r) => { toast.success(r.emailed ? `Invite email handed to the mail service for ${email}. Ask them to check spam if it doesn't arrive.` : `Account created for ${email}. No email is sent — give them the password yourself.`); setEmail(""); setPassword(""); qc.invalidateQueries({ queryKey: ["users"] }); },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => del({ data: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["users"] }),
    onError: (e: Error) => toast.error(e.message),
  });

  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can manage accounts.</p></main>;

  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title="Accounts" sub="People you add here can view everything but can't change anything." />
      <form className="panel mb-6 grid gap-3 sm:grid-cols-[1fr_1fr_auto]" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
        <input className="field" type="email" required placeholder="Their email" value={email} onChange={(e) => setEmail(e.target.value)} />
        {invite ? <p className="self-center text-sm text-muted-foreground">They'll get an email to choose a password.</p> : <input className="field" type="text" required minLength={6} placeholder="Starting password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        <button className="btn" disabled={add.isPending}>{add.isPending ? "Creating…" : invite ? "Send invite" : "Create account"}</button>
        <label className="flex items-center gap-2 text-sm sm:col-span-3"><input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Email them an invite (untick to set a password yourself; no email is sent)</label>
      </form>
      <ul className="panel divide-y divide-border p-0">
        {users.isLoading && <li className="p-5 text-muted-foreground">Loading…</li>}
        {users.data?.map((u) => (
          <li key={u.id} className="flex items-center justify-between gap-3 px-5 py-3">
            <div>
              <p>{u.email}</p>
              <p className="text-xs text-muted-foreground">{u.role === "admin" ? "Admin · full access" : "Read-only"}{u.lastSignIn ? ` · last in ${new Date(u.lastSignIn).toLocaleDateString()}` : " · never signed in"}</p>
            </div>
            {u.id !== user.id && <button className="btn-ghost" onClick={() => confirm(`Remove ${u.email}?`) && remove.mutate(u.id)}>Remove</button>}
          </li>
        ))}
      </ul>
    </main>
  );
}
