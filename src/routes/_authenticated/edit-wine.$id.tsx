import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { toast } from "sonner";
import { deleteCocktailImage, uploadCocktailImage } from "@/lib/images";
import { CocktailImage } from "@/components/CocktailImage";
import { editsRecipes, setState, slug, useAccess, useStore } from "@/lib/store";
import type { Wine, WinePairing } from "@/lib/wines";

export const Route = createFileRoute("/_authenticated/edit-wine/$id")({
  head: () => meta("Edit wine", "Create or edit a wine."),
  validateSearch: (q: Record<string, unknown>): { section?: string } => (typeof q['section'] === "string" ? { section: q['section'] } : {}),
  component: Editor,
});

/** A blank box means "not known yet", not zero. */
const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const list = (v: string) => v.split(",").map((t) => t.trim()).filter(Boolean);

function Editor() {
  const { id } = Route.useParams();
  const search = Route.useSearch();
  const s = useStore();
  const access = useAccess();
  const nav = useNavigate();
  const existing = s.wines.find((w) => w.id === id);
  const [w, setW] = useState<Wine>(existing ?? { id: "", name: "", producer: "", region: "", country: "", tags: [], pairings: [{ course: "", dish: "", locations: [] }], abv: null, price: null, bottleMl: null, custom: true, section: search.section ?? s.sections[0] ?? "Classics" });
  const [tags, setTags] = useState(w.tags.join(", "));
  const [allergens, setAllergens] = useState(w.allergens?.join(", ") ?? "");
  const [abv, setAbv] = useState(w.abv?.toString() ?? "");
  const [price, setPrice] = useState(w.price?.toString() ?? "");
  const [bottleMl, setBottleMl] = useState(w.bottleMl?.toString() ?? "");
  const [locations, setLocations] = useState(w.pairings.map((p) => p.locations.join(", ")));
  const [preview, setPreview] = useState<string | null | undefined>(undefined);
  const [uploading, setUploading] = useState(false);
  const pick = async (file?: File) => {
    if (!file) return;
    setUploading(true);
    try {
      const path = await uploadCocktailImage(file);
      if (w.image && w.image !== existing?.image) deleteCocktailImage(w.image); // discard an unsaved earlier pick
      setPreview(URL.createObjectURL(file));
      setW({ ...w, image: path });
    } catch (e) { toast.error((e as Error).message); } finally { setUploading(false); }
  };
  const removePhoto = () => { if (w.image && w.image !== existing?.image) deleteCocktailImage(w.image); setPreview(null); setW(({ image: _drop, ...rest }) => rest as Wine); };

  const upd = (i: number, p: Partial<WinePairing>) => setW({ ...w, pairings: w.pairings.map((r, j) => (j === i ? { ...r, ...p } : r)) });

  const save = () => {
    const pairings = w.pairings.map((p, i) => ({ ...p, locations: list(locations[i] ?? "") })).filter((p) => p.course.trim() || p.dish.trim());
    let newId = existing?.id ?? slug(`${w.name} ${w.producer}`);
    if (!existing) while (s.wines.some((x) => x.id === newId)) newId += "-1";
    const final: Wine = { ...w, id: newId, pairings, tags: list(tags).map((t) => t.toLowerCase()), abv: num(abv), price: num(price), bottleMl: num(bottleMl), allergens: allergens.trim() ? list(allergens) : w.allergens && w.allergens.length === 0 ? [] : undefined };
    setState((st) => ({ wines: existing ? st.wines.map((x) => (x.id === id ? final : x)) : [...st.wines, final] }));
    if (existing?.image && existing.image !== final.image) deleteCocktailImage(existing.image);
    nav({ to: "/wines/$id", params: { id: newId } });
  };

  if (!editsRecipes(access)) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can edit wines.</p></main>;

  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title={existing ? `Edit ${existing.name}` : "New wine"} />
      <div className="panel space-y-4">
        <label className="block"><span className="label">Name</span><input className="field mt-1 w-full" value={w.name} onChange={(e) => setW({ ...w, name: e.target.value })} /></label>
        <label className="block"><span className="label">Producer</span><input className="field mt-1 w-full" value={w.producer} onChange={(e) => setW({ ...w, producer: e.target.value })} /></label>
        <label className="block"><span className="label">Menu</span>
          <select className="field mt-1 w-full" value={w.section} onChange={(e) => setW({ ...w, section: e.target.value })}>{[...new Set([...s.sections, w.section ?? ""])].filter(Boolean).map((m) => <option key={m}>{m}</option>)}</select>
        </label>
        <div>
          <span className="label">Photo</span>
          <div className="mt-1 flex items-center gap-4">
            <CocktailImage c={w} src={preview === undefined ? undefined : preview} className="h-28 w-28 shrink-0" />
            <div className="flex flex-wrap gap-2">
              <label className="btn-ghost cursor-pointer">{uploading ? "Uploading…" : w.image ? "Replace photo" : "Upload photo"}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={uploading} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = ""; }} />
              </label>
              {w.image && <button type="button" className="btn-ghost" onClick={removePhoto}>Remove photo</button>}
              <p className="w-full text-xs text-muted-foreground">JPG, PNG or WebP, up to 10 MB. Resized automatically. Saved when you press Save.</p>
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block"><span className="label">Region</span><input className="field mt-1 w-full" value={w.region} onChange={(e) => setW({ ...w, region: e.target.value })} /></label>
          <label className="block"><span className="label">Country</span><input className="field mt-1 w-full" value={w.country} onChange={(e) => setW({ ...w, country: e.target.value })} /></label>
        </div>
        <label className="block"><span className="label">Tags (comma separated)</span><input className="field mt-1 w-full" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
        <div>
          <span className="label">Courses</span>
          <div className="mt-1 space-y-2">
            {w.pairings.map((p, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <input className="field w-20" placeholder="Course" aria-label="Course" value={p.course} onChange={(e) => upd(i, { course: e.target.value })} />
                <input className="field min-w-0 flex-1" placeholder="Dish" aria-label="Dish" value={p.dish} onChange={(e) => upd(i, { dish: e.target.value })} />
                <input className="field w-full" placeholder="Locations, comma separated (or All locations)" aria-label="Locations" value={locations[i] ?? ""} onChange={(e) => setLocations(locations.map((l, j) => (j === i ? e.target.value : l)))} />
                <button className="btn-ghost px-2" onClick={() => { setW({ ...w, pairings: w.pairings.filter((_, j) => j !== i) }); setLocations(locations.filter((_, j) => j !== i)); }}>×</button>
              </div>
            ))}
          </div>
          <button className="btn-ghost mt-2" onClick={() => { setW({ ...w, pairings: [...w.pairings, { course: "", dish: "", locations: [] }] }); setLocations([...locations, ""]); }}>+ Course</button>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block"><span className="label">Strength (% ABV)</span><input type="number" className="field mt-1 w-full" value={abv} onChange={(e) => setAbv(e.target.value)} /></label>
          {/* A User Admin never sees or sets a price; the stored one is kept by save_bar_state. */}
          {access === "admin" && <label className="block"><span className="label">Price per bottle</span><input type="number" className="field mt-1 w-full" value={price} onChange={(e) => setPrice(e.target.value)} /></label>}
          <label className="block"><span className="label">Bottle size (ml)</span><input type="number" className="field mt-1 w-full" value={bottleMl} onChange={(e) => setBottleMl(e.target.value)} /></label>
        </div>
        <label className="block"><span className="label">Tasting notes</span><textarea className="field mt-1 h-28 w-full" value={w.tasting ?? ""} onChange={(e) => setW({ ...w, tasting: e.target.value })} /></label>
        <label className="block"><span className="label">Allergens (comma separated; blank = not recorded)</span><input className="field mt-1 w-full" value={allergens} onChange={(e) => setAllergens(e.target.value)} /></label>
        <button className="btn w-full" disabled={!w.name.trim() || uploading} onClick={save}>Save wine</button>
      </div>
    </main>
  );
}
