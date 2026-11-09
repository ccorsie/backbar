import { createFileRoute, Link } from "@tanstack/react-router";
import { useState } from "react";
import { CocktailImage } from "@/components/CocktailImage";
import { shareTags } from "@/lib/meta";
import { formatMoney } from "@/lib/prices";
import { creatorLine } from "@/lib/favourites";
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
        ...shareTags(title, description),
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

/** Drinks grouped by menu, then by course, keeping the server's menu order. A non-alcoholic alternative sits with its matching drink, not on its own. */
function groups(drinks: CustomerDrink[]) {
  const out: { section: string; courses: { course: string | null; drinks: { d: CustomerDrink; alts: CustomerDrink[] }[] }[] }[] = [];
  const listed = new Set(drinks.map((d) => `${d.section}\u0000${d.id}`));
  const nested = (d: CustomerDrink) => d.alternativeFor != null && listed.has(`${d.section}\u0000${d.alternativeFor}`);
  for (const d of drinks) {
    if (nested(d)) continue;
    let g = out.at(-1);
    if (!g || g.section !== d.section) out.push((g = { section: d.section, courses: [] }));
    let c = g.courses.at(-1);
    if (!c || c.course !== d.course) g.courses.push((c = { course: d.course, drinks: [] }));
    c.drinks.push({ d, alts: drinks.filter((a) => a.section === d.section && a.alternativeFor === d.id && nested(a)) });
  }
  return out;
}

/** A drink's ingredients and, only when one is set, its garnish, each on its own labelled line (wrapping cleanly on a phone). */
function DrinkLines({ d, className }: { d: Pick<CustomerDrink, "ingredients" | "garnish">; className: string }) {
  const garnish = d.garnish.trim();
  if (!d.ingredients.length && !garnish) return null;
  return (
    <div className={`${className} space-y-0.5 break-words text-sm text-muted-foreground`}>
      {d.ingredients.length > 0 && <p><span className="font-medium text-foreground/80">Ingredients:</span> {d.ingredients.join(", ")}</p>}
      {garnish && <p><span className="font-medium text-foreground/80">Garnish:</span> {garnish}</p>}
    </div>
  );
}

/** The menu pills, a size up from the app's chip: 14px text with more padding, a little more again on wider screens. */
const PILL = "px-4 py-1.5 text-sm sm:px-5 sm:py-2";

/** A course heading: the menu's aperitifs, a numbered course, or the rest when the menu has courses. */
const courseTitle = (course: string | null) => (course === "Aperitif" ? "Aperitifs" : course);

function CustomerMenu() {
  const m = Route.useLoaderData();
  const [section, setSection] = useState("");
  const { token } = Route.useParams();
  if (!m) return <Unavailable />;
  const drinks = m.drinks.filter((d) => !section || d.section === section);
  // Prices from the price list: a flat-priced menu shows its one price under its name; otherwise each drink shows its own. Unset prices aren't shown.
  const menuPrice = (section: string) => m.menuPrices[section];
  const price = (d: CustomerDrink) => d.price != null && <span className="shrink-0 font-display text-xl text-primary">{formatMoney(d.price, m.currency)}</span>;
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-4">
      {/* Top right, on its own row so it never covers the venue name on a phone. Only when the venue has something to list. */}
      <div className="flex min-h-11 justify-end">
        {m.hasMoreToSip && <Link to="/m/$token/more-to-sip" params={{ token }} className="chip inline-flex min-h-11 items-center gap-2 px-4 text-primary">More to Sip <span aria-hidden>→</span></Link>}
      </div>
      <header className="mt-2 text-center">
        <p className="label text-primary">Cocktail menu</p>
        <h1 className="mt-2 font-display text-5xl">{m.venue}</h1>
      </header>
      {m.sections.length > 1 && (
        <nav className="mt-6 flex flex-wrap justify-center gap-2">
          <button className={`chip ${PILL} ${section === "" ? "chip-on" : ""}`} onClick={() => setSection("")}>All</button>
          {m.sections.map((s) => <button key={s} className={`chip ${PILL} ${section === s ? "chip-on" : ""}`} onClick={() => setSection(s)}>{s}</button>)}
        </nav>
      )}
      <div className="mt-8 space-y-10">
        {groups(drinks).map((g) => (
          <section key={g.section} className="space-y-6">
            <div className="text-center">
              <h2 className="font-display text-3xl text-primary">{g.section}</h2>
              {menuPrice(g.section) != null && <p className="mt-1 font-display text-2xl">{formatMoney(menuPrice(g.section), m.currency)} <span className="label">for the menu</span></p>}
            </div>
            {g.courses.map((c) => (
              <div key={c.course ?? ""}>
                {c.course && <h3 className="label mb-3 text-primary">{courseTitle(c.course)}</h3>}
                {!c.course && g.courses.length > 1 && <h3 className="label mb-3 text-primary">More drinks</h3>}
                <ul className="space-y-4">
                  {c.drinks.map(({ d, alts }) => (
                    <li key={d.id} className="panel p-3">
                      <div className="flex gap-4">
                        {/* Only a drink with a photo has an image block; one without lets its text use the card's full width. */}
                        <CocktailImage c={d} src={d.imageUrl ?? null} placeholder={false} className="h-24 w-24 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-3">
                            <h4 className="font-display text-2xl">{d.name}</h4>
                            {price(d)}
                          </div>
                          {d.creator && <p className="mt-1 text-sm italic text-muted-foreground">{creatorLine(d.creator)}</p>}
                          {d.nonAlcoholic && <p className="label mt-1 text-primary">Non-alcoholic</p>}
                          {alts.length > 0 && <p className="label mt-1 text-primary">Non-alcoholic option available</p>}
                          {d.glass && <p className="label mt-1 text-glass">{d.glass} glass</p>}
                          <DrinkLines d={d} className="mt-2" />
                        </div>
                      </div>
                      {alts.map((a) => (
                        <div key={a.id} className="mt-3 border-t border-border pt-3" aria-label={`Non-alcoholic option: ${a.name}`}>
                          <p className="label text-primary">Non-alcoholic option</p>
                          <div className="mt-1 flex items-baseline justify-between gap-3">
                            <h5 className="font-display text-xl">{a.name}</h5>
                            {price(a)}
                          </div>
                          <DrinkLines d={a} className="mt-1" />
                        </div>
                      ))}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        ))}
        {drinks.length === 0 && <p className="text-center text-muted-foreground">No drinks on the menu right now.</p>}
      </div>
    </main>
  );
}
