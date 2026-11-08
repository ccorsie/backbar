import { CocktailImage } from "@/components/CocktailImage";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { useRestaurants } from "@/components/MultiSelect";
import { restaurantsServing, venuesServing } from "@/lib/assignments";
import { courseOf, drinkType, menuOrder, menusOf } from "@/lib/cocktails";
import { useViewAsVenue, ViewAsVenue } from "@/components/ViewAsVenue";
import { meta } from "@/lib/meta";
import { abvOf, costKnown, costOf, editsRecipes, missingFor, money, normalize, pct, setState, useAccess, useStore, useVenue } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/cocktails/")({
  // Head office's "View as venue": venue:<id>, or none for the whole bar.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  head: () => meta("Cocktails", "Your cocktail recipe library: search, filter by what's on your shelf, rate and organise."),
  component: Index,
});

const EMPTY = normalize({ cocktails: [], ingredients: [], shelf: [], collections: [], sections: [] });

function Index() {
  const store = useStore();
  const access = useAccess();
  const { role } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const view = useViewAsVenue(role, search.venue);
  // Viewing as a venue: that venue's bar from the server (nothing while it loads), and no editing.
  const s = view.venueId ? (view.state ?? EMPTY) : store;
  const edits = editsRecipes(access) && !view.venueId;
  const venue = useVenue();
  const [section, setSection] = useState("");
  const [newMenu, setNewMenu] = useState("");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [glass, setGlass] = useState("");
  const [method, setMethod] = useState("");
  const [minRating, setMinRating] = useState(0);
  const [canMake, setCanMake] = useState(false);
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [coll, setColl] = useState("");
  // "" = not chosen: a menu's drinks in menu order (aperitifs, then Cocktail 1, 2, 3…), everything else by name.
  const [sort, setSort] = useState("");
  const order = sort || (section ? "menu" : "name");
  const [type, setType] = useState("");
  const [place, setPlace] = useState("");
  // Head office editing the whole bar: which restaurants serve each drink, from the venues' menus.
  const { restaurants, venues } = useRestaurants(edits);
  const servedBy = (c: (typeof s.cocktails)[number]) => restaurantsServing(c, restaurants, venues).map((r) => r.id);

  const tags = [...new Set(s.cocktails.flatMap((c) => c.tags))].sort();
  const glasses = [...new Set(s.cocktails.map((c) => c.glass))].sort();
  const methods = [...new Set(s.cocktails.map((c) => c.method))].sort();
  const collIds = s.collections.find((c) => c.id === coll)?.cocktailIds;

  let list = s.cocktails.filter((c) => {
    const t = q.toLowerCase();
    if (t && !(c.name.toLowerCase().includes(t) || c.ingredients.some((r) => r.name.toLowerCase().includes(t)))) return false;
    if (section && !menusOf(c).includes(section)) return false;
    if (type && drinkType(c) !== type) return false;
    if (edits && place === "none" && venuesServing(c, venues).length) return false;
    if (edits && place && place !== "none" && !servedBy(c).includes(place)) return false;
    if (tag && !c.tags.includes(tag)) return false;
    if (glass && c.glass !== glass) return false;
    if (method && c.method !== method) return false;
    if (minRating && (s.ratings[c.id] ?? 0) < minRating) return false;
    if (canMake && missingFor(c, s).length) return false;
    if (onlyFavs && !s.favs.includes(c.id)) return false;
    if (collIds && !collIds.includes(c.id)) return false;
    return true;
  });
  list = order === "menu" ? menuOrder(list.map((c) => ({ c, tags: c.tags, section: section || menusOf(c)[0] })), s.sections).map((x) => x.c) : [...list].sort((a, b) =>
    order === "rating" ? (s.ratings[b.id] ?? 0) - (s.ratings[a.id] ?? 0)
    : order === "abv" ? (abvOf(b, s) ?? -1) - (abvOf(a, s) ?? -1)
    : order === "cost" ? (costKnown(a, s) ? costOf(a, s) : Infinity) - (costKnown(b, s) ? costOf(b, s) : Infinity)
    : a.name.localeCompare(b.name));
  const makeable = s.cocktails.filter((c) => !missingFor(c, s).length).length;

  return (
    <main className="mx-auto max-w-6xl px-5 py-10">
      {access === "viewer" && !venue && (
        <p className="panel mb-6 text-primary">Your account isn't linked to a venue yet, so there are no menus to show. Ask the Back Bar admin to add you to your venue.</p>
      )}
      <PageTitle title="Cocktails" sub={`${s.cocktails.length} recipes · ${makeable} you can make right now`}>
        {edits && <Link to="/edit/$id" params={{ id: "new" }} search={section ? { section } : {}} className="btn">+ New cocktail</Link>}
      </PageTitle>
      <ViewAsVenue view={view} what="menus and recipes" onChange={(venue) => void navigate({ search: venue ? { venue } : {} })} />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <span className="label mr-1">Menus</span>
        <button className={`chip ${section === "" ? "chip-on" : ""}`} onClick={() => setSection("")}>All ({s.cocktails.length})</button>
        {s.sections.map((m) => (
          <button key={m} className={`chip ${section === m ? "chip-on" : ""}`} onClick={() => setSection(m)}>
            {m} ({s.cocktails.filter((c) => menusOf(c).includes(m)).length})
          </button>
        ))}
        {edits && (
          <form className="flex gap-1" onSubmit={(e) => { e.preventDefault(); const n = newMenu.trim(); if (!n || s.sections.includes(n)) return; setState((st) => ({ sections: [...st.sections, n] })); setSection(n); setNewMenu(""); }}>
            <input className="field py-1 text-xs" placeholder="New menu…" value={newMenu} onChange={(e) => setNewMenu(e.target.value)} />
            <button className="chip" disabled={!newMenu.trim()}>+ Add</button>
          </form>
        )}
        {edits && section && s.cocktails.every((c) => !menusOf(c).includes(section)) && s.wines.every((w) => w.section !== section) && (
          <button className="chip" onClick={() => { setState((st) => ({ sections: st.sections.filter((x) => x !== section) })); setSection(""); }}>Delete empty menu</button>
        )}
      </div>

      <div className="panel mb-6 space-y-4">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or ingredient…" className="field w-full" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <select className="field" aria-label="Type" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option><option value="aperitif">Aperitifs</option><option value="cocktail">Cocktails</option></select>
          {edits && (
            <select className="field" aria-label="Restaurant" value={place} onChange={(e) => setPlace(e.target.value)}>
              <option value="">All restaurants</option>
              {restaurants.map((r) => <option key={r.id} value={r.id}>Served at {r.name}</option>)}
              <option value="none">Not served at any venue</option>
            </select>
          )}
          <select className="field" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">All tags</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={glass} onChange={(e) => setGlass(e.target.value)}><option value="">All glasses</option>{glasses.map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}><option value="">All methods</option>{methods.map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={minRating} onChange={(e) => setMinRating(+e.target.value)}><option value={0}>Any rating</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}★ and up</option>)}</select>
          <select className="field" value={coll} onChange={(e) => setColl(e.target.value)}><option value="">All collections</option>{s.collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select className="field" value={order} onChange={(e) => setSort(e.target.value)}><option value="menu">Sort: Menu order</option><option value="name">Sort: Name</option><option value="rating">Sort: Rating</option><option value="abv">Sort: Strength</option><option value="cost">Sort: Cost</option></select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={`chip ${canMake ? "chip-on" : ""}`} onClick={() => setCanMake(!canMake)}>Can make now</button>
          <button className={`chip ${onlyFavs ? "chip-on" : ""}`} onClick={() => setOnlyFavs(!onlyFavs)}>★ Favorites</button>
        </div>
      </div>

      {list.length === 0 && <p className="text-muted-foreground">No cocktails match those filters.</p>}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((c) => {
          const miss = missingFor(c, s);
          const r = s.ratings[c.id];
          return (
            <Link key={c.id} to="/cocktails/$id" params={{ id: c.id }}
              className="rounded-lg border border-border bg-card p-5 transition hover:border-primary/60 hover:shadow-glow">
              <CocktailImage c={c} className="-mx-5 -mt-5 mb-4 aspect-[16/9] rounded-b-none" />
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-display text-2xl">{c.name}</h2>
                {s.favs.includes(c.id) && <span className="text-primary">★</span>}
              </div>
              <p className="label mt-1">{[courseOf(c), c.method, c.glass, pct(abvOf(c, s)), money(costKnown(c, s) ? costOf(c, s) : null, s)].filter(Boolean).join(" · ")}</p>
              <p className="mt-3 text-sm text-muted-foreground">{c.ingredients.map((x) => x.name).join(", ")}</p>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className={miss.length ? "text-muted-foreground" : "text-primary"}>{miss.length ? `Missing ${miss.length}` : "Ready to mix"}</span>
                {edits && venues.length > 0 && !venuesServing(c, venues).length && <span className="text-destructive">Not served anywhere</span>}
                {r ? <span className="text-primary">{"★".repeat(r)}</span> : null}
              </div>
            </Link>
          );
        })}
      </div>
    </main>
  );
}
