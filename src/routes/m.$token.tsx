import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CocktailImage } from "@/components/CocktailImage";
import { formatMoney } from "@/lib/prices";
import type { CustomerDrink } from "@/lib/venue";
import { getPublicMenu } from "@/lib/venues.functions";

export const Route = createFileRoute("/m/$token")({
  loader: ({ params }) => getPublicMenu({ data: { token: params.token } }),
  head: ({ loaderData }) => {
    const title = loaderData ? `${loaderData.venue} — Cocktail menu` : "Menu unavailable";
    const description = loaderData ? `Today's cocktails at ${loaderData.venue}.` : "This menu is no longer available.";
    return {
      meta: [
        { title }, { name: "description", content: description },
        { property: "og:title", content: title }, { property: "og:description", content: description },
        { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" },
        { name: "robots", content: "noindex" },
      ],
    };
  },
  errorComponent: () => <Unavailable />,
  component: CustomerMenu,
});

function Unavailable() {
  return <main className="flex min-h-screen items-center justify-center px-6 text-center"><div><h1 className="font-display text-4xl">Menu unavailable</h1><p className="mt-3 text-muted-foreground">This menu link is no longer active. Please ask a member of staff.</p></div></main>;
}

/** Drinks grouped by menu, then by course, keeping the server's menu order. */
function groups(drinks: CustomerDrink[]) {
  const out: { section: string; courses: { course: string | null; drinks: CustomerDrink[] }[] }[] = [];
  for (const d of drinks) {
    let g = out.at(-1);
    if (!g || g.section !== d.section) out.push((g = { section: d.section, courses: [] }));
    let c = g.courses.at(-1);
    if (!c || c.course !== d.course) g.courses.push((c = { course: d.course, drinks: [] }));
    c.drinks.push(d);
  }
  return out;
}

function CustomerMenu() {
  const m = Route.useLoaderData();
  const [section, setSection] = useState("");
  const [showNonAlc, setShowNonAlc] = useState(true);
  if (!m) return <Unavailable />;
  const hasNonAlc = m.drinks.some((d) => d.nonAlcoholic);
  const inSection = m.drinks.filter((d) => !section || d.section === section);
  const drinks = inSection.filter((d) => showNonAlc || !d.nonAlcoholic);
  const showSections = new Set(drinks.map((d) => d.section)).size > 1;
  // Prices from the price list: a flat-priced menu shows its one price under its name; otherwise each drink shows its own. Unset prices aren't shown.
  const menuPrice = (section: string) => m.menuPrices[section];
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-10">
      <header className="text-center">
        <p className="label text-primary">Cocktail menu</p>
        <h1 className="mt-2 font-display text-5xl">{m.venue}</h1>
      </header>
      {m.sections.length > 1 && (
        <nav className="mt-6 flex flex-wrap justify-center gap-2">
          <button className={`chip ${section === "" ? "chip-on" : ""}`} onClick={() => setSection("")}>All</button>
          {m.sections.map((s) => <button key={s} className={`chip ${section === s ? "chip-on" : ""}`} onClick={() => setSection(s)}>{s}</button>)}
        </nav>
      )}
      {hasNonAlc && (
        <div className="mt-3 flex justify-center">
          <button className={`chip ${showNonAlc ? "chip-on" : ""}`} aria-pressed={showNonAlc} onClick={() => setShowNonAlc(!showNonAlc)}>
            {showNonAlc ? "✓ Non-alcoholic drinks shown" : "Non-alcoholic drinks hidden"}
          </button>
        </div>
      )}
      <div className="mt-8 space-y-10">
        {groups(drinks).map((g) => (
          <section key={g.section} className="space-y-6">
            {(showSections || menuPrice(g.section) != null) && (
              <div className="text-center">
                <h2 className="font-display text-3xl text-primary">{g.section}</h2>
                {menuPrice(g.section) != null && <p className="mt-1 font-display text-2xl">{formatMoney(menuPrice(g.section), m.currency)} <span className="label">for the menu</span></p>}
              </div>
            )}
            {g.courses.map((c) => (
              <div key={c.course ?? ""}>
                {c.course && <h3 className="label mb-3 text-primary">{c.course}</h3>}
                {!c.course && g.courses.length > 1 && <h3 className="label mb-3 text-primary">More drinks</h3>}
                <ul className="space-y-4">
                  {c.drinks.map((d) => (
                    <li key={d.id} className="panel flex gap-4 p-3">
                      <CocktailImage c={d} src={d.imageUrl ?? null} className="h-24 w-24 shrink-0" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-3">
                          <h4 className="font-display text-2xl">{d.name}</h4>
                          {d.price != null && <span className="shrink-0 font-display text-xl text-primary">{formatMoney(d.price, m.currency)}</span>}
                        </div>
                        {d.nonAlcoholic && <p className="label mt-1 text-primary">Non-alcoholic</p>}
                        <p className="label mt-1">{d.glass} glass · {d.method}</p>
                        <p className="mt-2 text-sm text-muted-foreground">{d.ingredients.join(", ")}{d.garnish ? ` · garnish: ${d.garnish}` : ""}</p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))}
        {drinks.length === 0 && <p className="text-center text-muted-foreground">{inSection.length ? "No alcoholic drinks on this menu." : "No drinks on the menu right now."}</p>}
      </div>
    </main>
  );
}
