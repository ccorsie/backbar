import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { courseOf, isNonAlcoholic, menuOrder } from "@/lib/cocktails";
import { meta } from "@/lib/meta";
import { costKnown, costOf, money, setState, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/menu")({
  head: () => meta("Menu", "Build a cocktail menu with prices and pour cost."),
  component: Menu,
});

function Menu() {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  const [target, setTarget] = useState(20);
  const [preview, setPreview] = useState(false);
  const [showNonAlc, setShowNonAlc] = useState(true);
  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can manage the price list.</p></main>;
  const items = s.menu.map((m) => ({ ...m, c: s.cocktails.find((x) => x.id === m.cocktailId)! })).filter((m) => m.c);

  const csv = () => {
    const text = "Cocktail,Price,Cost,Pour cost %\n" + items.map((m) => { const known = costKnown(m.c, s); const cost = costOf(m.c, s); return `${m.c.name},${m.price},${known ? cost.toFixed(2) : ""},${known && m.price ? ((cost / m.price) * 100).toFixed(0) : ""}`; }).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "menu.csv"; a.click();
  };

  if (preview) {
    // The printed menu runs in menu order: by menu, then course (aperitifs first), alcoholic before non-alcoholic.
    const ordered = menuOrder(items.map((m) => ({ ...m, tags: m.c.tags, section: m.c.section || "Classics" })), s.sections)
      .filter((m) => showNonAlc || !isNonAlcoholic(m.c));
    const hasNonAlc = items.some((m) => isNonAlcoholic(m.c));
    const manySections = new Set(ordered.map((m) => m.section)).size > 1;
    return (
      <main className="mx-auto max-w-2xl px-5 py-16 text-center">
        <div className="no-print mb-8 flex flex-wrap justify-center gap-2">
          <button className="btn-ghost" onClick={() => setPreview(false)}>← Back to editing</button>
          {hasNonAlc && (
            <button className={`chip ${showNonAlc ? "chip-on" : ""}`} aria-pressed={showNonAlc} onClick={() => setShowNonAlc(!showNonAlc)}>
              {showNonAlc ? "✓ Non-alcoholic drinks shown" : "Non-alcoholic drinks hidden"}
            </button>
          )}
        </div>
        <h1 className="font-display text-6xl text-primary">{s.menuName}</h1>
        <div className="mt-12 space-y-8">
          {ordered.map((m, i) => {
            const prev = ordered[i - 1];
            const course = courseOf(m.c);
            const newSection = !prev || prev.section !== m.section;
            const newCourse = newSection || courseOf(prev?.c ?? { tags: [] }) !== course;
            return (
              <div key={m.cocktailId}>
                {manySections && newSection && <h2 className="mb-4 font-display text-4xl text-primary">{m.section}</h2>}
                {newCourse && course && <p className="label mb-3 text-primary">{course}</p>}
                <div className="flex items-baseline gap-3"><h3 className="font-display text-3xl">{m.c.name}</h3><span className="flex-1 border-b border-dotted border-border" /><span className="font-display text-2xl text-primary">{s.currency}{m.price}</span></div>
                <p className="mt-1 text-left text-sm text-muted-foreground">{m.c.ingredients.map((r) => r.name).join(" · ")}</p>
              </div>
            );
          })}
        </div>
        <button className="no-print btn mt-12" onClick={() => window.print()}>Print menu</button>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Price list" sub="Add cocktails from a recipe page, then set your prices.">
        <div className="flex gap-2"><button className="btn-ghost" onClick={csv} disabled={!items.length}>Export CSV</button><button className="btn" onClick={() => setPreview(true)} disabled={!items.length}>Preview menu</button></div>
      </PageTitle>
      <div className="panel mb-6 grid gap-3 sm:grid-cols-3">
        <label><span className="label">Menu name</span><input className="field mt-1 w-full" value={s.menuName} onChange={(e) => setState(() => ({ menuName: e.target.value }))} /></label>
        <label><span className="label">Currency</span><select className="field mt-1 w-full" value={s.currency} onChange={(e) => setState(() => ({ currency: e.target.value }))}>{["£", "$", "€", "¥", "kr "].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label><span className="label">Target pour cost %</span><input type="number" className="field mt-1 w-full" value={target} onChange={(e) => setTarget(+e.target.value || 20)} /></label>
      </div>
      {items.length === 0 ? <p className="text-muted-foreground">Your menu is empty. Open a <Link to="/cocktails" className="text-primary">cocktail</Link> and tap "Add to price list".</p> : (
        <div className="panel overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead><tr className="label text-left"><th className="p-4">Cocktail</th><th>Cost</th><th>Price</th><th>Pour %</th><th>Suggested</th><th /></tr></thead>
            <tbody>{items.map((m) => {
              const known = costKnown(m.c, s);
              const cost = costOf(m.c, s);
              const sugg = Math.ceil(cost / (target / 100));
              const pct = known && m.price ? (cost / m.price) * 100 : null;
              const setPrice = (p: number) => setState((st) => ({ menu: st.menu.map((x) => x.cocktailId === m.cocktailId ? { ...x, price: p } : x) }));
              return (
                <tr key={m.cocktailId} className="border-t border-border">
                  <td className="p-4">{m.c.name}</td><td>{money(known ? cost : null, s)}</td>
                  <td><input type="number" className="field w-20" value={m.price} onChange={(e) => setPrice(+e.target.value)} /></td>
                  <td className={pct != null && pct > target ? "text-destructive" : "text-primary"}>{pct == null ? "—" : `${pct.toFixed(0)}%`}</td>
                  <td>{known ? <button className="chip" onClick={() => setPrice(sugg)}>Use {s.currency}{sugg}</button> : <span className="text-xs text-muted-foreground">Needs ingredient prices</span>}</td>
                  <td><button className="px-3 text-muted-foreground hover:text-primary" onClick={() => setState((st) => ({ menu: st.menu.filter((x) => x.cocktailId !== m.cocktailId) }))}>×</button></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </main>
  );
}
