import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { CocktailImage } from "@/components/CocktailImage";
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

function CustomerMenu() {
  const m = Route.useLoaderData();
  const [section, setSection] = useState("");
  if (!m) return <Unavailable />;
  const drinks = m.drinks.filter((d) => !section || d.section === section);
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
      <ul className="mt-8 space-y-4">
        {drinks.map((d) => (
          <li key={d.id} className="panel flex gap-4 p-3">
            <CocktailImage c={d} src={d.imageUrl ?? null} className="h-24 w-24 shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-2xl">{d.name}</h2>
              <p className="label mt-1">{d.glass} glass · {d.method}</p>
              <p className="mt-2 text-sm text-muted-foreground">{d.ingredients.join(", ")}{d.garnish ? ` · garnish: ${d.garnish}` : ""}</p>
            </div>
          </li>
        ))}
        {drinks.length === 0 && <p className="text-center text-muted-foreground">No drinks on the menu right now.</p>}
      </ul>
    </main>
  );
}
