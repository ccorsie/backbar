import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { CocktailImage } from "@/components/CocktailImage";
import type { SipGroup } from "@/lib/more-to-sip";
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

/** A course heading: the menu's aperitifs, a numbered course, or the rest when the menu has courses. */
const courseTitle = (course: string | null) => (course === "Aperitif" ? "Aperitifs" : course);

/** The More to Sip switch: a large target (44px tall) that reads as on or off on any screen. */
function SipSwitch({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} onClick={() => onChange(!on)}
      className={`chip inline-flex min-h-11 items-center gap-2 px-4 ${on ? "chip-on" : ""}`}>
      <span aria-hidden className={`relative inline-block h-5 w-9 shrink-0 rounded-full border border-current transition-colors ${on ? "bg-primary/30" : ""}`}>
        <span className={`absolute top-0.5 h-3.5 w-3.5 rounded-full bg-current transition-all ${on ? "left-[1.1rem]" : "left-0.5"}`} />
      </span>
      More to Sip
    </button>
  );
}

/** Drinks served as they are, from the venue's stock: what's available now, never how much is left. */
function MoreToSip({ groups, currency }: { groups: SipGroup[]; currency: string }) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.scrollIntoView?.({ behavior: "smooth", block: "start" }); }, []);
  return (
    <section ref={ref} aria-labelledby="more-to-sip" className="scroll-mt-4 space-y-6">
      <div className="text-center">
        <h2 id="more-to-sip" className="font-display text-3xl text-primary">More to Sip</h2>
        <p className="label mt-1">Available now</p>
      </div>
      {groups.map((g) => (
        <div key={g.category}>
          <h3 className="label mb-3 text-primary">{g.category}</h3>
          <ul className="panel divide-y divide-border p-0">
            {g.items.map((i) => (
              <li key={i.name} className="flex items-baseline justify-between gap-3 px-4 py-3">
                <span className="min-w-0 break-words font-display text-xl">{i.name}</span>
                {i.price != null && <span className="shrink-0 font-display text-xl text-primary">{formatMoney(i.price, currency)}</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

function CustomerMenu() {
  const m = Route.useLoaderData();
  const [section, setSection] = useState("");
  const [sip, setSip] = useState(false);
  if (!m) return <Unavailable />;
  const sipGroups: SipGroup[] = m.moreToSip ?? [];
  const drinks = m.drinks.filter((d) => !section || d.section === section);
  // Prices from the price list: a flat-priced menu shows its one price under its name; otherwise each drink shows its own. Unset prices aren't shown.
  const menuPrice = (section: string) => m.menuPrices[section];
  const price = (d: CustomerDrink) => d.price != null && <span className="shrink-0 font-display text-xl text-primary">{formatMoney(d.price, m.currency)}</span>;
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-4">
      {/* Top right, on its own row so it never covers the venue name on a phone. Only when the venue has something to list. */}
      <div className="flex min-h-11 justify-end">{sipGroups.length > 0 && <SipSwitch on={sip} onChange={setSip} />}</div>
      <header className="mt-2 text-center">
        <p className="label text-primary">Cocktail menu</p>
        <h1 className="mt-2 font-display text-5xl">{m.venue}</h1>
      </header>
      {m.sections.length > 1 && (
        <nav className="mt-6 flex flex-wrap justify-center gap-2">
          <button className={`chip ${section === "" ? "chip-on" : ""}`} onClick={() => setSection("")}>All</button>
          {m.sections.map((s) => <button key={s} className={`chip ${section === s ? "chip-on" : ""}`} onClick={() => setSection(s)}>{s}</button>)}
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
                        <CocktailImage c={d} src={d.imageUrl ?? null} className="h-24 w-24 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-3">
                            <h4 className="font-display text-2xl">{d.name}</h4>
                            {price(d)}
                          </div>
                          {d.nonAlcoholic && <p className="label mt-1 text-primary">Non-alcoholic</p>}
                          {alts.length > 0 && <p className="label mt-1 text-primary">Non-alcoholic option available</p>}
                          {d.glass && <p className="label mt-1 text-glass">{d.glass} glass</p>}
                          <p className="mt-2 text-sm text-muted-foreground">{d.ingredients.join(", ")}{d.garnish ? ` · garnish: ${d.garnish}` : ""}</p>
                        </div>
                      </div>
                      {alts.map((a) => (
                        <div key={a.id} className="mt-3 border-t border-border pt-3" aria-label={`Non-alcoholic option: ${a.name}`}>
                          <p className="label text-primary">Non-alcoholic option</p>
                          <div className="mt-1 flex items-baseline justify-between gap-3">
                            <h5 className="font-display text-xl">{a.name}</h5>
                            {price(a)}
                          </div>
                          <p className="mt-1 text-sm text-muted-foreground">{a.ingredients.join(", ")}{a.garnish ? ` · garnish: ${a.garnish}` : ""}</p>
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
        {sip && sipGroups.length > 0 && <MoreToSip groups={sipGroups} currency={m.currency} />}
      </div>
    </main>
  );
}
