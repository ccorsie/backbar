import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { meta } from "@/lib/meta";
import { fmtAmount, menusOf } from "@/lib/cocktails";
import { CocktailImage } from "@/components/CocktailImage";
import { ClassicsRequestButton } from "@/components/ClassicsRequests";
import { deleteCocktailImage } from "@/lib/images";
import { priceMenusOf, shownPrice } from "@/lib/prices";
import { BATCH_LITRES, editsRecipes, servingScale, type Serving, useAccess, abvOf, costKnown, costOf, hasIngredient, hasTbc, missingFor, money, pct, setState, toggleIn, toMarkdown, useStore, volumeOf } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/cocktails/$id")({
  head: () => meta("Recipe", "Cocktail recipe with scaling, price, strength, rating and notes."),
  component: Detail,
});

function Detail() {
  const { id } = Route.useParams();
  const { role } = Route.useRouteContext();
  const s = useStore();
  const nav = useNavigate();
  const [serving, setServing] = useState<Serving>({ kind: "servings", n: 1 });
  const access = useAccess();
  const admin = editsRecipes(access);
  // A User Admin never handles prices or the Super Admin's lists: no price list or shopping list here.
  const priceFree = access === "editor";
  const [copied, setCopied] = useState(false);
  // A venue's own menus first (its copy carries where it's listed here), else the bar's whole cocktail list (library), which every venue can read.
  const onMenu = s.cocktails.find((x) => x.id === id);
  const c = onMenu ?? s.library?.find((x) => x.id === id);
  if (!c) return <main className="mx-auto max-w-3xl px-5 py-10"><p>Cocktail not found. <Link to="/cocktails" className="text-primary">Back</Link></p></main>;

  const miss = missingFor(c, s);
  const fav = s.favs.includes(c.id);
  const rating = s.ratings[c.id] ?? 0;
  // Its price on each menu it's on, from the price list (the Super Admin only: nobody else receives the price list).
  const prices = access === "admin" ? priceMenusOf(c).map((m) => ({ menu: m, ...shownPrice(s.menu, c.id, m) })) : [];
  const cost = costOf(c, s);
  const known = costKnown(c, s);
  const tbc = hasTbc(c);
  const scale = servingScale(c, serving);
  const servings = serving.kind === "servings" ? serving.n : 1;
  const label = serving.kind === "servings" ? `${serving.n} serving${serving.n > 1 ? "s" : ""}` : `${serving.litres} L batch ≈ ${Math.floor(scale)} serves`;

  const share = async () => {
    await navigator.clipboard.writeText(toMarkdown(c));
    setCopied(true); setTimeout(() => setCopied(false), 1500);
  };

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <Link to="/cocktails" className="no-print text-sm text-muted-foreground hover:text-primary">← All cocktails</Link>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <CocktailImage c={c} placeholder={false} className="aspect-square w-full max-w-56" />
        <div className="flex-1">
          <h1 className="font-display text-5xl md:text-6xl">{c.name}</h1>
          <p className="label mt-2">{[onMenu ? `${menusOf(c).join(", ")} ${menusOf(c).length > 1 ? "menus" : "menu"}` : "Not on your menu", c.method, c.glass, c.tags.join(", ")].filter(Boolean).join(" · ")}</p>
        </div>
        <div className="no-print flex gap-1 text-2xl">
          {[1, 2, 3, 4, 5].map((n) => (
            <button key={n} aria-label={`Rate ${n}`} className={n <= rating ? "text-primary" : "text-muted-foreground"}
              onClick={() => setState((st) => ({ ratings: { ...st.ratings, [c.id]: n === rating ? 0 : n } }))}>★</button>
          ))}
        </div>
      </div>

      <div className="mt-6 grid grid-cols-3 gap-3">
        <Stat label="Strength" value={pct(abvOf(c, s), 1)} />
        <Stat label="Cost / drink" value={money(known ? cost : null, s)} />
        <Stat label="Volume" value={tbc ? "—" : `${Math.round(volumeOf(c))} ml`} />
      </div>
      {prices.length > 0 && (
        <p className="mt-3 text-sm">
          <span className="label">Price </span>
          {prices.map((p, i) => <span key={p.menu}>{i > 0 && " · "}{prices.length > 1 && <>{p.menu} </>}<span className="text-primary">{money(p.price, s)}</span>{p.flat && <span className="text-xs text-muted-foreground"> (menu price)</span>}</span>)}
          <Link to="/menu" className="no-print ml-2 text-xs text-muted-foreground hover:text-primary">Price list →</Link>
        </p>
      )}

      <div className="mt-6 grid gap-6 md:grid-cols-[1.2fr_1fr]">
        <section className="panel">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-2xl">Ingredients</h2>
            <div className="no-print flex items-center gap-2 text-sm">
              <button className="btn-ghost px-2 py-1" aria-label="Fewer servings" onClick={() => setServing({ kind: "servings", n: Math.max(1, servings - 1) })}>−</button>
              <span className={serving.kind === "servings" ? "text-primary" : ""}>{servings} serving{servings > 1 ? "s" : ""}</span>
              <button className="btn-ghost px-2 py-1" aria-label="More servings" onClick={() => setServing({ kind: "servings", n: serving.kind === "servings" ? servings + 1 : 2 })}>+</button>
            </div>
          </div>
          {!tbc && <div className="no-print mb-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="label">Or batch</span>
            {BATCH_LITRES.map((l) => <button key={l} className={`chip ${serving.kind === "batch" && serving.litres === l ? "chip-on" : ""}`} onClick={() => setServing({ kind: "batch", litres: l })}>{l} L</button>)}
          </div>}
          <p className="mb-2 text-sm text-muted-foreground">Showing: <strong className="text-foreground">{label}</strong>{serving.kind === "batch" && " (undiluted — add water to taste for stirred/shaken drinks)"}</p>
          <ul className="divide-y divide-border">
            {c.ingredients.map((r) => {
              const have = hasIngredient(r.name, s);
              return (
                <li key={r.name} className="flex justify-between gap-3 py-2.5">
                  <span className={have ? "" : "text-muted-foreground"}>{have ? "✓" : "○"} {r.name}{r.optional && <span className="text-xs text-muted-foreground"> (optional)</span>}
                    {(r.supplier || r.note) && <span className="block text-xs text-muted-foreground">{[r.supplier, r.note].filter(Boolean).join(" · ")}</span>}
                  </span>
                  <span className="text-primary">{fmtAmount(r, scale)}</span>
                </li>
              );
            })}
          </ul>
          {scale > 1 && known && <p className="mt-3 text-sm text-muted-foreground">Batch cost: {money(cost * scale, s)}</p>}
          {miss.length > 0 && !priceFree && (
            <button className="btn-ghost no-print mt-4 w-full" onClick={() => setState((st) => ({ shopping: [...new Set([...st.shopping, ...miss])] }))}>
              Add {miss.length} missing to shopping list
            </button>
          )}
        </section>

        <section className="space-y-6">
          <div className="panel">
            <h2 className="font-display text-2xl">Method</h2>
            <p className="mt-2 leading-relaxed">{c.steps || <span className="text-muted-foreground">Not recorded yet.</span>}</p>
            {c.garnish && <p className="mt-3 text-sm text-muted-foreground">Garnish: {c.garnish}</p>}
            <p className="mt-4 border-t border-border pt-3"><span className="label">Glassware</span> <span className="ml-2 font-display text-lg text-primary">{c.glass || "—"}</span></p>
            <p className="mt-3 text-sm"><span className="label">Allergens</span>{" "}
              {c.allergens === undefined ? <span className="text-muted-foreground">Not recorded — use the approved allergen procedure.</span>
                : c.allergens.length ? <strong className="text-primary">{c.allergens.join(", ")}</strong>
                : <span>None listed in the source spec.</span>}
            </p>
            {c.specNote && <p className="mt-3 rounded-md border border-border p-2 text-xs text-muted-foreground">{c.specNote}</p>}
            {c.source && <p className="mt-2 text-xs text-muted-foreground">Source: {c.source}</p>}
          </div>
          <div className="panel no-print">
            <h2 className="font-display text-2xl">My notes</h2>
            <textarea className="field mt-2 h-24 w-full" placeholder="Tweaks, thoughts, who loved it…" value={s.notes[c.id] ?? ""}
              onChange={(e) => setState((st) => ({ notes: { ...st.notes, [c.id]: e.target.value } }))} />
          </div>
        </section>
      </div>

      <ClassicsRequestButton c={c} s={s} role={role} />

      <div className="no-print mt-6 flex flex-wrap gap-2">
        <button className="btn" onClick={() => setState((st) => ({ favs: toggleIn(st.favs, c.id) }))}>{fav ? "★ Favorited" : "☆ Favorite"}</button>
        <select className="field" value="" onChange={(e) => e.target.value && setState((st) => ({ collections: st.collections.map((col) => col.id === e.target.value ? { ...col, cocktailIds: toggleIn(col.cocktailIds, c.id) } : col) }))}>
          <option value="">Collections…</option>
          {s.collections.map((col) => <option key={col.id} value={col.id}>{col.cocktailIds.includes(c.id) ? "✓ " : ""}{col.name}</option>)}
        </select>
        <button className="btn-ghost" onClick={share}>{copied ? "Copied!" : "Copy recipe"}</button>
        <button className="btn-ghost" onClick={() => window.print()}>Print</button>
        {admin && <Link to="/edit/$id" params={{ id: c.id }} className="btn-ghost">Edit</Link>}
        {admin && <button className="btn-ghost" onClick={() => { if (confirm(`Delete ${c.name} from the cocktail list? It comes off every venue's list and menus. Past requests, prices and notes that name it are kept.`)) { setState((st) => ({ cocktails: st.cocktails.filter((x) => x.id !== c.id) })); deleteCocktailImage(c.image); nav({ to: "/cocktails" }); } }}>Delete</button>}
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return <div className="panel p-4"><p className="label">{label}</p><p className="mt-1 font-display text-2xl text-primary">{value}</p></div>;
}
