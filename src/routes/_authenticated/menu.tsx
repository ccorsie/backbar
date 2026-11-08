import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { PriceField } from "@/components/PriceField";
import { courseOf, isNonAlcoholic, menuOrder, type Cocktail } from "@/lib/cocktails";
import { meta } from "@/lib/meta";
import { priceGroups, setPriceOn } from "@/lib/prices";
import { costKnown, costOf, money, setState, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/menu")({
  head: () => meta("Menu", "Build a cocktail menu with prices and pour cost."),
  component: Menu,
});

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

function Menu() {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  const [target, setTarget] = useState(20);
  const [preview, setPreview] = useState(false);
  const [showNonAlc, setShowNonAlc] = useState(true);
  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can manage the price list.</p></main>;
  const { groups, orphans } = priceGroups(s.cocktails, s.sections, s.menu);
  const shown = groups.filter((g) => g.rows.length);
  // What goes on the printed menu and the CSV: every cocktail with a price, menu by menu.
  const priced = shown.flatMap((g) => g.rows.filter((r) => r.price != null).map((r) => ({ menu: g.menu, c: r.c, price: r.price! })));
  const setPrice = (cocktailId: string, menu: string, p: number | null) => setState((st) => ({ menu: setPriceOn(st.menu, cocktailId, menu, p) }));

  const csv = () => {
    const text = "Menu,Cocktail,Price,Cost,Pour cost %\n" + priced.map((m) => {
      const known = costKnown(m.c, s); const cost = costOf(m.c, s);
      return [m.menu, m.c.name, m.price.toFixed(2), known ? cost.toFixed(2) : "", known && m.price ? ((cost / m.price) * 100).toFixed(0) : ""].map(csvCell).join(",");
    }).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "menu.csv"; a.click();
  };

  if (preview) {
    // The printed menu runs in menu order: by menu, then course (aperitifs first), alcoholic before non-alcoholic.
    const sections = shown.map((g) => g.menu);
    const ordered = menuOrder(priced.map((m) => ({ ...m, tags: m.c.tags, section: m.menu })), sections).filter((m) => showNonAlc || !isNonAlcoholic(m.c));
    const hasNonAlc = priced.some((m) => isNonAlcoholic(m.c));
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
              <div key={`${m.section}:${m.c.id}`}>
                {manySections && newSection && <h2 className="mb-4 font-display text-4xl text-primary">{m.section}</h2>}
                {newCourse && course && <p className="label mb-3 text-primary">{course}</p>}
                <div className="flex items-baseline gap-3"><h3 className="font-display text-3xl">{m.c.name}</h3><span className="flex-1 border-b border-dotted border-border" /><span className="font-display text-2xl text-primary">{money(m.price, s)}</span></div>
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
      <PageTitle title="Price list" sub="Every menu with its cocktails. A cocktail on several menus can have a different price on each.">
        <div className="flex gap-2"><button className="btn-ghost" onClick={csv} disabled={!priced.length}>Export CSV</button><button className="btn" onClick={() => setPreview(true)} disabled={!priced.length}>Preview menu</button></div>
      </PageTitle>
      <div className="panel mb-6 grid gap-3 sm:grid-cols-3">
        <label><span className="label">Menu name</span><input className="field mt-1 w-full" value={s.menuName} onChange={(e) => setState(() => ({ menuName: e.target.value }))} /></label>
        <label><span className="label">Currency</span><select className="field mt-1 w-full" value={s.currency} onChange={(e) => setState(() => ({ currency: e.target.value }))}>{["£", "$", "€", "¥", "kr "].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label><span className="label">Target pour cost %</span><input type="number" className="field mt-1 w-full" value={target} onChange={(e) => setTarget(+e.target.value || 20)} /></label>
      </div>
      {shown.length === 0 ? <p className="text-muted-foreground">No menu has any cocktails yet. Put a <Link to="/cocktails" className="text-primary">cocktail</Link> on a menu from its edit page.</p> : (
        <div className="space-y-6">
          {shown.map((g) => {
            const set = g.rows.filter((r) => r.price != null).length;
            return (
              <section key={g.menu} aria-labelledby={`menu-${g.menu}`}>
                <div className="mb-2 flex items-baseline justify-between gap-3">
                  <h2 id={`menu-${g.menu}`} className="font-display text-2xl text-primary">{g.menu}</h2>
                  <span className="text-xs text-muted-foreground">{set} of {g.rows.length} priced</span>
                </div>
                <div className="panel overflow-x-auto p-0">
                  <table className="w-full text-sm">
                    <thead><tr className="label text-left"><th className="p-4">Cocktail</th><th>Cost</th><th>Price</th><th>Pour %</th><th>Suggested</th><th /></tr></thead>
                    <tbody>{menuOrder(g.rows.map((r) => ({ ...r, tags: r.c.tags })), []).map(({ c, price }) => (
                      <PriceRow key={c.id} c={c} price={price} menu={g.menu} target={target} onPrice={(p) => setPrice(c.id, g.menu, p)} />
                    ))}</tbody>
                  </table>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {orphans.length > 0 && (
        <section className="mt-8">
          <h2 className="label mb-2">Prices for menus a cocktail is no longer on</h2>
          <p className="mb-2 text-xs text-muted-foreground">Kept in case it goes back on that menu. They aren't on the printed menu.</p>
          <ul className="panel divide-y divide-border p-0 text-sm">
            {orphans.map((m) => (
              <li key={`${m.cocktailId}:${m.menu ?? ""}`} className="flex items-center justify-between gap-3 p-3">
                <span>{s.cocktails.find((c) => c.id === m.cocktailId)?.name ?? m.cocktailId} · {m.menu ?? "no menu"} · {money(m.price, s)}</span>
                <button className="btn-ghost" onClick={() => setState((st) => ({ menu: st.menu.filter((x) => !(x.cocktailId === m.cocktailId && x.menu === m.menu)) }))}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function PriceRow({ c, price, menu, target, onPrice }: { c: Cocktail; price: number | null; menu: string; target: number; onPrice: (p: number | null) => void }) {
  const s = useStore();
  const known = costKnown(c, s);
  const cost = costOf(c, s);
  const sugg = Math.ceil(cost / (target / 100));
  const pct = known && price ? (cost / price) * 100 : null;
  return (
    <tr className="border-t border-border">
      <td className="p-4"><Link to="/cocktails/$id" params={{ id: c.id }} className="hover:text-primary">{c.name}</Link></td>
      <td>{money(known ? cost : null, s)}</td>
      <td><PriceField value={price} onChange={onPrice} currency={s.currency} label={`${c.name} price on ${menu}`} /></td>
      <td className={pct != null && pct > target ? "text-destructive" : "text-primary"}>{pct == null ? "—" : `${pct.toFixed(0)}%`}</td>
      <td>{known ? <button className="chip" onClick={() => onPrice(sugg)}>Use {money(sugg, s)}</button> : <span className="text-xs text-muted-foreground">Needs ingredient prices</span>}</td>
      <td>{price != null && <button className="px-3 text-muted-foreground hover:text-primary" aria-label={`Clear ${c.name} price on ${menu}`} onClick={() => onPrice(null)}>×</button>}</td>
    </tr>
  );
}
