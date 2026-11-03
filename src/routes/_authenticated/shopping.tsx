import { createFileRoute } from "@tanstack/react-router";
import { PageTitle } from "@/components/AppNav";
import { meta } from "@/lib/meta";
import { money, setState, useStore } from "@/lib/store";

export const Route = createFileRoute("/_authenticated/shopping")({
  head: () => meta("Shopping list", "Bottles and mixers to buy, with an estimated total."),
  component: Shopping,
});

function Shopping() {
  const { isAdmin } = Route.useRouteContext();
  const s = useStore();
  if (!isAdmin) return <main className="mx-auto max-w-3xl px-5 py-10"><p className="text-muted-foreground">Only the bar admin can use the shopping list.</p></main>;
  const items = s.shopping.map((n) => s.ingredients.find((i) => i.name === n) ?? { name: n, price: null, category: "Other" });
  const total = items.reduce((t, i) => t + (i.price ?? 0), 0);
  const unpriced = items.filter((i) => i.price == null).length;
  return (
    <main className="mx-auto max-w-3xl px-5 py-10">
      <PageTitle title="Shopping list" sub={`${items.length} items · about ${money(total, s)}${unpriced ? ` + ${unpriced} unpriced` : ""}`}>
        {items.length > 0 && <button className="btn-ghost" onClick={() => setState(() => ({ shopping: [] }))}>Clear</button>}
      </PageTitle>
      {items.length === 0 ? <p className="text-muted-foreground">Nothing to buy. Add items from a recipe or the ingredients page.</p> : (
        <ul className="panel divide-y divide-border p-0">
          {items.map((i) => (
            <li key={i.name} className="flex items-center justify-between gap-3 px-5 py-3">
              <div><p>{i.name}</p><p className="text-xs text-muted-foreground">{i.category}</p></div>
              <div className="flex items-center gap-3">
                <span className="text-primary">{money(i.price, s)}</span>
                <button className="chip" onClick={() => setState((st) => ({ shopping: st.shopping.filter((x) => x !== i.name), shelf: [...new Set([...st.shelf, i.name])] }))}>Bought ✓</button>
                <button className="text-muted-foreground hover:text-primary" aria-label="Remove" onClick={() => setState((st) => ({ shopping: st.shopping.filter((x) => x !== i.name) }))}>×</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
