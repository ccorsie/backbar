import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { onBarChange } from "@/lib/live";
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

/** A section's anchor, from its heading: stable while the heading is, unique by position. */
const sectionId = (category: string, i: number) => `sip-${category.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-${i}`;

/** The one section selector: a dropdown styled as the cocktail page's pill, its options the page's own section headings. Choosing one scrolls there. */
function SectionPicker({ sections }: { sections: { id: string; category: string }[] }) {
  const [value, setValue] = useState("");
  const go = (id: string) => {
    setValue(id);
    const el = document.getElementById(id);
    if (!el) return;
    el.scrollIntoView?.({ behavior: "smooth", block: "start" });
    try { history.replaceState(null, "", `#${id}`); } catch { /* the address is a convenience */ }
  };
  return (
    <div className="sticky top-0 z-10 -mx-4 mt-6 flex justify-center bg-background/95 px-4 py-2 backdrop-blur">
      <label className="relative inline-flex">
        <span className="sr-only">Jump to a section</span>
        <select className="chip chip-on min-h-11 cursor-pointer appearance-none bg-background pl-4 pr-9 text-sm" value={value} onChange={(e) => e.target.value && go(e.target.value)}>
          <option value="">Jump to a section…</option>
          {sections.map((x) => <option key={x.id} value={x.id}>{x.category}</option>)}
        </select>
        <span aria-hidden className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-xs text-primary">▾</span>
      </label>
    </div>
  );
}

function MoreToSipPage() {
  const m = Route.useLoaderData();
  const { token } = Route.useParams();
  useLiveRefresh();
  if (!m) return <Unavailable />;
  // The sections as the page shows them, in order: the selector's options come from these, so they follow any change to the headings.
  const sections = m.groups.map((g, i) => ({ ...g, id: sectionId(g.category, i) }));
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
      {sections.length > 1 && <SectionPicker sections={sections} />}
      <div className="mt-8 space-y-8">
        {sections.map((g) => (
          <section key={g.id} id={g.id} aria-labelledby={`${g.id}-h`} className="scroll-mt-20">
            <h2 id={`${g.id}-h`} className="label mb-3 text-primary">{g.category}</h2>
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
        {sections.length === 0 && <p className="text-center text-muted-foreground">Nothing else is available right now. Please ask a member of staff.</p>}
      </div>
    </main>
  );
}
