import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { PageTitle } from "@/components/AppNav";
import { PriceField } from "@/components/PriceField";
import { courseOf, isNonAlcoholic, type Cocktail } from "@/lib/cocktails";
import { meta } from "@/lib/meta";
import { canPriceFlat, isDrinkPrice, priceGroups, setMenuPrice, setPriceOn, setPricingMode, type PriceGroup, type PriceRow as Row } from "@/lib/prices";
import { costKnown, costOf, money, setState, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/menu")({
  head: () => meta("Menu", "Build a cocktail menu with prices and pour cost."),
  component: Menu,
});

const csvCell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** A menu's drinks under its Aperitifs and Cocktails headings (headings only when it has aperitifs). */
const sectionsOf = <C,>(rows: Row<C>[]) => {
  if (!rows.some((r) => r.aperitif)) return [{ title: null, rows }];
  return [{ title: "Aperitifs", rows: rows.filter((r) => r.aperitif) }, { title: "Cocktails", rows: rows.filter((r) => !r.aperitif) }].filter((x) => x.rows.length);
};

function Menu() {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  const [target, setTarget] = useState(20);
  const [preview, setPreview] = useState(false);
  const [showNonAlc, setShowNonAlc] = useState(true);
  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can manage the price list.</p></main>;
  const { groups, orphans } = priceGroups(s.cocktails, s.sections, s.menu);
  const shown = groups.filter((g) => g.rows.length);
  // What goes on the printed menu and the CSV: a flat-priced menu once it has its price, otherwise every drink with its own price.
  const printed = shown
    .map((g) => ({ ...g, rows: g.flat ? (g.menuPrice == null ? [] : g.rows) : g.rows.filter((r) => r.price != null) }))
    .filter((g) => g.rows.length);
  const setPrice = (cocktailId: string, menu: string, p: number | null) => setState((st) => ({ menu: setPriceOn(st.menu, cocktailId, menu, p) }));

  const csv = () => {
    const rows = printed.flatMap((g) => g.flat
      ? [[g.menu, `Whole menu (${g.rows.length} drinks)`, g.menuPrice!.toFixed(2), "", ""]]
      : g.rows.map((r) => {
          const known = costKnown(r.c, s); const cost = costOf(r.c, s);
          return [g.menu, r.c.name, r.price!.toFixed(2), known ? cost.toFixed(2) : "", known && r.price ? ((cost / r.price) * 100).toFixed(0) : ""];
        }));
    const text = "Menu,Cocktail,Price,Cost,Pour cost %\n" + rows.map((r) => r.map(csvCell).join(",")).join("\n");
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = "menu.csv"; a.click();
  };

  if (preview) {
    // The printed menu runs in menu order: by menu, then course (aperitifs first), alcoholic before non-alcoholic. A flat-priced menu shows its price once.
    const menus = printed.map((g) => ({ ...g, rows: g.rows.filter((r) => showNonAlc || !isNonAlcoholic(r.c)) })).filter((g) => g.rows.length);
    const hasNonAlc = printed.some((g) => g.rows.some((r) => isNonAlcoholic(r.c)));
    const many = menus.length > 1;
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
        <div className="mt-12 space-y-12">
          {menus.map((g) => (
            <section key={g.menu} className="space-y-8">
              {(many || g.flat) && (
                <div>
                  <h2 className="font-display text-4xl text-primary">{g.menu}</h2>
                  {g.flat && <p className="mt-2 font-display text-2xl text-primary">{money(g.menuPrice, s)}</p>}
                </div>
              )}
              {g.rows.map((r, i) => {
                const course = courseOf(r.c);
                const newCourse = i === 0 || courseOf(g.rows[i - 1]!.c) !== course;
                return (
                  <div key={r.c.id}>
                    {newCourse && course && <p className="label mb-3 text-primary">{course}</p>}
                    <div className="flex items-baseline gap-3">
                      <h3 className="font-display text-3xl">{r.c.name}</h3>
                      {!g.flat && <><span className="flex-1 border-b border-dotted border-border" /><span className="font-display text-2xl text-primary">{money(r.price, s)}</span></>}
                    </div>
                    <p className="mt-1 text-left text-sm text-muted-foreground">{r.c.ingredients.map((x) => x.name).join(" · ")}</p>
                  </div>
                );
              })}
            </section>
          ))}
        </div>
        <button className="no-print btn mt-12" onClick={() => window.print()}>Print menu</button>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-4xl px-5 py-10">
      <PageTitle title="Price list" sub="Every menu with its cocktails. Price each drink, or give a menu one price for the whole menu.">
        <div className="flex gap-2"><button className="btn-ghost" onClick={csv} disabled={!printed.length}>Export CSV</button><button className="btn" onClick={() => setPreview(true)} disabled={!printed.length}>Preview menu</button></div>
      </PageTitle>
      <div className="panel mb-6 grid gap-3 sm:grid-cols-3">
        <label><span className="label">Menu name</span><input className="field mt-1 w-full" value={s.menuName} onChange={(e) => setState(() => ({ menuName: e.target.value }))} /></label>
        <label><span className="label">Currency</span><select className="field mt-1 w-full" value={s.currency} onChange={(e) => setState(() => ({ currency: e.target.value }))}>{["£", "$", "€", "¥", "kr "].map((c) => <option key={c}>{c}</option>)}</select></label>
        <label><span className="label">Target pour cost %</span><input type="number" className="field mt-1 w-full" value={target} onChange={(e) => setTarget(+e.target.value || 20)} /></label>
      </div>
      {shown.length === 0 ? <p className="text-muted-foreground">No menu has any cocktails yet. Put a <Link to="/cocktails" className="text-primary">cocktail</Link> on a menu from its edit page.</p> : (
        <div className="space-y-8">
          {shown.map((g) => <MenuGroup key={g.menu} g={g} target={target} onPrice={setPrice} />)}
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
                <button className="btn-ghost" onClick={() => setState((st) => ({ menu: st.menu.filter((x) => !(isDrinkPrice(x) && x.cocktailId === m.cocktailId && x.menu === m.menu)) }))}>Remove</button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}

function MenuGroup({ g, target, onPrice }: { g: PriceGroup<Cocktail>; target: number; onPrice: (cocktailId: string, menu: string, p: number | null) => void }) {
  const s = useStore();
  const id = `menu-${g.menu}`;
  const setMode = (flat: boolean) => setState((st) => ({ menu: setPricingMode(st.menu, g.menu, flat) }));
  const set = g.rows.filter((r) => r.price != null).length;
  return (
    <section aria-labelledby={id}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-3">
        <h2 id={id} className="font-display text-2xl text-primary">{g.menu}</h2>
        <div className="flex flex-wrap items-center gap-2">
          {canPriceFlat(g.menu) ? (
            <div role="group" aria-label={`${g.menu} pricing`} className="flex gap-1">
              <button className={`chip ${g.flat ? "" : "chip-on"}`} aria-pressed={!g.flat} onClick={() => setMode(false)}>Price each drink</button>
              <button className={`chip ${g.flat ? "chip-on" : ""}`} aria-pressed={g.flat} onClick={() => setMode(true)}>One menu price</button>
            </div>
          ) : <span className="text-xs text-muted-foreground">Always priced drink by drink</span>}
          {!g.flat && <span className="text-xs text-muted-foreground">{set} of {g.rows.length} priced</span>}
        </div>
      </div>
      {g.flat ? (
        <div className="panel space-y-4">
          <label className="flex flex-wrap items-center gap-3">
            <span className="label">Menu price</span>
            <PriceField value={g.menuPrice} onChange={(p) => setState((st) => ({ menu: setMenuPrice(st.menu, g.menu, p) }))} currency={s.currency} label={`${g.menu} menu price`} />
            {g.menuPrice == null && <span className="text-xs text-muted-foreground">No price yet, so it isn't on the printed menu</span>}
          </label>
          <p className="text-xs text-muted-foreground">One price for all {g.rows.length} drinks. Each drink's own price is kept and comes back if you switch to pricing each drink.</p>
          {sectionsOf(g.rows).map((sec) => (
            <div key={sec.title ?? "all"}>
              {sec.title && <p className="label mb-1">{sec.title}</p>}
              <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {sec.rows.map((r) => <li key={r.c.id}><Link to="/cocktails/$id" params={{ id: r.c.id }} className="hover:text-primary">{r.c.name}</Link></li>)}
              </ul>
            </div>
          ))}
        </div>
      ) : (
        <div className="panel overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead><tr className="label text-left"><th className="p-4">Cocktail</th><th>Cost</th><th>Price</th><th>Pour %</th><th>Suggested</th><th /></tr></thead>
            <tbody>{sectionsOf(g.rows).map((sec) => (
              <Fragment key={sec.title ?? "all"}>
                {sec.title && <tr className="border-t border-border bg-muted/40"><th colSpan={6} scope="colgroup" className="label px-4 py-2 text-left">{sec.title}</th></tr>}
                {sec.rows.map(({ c, price }) => <DrinkRow key={c.id} c={c} price={price} menu={g.menu} target={target} onPrice={(p) => onPrice(c.id, g.menu, p)} />)}
              </Fragment>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function DrinkRow({ c, price, menu, target, onPrice }: { c: Cocktail; price: number | null; menu: string; target: number; onPrice: (p: number | null) => void }) {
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
