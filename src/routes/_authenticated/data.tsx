import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import type { Ingredient } from "@/lib/cocktails";
import { wineToMarkdown } from "@/lib/wines";
import { editsRecipes, fromDocument, initialState, refreshIngredients, setState, toDocument, toMarkdown, useAccess, useStore } from "@/lib/store";
import { useServerFn } from "@tanstack/react-start";
import { importLibrary } from "@/lib/inventory.functions";

export const Route = createFileRoute("/_authenticated/data")({
  head: () => meta("Import & export", "Back up, export and import your cocktail data."),
  component: Data,
});

function download(name: string, text: string, type: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; a.click();
}

export function parseIngredientCsv(text: string): Ingredient[] {
  return text.trim().split(/\r?\n/).slice(1).map((line) => {
    const [name, category, abv, price, bottleMl] = line.split(",").map((x) => x.trim());
    // A blank cell means "unknown", not zero.
    const num = (v?: string) => (!v || !Number.isFinite(Number(v)) ? null : Number(v));
    return { name: name ?? "", category: category || "Other", abv: num(abv), price: num(price), bottleMl: num(bottleMl) };
  }).filter((i) => i.name);
}

function Data() {
  const s = useStore();
  const [msg, setMsg] = useState("");
  const [text, setText] = useState("");
  const access = useAccess();
  // Restore backup, bulk ingredients and Reset are the Super Admin's; a User Admin may only paste a recipe.
  const admin = access === "admin";
  const recipes = editsRecipes(access);
  const importLib = useServerFn(importLibrary);
  const [target, setTarget] = useState("existing");
  const [existingMenu, setExistingMenu] = useState("");
  const [newMenu, setNewMenu] = useState("");
  const menuName = target === "new" ? newMenu.trim() : existingMenu || s.sections[0] || "Classics";

  // Ingredients live in the inventory records: a backup's or CSV's ingredients go into the Six by Nico library (definitions and reference prices). Venue catalogues, stock and history are never touched.
  const toLibrary = async (rows: Ingredient[]) => {
    const r = await importLib({ data: { rows: rows.map((i) => ({ name: i.name, category: i.category || "Other", abv: i.abv ?? null, price: i.price ?? null, bottleMl: i.bottleMl ?? null, ...(i.substitutes ? { substitutes: i.substitutes } : {}) })) } });
    void refreshIngredients();
    return r;
  };
  const importJson = async (f: File) => {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(await f.text());
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    } catch { setMsg("That file isn't a valid backup."); return; }
    setState((st) => ({ ...fromDocument(data), ingredients: st.ingredients, venueStock: st.venueStock }));
    const ings = Array.isArray(data["ingredients"]) ? (data["ingredients"] as Ingredient[]).filter((i) => i && typeof i.name === "string" && i.name.trim()) : [];
    if (!ings.length) { setMsg("Backup restored. Stock was not changed."); return; }
    setMsg("Backup restored. Restoring its ingredients…");
    try { const r = await toLibrary(ings); setMsg(`Backup restored, with ${r.added} ingredients added and ${r.updated} updated. Stock was not changed.`); }
    catch (e) { setMsg(`Backup restored, but its ingredients weren't: ${(e as Error).message}`); }
  };
  const importCsv = async (f: File) => {
    const rows = parseIngredientCsv(await f.text());
    try { const r = await toLibrary(rows); setMsg(`Imported ${rows.length} ingredients: ${r.added} added, ${r.updated} updated.`); }
    catch (e) { setMsg(`Ingredients not imported: ${(e as Error).message}`); }
  };
  const importRecipe = () => {
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    if (!lines.length || !menuName) return;
    const name = lines[0]!.replace(/^#\s*/, "");
    const ings = lines.slice(1).filter((l) => /^[-*•]?\s*\d/.test(l)).map((l) => {
      const m = l.replace(/^[-*•]\s*/, "").match(/^([\d.]+)\s*(ml|oz|dash(?:es)?)?\s+(.+)$/i);
      if (!m) return null;
      const n = Number(m[1]); const u = (m[2] || "ml").toLowerCase();
      return { name: (m[3] ?? "").replace(/\(optional\)/i, "").trim(), amount: u === "oz" ? n * 30 : n, unit: (u.startsWith("dash") ? "dash" : "ml") as "ml" | "dash" };
    }).filter(Boolean) as { name: string; amount: number; unit: "ml" | "dash" }[];
    const steps = lines.slice(1).filter((l) => !/^[-*•]?\s*\d/.test(l)).join(" ");
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-" + Date.now().toString(36);
    setState((st) => ({
      sections: st.sections.includes(menuName) ? st.sections : [...st.sections, menuName],
      cocktails: [...st.cocktails, { id, name, glass: "Coupe", method: "Shake", tags: ["imported"], ingredients: ings, steps, custom: true, section: menuName }],
    }));
    setMsg(`Imported "${name}" into the ${menuName} menu.`); setText(""); if (target === "new") { setTarget("existing"); setExistingMenu(menuName); setNewMenu(""); }
  };

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Import & export" sub="Your data, never locked in." />
      {msg && <p className="panel mb-6 text-primary">{msg}</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Export</h2>
          <button className="btn w-full" onClick={() => download("backbar-backup.json", JSON.stringify({ ...toDocument(s), ingredients: s.ingredients }, null, 2), "application/json")}>Full backup (JSON)</button>
          <button className="btn-ghost w-full" onClick={() => download("cocktails.md", s.cocktails.map(toMarkdown).join("\n---\n\n"), "text/markdown")}>All recipes (Markdown)</button>
          <button className="btn-ghost w-full" onClick={() => download("wines.md", s.wines.map(wineToMarkdown).join("\n---\n\n"), "text/markdown")}>All wines (Markdown)</button>
          <button className="btn-ghost w-full" onClick={() => download("ingredients.csv", "name,category,abv,price,bottleMl\n" + s.ingredients.map((i) => [i.name, i.category, i.abv, i.price, i.bottleMl].join(",")).join("\n"), "text/csv")}>Ingredients (CSV)</button>
        </section>
        {admin && (
        <section className="panel space-y-3">
          <h2 className="font-display text-2xl">Import</h2>
          <label className="block"><span className="label">Restore backup (JSON)</span><input type="file" accept=".json" className="field mt-1 w-full" onChange={(e) => e.target.files?.[0] && importJson(e.target.files[0])} /></label>
          <label className="block"><span className="label">Bulk ingredients (CSV: name,category,abv,price,bottleMl)</span><input type="file" accept=".csv" className="field mt-1 w-full" onChange={(e) => e.target.files?.[0] && importCsv(e.target.files[0])} /></label>
        </section>
        )}
        {recipes && (
        <section className="panel space-y-3 md:col-span-2">
          <h2 className="font-display text-2xl">Paste a recipe</h2>
          <p className="text-sm text-muted-foreground">Paste from any website: name on the first line, then lines like "50 ml Gin" or "1.5 oz Rum". Other lines become the method.</p>
          <textarea className="field h-40 w-full" value={text} onChange={(e) => setText(e.target.value)} placeholder={"Southside\n60 ml Gin\n25 ml Lime Juice\n20 ml Simple Syrup\nShake with mint and strain."} />
          <fieldset className="space-y-2">
            <legend className="label mb-1">Add it to</legend>
            <label className="flex items-center gap-2 text-sm"><input type="radio" className="accent-primary" checked={target === "existing"} onChange={() => setTarget("existing")} /> An existing menu
              <select className="field ml-2" value={existingMenu || s.sections[0]} onChange={(e) => { setExistingMenu(e.target.value); setTarget("existing"); }}>{s.sections.map((m) => <option key={m}>{m}</option>)}</select>
            </label>
            <label className="flex items-center gap-2 text-sm"><input type="radio" className="accent-primary" checked={target === "new"} onChange={() => setTarget("new")} /> A new menu
              <input className="field ml-2" placeholder="Menu name" value={newMenu} onFocus={() => setTarget("new")} onChange={(e) => setNewMenu(e.target.value)} />
            </label>
          </fieldset>
          <button className="btn" onClick={importRecipe} disabled={!text.trim() || !menuName}>Import recipe</button>
        </section>
        )}
        {admin && (
        <section className="panel md:col-span-2">
          <button className="btn-ghost" onClick={() => confirm("Reset recipes, menus and lists to the starting recipes? Ingredients and stock aren't changed.") && (setState((st) => ({ ...fromDocument(initialState as unknown as Record<string, unknown>), ingredients: st.ingredients, venueStock: st.venueStock })), setMsg("Reset done. Ingredients and stock were not changed."))}>Reset all data</button>
          <p className="mt-2 text-xs text-muted-foreground">Ingredients and stock live in each venue's records with their history, so a reset never touches them.</p>
        </section>
        )}
      </div>
    </main>
  );
}
