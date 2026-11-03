import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import type { Ingredient } from "@/lib/cocktails";
import { hasPendingSave, loadBar, money, recommendations, refreshIngredients, setState, toggleIn, useAccess, useStore } from "@/lib/store";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { addLibraryIngredients, renameImpact, renameIngredient, updateIngredient } from "@/lib/inventory.functions";
import { recipesUsing } from "@/lib/inventory";
import { announceBarChange } from "@/lib/live";

export const Route = createFileRoute("/_authenticated/ingredients")({
  head: () => meta("Ingredients", "Your bar inventory: what's on your shelf, prices, categories and what to buy next."),
  component: Ingredients,
});

/** Empty box = unknown (null), never zero. */
const num = (v: string) => (v.trim() === "" || !Number.isFinite(+v) ? null : +v);

function Ingredients() {
  const s = useStore();
  const admin = useAccess() === "admin";
  const [q, setQ] = useState("");
  const [onlyShelf, setOnlyShelf] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const recs = recommendations(s).slice(0, 5);

  const list = s.ingredients.filter((i) => [i.name, i.product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase())) && (!onlyShelf || s.shelf.includes(i.name)));
  const groups = list.reduce<Record<string, Ingredient[]>>((g, i) => ((g[i.category.split(" / ")[0]!] ??= []).push(i), g), {});
  const shelfValue = s.ingredients.filter((i) => s.shelf.includes(i.name)).reduce((t, i) => t + (i.price ?? 0), 0);
  // The Super Admin edits the Six by Nico library's shared definitions (reference price, size, strength, substitutes). Each change saves on leaving the box. (Task 7 rebuilds this page per venue.)
  const updFn = useServerFn(updateIngredient);
  const addFn = useServerFn(addLibraryIngredients);
  const renameFn = useServerFn(renameIngredient);
  const impactFn = useServerFn(renameImpact);
  const upd = async (i: Ingredient, fields: Record<string, unknown>) => {
    if (!i.id) return;
    try { await updFn({ data: { ingredientId: i.id, fields } }); toast.success(`${i.name} saved`); }
    catch (e) { toast.error(`${i.name} not saved`, { description: (e as Error).message }); }
    await refreshIngredients();
  };
  const add = async (name: string) => {
    try { await addFn({ data: { names: [name] } }); await refreshIngredients(); setEditing(name); setNewName(""); }
    catch (e) { toast.error(`${name} not added`, { description: (e as Error).message }); }
  };
  /** Recipes link by name, so a rename changes every recipe using it in the same database step, after a warning. */
  const rename = async (i: Ingredient, to: string) => {
    const name = to.trim();
    if (!i.id || !name || name === i.name) return;
    if (hasPendingSave()) { toast("Wait a moment", { description: "Your last change is still saving. Try the rename again in a second." }); return; }
    let orgs: string[];
    try { orgs = await impactFn({ data: { ingredientId: i.id } }); }
    catch (e) { toast.error("Not renamed", { description: (e as Error).message }); return; }
    const n = recipesUsing(s.cocktails, i.name);
    if (!confirm(`Rename ${i.name} to ${name}?\n\nThis renames it in ${orgs.join(", ")}.${n ? ` ${n} recipe${n === 1 ? " uses" : "s use"} it and will be updated to the new name.` : ""}`)) return;
    try {
      const changed = await renameFn({ data: { ingredientId: i.id, name } });
      toast.success(`Renamed to ${name}`, { description: changed ? `${changed} recipe${changed === 1 ? "" : "s"} updated.` : undefined });
      setEditing(name);
    } catch (e) { toast.error("Not renamed", { description: (e as Error).message }); }
    await loadBar(true);
    void announceBarChange();
  };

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
        {admin && <div className="flex gap-2">
          <input className="field" placeholder="New ingredient" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button className="btn" disabled={!newName.trim() || s.ingredients.some((i) => i.name.toLowerCase() === newName.trim().toLowerCase())}
            onClick={() => void add(newName.trim())}>Add</button>
        </div>}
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
                      {admin && <button className="text-muted-foreground hover:text-primary" onClick={() => setEditing(editing === i.name ? null : i.name)}>Edit</button>}
                      <button className="text-muted-foreground hover:text-primary" onClick={() => setState((st) => ({ shopping: toggleIn(st.shopping, i.name) }))}>{s.shopping.includes(i.name) ? "Remove from list" : "Add to list"}</button>
                    </div>
                    {admin && editing === i.name && (
                      <div key={`${i.id}-${i.name}`} className="mt-3 grid grid-cols-2 gap-2">
                        <label className="col-span-2"><span className="label">Name (renaming updates every organisation and recipe using it)</span><input className="field mt-1 w-full" defaultValue={i.name} onBlur={(e) => void rename(i, e.target.value)} /></label>
                        <label className="col-span-2"><span className="label">Category (use / for subcategory)</span><input className="field mt-1 w-full" defaultValue={i.category} onBlur={(e) => e.target.value !== i.category && void upd(i, { category: e.target.value })} /></label>
                        <label><span className="label">Reference price</span><input type="number" className="field mt-1 w-full" defaultValue={i.price ?? ""} onBlur={(e) => num(e.target.value) !== i.price && void upd(i, { reference_price: num(e.target.value) })} /></label>
                        <label><span className="label">Bottle ml</span><input type="number" className="field mt-1 w-full" defaultValue={i.bottleMl ?? ""} onBlur={(e) => num(e.target.value) !== i.bottleMl && void upd(i, { bottle_ml: num(e.target.value) })} /></label>
                        <label><span className="label">ABV %</span><input type="number" className="field mt-1 w-full" defaultValue={i.abv ?? ""} onBlur={(e) => num(e.target.value) !== i.abv && void upd(i, { abv: num(e.target.value) })} /></label>
                        <label><span className="label">Substitutes</span><input className="field mt-1 w-full" defaultValue={(i.substitutes ?? []).join(", ")} onBlur={(e) => { const subs = e.target.value.split(",").map((x) => x.trim()).filter(Boolean); if (subs.join(",") !== (i.substitutes ?? []).join(",")) void upd(i, { substitutes: subs }); }} /></label>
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
