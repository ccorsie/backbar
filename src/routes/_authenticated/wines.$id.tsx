import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { meta } from "@/lib/meta";
import { CocktailImage } from "@/components/CocktailImage";
import { deleteCocktailImage } from "@/lib/images";
import { CourseHeader, WineCourseCard } from "@/components/WineCourses";
import { editsRecipes, useAccess, money, pct, setState, toggleIn, useStore, useVenue } from "@/lib/store";
import { venueLocation } from "@/lib/venue";
import { stockStatusLabel } from "@/lib/stock";
import { isArchived, pairingAt, STOCK_WINES, wineOrigin, wineToMarkdown } from "@/lib/wines";

export const Route = createFileRoute("/_authenticated/wines/$id")({
  head: () => meta("Wine", "Wine details with its courses, locations, price, strength, rating and notes."),
  component: Detail,
});

function Detail() {
  const { id } = Route.useParams();
  const s = useStore();
  const nav = useNavigate();
  const admin = editsRecipes(useAccess());
  const venue = useVenue();
  const [copied, setCopied] = useState(false);
  const w = s.wines.find((x) => x.id === id);
  if (!w) return <main className="safe-x mx-auto max-w-3xl py-10"><p>Wine not found. <Link to="/wines" className="text-primary">Back</Link></p></main>;

  const fav = s.favs.includes(w.id);
  const rating = s.ratings[w.id] ?? 0;
  const stocked = s.venueStock?.rows.find((r) => r.name === w.stockItem);
  // The viewer's site, as the wine list names it; head office has none, so nothing is marked as theirs.
  const location = venue ? venueLocation(venue.name) : null;
  // The other wines poured on the same course of the same menu (another site's, as a rule), kept visible but secondary.
  const sameCourse = (course: string) => s.wines.filter((x) => x.id !== w.id && !isArchived(x) && x.section === w.section && x.section !== STOCK_WINES && x.pairings.some((q) => q.course === course));

  const share = async () => {
    await navigator.clipboard.writeText(wineToMarkdown(w));
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  };

  return (
    <main className="safe-x mx-auto max-w-5xl py-8 sm:py-10">
      <Link to="/wines" className="no-print text-sm text-muted-foreground hover:text-primary">← All wines</Link>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <CocktailImage c={w} className="aspect-square w-full max-w-56" />
        <div className="flex-1">
          <h1 className="font-display text-4xl [overflow-wrap:anywhere] sm:text-5xl md:text-6xl">{w.name}</h1>
          <p className="label mt-2">{[isArchived(w) ? "Archived" : "", w.section === STOCK_WINES ? w.section : `${w.section} menu`, w.producer, wineOrigin(w), w.tags.join(", ")].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="no-print flex gap-1 text-2xl">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} aria-label={`Rate ${n}`} className={n <= rating ? "text-primary" : "text-muted-foreground"}
              onClick={() => setState((st) => ({ ratings: { ...st.ratings, [w.id]: n === rating ? 0 : n } }))}>★</button>
          ))}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-3 gap-3">
        <Stat label="Strength" value={pct(w.abv, 1)} />
        <Stat label="Cost / bottle" value={money(w.price, s)} />
        <Stat label="Volume" value={w.bottleMl ? `${w.bottleMl} ml` : "—"} />
      </div>

      {w.elsewhere && <p className="panel mt-6 text-sm text-muted-foreground">Poured at other sites on your menu, not at your venue.</p>}

      <section className="mt-8 space-y-10" aria-label="Courses">
        {w.pairings.length === 0 && <p className="panel text-muted-foreground">Not on a course yet.</p>}
        {w.pairings.map((p) => {
          const others = sameCourse(p.course);
          return (
            <div key={p.course}>
              <CourseHeader course={p.course} dish={p.dish} id={`course-${p.course}`} />
              <WineCourseCard wine={w} pairing={p} showName={false} here={location ? pairingAt(p, location) && !w.elsewhere : null} />
              {others.length > 0 && (
                <div className="mt-3 rounded-lg border border-border/70 p-4">
                  <p className="label">Also on this course</p>
                  <ul className="mt-1 divide-y divide-border">
                    {others.map((o) => (
                      <li key={o.id}>
                        <Link to="/wines/$id" params={{ id: o.id }} className="flex min-h-11 flex-col justify-center py-2 hover:text-primary">
                          <span className="[overflow-wrap:anywhere]">{o.name}, {o.producer}</span>
                          <span className="text-sm text-muted-foreground">{o.pairings.filter((q) => q.course === p.course).flatMap((q) => q.locations).join(", ")}</span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          );
        })}
        {stocked && <p className="text-sm text-muted-foreground">{stockStatusLabel[stocked.status]}{stocked.qty != null ? `: ${stocked.qty}${stocked.unit ? ` × ${stocked.unit}` : ""}` : ""}</p>}
      </section>

      <div className="mt-10 grid gap-6 md:grid-cols-2">
        <section className="contents">
          <div className="panel">
            <h2 className="font-display text-2xl">Tasting notes</h2>
            <p className="mt-2 leading-relaxed">{w.tasting || <span className="text-muted-foreground">Not recorded yet.</span>}</p>
            <p className="mt-4 border-t border-border pt-3"><span className="label">Producer</span> <span className="ml-2 font-display text-lg text-primary">{w.producer || "—"}</span></p>
            <p className="mt-3 text-sm"><span className="label">Allergens</span>{" "}
              {w.allergens === undefined ? <span className="text-muted-foreground">Not recorded — use the approved allergen procedure.</span>
                : w.allergens.length ? <strong className="text-primary">{w.allergens.join(", ")}</strong>
                : <span>None listed in the source.</span>}
            </p>
            {w.source && <p className="mt-2 text-xs text-muted-foreground">Source: {w.source}</p>}
          </div>
          <div className="panel no-print">
            <h2 className="font-display text-2xl">My notes</h2>
            <textarea className="field mt-2 h-24 w-full" placeholder="Tweaks, thoughts, who loved it…" value={s.notes[w.id] ?? ""}
              onChange={(e) => setState((st) => ({ notes: { ...st.notes, [w.id]: e.target.value } }))} />
          </div>
        </section>
      </div>

      <div className="no-print mt-6 flex flex-wrap gap-2">
        <button className="btn" onClick={() => setState((st) => ({ favs: toggleIn(st.favs, w.id) }))}>{fav ? "★ Favorited" : "☆ Favorite"}</button>
        <select className="field" value="" onChange={(e) => e.target.value && setState((st) => ({ collections: st.collections.map((col) => col.id === e.target.value ? { ...col, cocktailIds: toggleIn(col.cocktailIds, w.id) } : col) }))}>
          <option value="">Collections…</option>
          {s.collections.map((col) => <option key={col.id} value={col.id}>{col.cocktailIds.includes(w.id) ? "✓ " : ""}{col.name}</option>)}
        </select>
        <button className="btn-ghost" onClick={share}>{copied ? "Copied!" : "Copy details"}</button>
        <button className="btn-ghost" onClick={() => window.print()}>Print</button>
        {admin && <Link to="/edit-wine/$id" params={{ id: w.id }} className="btn-ghost">Edit</Link>}
        {admin && <button className="btn-ghost" onClick={() => setState((st) => ({ wines: st.wines.map((x) => (x.id === w.id ? { ...x, archivedAt: isArchived(x) ? null : new Date().toISOString() } : x)) }))}>
          {isArchived(w) ? "Restore" : "Archive"}
        </button>}
        {admin && <button className="btn-ghost" onClick={() => { if (confirm(`Delete ${w.name}?`)) { setState((st) => ({ wines: st.wines.filter((x) => x.id !== w.id) })); deleteCocktailImage(w.image); nav({ to: "/wines" }); } }}>Delete</button>}
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="panel p-4"><p className="label">{label}</p><p className="mt-1 font-display text-2xl text-primary">{value}</p></div>;
}
