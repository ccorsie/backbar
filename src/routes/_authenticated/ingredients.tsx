import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import type { Ingredient } from "@/lib/cocktails";
import { money, recommendations, setState, toggleIn, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/ingredients")({
  head: () => meta("Ingredients", "Your bar inventory: what's on your shelf, prices, categories and what to buy next."),
  component: Ingredients,
});

/** Empty box = unknown (null), never zero. */
const num = (v: string) => (v.trim() === "" || !Number.isFinite(+v) ? null : +v);

function Ingredients() {
  const s = useStore();
  const [q, setQ] = useState("");
  const [onlyShelf, setOnlyShelf] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const recs = recommendations(s).slice(0, 5);

  const list = s.ingredients.filter((i) => [i.name, i.product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase())) && (!onlyShelf || s.shelf.includes(i.name)));
  const groups = list.reduce<Record<string, Ingredient[]>>((g, i) => ((g[i.category.split(" / ")[0]!] ??= []).push(i), g), {});
  const shelfValue = s.ingredients.filter((i) => s.shelf.includes(i.name)).reduce((t, i) => t + (i.price ?? 0), 0);
  const upd = (name: string, p: Partial<Ingredient>) => setState((st) => ({ ingredients: st.ingredients.map((x) => (x.name === name ? { ...x, ...p } : x)) }));

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Ingredients" sub={`${s.shelf.length} on your shelf · worth about ${money(shelfValue, s)}`} />

      {recs.length > 0 && (
        <section className="panel mb-6">
          <h2 className="font-display text-2xl">Buy next</h2>
          <p className="text-sm text-muted-foreground">One bottle away from new cocktails.</p>
          <ul className="mt-3 space-y-2">
            {recs.map(([name, drinks]) => (
              <li key={name} className="flex flex-wrap items-center justify-between gap-2">
                <span><b className="text-primary">{name}</b> <span className="text-sm text-muted-foreground">unlocks {drinks.length}: {drinks.join(", ")}</span></span>
                <button className="chip" onClick={() => setState((st) => ({ shopping: [...new Set([...st.shopping, name])] }))}>{s.shopping.includes(name) ? "On list" : "+ Shopping"}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mb-6 flex flex-wrap gap-3">
        <input className="field flex-1" placeholder="Search ingredients…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className={`chip ${onlyShelf ? "chip-on" : ""}`} onClick={() => setOnlyShelf(!onlyShelf)}>On my shelf</button>
        <div className="flex gap-2">
          <input className="field" placeholder="New ingredient" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button className="btn" disabled={!newName.trim() || s.ingredients.some((i) => i.name === newName.trim())}
            onClick={() => { setState((st) => ({ ingredients: [...st.ingredients, { name: newName.trim(), category: "Other", abv: null, price: null, bottleMl: null }] })); setEditing(newName.trim()); setNewName(""); }}>Add</button>
        </div>
      </div>

      <div className="space-y-8">
        {Object.entries(groups).sort().map(([cat, items]) => (
          <section key={cat}>
            <h2 className="label mb-3">{cat}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((i) => {
                const on = s.shelf.includes(i.name);
                const uses = s.cocktails.filter((c) => c.ingredients.some((r) => r.name === i.name)).length;
                return (
                  <div key={i.name} className={`rounded-lg border p-4 transition ${on ? "border-primary/60 bg-primary/10" : "border-border bg-card"}`}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium">{i.name}</p>
                        {i.product && <p className="text-xs text-primary">{i.product}</p>}
                        <p className="text-xs text-muted-foreground">{i.category} · {i.abv ?? "—"}% · {money(i.price, s)}/{i.bottleMl ?? "—"}ml · in {uses} recipes</p>
                      </div>
                      <button className={`chip ${on ? "chip-on" : ""}`} onClick={() => setState((st) => ({ shelf: toggleIn(st.shelf, i.name) }))}>{on ? "✓ Have" : "Add"}</button>
                    </div>
                    <div className="mt-2 flex gap-3 text-xs">
                      <button className="text-muted-foreground hover:text-primary" onClick={() => setEditing(editing === i.name ? null : i.name)}>Edit</button>
                      <button className="text-muted-foreground hover:text-primary" onClick={() => setState((st) => ({ shopping: toggleIn(st.shopping, i.name) }))}>{s.shopping.includes(i.name) ? "Remove from list" : "Add to list"}</button>
                    </div>
                    {editing === i.name && (
                      <div className="mt-3 grid grid-cols-2 gap-2">
                        <label className="col-span-2"><span className="label">Category (use / for subcategory)</span><input className="field mt-1 w-full" value={i.category} onChange={(e) => upd(i.name, { category: e.target.value })} /></label>
                        <label><span className="label">Price</span><input type="number" className="field mt-1 w-full" value={i.price ?? ""} onChange={(e) => upd(i.name, { price: num(e.target.value) })} /></label>
                        <label><span className="label">Bottle ml</span><input type="number" className="field mt-1 w-full" value={i.bottleMl ?? ""} onChange={(e) => upd(i.name, { bottleMl: num(e.target.value) })} /></label>
                        <label><span className="label">ABV %</span><input type="number" className="field mt-1 w-full" value={i.abv ?? ""} onChange={(e) => upd(i.name, { abv: num(e.target.value) })} /></label>
                        <label><span className="label">Substitutes</span><input className="field mt-1 w-full" value={(i.substitutes ?? []).join(", ")} onChange={(e) => upd(i.name, { substitutes: e.target.value.split(",").map((x) => x.trim()).filter(Boolean) })} /></label>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
