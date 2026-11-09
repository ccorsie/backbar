import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { PageTitle } from "@/components/AppNav";
import { supabase } from "@/integrations/supabase/client";
import { courseOf, menuOrder, type Cocktail } from "@/lib/cocktails";
import { announceBarChange } from "@/lib/live";
import { meta } from "@/lib/meta";
import { formatMoney, shownPrice } from "@/lib/prices";
import { getCatalogue } from "@/lib/inventory.functions";
import type { CatalogueRow } from "@/lib/inventory";
import { readSipEdits, sipAddHere, sipCategory, sipEditorItems, sipRemoveHere, type VenueSipEdits } from "@/lib/more-to-sip";
import { can } from "@/lib/permissions";
import { useStore } from "@/lib/store";
import { addHere, placementsAt, readEdits, removeHere, type MenuVenue, type VenueMenuEdits } from "@/lib/venue-menu";

// One venue's own menu: add or remove drinks on its menus here only. The bar's drinks list and every other venue stay as they are (src/lib/venue-menu.ts).
export const Route = createFileRoute("/_authenticated/venues_/$id/menu")({
  head: () => meta("Edit venue menu", "Add or remove drinks on one venue's menus."),
  component: VenueMenuPage,
});

type Row = { id: string; name: string; menus: string[]; organisation_id: string | null; active: boolean; public_token: string; menu_removed: unknown; menu_added: unknown; sip_removed: unknown; sip_added: unknown };

function VenueMenuPage() {
  const { role } = Route.useRouteContext();
  // Head office (Super Admin, User Admin): every venue's menu. Prices only for roles that see the bar's prices (never a User Admin).
  const manages = can(role, "manageVenues"), prices = can(role, "seeCosts");
  const { id } = Route.useParams();
  const s = useStore();
  const qc = useQueryClient();
  // The menu filter, as on the Cocktails page: "" is All. It only narrows what is shown; every add and remove still saves to this venue alone.
  const [selected, setSelected] = useState("");
  const venue = useQuery({
    queryKey: ["venues", id], enabled: manages,
    queryFn: async () => {
      const { data, error } = await supabase.from("venues").select("id, name, menus, organisation_id, active, public_token, menu_removed, menu_added, sip_removed, sip_added").eq("id", id).is("deleted_at", null).maybeSingle();
      if (error) throw error;
      return data as Row | null;
    },
  });
  // The venue's stock list, as the Ingredients and Stock pages read it (same records and query key, so a stock change re-reads it here too).
  const catalogueFn = useServerFn(getCatalogue);
  const stock = useQuery({ queryKey: ["inventory", "catalogue", id], enabled: manages, queryFn: () => catalogueFn({ data: { venueId: id } }) });
  // Each change saves straight away, like the menu chips on the Venues page, and tells open screens (and this venue's staff) to re-read.
  const save = useMutation({
    mutationFn: async ({ values }: { values: { menu_removed: VenueMenuEdits["removed"]; menu_added: VenueMenuEdits["added"] } | { sip_removed: string[]; sip_added: string[] }; done: string }) => {
      const { error } = await supabase.from("venues").update(values).eq("id", id);
      if (error) throw new Error(error.message);
    },
    onSuccess: (_r, { done }) => { void qc.invalidateQueries({ queryKey: ["venues"] }); void announceBarChange(); toast.success(done); },
    onError: (e: Error) => toast.error("Not saved", { description: e.message }),
  });

  const back = <Link to="/venues" className="text-sm text-muted-foreground hover:text-primary">← Venues</Link>;
  if (!manages) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only head office can manage venues.</p></main>;
  if (venue.isLoading) return <main className="mx-auto max-w-4xl px-5 py-10">{back}<p className="mt-6 text-muted-foreground">Loading…</p></main>;
  if (venue.isError) return <main className="mx-auto max-w-4xl px-5 py-10">{back}<p className="panel mt-6 text-destructive">Couldn't load this venue. {(venue.error as Error).message} <button className="underline" onClick={() => void venue.refetch()}>Try again</button></p></main>;
  const v = venue.data;
  if (!v) return <main className="mx-auto max-w-4xl px-5 py-10">{back}<p className="mt-6 text-muted-foreground">This venue no longer exists.</p></main>;

  const edits = readEdits(v.menu_removed, v.menu_added);
  const at: MenuVenue = { menus: v.menus, organisationId: v.organisation_id, edits };
  // The venue's menus as its QR menu orders them: the bar's menu order, only those switched on here.
  const menus = s.sections.filter((m) => v.menus.includes(m));
  const change = (next: VenueMenuEdits, done: string) => save.mutate({ values: { menu_removed: next.removed, menu_added: next.added }, done });
  const sipEdits = readSipEdits(v.sip_removed, v.sip_added);
  const sipChange = (next: VenueSipEdits, done: string) => save.mutate({ values: { sip_removed: next.removed, sip_added: next.added }, done });
  // Counts are what this venue lists (its edits included). A menu switched off since it was chosen falls back to All.
  const count = (m: string) => s.cocktails.filter((c) => placementsAt(c, at).includes(m)).length;
  const all = s.cocktails.filter((c) => placementsAt(c, at).some((m) => menus.includes(m))).length;
  const chosen = menus.includes(selected) ? selected : "";
  const shown = chosen ? [chosen] : menus;

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      {back}
      <PageTitle title={`${v.name} menu`} sub="Add or remove drinks for this venue only. The drinks stay in the bar's list and on other venues' menus." >
        {v.active && <a className="btn-ghost" href={`/m/${v.public_token}`} target="_blank" rel="noreferrer">Open menu</a>}
      </PageTitle>
      {menus.length > 0 && (
        <div className="mb-6 flex flex-wrap items-center gap-2" role="group" aria-label="Menus">
          <span className="label mr-1">Menus</span>
          <button className={`chip ${chosen === "" ? "chip-on" : ""}`} aria-pressed={chosen === ""} onClick={() => setSelected("")}>All ({all})</button>
          {menus.map((m) => (
            <button key={m} className={`chip ${chosen === m ? "chip-on" : ""}`} aria-pressed={chosen === m} onClick={() => setSelected(m)}>{m} ({count(m)})</button>
          ))}
        </div>
      )}
      {menus.length === 0 && <p className="panel text-muted-foreground">This venue has no menus switched on. Tick its menus on the <Link to="/venues" className="text-primary underline">Venues</Link> page first.</p>}
      <div className="space-y-6">
        {shown.map((m) => (
          <MenuCard key={m} menu={m} venue={at} edits={edits} cocktails={s.cocktails} priceList={prices ? s.menu : []} currency={s.currency} busy={save.isPending} onChange={change} />
        ))}
        <OtherDrinksCard menu={chosen} stock={stock} edits={sipEdits} currency={s.currency} prices={prices} busy={save.isPending} onChange={sipChange} />
      </div>
    </main>
  );
}

function MenuCard({ menu, venue, edits, cocktails, priceList, currency, busy, onChange }: {
  menu: string; venue: MenuVenue; edits: VenueMenuEdits; cocktails: Cocktail[]; priceList: Parameters<typeof shownPrice>[0]; currency: string; busy: boolean;
  onChange: (next: VenueMenuEdits, done: string) => void;
}) {
  const [pick, setPick] = useState("");
  const listed = menuOrder(cocktails.filter((c) => placementsAt(c, venue).includes(menu)).map((c) => ({ c, tags: c.tags, section: menu })), [menu]).map((x) => x.c);
  const removed = edits.removed.filter((e) => e.menu === menu).map((e) => cocktails.find((c) => c.id === e.cocktailId)).filter((c): c is Cocktail => !!c);
  const addable = cocktails.filter((c) => !listed.some((x) => x.id === c.id)).sort((a, b) => a.name.localeCompare(b.name));
  const addedHere = (c: Cocktail) => edits.added.some((e) => e.cocktailId === c.id && e.menu === menu);
  const price = (c: Cocktail) => { const p = shownPrice(priceList, c.id, menu); return p.flat ? null : p.price; };
  const add = () => {
    const c = cocktails.find((x) => x.id === pick);
    if (!c) return;
    onChange(addHere(edits, { cocktailId: c.id, menu }, c, venue), `${c.name} added to ${menu} here`);
    setPick("");
  };
  return (
    <section className="panel" aria-labelledby={`menu-${menu}`}>
      <h2 id={`menu-${menu}`} className="font-display text-2xl">{menu}</h2>
      <p className="text-sm text-muted-foreground">{listed.length} drink{listed.length === 1 ? "" : "s"} on this venue's {menu} menu</p>
      <ul className="mt-3 divide-y divide-border">
        {listed.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span className="min-w-0 break-words">
              {c.name}
              <span className="text-xs text-muted-foreground">{courseOf(c) ? ` · ${courseOf(c)}` : ""}{price(c) != null ? ` · ${formatMoney(price(c), currency)}` : ""}</span>
              {addedHere(c) && <span className="chip ml-2 text-xs">Added here</span>}
            </span>
            <button className="btn-ghost py-1" disabled={busy} onClick={() => onChange(removeHere(edits, { cocktailId: c.id, menu }), `${c.name} removed from ${menu} here`)}>Remove</button>
          </li>
        ))}
        {listed.length === 0 && <li className="py-2 text-sm text-muted-foreground">No drinks on this menu here.</li>}
      </ul>
      {removed.length > 0 && (
        <div className="mt-4">
          <p className="label">Removed at this venue</p>
          <ul className="mt-1 divide-y divide-border">
            {removed.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-muted-foreground">
                <span className="min-w-0 break-words">{c.name}</span>
                <button className="btn-ghost py-1" disabled={busy} onClick={() => onChange(addHere(edits, { cocktailId: c.id, menu }, c, venue), `${c.name} back on ${menu} here`)}>Put back</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <form className="mt-4 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}>
        <select className="field min-w-0 flex-1" aria-label={`Drink to add to ${menu}`} value={pick} onChange={(e) => setPick(e.target.value)}>
          <option value="">Add a drink to {menu} here…</option>
          {addable.map((c) => <option key={c.id} value={c.id}>{c.name}{c.section ? ` (${c.section})` : ""}</option>)}
        </select>
        <button className="btn" disabled={!pick || busy}>Add</button>
      </form>
    </section>
  );
}

/** The venue's other drinks: what it has in stock now (not syrups), as its QR menu's More to Sip page lists them. Remove and Add change this venue only;
 *  the item stays on its stock list, in the brand's ingredients and at every other venue. Under a menu pill, only items assigned to that menu. */
function OtherDrinksCard({ menu, stock, edits, currency, prices, busy, onChange }: {
  menu: string; prices: boolean; stock: { data?: CatalogueRow[] | undefined; isLoading: boolean; isError: boolean; error: unknown; refetch: () => unknown }; edits: VenueSipEdits; currency: string; busy: boolean;
  onChange: (next: VenueSipEdits, done: string) => void;
}) {
  const rows = (stock.data ?? []).map((r) => ({ ...r, onMoreToSip: r.onMoreToSip ?? null, sellPrice: r.sellPrice ?? null, sipMenus: r.sipMenus ?? [] }));
  const onMenu = (r: (typeof rows)[number]) => !menu || r.sipMenus.some((x) => x.trim().toLowerCase() === menu.trim().toLowerCase());
  const items = sipEditorItems(rows, edits).filter(onMenu);
  const listed = items.filter((r) => r.listed), notListed = items.filter((r) => !r.listed);
  const line = (r: (typeof items)[number]) => (
    <span className="min-w-0 break-words">{r.name}<span className="text-xs text-muted-foreground"> · {sipCategory(r.category)}{prices && r.sellPrice != null ? ` · ${formatMoney(r.sellPrice, currency)}` : ""}</span></span>
  );
  return (
    <section className="panel" aria-labelledby="other-drinks">
      <h2 id="other-drinks" className="font-display text-2xl">Other drinks</h2>
      <p className="text-sm text-muted-foreground">In stock here now, except syrups. Shown on this venue's More to Sip page{menu ? `, under ${menu}` : ""}. Removing hides it from this venue's QR menu only.</p>
      {stock.isLoading && <p className="mt-3 text-sm text-muted-foreground">Loading this venue's stock…</p>}
      {stock.isError && <p className="mt-3 text-sm text-destructive">Couldn't load this venue's stock. {(stock.error as Error).message} <button className="underline" onClick={() => void stock.refetch()}>Try again</button></p>}
      {stock.data && (
        <>
          <ul className="mt-3 divide-y divide-border">
            {listed.map((r) => (
              <li key={r.ingredientId} className="flex flex-wrap items-center justify-between gap-2 py-2">
                {line(r)}
                <button className="btn-ghost py-1" disabled={busy} onClick={() => onChange(sipRemoveHere(edits, r), `${r.name} removed from More to Sip here`)}>Remove</button>
              </li>
            ))}
            {listed.length === 0 && <li className="py-2 text-sm text-muted-foreground">No other drinks listed{menu ? ` under ${menu}` : ""} here.</li>}
          </ul>
          {notListed.length > 0 && (
            <div className="mt-4">
              <p className="label">In stock, not on this venue's menu</p>
              <ul className="mt-1 divide-y divide-border">
                {notListed.map((r) => (
                  <li key={r.ingredientId} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm text-muted-foreground">
                    {line(r)}
                    <button className="btn-ghost py-1" disabled={busy} onClick={() => onChange(sipAddHere(edits, r), `${r.name} added to More to Sip here`)}>Add</button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
