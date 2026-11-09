import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { VenuePicker } from "@/components/VenuePicker";
import { StockHistory } from "@/components/StockHistory";
import { PendingRequests } from "@/components/PendingRequests";
import { RequestItemDialog } from "@/components/RequestItemDialog";
import { meta } from "@/lib/meta";
import { supabase } from "@/integrations/supabase/client";
import type { Ingredient } from "@/lib/cocktails";
import { hasPendingSave, loadBar, money, recommendations, refreshIngredients, setState, toggleIn, useStore, useVenue } from "@/lib/store";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { getSuppliers, setItemSupplier } from "@/lib/purchasing.functions";
import { supplierChoices } from "@/lib/purchasing";
import type { SupplierRow } from "@/lib/purchasing.server";
import { addLibraryIngredients, getCatalogue, getOverview, removeVenueIngredient, renameImpact, renameIngredient, restoreVenueIngredient, setMoreToSip, setMoreToSipMenus, updateIngredient, updateVenueIngredient } from "@/lib/inventory.functions";
import { byIngredient, holdersByName, holdingLabel, menuIngredientNames, missingAction, missingFromCatalogue, normName, parseScope, recipesUsing, scopeParam, type CatalogueRow, type OverviewRow, type VenueScope } from "@/lib/inventory";
import { scopeLabel, type PickerOrg, type PickerVenue } from "@/lib/venue-picker";
import { isInStock, stockStatus, stockStatusLabel } from "@/lib/stock";
import { customerFacingCategory, isCustomerDrink } from "@/lib/more-to-sip";
import { can } from "@/lib/permissions";
import { announceBarChange, inventoryChanged } from "@/lib/live";

export const Route = createFileRoute("/_authenticated/ingredients")({
  head: () => meta("Ingredients", "Your bar inventory: what's on your shelf, prices, categories and what to buy next."),
  // The venue scope, the same address parameter as Stock: all, org:<id> or venue:<id>. A bare venue id still means that venue.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  component: Ingredients,
});

/** Empty box = unknown (null), never zero. */
const num = (v: string) => (v.trim() === "" || !Number.isFinite(+v) ? null : +v);
const txt = (v: string) => (v.trim() === "" ? null : v.trim());
const cardClass = (on: boolean) => `min-w-0 rounded-lg border p-4 transition ${on ? "border-primary/60 bg-primary/10" : "border-border bg-card"}`;
const byCategory = <T,>(items: T[], cat: (t: T) => string) => items.reduce<Record<string, T[]>>((g, i) => ((g[cat(i).split(" / ")[0]!] ??= []).push(i), g), {});

function Ingredients() {
  const { isAdmin, role } = Route.useRouteContext();
  const s = useStore();
  const myVenue = useVenue();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const requested = parseScope(search.venue);
  // Staff see their own venue only; the server limits them to it whatever is asked.
  const scope: VenueScope | null = isAdmin ? requested : myVenue ? { kind: "venue", id: myVenue.id } : null;
  const choose = (sc: VenueScope) => void navigate({ search: { venue: scopeParam(sc) } });
  const [q, setQ] = useState("");
  // All Venues: the Super Admin's own shelf. A brand or a venue: what is in stock there (the Stock page's status), never a second "have it" flag.
  const [onlyHave, setOnlyHave] = useState(false);

  const pickerQ = useQuery({
    queryKey: ["picker", "venues", "menus"], enabled: isAdmin,
    queryFn: async () => {
      const [v, o] = await Promise.all([
        supabase.from("venues").select("id, name, organisation_id, menus").is("deleted_at", null).order("name"),
        (supabase as any).from("organisations").select("id, name").order("name"),
      ]);
      if (v.error) throw v.error;
      if (o.error) throw o.error;
      return { venues: v.data.map((x) => ({ id: x.id, name: x.name, organisationId: x.organisation_id, menus: (x.menus ?? []) as string[] })), orgs: o.data as PickerOrg[] };
    },
  });
  const orgs = pickerQ.data?.orgs ?? [], venues: (PickerVenue & { menus: string[] })[] = pickerQ.data?.venues ?? [];

  const recs = isAdmin ? recommendations(s).slice(0, 5) : [];
  const shelfValue = s.ingredients.filter((i) => s.shelf.includes(i.name)).reduce((t, i) => t + (i.price ?? 0), 0);

  // A User Admin (head office) never edits the catalogue: say where its work is instead of "not linked to a venue".
  if (!isAdmin && can(role, "anyVenue")) return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <p className="text-muted-foreground">Ingredients is the catalogue (prices, suppliers and item codes), kept by the Super Admin and each venue's Venue Manager. See <Link to="/stock" className="text-primary underline">Stock</Link> for any venue's items, counts and prices, and <Link to="/suppliers" className="text-primary underline">Suppliers</Link> for the supplier list.</p>
    </main>
  );
  if (!scope) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Your account isn't linked to a venue yet. Ask the admin to add you.</p></main>;
  const label = isAdmin ? scopeLabel(scope, orgs, venues) : myVenue?.name ?? "Your venue";
  const sub = isAdmin && scope.kind === "all" ? `${label} · ${s.shelf.length} on your shelf · worth about ${money(shelfValue, s)}` : label;
  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      <PageTitle title="Ingredients" sub={sub}>
        {isAdmin && <VenuePicker value={scope} onChange={choose} orgs={orgs} venues={venues} loading={pickerQ.isLoading} />}
      </PageTitle>
      {isAdmin && pickerQ.isError && <p className="panel mb-6 text-destructive">Couldn't load the venue list. {(pickerQ.error as Error).message} <button className="underline" onClick={() => void pickerQ.refetch()}>Try again</button></p>}
      <PendingRequests key={scopeParam(scope)} scope={scope} canReview={can(role, "reviewStockItems")} />

      {recs.length > 0 && (
        <section className="panel mb-6">
          <h2 className="font-display text-2xl">Buy next</h2>
          <p className="text-sm text-muted-foreground">One bottle away from new cocktails.</p>
          <ul className="mt-3 space-y-2">
            {recs.map(([name, drinks]) => (
              <li key={name} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words"><b className="text-primary">{name}</b> <span className="text-sm text-muted-foreground">unlocks {drinks.length}: {drinks.join(", ")}</span></span>
                <button className="chip" onClick={() => setState((st) => ({ shopping: [...new Set([...st.shopping, name])] }))}>{s.shopping.includes(name) ? "On list" : "+ Shopping"}</button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mb-6 flex flex-wrap gap-3">
        <input className="field min-w-0 flex-1" placeholder="Search ingredients…" aria-label="Search ingredients" value={q} onChange={(e) => setQ(e.target.value)} />
        {(scope.kind !== "all" || isAdmin) && <button className={`chip ${onlyHave ? "chip-on" : ""}`} aria-pressed={onlyHave} onClick={() => setOnlyHave(!onlyHave)}>{scope.kind === "all" ? "On my shelf" : "In stock"}</button>}
      </div>

      {scope.kind === "all" ? <LibraryView q={q} onlyShelf={onlyHave} onPick={choose} />
        : scope.kind === "org" ? <BrandView scope={scope} q={q} onlyInStock={onlyHave} onPick={choose} />
        : <VenueCatalogue venueId={scope.id} organisationId={isAdmin ? venues.find((v) => v.id === scope.id)?.organisationId ?? null : null} venueName={isAdmin ? venues.find((v) => v.id === scope.id)?.name ?? "this venue" : myVenue?.name ?? "your venue"} menus={isAdmin ? venues.find((v) => v.id === scope.id)?.menus ?? null : null} menusState={!isAdmin ? "ok" : pickerQ.isError ? "error" : pickerQ.isLoading ? "loading" : "ok"} onMenusRetry={() => void pickerQ.refetch()} q={q} onlyInStock={onlyHave} />}
    </main>
  );
}

// ---- Super Admin: shared definitions (never the venue's own fields) ----
function DefinitionEditor({ id, name, category, abv, bottleMl, referencePrice, substitutes, onMoreToSip, sellPrice, sipMenus, onChanged }: { id: string; name: string; category: string | null; abv: number | null; bottleMl: number | null; referencePrice: number | null | undefined; substitutes: string[]; onMoreToSip: boolean | null; sellPrice: number | null; sipMenus: string[]; onChanged: () => Promise<void> | void }) {
  const s = useStore();
  const updFn = useServerFn(updateIngredient), renameFn = useServerFn(renameIngredient), impactFn = useServerFn(renameImpact), sipFn = useServerFn(setMoreToSip), menusFn = useServerFn(setMoreToSipMenus);
  const [st, setSt] = useState<string>("");
  const upd = async (fields: Record<string, unknown>) => {
    setSt("saving");
    try { await updFn({ data: { ingredientId: id, fields } }); setSt("saved"); toast.success(`${name} saved`); }
    catch (e) { setSt((e as Error).message); toast.error(`${name} not saved`, { description: (e as Error).message }); }
    await onChanged();
  };
  /** More to Sip is per brand: the tick and selling price sit on the shared definition, and each venue lists it only while its own stock has it. */
  const sip = async (on: boolean | null, price: number | null) => {
    if (price !== null && price < 0) { setSt("The selling price must be 0 or more."); return; }
    setSt("saving");
    try { await sipFn({ data: { ingredientId: id, on, price } }); setSt("saved"); toast.success(`${name} saved`); }
    catch (e) { setSt((e as Error).message); toast.error(`${name} not saved`, { description: (e as Error).message }); }
    await onChanged();
  };
  /** The menus it's on for the More to Sip page's filters (per brand). All lists it whatever is ticked here. */
  const saveMenus = async (menus: string[]) => {
    setSt("saving");
    try { await menusFn({ data: { ingredientId: id, menus } }); setSt("saved"); toast.success(`${name} saved`); }
    catch (e) { setSt((e as Error).message); toast.error(`${name} not saved`, { description: (e as Error).message }); }
    await onChanged();
  };
  const onMenu = (m: string) => sipMenus.some((x) => x.trim().toLowerCase() === m.trim().toLowerCase());
  /** Recipes link by name, so a rename changes every recipe using it in the same database step, after a warning. */
  const rename = async (to: string) => {
    const next = to.trim();
    if (!next || next === name) return;
    if (hasPendingSave()) { toast("Wait a moment", { description: "Your last change is still saving. Try the rename again in a second." }); return; }
    let orgNames: string[];
    try { orgNames = await impactFn({ data: { ingredientId: id } }); }
    catch (e) { toast.error("Not renamed", { description: (e as Error).message }); return; }
    const n = recipesUsing(s.cocktails, name);
    if (!confirm(`Rename ${name} to ${next}?\n\nThis renames it in ${orgNames.join(", ")}.${n ? ` ${n} recipe${n === 1 ? " uses" : "s use"} it and will be updated to the new name.` : ""}`)) return;
    setSt("saving");
    try {
      const changed = await renameFn({ data: { ingredientId: id, name: next } });
      setSt("saved");
      toast.success(`Renamed to ${next}`, { description: changed ? `${changed} recipe${changed === 1 ? "" : "s"} updated.` : undefined });
    } catch (e) { setSt((e as Error).message); toast.error("Not renamed", { description: (e as Error).message }); }
    await loadBar(true);
    void announceBarChange();
    await onChanged();
  };
  const k = `${id}-${name}-${category}-${abv}-${bottleMl}-${referencePrice}-${substitutes.join(",")}-${onMoreToSip}-${sellPrice}-${sipMenus.join("|")}`;
  return (
    <div key={k} className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3">
      <p className="label col-span-2">Shared definition (Super Admin)</p>
      <label className="col-span-2"><span className="label">Name (renaming updates every organisation and recipe using it)</span><input className="field mt-1 w-full" defaultValue={name} onBlur={(e) => void rename(e.target.value)} /></label>
      <label className="col-span-2"><span className="label">Category (use / for subcategory)</span><input className="field mt-1 w-full" defaultValue={category ?? ""} onBlur={(e) => e.target.value !== (category ?? "") && void upd({ category: e.target.value })} /></label>
      <label><span className="label">Reference price</span><input type="number" className="field mt-1 w-full" defaultValue={referencePrice ?? ""} onBlur={(e) => num(e.target.value) !== (referencePrice ?? null) && void upd({ reference_price: num(e.target.value) })} /></label>
      <label><span className="label">Bottle ml</span><input type="number" className="field mt-1 w-full" defaultValue={bottleMl ?? ""} onBlur={(e) => num(e.target.value) !== bottleMl && void upd({ bottle_ml: num(e.target.value) })} /></label>
      <label><span className="label">ABV %</span><input type="number" className="field mt-1 w-full" defaultValue={abv ?? ""} onBlur={(e) => num(e.target.value) !== abv && void upd({ abv: num(e.target.value) })} /></label>
      <label><span className="label">Substitutes</span><input className="field mt-1 w-full" defaultValue={substitutes.join(", ")} onBlur={(e) => { const subs = e.target.value.split(",").map((x) => x.trim()).filter(Boolean); if (subs.join(",") !== substitutes.join(",")) void upd({ substitutes: subs }); }} /></label>
      {/* Automatic lists everything but syrups (customerFacingCategory); Never hides an item guests don't order (bitters, foamer), Always shows a syrup. */}
      <label className="col-span-2"><span className="label">More to Sip (QR menu, while in stock)</span>
        <select className="field mt-1 w-full" defaultValue={onMoreToSip === null ? "auto" : onMoreToSip ? "on" : "off"} onChange={(e) => void sip(e.target.value === "auto" ? null : e.target.value === "on", sellPrice)}>
          <option value="auto">Automatic: {customerFacingCategory(category) ? "listed while in stock" : "not listed (syrups)"}</option>
          <option value="on">Always list it</option>
          <option value="off">Never list it</option>
        </select>
      </label>
      <label><span className="label">Selling price (QR menu)</span><input type="number" min={0} step="any" className="field mt-1 w-full" placeholder="None" defaultValue={sellPrice ?? ""} onBlur={(e) => num(e.target.value) !== sellPrice && void sip(onMoreToSip, num(e.target.value))} /></label>
      {s.sections.length > 0 && (
        <fieldset className="col-span-2">
          <legend className="label">More to Sip menus (filters on the QR menu; All shows it anyway)</legend>
          <div className="mt-1 flex flex-wrap gap-2">
            {s.sections.map((m) => (
              <label key={m} className={`chip cursor-pointer ${onMenu(m) ? "chip-on" : ""}`}>
                <input type="checkbox" className="sr-only" checked={onMenu(m)} onChange={(e) => void saveMenus(e.target.checked ? [...sipMenus, m] : sipMenus.filter((x) => x.trim().toLowerCase() !== m.trim().toLowerCase()))} />
                {m}
              </label>
            ))}
          </div>
          {sipMenus.filter((x) => !s.sections.some((m) => m.trim().toLowerCase() === x.trim().toLowerCase())).map((x) => (
            <p key={x} className="mt-1 text-xs text-muted-foreground">Also on "{x}", which isn't a menu any more. <button type="button" className="underline" onClick={() => void saveMenus(sipMenus.filter((y) => y !== x))}>Remove</button></p>
          ))}
        </fieldset>
      )}
      <Status st={st} />
    </div>
  );
}

function Status({ st }: { st: string }) {
  if (!st) return null;
  if (st === "saving") return <p className="col-span-2 text-xs text-muted-foreground">Saving…</p>;
  if (st === "saved") return <p className="col-span-2 text-xs text-primary">Saved</p>;
  return <p className="col-span-2 break-words text-xs text-destructive" role="alert">{st}</p>;
}

// ---- All Venues (Super Admin): the Six by Nico library as today, with the venues holding each ingredient ----
function LibraryView({ q, onlyShelf, onPick }: { q: string; onlyShelf: boolean; onPick: (s: VenueScope) => void }) {
  const s = useStore();
  const addFn = useServerFn(addLibraryIngredients), overviewFn = useServerFn(getOverview);
  const [editing, setEditing] = useState<string | null>(null);
  const [newName, setNewName] = useState("");
  const [adding, setAdding] = useState(false);
  const overview = useQuery({ queryKey: ["inventory", "overview", "all"], queryFn: () => overviewFn({ data: { scope: "all" } }) });
  // Keyed by exact name, the same grouping as the All Venues overview, so brands whose names differ only by case or spacing stay apart.
  const heldBy = useMemo(() => holdersByName(overview.data?.rows ?? []), [overview.data]);
  const holdersOf = (name: string): Holders => (overview.isLoading ? "loading" : overview.isError ? "error" : heldBy.get(name) ?? []);
  const list = s.ingredients.filter((i) => [i.name, i.product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase())) && (!onlyShelf || s.shelf.includes(i.name)));
  const groups = byCategory(list, (i) => i.category);
  const add = async (name: string) => {
    setAdding(true);
    try { await addFn({ data: { names: [name] } }); await refreshIngredients(); setEditing(name); setNewName(""); toast.success(`${name} added to the library`); }
    catch (e) { toast.error(`${name} not added`, { description: (e as Error).message }); }
    finally { setAdding(false); }
  };
  return (
    <>
      <div className="mb-6 flex flex-wrap gap-2">
        <input className="field min-w-0 flex-1 sm:flex-none" placeholder="New ingredient" aria-label="New ingredient" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <button className="btn" disabled={adding || !newName.trim() || s.ingredients.some((i) => normName(i.name) === normName(newName))} onClick={() => void add(newName.trim())}>{adding ? "Adding…" : "Add to library"}</button>
      </div>
      {overview.isError && <p className="panel mb-6 text-destructive">Couldn't load which venues hold each ingredient. {(overview.error as Error).message} <button className="underline" onClick={() => void overview.refetch()}>Try again</button></p>}
      {overview.isLoading && <p className="mb-4 text-xs text-muted-foreground">Loading which venues hold each ingredient…</p>}
      {s.ingredients.length === 0 && <p className="panel text-muted-foreground">The ingredient library is empty.</p>}
      {s.ingredients.length > 0 && list.length === 0 && <p className="text-muted-foreground">No ingredients match.</p>}
      <div className="space-y-8">
        {Object.entries(groups).sort().map(([cat, items]) => (
          <section key={cat}>
            <h2 className="label mb-3">{cat}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((i) => <LibraryCard key={i.name} i={i} holders={holdersOf(i.name)} open={editing === i.name} onToggle={() => setEditing(editing === i.name ? null : i.name)} onPick={onPick} />)}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

type Holders = ReturnType<typeof byIngredient>[number]["venues"] | "loading" | "error";
const HolderChips = ({ name, venues, onPick }: { name: string; venues: ReturnType<typeof byIngredient>[number]["venues"]; onPick: (s: VenueScope) => void }) => (
  <div className="mt-2 flex flex-wrap gap-1" aria-label={`Venues holding ${name}`}>
    {venues.map((v) => <button key={v.rowId} className={`chip ${v.low || v.qty === 0 ? "chip-on" : ""}`} title={v.product ?? undefined} onClick={() => onPick({ kind: "venue", id: v.venueId })}>{holdingLabel(v)}: {v.qty === null ? "Not counted" : `${v.qty}${v.unit ? ` × ${v.unit}` : ""}`}</button>)}
  </div>
);

function LibraryCard({ i, holders, open, onToggle, onPick }: { i: Ingredient; holders: Holders; open: boolean; onToggle: () => void; onPick: (s: VenueScope) => void }) {
  const s = useStore();
  const on = s.shelf.includes(i.name);
  const uses = recipesUsing(s.cocktails, i.name);
  return (
    <div className={cardClass(on)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-medium">{i.name}</p>
          {i.product && <p className="text-xs text-primary">{i.product}</p>}
          {isCustomerDrink({ onMoreToSip: i.onMoreToSip ?? null, category: i.category }) && <p className="text-xs text-primary">On More to Sip{i.sellPrice != null ? ` · sells at ${money(i.sellPrice, s)}` : ""}</p>}
          <p className="text-xs text-muted-foreground">{i.category} · {i.abv ?? "—"}% · {money(i.price, s)}/{i.bottleMl ?? "—"}ml · in {uses} recipes</p>
        </div>
        <button className={`chip shrink-0 ${on ? "chip-on" : ""}`} onClick={() => setState((st) => ({ shelf: toggleIn(st.shelf, i.name) }))}>{on ? "✓ Have" : "Add"}</button>
      </div>
      {holders === "loading" ? <p className="mt-2 text-xs text-muted-foreground">Loading venues…</p>
        : holders === "error" ? <p className="mt-2 text-xs text-destructive">Couldn't load which venues hold this.</p>
        : holders.length > 0 ? <HolderChips name={i.name} venues={holders} onPick={onPick} />
        : <p className="mt-2 text-xs text-muted-foreground">Not held by any venue.</p>}
      <div className="mt-2 flex gap-3 text-xs">
        <button className="text-muted-foreground hover:text-primary" onClick={onToggle}>Edit</button>
        <button className="text-muted-foreground hover:text-primary" onClick={() => setState((st) => ({ shopping: toggleIn(st.shopping, i.name) }))}>{s.shopping.includes(i.name) ? "Remove from list" : "Add to list"}</button>
      </div>
      {open && i.id && <DefinitionEditor id={i.id} name={i.name} category={i.category} abv={i.abv} bottleMl={i.bottleMl} referencePrice={i.price} substitutes={i.substitutes ?? []} onMoreToSip={i.onMoreToSip ?? null} sellPrice={i.sellPrice ?? null} sipMenus={i.sipMenus ?? []} onChanged={refreshIngredients} />}
    </div>
  );
}

// ---- One brand (Super Admin): what its venues hold. Definitions are edited from a venue or All Venues. ----
function BrandView({ scope, q, onlyInStock, onPick }: { scope: VenueScope; q: string; onlyInStock: boolean; onPick: (s: VenueScope) => void }) {
  const s = useStore();
  const overviewFn = useServerFn(getOverview);
  const key = scopeParam(scope);
  const overview = useQuery({ queryKey: ["inventory", "overview", key], queryFn: () => overviewFn({ data: { scope: key } }) });
  const rows: OverviewRow[] = overview.data?.rows ?? [];
  const holdings = useMemo(() => byIngredient(rows, scope), [rows, scope]);
  if (overview.isLoading) return <p className="panel text-muted-foreground">Loading ingredients…</p>;
  if (overview.isError) return <p className="panel text-destructive">Couldn't load ingredients. {(overview.error as Error).message} <button className="underline" onClick={() => void overview.refetch()}>Try again</button></p>;
  if (!rows.length) return <p className="panel text-muted-foreground">No venue in this brand holds an ingredient yet.</p>;
  // In stock somewhere in the brand: at least one venue holds it in stock or running low.
  const held = (h: (typeof holdings)[number]) => h.venues.some((v) => isInStock(stockStatus(v.qty)));
  const list = holdings.filter((h) => h.name.toLowerCase().includes(q.toLowerCase()) && (!onlyInStock || held(h)));
  const groups = byCategory(list, (h) => h.category ?? "Other");
  return (
    <>
      <p className="mb-4 text-sm text-muted-foreground">Choose a venue to edit its ingredients, or All Venues to edit the shared library.</p>
      {list.length === 0 && <p className="text-muted-foreground">No ingredients match.</p>}
      <div className="space-y-8">
        {Object.entries(groups).sort().map(([cat, items]) => (
          <section key={cat}>
            <h2 className="label mb-3">{cat}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((h) => (
                <div key={h.key} className={cardClass(held(h))}>
                  <p className="break-words font-medium">{h.name}</p>
                  <p className="text-xs text-muted-foreground">{h.category ?? "Other"} · held at {h.venues.length} venue{h.venues.length === 1 ? "" : "s"} · in {recipesUsing(s.cocktails, h.name)} recipes</p>
                  <HolderChips name={h.name} venues={h.venues} onPick={onPick} />
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </>
  );
}

// ---- One venue: its catalogue ----
function VenueCatalogue({ venueId, organisationId, venueName, menus, menusState, onMenusRetry, q, onlyInStock }: { venueId: string; organisationId: string | null; venueName: string; menus: string[] | null; menusState: "ok" | "loading" | "error"; onMenusRetry: () => void; q: string; onlyInStock: boolean }) {
  const { isAdmin, role } = Route.useRouteContext();
  const s = useStore();
  const qc = useQueryClient();
  const catalogueFn = useServerFn(getCatalogue), restoreFn = useServerFn(restoreVenueIngredient);
  const showCosts = can(role, "seeCosts"), editor = can(role, "editCatalogue"), approver = can(role, "reviewStockItems");
  const catalogue = useQuery({ queryKey: ["inventory", "catalogue", venueId], queryFn: () => catalogueFn({ data: { venueId } }) });
  // The brand's suppliers, for the Supplier dropdown and to mark an archived one. The same query as New order: staff get their own brand's, the Super Admin asks for this venue's brand.
  const suppliersFn = useServerFn(getSuppliers);
  const suppliers = useQuery({
    queryKey: ["purchasing", "suppliers", organisationId ?? "own", venueId], enabled: showCosts && (!isAdmin || !!organisationId),
    queryFn: () => suppliersFn({ data: { ...(organisationId ? { organisationId } : {}), venueId } }),
  });
  const [editing, setEditing] = useState<string | null>(null);
  const [history, setHistory] = useState<{ id: string; name: string } | null>(null);
  const [dialog, setDialog] = useState<{ name?: string } | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  // Staff recipes are already their menus' (server-filtered); the Super Admin's are all, so filter to this venue's menus.
  const menuNames = useMemo(() => menuIngredientNames(s.cocktails, isAdmin ? menus ?? [] : undefined), [s.cocktails, menus, isAdmin]);
  const all = catalogue.data ?? [];
  const active = useMemo(() => all.filter((r) => !r.removedAt), [all]);
  const removed = useMemo(() => all.filter((r) => r.removedAt), [all]);
  const missing = useMemo(() => missingFromCatalogue(menuNames, all), [menuNames, all]);
  const match = (name: string, product?: string | null) => [name, product ?? ""].some((x) => x.toLowerCase().includes(q.toLowerCase()));
  const list = active.filter((r) => match(r.name, r.product) && (!onlyInStock || isInStock(stockStatus(r.qty, r.minQty ?? undefined))));
  const groups = byCategory(list, (r) => r.category || "Other");
  // Stock shows the same records: re-read here, tell other screens, and for venue staff refresh what their recipes can make.
  const changed = () => { inventoryChanged(qc); if (!isAdmin) void loadBar(false); };
  const restore = async (r: CatalogueRow) => {
    setRestoring(r.id);
    try { await restoreFn({ data: { venueIngredientId: r.id } }); toast.success(`${r.name} restored`, { description: `Back on ${venueName}'s Stock list with its last count.` }); changed(); }
    catch (e) { toast.error(`${r.name} not restored`, { description: (e as Error).message }); }
    finally { setRestoring(null); }
  };

  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 text-sm text-muted-foreground">{catalogue.data ? `${active.length} ingredient${active.length === 1 ? "" : "s"} at ${venueName}` : ""}</p>
        <button className="btn" onClick={() => setDialog({})}>{approver ? "Add item" : "Request item"}</button>
      </div>
      {catalogue.isLoading && <p className="panel text-muted-foreground">Loading ingredients…</p>}
      {catalogue.isError && <p className="panel text-destructive">Couldn't load this venue's ingredients. {(catalogue.error as Error).message} <button className="underline" onClick={() => void catalogue.refetch()}>Try again</button></p>}
      {catalogue.data && active.length === 0 && <p className="panel text-muted-foreground">{venueName} doesn't have any ingredients yet.{approver ? " Add the first one above." : " Request one above."}</p>}
      {active.length > 0 && list.length === 0 && <p className="mb-6 text-muted-foreground">No ingredients match.</p>}
      <div className="space-y-8">
        {Object.entries(groups).sort().map(([cat, items]) => (
          <section key={cat}>
            <h2 className="label mb-3">{cat}</h2>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((r) => <VenueCard key={r.id} r={r} venueName={venueName} suppliers={suppliers.data ?? null} suppliersError={suppliers.isError ? (suppliers.error as Error).message : null} showCosts={showCosts} editor={editor} open={editing === r.id} onToggle={() => setEditing(editing === r.id ? null : r.id)} onHistory={() => setHistory({ id: r.id, name: r.name })} onChanged={changed} />)}
            </div>
          </section>
        ))}
      </div>

      {catalogue.data && menusState === "error" && <p className="panel mt-8 text-destructive" role="alert">Couldn't load this venue's menus, so the ingredients used on them but not in the catalogue can't be listed. <button className="underline" onClick={onMenusRetry}>Try again</button></p>}
      {catalogue.data && menusState === "loading" && <p className="mt-8 text-xs text-muted-foreground">Loading this venue's menus…</p>}
      {catalogue.data && menusState === "ok" && missing.length > 0 && (
        <section className="panel mt-8" aria-label="Used on your menus, not in your catalogue">
          <h2 className="label mb-1">Used on your menus, not in your catalogue</h2>
          <p className="mb-2 text-xs text-muted-foreground">Nothing is added automatically. {approver ? "Add puts it on this venue's list now." : "Add sends a request for a manager or supervisor to approve."}</p>
          <ul className="divide-y divide-border">
            {missing.map((n) => {
              const act = missingAction(n, all, { restore: editor, approve: approver });
              return (
                <li key={n} className="flex items-center justify-between gap-2 py-2 text-sm">
                  <span className="min-w-0 break-words">{n}{act.kind === "restore" && <span className="text-xs text-muted-foreground"> · removed earlier</span>}</span>
                  {act.kind === "restore" ? <button className="btn-ghost py-1" disabled={restoring === act.row.id} onClick={() => void restore(act.row)}>{restoring === act.row.id ? "Restoring…" : "Restore"}</button>
                    : act.kind === "removed" ? <span className="shrink-0 text-right text-xs text-muted-foreground">Removed: ask your Venue Manager to restore it</span>
                    : <button className="btn-ghost py-1" onClick={() => setDialog({ name: n })}>{act.kind === "add" ? "Add" : "Request"}</button>}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {editor && removed.length > 0 && (
        <section className="panel mt-8" aria-label="Removed ingredients">
          <h2 className="label mb-2">Removed ({removed.length})</h2>
          <ul className="divide-y divide-border">
            {removed.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                <span className="min-w-0 break-words">{r.name}{r.product && <span className="text-xs text-muted-foreground"> · {r.product}</span>}</span>
                <span className="flex shrink-0 gap-2">
                  <button className="btn-ghost py-1" onClick={() => setHistory({ id: r.id, name: r.name })}>History</button>
                  <button className="btn-ghost py-1" disabled={restoring === r.id} onClick={() => void restore(r)}>{restoring === r.id ? "Restoring…" : "Restore"}</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <StockHistory item={history} onClose={() => setHistory(null)} />
      <RequestItemDialog open={!!dialog} onOpenChange={(o) => !o && setDialog(null)} venueId={venueId} venueName={venueName} existing={null} approver={approver} initialName={dialog?.name} onDone={changed} />
    </>
  );
}

function VenueCard({ r, venueName, suppliers, suppliersError, showCosts, editor, open, onToggle, onHistory, onChanged }: { r: CatalogueRow; venueName: string; suppliers: SupplierRow[] | null; suppliersError: string | null; showCosts: boolean; editor: boolean; open: boolean; onToggle: () => void; onHistory: () => void; onChanged: () => void }) {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  const qc = useQueryClient();
  const updFn = useServerFn(updateVenueIngredient), removeFn = useServerFn(removeVenueIngredient), supplierFn = useServerFn(setItemSupplier);
  const linked = suppliers?.find((x) => x.id === r.supplierId);
  // The item's supplier by name, marked when the brand has archived it; "—" when none.
  const supplierName = r.supplierId ? `${linked?.name ?? r.supplier ?? "Unknown supplier"}${linked?.archivedAt ? " (archived)" : ""}` : "—";
  const saveSupplier = async (supplierId: string | null) => {
    if (supplierId === (r.supplierId ?? null)) return;
    setSt("saving");
    try {
      await supplierFn({ data: { venueIngredientId: r.id, supplierId } });
      setSt("saved"); toast.success(`${r.name} saved`); onChanged();
      void qc.invalidateQueries({ queryKey: ["purchasing"] });
    } catch (e) { setSt((e as Error).message); toast.error(`${r.name} not saved`, { description: (e as Error).message }); }
  };
  const [st, setSt] = useState("");
  const [removing, setRemoving] = useState(false);
  // The card's status is the Stock page's: the same records and the same rule.
  const status = stockStatus(r.qty, r.minQty ?? undefined);
  const on = isInStock(status);
  const price = r.price ?? r.referencePrice;
  const size = r.bottleMl ?? r.ingredientBottleMl;
  const save = async (fields: Record<string, unknown>) => {
    setSt("saving");
    try { await updFn({ data: { venueIngredientId: r.id, fields } }); setSt("saved"); toast.success(`${r.name} saved`); onChanged(); }
    catch (e) { setSt((e as Error).message); toast.error(`${r.name} not saved`, { description: (e as Error).message }); }
  };
  const remove = async () => {
    if (!confirm(`Remove ${r.name} from ${venueName}?\n\nIts history is kept and a manager can restore it.`)) return;
    setRemoving(true);
    try { await removeFn({ data: { venueIngredientId: r.id } }); toast.success(`${r.name} removed`, { description: `It's off ${venueName}'s Stock list too. Restore it from Removed below.` }); onChanged(); }
    catch (e) { toast.error(`${r.name} not removed`, { description: (e as Error).message }); setSt((e as Error).message); }
    finally { setRemoving(false); }
  };
  const key = `${r.id}-${r.product}-${r.unit}-${r.bottleMl}-${r.price}-${r.supplier}-${r.itemCode}`;
  return (
    <div className={cardClass(on)}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="break-words font-medium">{r.name}</p>
          {r.product && <p className="break-words text-xs text-primary">{r.product}</p>}
          {isCustomerDrink({ onMoreToSip: r.onMoreToSip ?? null, category: r.category }) && <p className="text-xs text-primary">On More to Sip</p>}
          <p className="text-xs text-muted-foreground">{r.category ?? "Other"} · {r.abv ?? "—"}%{showCosts && <> · {money(price, s)}/{size ?? "—"}ml</>} · in {recipesUsing(s.cocktails, r.name)} recipes</p>
          <p className="text-xs text-muted-foreground">{r.qty === null ? "Not counted" : `${r.qty}${r.unit ? ` × ${r.unit}` : ""}`} · {stockStatusLabel[status]}</p>
          {showCosts && <p className="break-words text-xs text-muted-foreground">Supplier: {supplierName}{r.itemCode && ` · ${r.itemCode}`}</p>}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-xs">
        {(editor || isAdmin) && <button className="text-muted-foreground hover:text-primary" aria-expanded={open} onClick={onToggle}>Edit</button>}
        <button className="text-muted-foreground hover:text-primary" onClick={onHistory}>History</button>
        {isAdmin && <button className="text-muted-foreground hover:text-primary" onClick={() => setState((x) => ({ shopping: toggleIn(x.shopping, r.name) }))}>{s.shopping.includes(r.name) ? "Remove from list" : "Add to list"}</button>}
        {editor && <button className="text-muted-foreground hover:text-destructive" disabled={removing} onClick={() => void remove()}>{removing ? "Removing…" : "Remove"}</button>}
      </div>
      {!open && st && st !== "saving" && st !== "saved" && <p className="mt-1 break-words text-xs text-destructive" role="alert">{st}</p>}
      {open && (
        <>
          {editor && (
            <div key={key} className="mt-3 grid grid-cols-2 gap-2">
              <p className="label col-span-2">At {venueName}</p>
              <label className="col-span-2"><span className="label">Product / brand</span><input className="field mt-1 w-full" defaultValue={r.product ?? ""} onBlur={(e) => txt(e.target.value) !== r.product && void save({ product: txt(e.target.value) })} /></label>
              <label><span className="label">Unit</span><input className="field mt-1 w-full" defaultValue={r.unit ?? ""} onBlur={(e) => txt(e.target.value) !== r.unit && void save({ unit: txt(e.target.value) })} /></label>
              <label><span className="label">Bottle ml</span><input type="number" className="field mt-1 w-full" defaultValue={r.bottleMl ?? ""} onBlur={(e) => num(e.target.value) !== r.bottleMl && void save({ bottle_ml: num(e.target.value) })} /></label>
              {showCosts && <>
                <label><span className="label">Price</span><input type="number" step="any" className="field mt-1 w-full" defaultValue={r.price ?? ""} onBlur={(e) => num(e.target.value) !== (r.price ?? null) && void save({ price: num(e.target.value) })} /></label>
                {/* The linked supplier (supplier_id), chosen from the brand's active suppliers. An archived one stays shown until another is picked. */}
                <label><span className="label">Supplier</span>
                  {suppliers
                    ? <select className="field mt-1 w-full" value={r.supplierId ?? ""} onChange={(e) => void saveSupplier(e.target.value || null)}>
                        <option value="">No supplier</option>
                        {supplierChoices(suppliers, r.supplierId, r.supplier).map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                      </select>
                    : <p className="field mt-1 w-full truncate text-muted-foreground" title={suppliersError ?? undefined}>{suppliersError ? `${supplierName} (couldn't load suppliers)` : supplierName}</p>}
                </label>
                <label className="col-span-2"><span className="label">Item code</span><input className="field mt-1 w-full" defaultValue={r.itemCode ?? ""} onBlur={(e) => txt(e.target.value) !== (r.itemCode ?? null) && void save({ item_code: txt(e.target.value) })} /></label>
              </>}
              <Status st={st} />
            </div>
          )}
          {isAdmin && <DefinitionEditor id={r.ingredientId} name={r.name} category={r.category} abv={r.abv} bottleMl={r.ingredientBottleMl} referencePrice={r.referencePrice} substitutes={r.substitutes} onMoreToSip={r.onMoreToSip ?? null} sellPrice={r.sellPrice ?? null} sipMenus={r.sipMenus ?? []} onChanged={() => { onChanged(); return refreshIngredients(); }} />}
        </>
      )}
    </div>
  );
}
