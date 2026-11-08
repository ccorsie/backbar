import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { toast } from "sonner";
import { courseNumber, drinkType, GLASSES, menusOf, otherTags, withType, type Cocktail, type DrinkType, type RecipeIngredient, type Unit } from "@/lib/cocktails";
import { checkAssignments, restaurantsServing, venuesServing } from "@/lib/assignments";
import { MultiSelect, useRestaurants } from "@/components/MultiSelect";
import { deleteCocktailImage, uploadCocktailImage } from "@/lib/images";
import { CocktailImage } from "@/components/CocktailImage";
import { PriceField } from "@/components/PriceField";
import { priceMenusOf, priceOn, pricingOf, setPrices } from "@/lib/prices";
import { editsRecipes, money, refreshIngredients, saveNow, setState, slug, useAccess, useStore } from "@/lib/store";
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
  const [tags, setTags] = useState(otherTags(c.tags).join(", "));
  // Where it belongs. The menus are kept while it's an aperitif (not used then), so switching back restores them.
  const [type, setType] = useState<DrinkType>(drinkType(c));
  const [course, setCourse] = useState<number | null>(courseNumber(c));
  const [menus, setMenus] = useState<string[]>(menusOf(c));
  const [brands, setBrands] = useState<string[] | undefined>(c.brands);
  const [prefilled, setPrefilled] = useState(false);
  const { q: places, restaurants, venues } = useRestaurants(editsRecipes(access));
  const placement = { tags: withType(c.tags, type, course), menus, section: menus[0] ?? "", brands };
  const check = useMemo(() => checkAssignments(placement, restaurants, venues), [JSON.stringify(placement), restaurants, venues]); // eslint-disable-line react-hooks/exhaustive-deps
  const serving = venuesServing(placement, venues);
  // Prices, one per menu it's priced on, kept in the price list. Only the Super Admin sees or sets them (a User Admin never handles prices).
  const pricing = access === "admin";
  const priceMenus = priceMenusOf(placement);
  const [priceEdits, setPriceEdits] = useState<Record<string, number | null>>({});
  const priceFor = (m: string) => (m in priceEdits ? priceEdits[m]! : existing ? priceOn(s.menu, existing.id, m) : null);
  // An aperitif is chosen by restaurant. One with none chosen yet starts with the restaurants serving it today (through its menus), so saving it changes nothing.
  useEffect(() => {
    if (type !== "aperitif" || brands || !places.data) return;
    setBrands(restaurantsServing({ ...placement, brands: undefined, tags: [] }, restaurants, venues).map((r) => r.id));
    setPrefilled(true);
  }, [type, brands, places.data]); // eslint-disable-line react-hooks/exhaustive-deps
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
    const typed = tags.split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
    const { menus: _m, brands: _b, ...base } = c;
    const final: Cocktail = {
      ...base, id: newId, ingredients: ings, tags: withType(typed, type, course), section: menus[0] ?? "Classics",
      ...(menus.length > 1 ? { menus } : {}), ...(brands ? { brands } : {}),
    };
    // Only the prices typed here change, and only on menus it's on now; its other price list entries are kept.
    const typedPrices = Object.fromEntries(priceMenusOf(final).filter((m) => m in priceEdits && !pricingOf(s.menu, m).flat).map((m) => [m, priceEdits[m]!]));
    setState((st) => ({
      cocktails: existing ? st.cocktails.map((x) => (x.id === id ? final : x)) : [...st.cocktails, final],
      ...(pricing && Object.keys(typedPrices).length ? { menu: setPrices(st.menu, newId, typedPrices) } : {}),
    }));
    setSaving(true);
    const saved = await saveNow();
    setSaving(false);
    if (!saved) return; // the store has said why; stay here so it can be saved again
    if (existing?.image && existing.image !== final.image) deleteCocktailImage(existing.image);
    toast.success(`${final.name} saved`, { description: serving.length ? `Served at ${serving.length} venue${serving.length === 1 ? "" : "s"}.` : "Not served at any venue yet." });
    nav({ to: "/cocktails/$id", params: { id: newId } });
  };

  if (!editsRecipes(access)) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can edit recipes.</p></main>;

  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title={existing ? `Edit ${existing.name}` : "New cocktail"} />
      <datalist id="ings">{s.ingredients.map((x) => <option key={x.name} value={x.name} />)}</datalist>
      <div className="panel space-y-4">
        <label className="block"><span className="label">Name</span><input className="field mt-1 w-full" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} /></label>
        <fieldset className="space-y-4 rounded-md border border-border p-4">
          <legend className="label px-1">Where it belongs</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block"><span className="label">Type</span>
              <select className="field mt-1 w-full" value={type} onChange={(e) => setType(e.target.value as DrinkType)}>
                <option value="cocktail">Cocktail</option><option value="aperitif">Aperitif</option>
              </select>
            </label>
            {type === "cocktail" && (
              <label className="block"><span className="label">Course</span>
                <select className="field mt-1 w-full" value={course ?? ""} onChange={(e) => setCourse(e.target.value ? +e.target.value : null)}>
                  <option value="">No numbered course</option>
                  {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>Cocktail {n}</option>)}
                </select>
              </label>
            )}
          </div>
          {type === "cocktail" ? (
            <div><span className="label">Menus</span>
              <MultiSelect label="Menus" options={s.sections.map((m) => ({ value: m, label: m }))} value={menus} onChange={setMenus} placeholder="Choose menus…" empty="No menu matches." />
            </div>
          ) : (
            <p className="rounded-md bg-muted/40 p-3 text-sm text-muted-foreground">
              Aperitifs aren't placed on cocktail menus: every venue of the restaurants below serves it, at the top of the menu.
              {menus.length > 0 && <> Its menus (<span className="text-foreground">{menus.join(", ")}</span>) are kept and come back if you switch it to Cocktail.</>}
            </p>
          )}
          <div>
            <span className="label">Restaurants</span>
            {type === "cocktail" && (
              <label className="mt-1 flex items-center gap-2 text-sm"><input type="checkbox" className="accent-primary" checked={!brands} onChange={(e) => { setBrands(e.target.checked ? undefined : restaurants.map((r) => r.id)); setPrefilled(false); }} />All restaurants with these menus, including ones added later</label>
            )}
            {(brands || type === "aperitif") && (
              <MultiSelect label="Restaurants" options={restaurants.map((r) => ({ value: r.id, label: r.name, hint: `${venues.filter((v) => v.organisationId === r.id && v.active).length} venues` }))}
                value={brands ?? []} onChange={(v) => { setBrands(v); setPrefilled(false); }} placeholder={places.isLoading ? "Loading restaurants…" : "Choose restaurants…"} empty="No restaurant matches." disabled={!places.data} />
            )}
            {places.error && <p className="mt-1 text-xs text-destructive">Couldn't load restaurants: {(places.error as Error).message}</p>}
            {prefilled && <p className="mt-1 text-xs text-muted-foreground">Filled in from the restaurants serving it today.</p>}
          </div>
          <p className="text-sm" aria-live="polite">
            <span className="label">Served at now </span>
            {places.data ? (serving.length ? serving.map((v) => v.name).join(", ") : <span className="text-muted-foreground">no venue yet</span>) : <span className="text-muted-foreground">…</span>}
          </p>
          {pricing && priceMenus.length > 0 && (
            <div>
              <span className="label">Price{priceMenus.length > 1 ? " on each menu" : ""}</span>
              <div className="mt-1 space-y-2">
                {priceMenus.map((m) => {
                  const menuPricing = pricingOf(s.menu, m);
                  return (
                    <div key={m} className="flex flex-wrap items-center gap-3">
                      <span className="min-w-32 text-sm">{m}</span>
                      {menuPricing.flat ? (
                        <span className="text-sm">
                          One menu price: <span className="text-primary">{money(menuPricing.price, s)}</span>{" "}
                          <Link to="/menu" className="text-xs text-muted-foreground hover:text-primary">change it on the Price list →</Link>
                        </span>
                      ) : (
                        <>
                          <PriceField value={priceFor(m)} onChange={(p) => setPriceEdits((e) => ({ ...e, [m]: p }))} currency={s.currency} label={`Price on ${m}`} />
                          {priceFor(m) == null && <span className="text-xs text-muted-foreground">No price yet</span>}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">Saved to the price list when you press Save. Leave blank for no price. The same prices show on the Price list.</p>
            </div>
          )}
          {check.errors.map((e) => <p key={e} className="text-sm text-destructive">{e}</p>)}
          {check.warnings.map((w) => <p key={w} className="text-xs text-primary">{w}</p>)}
        </fieldset>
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
        <label className="block"><span className="label">Other tags (comma separated)</span><input className="field mt-1 w-full" value={tags} onChange={(e) => setTags(e.target.value)} /></label>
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
        <button className="btn w-full" disabled={!c.name.trim() || uploading || saving || check.errors.length > 0} onClick={save}>{saving ? "Saving…" : "Save cocktail"}</button>
      </div>
    </main>
  );
}
