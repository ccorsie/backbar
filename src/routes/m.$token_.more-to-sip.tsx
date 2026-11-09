import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { onBarChange } from "@/lib/live";
import { sipFilter } from "@/lib/more-to-sip";
import { formatMoney } from "@/lib/prices";
import { getPublicMoreToSip } from "@/lib/venues.functions";

// The customer More to Sip page behind a venue's QR code: what it has in stock now, beside the cocktail menu at /m/$token (not inside its layout).
export const Route = createFileRoute("/m/$token_/more-to-sip")({
  loader: ({ params }) => getPublicMoreToSip({ data: { token: params.token } }),
  head: ({ loaderData }) => {
    const title = loaderData ? `${loaderData.venue} — More to Sip` : "Menu unavailable";
    const description = loaderData ? `Drinks available now at ${loaderData.venue}.` : "This menu is no longer available.";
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
  component: MoreToSipPage,
});

function Unavailable() {
  return <main className="flex min-h-screen items-center justify-center px-6 text-center"><div><h1 className="font-display text-4xl">Menu unavailable</h1><p className="mt-3 text-muted-foreground">This menu link is no longer active. Please ask a member of staff.</p></div></main>;
}

/** Re-reads the page the way the app's screens do: on a stock change announced by another screen, when the guest comes back to the tab, and every minute. */
function useLiveRefresh() {
  const router = useRouter();
  useEffect(() => {
    const refresh = () => void router.invalidate();
    const visible = () => document.visibilityState === "visible";
    const onFocus = () => { if (visible()) refresh(); };
    const stop = onBarChange(refresh);
    document.addEventListener("visibilitychange", onFocus);
    const timer = setInterval(() => { if (visible()) refresh(); }, 60_000);
    return () => { stop(); document.removeEventListener("visibilitychange", onFocus); clearInterval(timer); };
  }, [router]);
}

function MoreToSipPage() {
  const m = Route.useLoaderData();
  const { token } = Route.useParams();
  const [menu, setMenu] = useState("");
  useLiveRefresh();
  if (!m) return <Unavailable />;
  // A chosen menu the venue has since switched off falls back to All.
  const chosen = m.menus.includes(menu) ? menu : "";
  const groups = sipFilter(m.groups, chosen);
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-4">
      <div className="flex min-h-11">
        <Link to="/m/$token" params={{ token }} className="chip inline-flex min-h-11 items-center gap-2 px-4"><span aria-hidden>←</span> Back to Cocktails</Link>
      </div>
      <header className="mt-2 text-center">
        <p className="label text-primary">Available now</p>
        <h1 className="mt-2 font-display text-5xl">More to Sip</h1>
        <p className="mt-2 text-muted-foreground">{m.venue}</p>
      </header>
      {/* The one menu selector, the cocktail page's pills: All, then every menu the venue has switched on. All is every eligible drink; a menu, those assigned to it. */}
      {m.menus.length > 0 && (
        <nav className="mt-6 flex flex-wrap justify-center gap-2">
          <button className={`chip ${chosen === "" ? "chip-on" : ""}`} onClick={() => setMenu("")}>All</button>
          {m.menus.map((x) => <button key={x} className={`chip ${chosen === x ? "chip-on" : ""}`} onClick={() => setMenu(x)}>{x}</button>)}
        </nav>
      )}
      <div className="mt-8 space-y-8">
        {groups.map((g) => (
          <section key={g.category} aria-labelledby={`sip-${g.category}`}>
            <h2 id={`sip-${g.category}`} className="label mb-3 text-primary">{g.category}</h2>
            <ul className="space-y-2">
              {g.items.map((i) => (
                <li key={i.name} className="panel flex items-baseline justify-between gap-3 px-4 py-3">
                  <span className="min-w-0 break-words font-display text-xl">{i.name}</span>
                  {i.price != null && <span className="shrink-0 font-display text-xl text-primary">{formatMoney(i.price, m.currency)}</span>}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {m.groups.length === 0 && <p className="text-center text-muted-foreground">Nothing else is available right now. Please ask a member of staff.</p>}
        {m.groups.length > 0 && groups.length === 0 && <p className="text-center text-muted-foreground">No drinks on the {chosen} menu right now. Choose All to see everything available.</p>}
      </div>
    </main>
  );
}
