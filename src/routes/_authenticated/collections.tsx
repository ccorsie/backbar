import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { can } from "@/lib/permissions";
import { setState, slug, toggleIn, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/collections")({
  head: () => meta("Collections", "Group cocktails into your own collections."),
  component: Collections,
});

function Collections() {
  const { role } = Route.useRouteContext();
  const s = useStore();
  const [name, setName] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  if (!can(role, "editRecipes")) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can manage collections.</p></main>;
  return (
    <main className="mx-auto max-w-5xl px-5 py-10">
      <PageTitle title="Collections" sub="Group recipes for parties, seasons or moods." />
      <div className="mb-8 flex gap-2">
        <input className="field flex-1" placeholder="New collection name" value={name} onChange={(e) => setName(e.target.value)} />
        <button className="btn" disabled={!name.trim()} onClick={() => { setState((st) => ({ collections: [...st.collections, { id: slug(name) + "-" + Date.now(), name: name.trim(), cocktailIds: [] }] })); setName(""); }}>Create</button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {s.collections.map((col) => (
          <section key={col.id} className="panel">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-2xl">{col.name}</h2>
              <button className="text-sm text-muted-foreground hover:text-primary" onClick={() => confirm("Delete collection?") && setState((st) => ({ collections: st.collections.filter((x) => x.id !== col.id) }))}>Delete</button>
            </div>
            <ul className="mt-3 space-y-1">
              {col.cocktailIds.map((id) => {
                const c = s.cocktails.find((x) => x.id === id);
                const w = s.wines.find((x) => x.id === id);
                return (c || w) && <li key={id} className="flex justify-between">{c ? <Link to="/cocktails/$id" params={{ id }} className="hover:text-primary">{c.name}</Link> : <Link to="/wines/$id" params={{ id }} className="hover:text-primary">{w!.name}</Link>}
                  <button className="text-muted-foreground hover:text-primary" onClick={() => setState((st) => ({ collections: st.collections.map((x) => x.id === col.id ? { ...x, cocktailIds: x.cocktailIds.filter((y) => y !== id) } : x) }))}>×</button></li>;
              })}
              {!col.cocktailIds.length && <li className="text-sm text-muted-foreground">Empty</li>}
            </ul>
            <button className="btn-ghost mt-3" onClick={() => setAdding(adding === col.id ? null : col.id)}>{adding === col.id ? "Done" : "+ Add drinks"}</button>
            {adding === col.id && (
              <div className="mt-3 flex flex-wrap gap-2">
                {[...s.cocktails, ...s.wines].map((c) => (
                  <button key={c.id} className={`chip ${col.cocktailIds.includes(c.id) ? "chip-on" : ""}`}
                    onClick={() => setState((st) => ({ collections: st.collections.map((x) => x.id === col.id ? { ...x, cocktailIds: toggleIn(x.cocktailIds, c.id) } : x) }))}>{c.name}</button>
                ))}
              </div>
            )}
          </section>
        ))}
      </div>
    </main>
  );
}
