import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { meta } from "@/lib/meta";
import { CocktailImage } from "@/components/CocktailImage";
import { deleteCocktailImage } from "@/lib/images";
import { editsRecipes, useAccess, money, pct, setState, toggleIn, useStore } from "@/lib/store";
import { stockStatusLabel } from "@/lib/stock";
import { STOCK_WINES, wineOrigin, wineToMarkdown } from "@/lib/wines";

export const Route = createFileRoute("/_authenticated/wines/$id")({
  head: () => meta("Wine", "Wine details with its courses, locations, price, strength, rating and notes."),
  component: Detail,
});

function Detail() {
  const { id } = Route.useParams();
  const s = useStore();
  const nav = useNavigate();
  const admin = editsRecipes(useAccess());
  const [copied, setCopied] = useState(false);
  const w = s.wines.find((x) => x.id === id);
  if (!w) return <main className="mx-auto max-w-3xl px-5 py-10"><p>Wine not found. <Link to="/wines" className="text-primary">Back</Link></p></main>;

  const fav = s.favs.includes(w.id);
  const rating = s.ratings[w.id] ?? 0;
  const stocked = s.venueStock?.rows.find((r) => r.name === w.stockItem);

  const share = async () => {
    await navigator.clipboard.writeText(wineToMarkdown(w));
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  };

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <Link to="/wines" className="no-print text-sm text-muted-foreground hover:text-primary">← All wines</Link>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <CocktailImage c={w} className="aspect-square w-full max-w-56" />
        <div className="flex-1">
          <h1 className="font-display text-5xl md:text-6xl">{w.name}</h1>
          <p className="label mt-2">{[w.section === STOCK_WINES ? w.section : `${w.section} menu`, w.producer, wineOrigin(w), w.tags.join(", ")].filter(Boolean).join(" · ")}</p>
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

      <div className="mt-6 grid gap-6 md:grid-cols-[1.2fr_1fr]">
        <section className="panel">
          <h2 className="mb-3 font-display text-2xl">Courses</h2>
          <ul className="divide-y divide-border">
            {w.pairings.map((p) => (
              <li key={p.course} className="flex justify-between gap-3 py-2.5">
                <span>{p.dish}
                  <span className="block text-xs text-muted-foreground">{p.locations.join(", ")}</span>
                </span>
                <span className="shrink-0 text-primary">Course {p.course}</span>
              </li>
            ))}
            {w.pairings.length === 0 && <li className="py-2.5 text-muted-foreground">Not on a course yet.</li>}
          </ul>
          {stocked && <p className="mt-3 text-sm text-muted-foreground">{stockStatusLabel[stocked.status]}{stocked.qty != null ? `: ${stocked.qty}${stocked.unit ? ` × ${stocked.unit}` : ""}` : ""}</p>}
        </section>

        <section className="space-y-6">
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
        {admin && <button className="btn-ghost" onClick={() => { if (confirm(`Delete ${w.name}?`)) { setState((st) => ({ wines: st.wines.filter((x) => x.id !== w.id) })); deleteCocktailImage(w.image); nav({ to: "/wines" }); } }}>Delete</button>}
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="panel p-4"><p className="label">{label}</p><p className="mt-1 font-display text-2xl text-primary">{value}</p></div>;
}
