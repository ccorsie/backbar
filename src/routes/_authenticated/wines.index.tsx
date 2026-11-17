import { CocktailImage } from "@/components/CocktailImage";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { useViewAsVenue, ViewAsVenue } from "@/components/ViewAsVenue";
import { meta } from "@/lib/meta";
import { editsRecipes, money, normalize, pct, useAccess, useStore, useVenue } from "@/lib/store";
import { isArchived, poursAt, pouredSummary, STOCK_WINES, wineCourses, wineLocations, wineOrigin } from "@/lib/wines";
import { venueLocation } from "@/lib/venue";
import { WineCourseList } from "@/components/WineCourses";

export const Route = createFileRoute("/_authenticated/wines/")({
  // Head office's "View as venue": venue:<id>, or none for the whole bar.
  validateSearch: (q: Record<string, unknown>): { venue?: string } => (typeof q["venue"] === "string" ? { venue: q["venue"] } : {}),
  head: () => meta("Wines", "Your wine list by course: search, filter by location, rate and organise."),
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
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [course, setCourse] = useState("");
  const [location, setLocation] = useState("");
  const [minRating, setMinRating] = useState(0);
  const [onlyFavs, setOnlyFavs] = useState(false);
  const [coll, setColl] = useState("");
  const [sort, setSort] = useState("name");
  const [archived, setArchived] = useState(false);
  // A menu's wines read best by course (the default once a menu is picked); the card grid is still there.
  const [layout, setLayout] = useState<"course" | "cards">("course");
  const byCourseOffered = !!section && section !== STOCK_WINES;
  const byCourse = byCourseOffered && layout === "course";
  // The viewer's site, as the wine list names it: the venue viewed as, else the account's own; none for head office on the whole bar.
  const site = view.venueId ? (view.venueName ? venueLocation(view.venueName) : null) : venue ? venueLocation(venue.name) : null;

  // Archived wines (an old menu's) stay in the bar for history but off the list; editors can open them with the Archived chip.
  const archivedCount = s.wines.filter(isArchived).length;
  const shown = s.wines.filter((w) => isArchived(w) === (archived && edits));
  const tags = [...new Set(shown.flatMap((w) => w.tags))].sort();
  const courses = wineCourses(shown);
  const locations = wineLocations(shown);
  const menus = [...new Set(shown.map((w) => w.section ?? ""))].filter(Boolean);
  const collIds = s.collections.find((c) => c.id === coll)?.cocktailIds;

  let list = shown.filter((w) => {
    const t = q.toLowerCase();
    if (t && ![w.name, w.producer, w.region, w.country, ...w.pairings.flatMap((p) => [p.dish, ...p.locations])].some((x) => x.toLowerCase().includes(t))) return false;
    if (section && w.section !== section) return false;
    if (tag && !w.tags.includes(tag)) return false;
    if (course && !w.pairings.some((p) => p.course === course)) return false;
    if (location && !poursAt(w, location)) return false;
    if (minRating && (s.ratings[w.id] ?? 0) < minRating) return false;
    if (onlyFavs && !s.favs.includes(w.id)) return false;
    if (collIds && !collIds.includes(w.id)) return false;
    return true;
  });
  list = [...list].sort((a, b) =>
    sort === "rating" ? (s.ratings[b.id] ?? 0) - (s.ratings[a.id] ?? 0)
    : sort === "abv" ? (b.abv ?? -1) - (a.abv ?? -1)
    : sort === "cost" ? (a.price ?? Infinity) - (b.price ?? Infinity)
    : a.name.localeCompare(b.name));

  return (
    <main className="safe-x mx-auto max-w-6xl py-8 sm:py-10">
      {access === "viewer" && !venue && (
        <p className="panel mb-6 text-primary">Your account isn't linked to a venue yet, so there are no menus to show. Ask the Back Bar admin to add you to your venue.</p>
      )}
      <PageTitle title="Wines" sub={`${shown.length}${archived && edits ? " archived" : ""} wines · ${courses.length} courses · ${locations.length} locations`}>
        {edits && <Link to="/edit-wine/$id" params={{ id: "new" }} search={section ? { section } : {}} className="btn">+ New wine</Link>}
      </PageTitle>
      <ViewAsVenue view={view} what="wines" onChange={(venue) => void navigate({ search: venue ? { venue } : {} })} />

      <div className="mb-6 flex flex-wrap items-center gap-2">
        <span className="label mr-1">Menus</span>
        <button className={`chip ${section === "" ? "chip-on" : ""}`} onClick={() => setSection("")}>All ({shown.length})</button>
        {menus.map((m) => (
          <button key={m} className={`chip ${section === m ? "chip-on" : ""}`} onClick={() => setSection(m)}>
            {m} ({shown.filter((w) => w.section === m).length})
          </button>
        ))}
        {edits && archivedCount > 0 && (
          <button className={`chip ${archived ? "chip-on" : ""}`} aria-pressed={archived} onClick={() => { setArchived(!archived); setSection(""); }}>
            Archived ({archivedCount})
          </button>
        )}
      </div>

      <div className="panel mb-6 space-y-4">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by wine, producer, region, dish or location…" className="field w-full" />
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          <select className="field" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">All tags</option>{tags.map((t) => <option key={t}>{t}</option>)}</select>
          <select className="field" value={course} onChange={(e) => setCourse(e.target.value)}><option value="">All courses</option>{courses.map((c) => <option key={c.course} value={c.course}>{c.course} · {c.dish}</option>)}</select>
          <select className="field" value={location} onChange={(e) => setLocation(e.target.value)}><option value="">All locations</option>{locations.map((l) => <option key={l}>{l}</option>)}</select>
          <select className="field" value={minRating} onChange={(e) => setMinRating(+e.target.value)}><option value={0}>Any rating</option>{[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n}★ and up</option>)}</select>
          <select className="field" value={coll} onChange={(e) => setColl(e.target.value)}><option value="">All collections</option>{s.collections.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select className="field" value={sort} onChange={(e) => setSort(e.target.value)}><option value="name">Sort: Name</option><option value="rating">Sort: Rating</option><option value="abv">Sort: Strength</option><option value="cost">Sort: Cost</option></select>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={`chip ${onlyFavs ? "chip-on" : ""}`} onClick={() => setOnlyFavs(!onlyFavs)}>★ Favorites</button>
        </div>
      </div>

      {byCourseOffered && (
        <div className="mb-6 inline-flex rounded-md border border-border p-1" role="group" aria-label="Layout">
          {(["course", "cards"] as const).map((l) => (
            <button key={l} aria-pressed={layout === l} onClick={() => setLayout(l)}
              className={`min-h-11 rounded px-4 text-sm transition ${layout === l ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-primary"}`}>
              {l === "course" ? "By course" : "Cards"}
            </button>
          ))}
        </div>
      )}

      {list.length === 0 && <p className="text-muted-foreground">No wines match those filters.</p>}
      {byCourse && list.length > 0 && <div className="mx-auto max-w-5xl"><WineCourseList wines={list} location={site} /></div>}
      {!byCourse && <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((w) => {
          const r = s.ratings[w.id];
          return (
            <Link key={w.id} to="/wines/$id" params={{ id: w.id }}
              className={`rounded-lg border border-border bg-card p-5 transition hover:border-primary/60 hover:shadow-glow ${w.elsewhere ? "opacity-70" : ""}`}>
              <CocktailImage c={w} className="-mx-5 -mt-5 mb-4 aspect-[16/9] rounded-b-none" />
              <div className="flex items-start justify-between gap-2">
                <h2 className="font-display text-2xl">{w.name}</h2>
                {s.favs.includes(w.id) && <span className="text-primary">★</span>}
              </div>
              <p className="label mt-1">{[w.producer, wineOrigin(w), pct(w.abv), money(w.price, s)].filter(Boolean).join(" · ")}</p>
              <p className="mt-3 text-sm text-muted-foreground">{w.pairings.map((p) => p.dish).join(", ")}</p>
              <div className="mt-3 flex items-center justify-between text-xs">
                <span className="text-primary">{w.elsewhere ? "Other sites" : pouredSummary(w)}</span>
                {r ? <span className="text-primary">{"★".repeat(r)}</span> : null}
              </div>
            </Link>
          );
        })}
      </div>}
    </main>
  );
}
