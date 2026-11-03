import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { unitMl } from "@/lib/cocktails";
import { money, setState, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/planner")({
  head: () => meta("Party planner", "Work out how many bottles you need for an event."),
  component: Planner,
});

export function planTotals(counts: Record<string, number>, s: ReturnType<typeof useStore>) {
  const totals: Record<string, number> = {};
  for (const [id, n] of Object.entries(counts)) {
    const c = s.cocktails.find((x) => x.id === id);
    if (!c || !n) continue;
    for (const r of c.ingredients) totals[r.name] = (totals[r.name] ?? 0) + r.amount * unitMl[r.unit] * n;
  }
  return totals;
}

function Planner() {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  const [counts, setCounts] = useState<Record<string, number>>({});
  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can use the party planner.</p></main>;
  const totals = planTotals(counts, s);
  const rows = Object.entries(totals).map(([name, ml]) => {
    const ing = s.ingredients.find((i) => i.name === name);
    const bottles = ing?.bottleMl ? Math.ceil(ml / ing.bottleMl) : null;
    const cost = bottles != null && ing?.price != null ? bottles * ing.price : null;
    return { name, ml, bottles, cost, have: s.shelf.includes(name) };
  }).sort((a, b) => b.ml - a.ml);
  const drinks = Object.values(counts).reduce((a, b) => a + b, 0);
  const total = rows.reduce((t, r) => t + (r.cost ?? 0), 0);
  const unknown = rows.filter((r) => r.cost == null).length;

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Party planner" sub="Set how many of each drink you'll serve." />
      <div className="grid gap-6 md:grid-cols-[1fr_1.2fr]">
        <section className="panel max-h-[70vh] overflow-auto">
          {s.cocktails.map((c) => (
            <div key={c.id} className="flex items-center justify-between border-b border-border py-2 last:border-0">
              <span>{c.name}</span>
              <input type="number" min={0} className="field w-20" value={counts[c.id] ?? 0} onChange={(e) => setCounts({ ...counts, [c.id]: Math.max(0, +e.target.value) })} />
            </div>
          ))}
        </section>
        <section className="panel">
          <h2 className="font-display text-2xl">{drinks} drinks</h2>
          <p className="text-sm text-muted-foreground">Bottles to buy cost about <span className="text-primary">{money(total, s)}</span>{unknown > 0 && ` (${unknown} item${unknown === 1 ? "" : "s"} without a bottle size or price)`}</p>
          {rows.length === 0 ? <p className="mt-4 text-muted-foreground">Add some drinks to see what you need.</p> : (
            <>
              <table className="mt-4 w-full text-sm">
                <thead><tr className="label text-left"><th className="py-2">Ingredient</th><th>Amount</th><th>Bottles</th><th>Cost</th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.name} className="border-t border-border">
                    <td className="py-2">{r.have ? "✓ " : ""}{r.name}</td><td>{Math.round(r.ml)} ml</td><td>{r.bottles ?? "—"}</td><td>{money(r.cost, s)}</td>
                  </tr>))}
                </tbody>
              </table>
              <button className="btn mt-4 w-full" onClick={() => setState((st) => ({ shopping: [...new Set([...st.shopping, ...rows.filter((r) => !r.have).map((r) => r.name)])] }))}>Add missing to shopping list</button>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
