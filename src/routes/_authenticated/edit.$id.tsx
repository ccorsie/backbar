import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { toast } from "sonner";
import { GLASSES, type Cocktail, type RecipeIngredient, type Unit } from "@/lib/cocktails";
import { deleteCocktailImage, uploadCocktailImage } from "@/lib/images";
import { CocktailImage } from "@/components/CocktailImage";
import { editsRecipes, refreshIngredients, setState, slug, useAccess, useStore } from "@/lib/store";
import { useServerFn } from "@tanstack/react-start";
import { addLibraryIngredients } from "@/lib/inventory.functions";
import { resolveRecipeLines } from "@/lib/inventory";

export const Route = createFileRoute("/_authenticated/edit/$id")({
  head: () => meta("Edit cocktail", "Create or edit a cocktail recipe."),
  validateSearch: (q: Record<string, unknown>): { section?: string } => (typeof q['section'] === "string" ? { section: q['section'] } : {}),
  component: Editor,
});

const units: Unit[] = ["ml", "dash", "pc", "leaf", "top", "barspoon", "slice", "pinch", "tbc"];

function Editor() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const s = useStore();
  const access = useAccess();
  const nav = useNavigate();
  const existing = s.cocktails.find((c) => c.id === id);
  const [c, setC] = useState<Cocktail>(existing ?? { id: "", name: "", glass: "Coupe", method: "Shake", tags: [], ingredients: [{ name: "", amount: 30, unit: "ml" }], steps: "", custom: true, section: search.section ?? s.sections[0] ?? "Classics" });
  const [tags, setTags] = useState(c.tags.join(", "));
  const [preview, setPreview] = useState<string | null | undefined>(undefined);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const addLibrary = useServerFn(addLibraryIngredients);
  const pick = async (file?: File) => {
    if (!file) return;
    setUploading(true);
    try {
      const path = await uploadCocktailImage(file);
      if (c.image && c.image !== existing?.image) deleteCocktailImage(c.image); // discard an unsaved earlier pick
      setPreview(URL.createObjectURL(file));
      setC({ ...c, image: path });
    } catch (e) { toast.error((e as Error).message); } finally { setUploading(false); }
  };
  const removePhoto = () => { if (c.image && c.image !== existing?.image) deleteCocktailImage(c.image); setPreview(null); setC(({ image: _drop, ...rest }) => rest as Cocktail); };

  const upd = (i: number, p: Partial<RecipeIngredient>) => setC({ ...c, ingredients: c.ingredients.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  const save = async () => {
    // A name matching a library ingredient apart from case or spacing takes the library's spelling; any other new name becomes a Six by Nico definition first, so the recipe never points at nothing.
    const { lines: ings, missing } = resolveRecipeLines(c.ingredients.filter((r) => r.name.trim()), s.ingredients);
    if (missing.length) {
      setSaving(true);
      try { await addLibrary({ data: { names: missing } }); }
      catch (e) { toast.error("Recipe not saved: couldn't add its new ingredients", { description: (e as Error).message }); return; }
      finally { setSaving(false); }
      void refreshIngredients();
    }
    let newId = existing?.id ?? slug(c.name);
    if (!existing) while (s.cocktails.some((x) => x.id === newId)) newId += "-1";
    const final: Cocktail = { ...c, id: newId, ingredients: ings, tags: tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean) };
    setState((st) => ({
      cocktails: existing ? st.cocktails.map((x) => (x.id === id ? final : x)) : [...st.cocktails, final],
    }));
    if (existing?.image && existing.image !== final.image) deleteCocktailImage(existing.image);
    nav({ to: "/cocktails/$id", params: { id: newId } });
  };

  if (!editsRecipes(access)) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can edit recipes.</p></main>;

  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title={existing ? `Edit ${existing.name}` : "New cocktail"} />
      <datalist id="ings">{s.ingredients.map((x) => <option key={x.name} value={x.name} />)}</datalist>
      <div className="panel space-y-4">
        <label className="block"><span className="label">Name</span><input className="field mt-1 w-full" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
        <label className="block"><span className="label">Menu</span>
          <select className="field mt-1 w-full" value={c.section} onChange={(e) => setC({ ...c, section: e.target.value })}>{s.sections.map((m) => <option key={m}>{m}</option>)}</select>
        </label>
        <div>
          <span className="label">Photo</span>
          <div className="mt-1 flex items-center gap-4">
            <CocktailImage c={c} src={preview === undefined ? undefined : preview} className="h-28 w-28 shrink-0" />
            <div className="flex flex-wrap gap-2">
              <label className="btn-ghost cursor-pointer">{uploading ? "Uploading…" : c.image ? "Replace photo" : "Upload photo"}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={uploading} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              {c.image && <button type="button" className="btn-ghost" onClick={removePhoto}>Remove photo</button>}
              <p className="w-full text-xs text-muted-foreground">JPG, PNG or WebP, up to 10 MB. Resized automatically. Saved when you press Save.</p>
            </div>
          </div>
        </div>
        <label className="block"><span className="label">Method</span>
          <select className="field mt-1 w-full" value={c.method} onChange={(e) => setC({ ...c, method: e.target.value })}>{["Shake", "Stir", "Build", "Blend", "Throw"].map((m) => <option key={m}>{m}</option>)}</select>
        </label>
        <label className="block"><span className="label">Tags (comma separated)</span><input className="field mt-1 w-full" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
        <div>
          <span className="label">Ingredients</span>
          <div className="mt-1 space-y-2">
            {c.ingredients.map((r, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <input list="ings" className="field min-w-0 flex-1" placeholder="Ingredient" value={r.name} onChange={(e) => upd(i, { name: e.target.value })} />
                <input type="number" className="field w-20" value={r.amount} onChange={(e) => upd(i, { amount: +e.target.value })} />
                <select className="field" value={r.unit} onChange={(e) => upd(i, { unit: e.target.value as Unit })}>{units.map((u) => <option key={u}>{u}</option>)}</select>
                <label className="flex items-center gap-1 text-xs text-muted-foreground"><input type="checkbox" className="accent-primary" checked={!!r.optional} onChange={(e) => upd(i, { optional: e.target.checked })} />opt.</label>
                <button className="btn-ghost px-2" onClick={() => setC({ ...c, ingredients: c.ingredients.filter((_, j) => j !== i) })}>×</button>
              </div>
            ))}
          </div>
          <button className="btn-ghost mt-2" onClick={() => setC({ ...c, ingredients: [...c.ingredients, { name: "", amount: 15, unit: "ml" }] })}>+ Ingredient</button>
        </div>
        <label className="block"><span className="label">Method / steps</span><textarea className="field mt-1 h-28 w-full" value={c.steps} onChange={(e) => setC({ ...c, steps: e.target.value })} /></label>
        <label className="block"><span className="label">Glassware</span>
          <input list="glasses" className="field mt-1 w-full" placeholder="Choose or type, e.g. Coupe" value={c.glass} onChange={(e) => setC({ ...c, glass: e.target.value })} />
          <datalist id="glasses">{GLASSES.map((g) => <option key={g} value={g} />)}</datalist>
        </label>
        <label className="block"><span className="label">Garnish</span><input className="field mt-1 w-full" value={c.garnish ?? ""} onChange={(e) => setC({ ...c, garnish: e.target.value })} /></label>
        <button className="btn w-full" disabled={!c.name.trim() || uploading || saving} onClick={save}>{saving ? "Saving…" : "Save cocktail"}</button>
      </div>
    </main>
  );
}
