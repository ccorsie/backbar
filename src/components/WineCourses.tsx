import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { ChevronDown, MapPin } from "lucide-react";
import { CocktailImage } from "@/components/CocktailImage";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import {
  cheatSheet,
  courseGroups,
  trainingOf,
  wineAnchor,
  wineOrigin,
  type Wine,
  type WinePairing,
  type WineText,
} from "@/lib/wines";

/** "03" -> "Course 3", as the pack prints it. */
export const courseLabel = (course: string) =>
  `Course ${/^\d+$/.test(course) ? Number(course) : course}`;

/** A bottle photo, whole (never cropped), on a light tile so transparent and white-backed photos look alike. No photo: nothing at all. */
export function WinePhoto({
  wine,
  className,
}: {
  wine: Pick<Wine, "name" | "image" | "imageUrl">;
  className?: string;
}) {
  return (
    <CocktailImage
      c={wine}
      placeholder={false}
      fit="contain"
      className={cn("bg-stone-100 p-1.5", className)}
    />
  );
}

/** Paragraphs and bullet lists copied from a wine pack. */
export function TrainingText({ text }: { text: WineText }) {
  return (
    <div className="space-y-2">
      {text.map((block, i) =>
        typeof block === "string" ? (
          <p key={i}>{block}</p>
        ) : (
          <ul key={i} className="list-disc space-y-1 pl-5 marker:text-primary">
            {block.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ),
      )}
    </div>
  );
}

function AtTable({ text, muted }: { text: string; muted?: boolean }) {
  return (
    <figure
      className={cn(
        "rounded-md border-l-4 p-4",
        muted ? "border-border bg-muted/40" : "border-primary bg-primary/10",
      )}
    >
      <figcaption className={cn("label", !muted && "text-primary")}>At table</figcaption>
      <blockquote className="mt-2 text-base leading-relaxed text-foreground sm:text-[17px]">
        “{text}”
      </blockquote>
    </figure>
  );
}

/** Where this course's wine pours, spelled out. */
function Locations({ pairing }: { pairing: WinePairing }) {
  return (
    <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
      <MapPin aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <span>
        <span className="sr-only">Poured at: </span>
        {pairing.locations.join(", ") || "No locations listed"}
      </span>
    </p>
  );
}

/**
 * One wine on one course: its bottle photo, name, producer and origin, the summary, then At table as a highlighted quote, then the details
 * (Where, Who, Grape, How it's made, Taste, Why it matches) as an accordion. here: true = the viewer's site pours it (highlighted), false =
 * another site's (secondary: quieter, with At table folded into the accordion too), null = no site to compare. Only fields with content are
 * shown, and a wine without a photo has no photo space. On a phone the photo sits beside the name and the rest runs full width below; from md
 * (iPad portrait up) the photo runs down the left of the whole card, and At table and the summary sit left of the details.
 */
export function WineCourseCard({
  wine,
  pairing,
  here = null,
  showName = true,
  showPhoto = true,
}: {
  wine: Wine;
  pairing: WinePairing;
  here?: boolean | null;
  showName?: boolean;
  showPhoto?: boolean;
}) {
  const t = trainingOf(pairing);
  const secondary = here === false;
  const photo = showPhoto && !!(wine.image || wine.imageUrl);
  const sections = [
    ...(secondary && t.atTable
      ? [{ key: "atTable", label: "At table", text: [t.atTable] as WineText }]
      : []),
    ...t.details,
  ];
  const lead = !!(t.summary || (t.atTable && !secondary));
  return (
    <article
      id={wineAnchor(wine.id, pairing.course)}
      className={cn(
        "min-w-0 scroll-mt-24 rounded-lg border bg-card p-4 sm:p-5",
        here === true
          ? "border-primary/70 shadow-glow"
          : secondary
            ? "border-border/70 bg-card/60"
            : "border-border",
        photo && "grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 md:gap-x-6",
      )}
    >
      {photo && (
        <WinePhoto
          wine={wine}
          className={cn(
            "h-32 w-20 md:row-span-2 md:h-72 md:w-28",
            secondary && "h-24 w-16 opacity-80 md:h-56 md:w-24",
          )}
        />
      )}
      <div className="min-w-0">
        {/* On a phone the venue chip sits above the name (column-reverse), so a long name gets the full width beside the photo. */}
        <header className="flex flex-col-reverse items-start gap-2 sm:flex-row sm:justify-between sm:gap-x-3">
          <div className="min-w-0 flex-1">
            {showName && (
              <h3
                className={cn(
                  "font-display leading-tight [overflow-wrap:break-word] [hyphens:auto]",
                  secondary ? "text-xl text-muted-foreground" : "text-[22px] sm:text-2xl",
                )}
              >
                <Link to="/wines/$id" params={{ id: wine.id }} className="hover:text-primary">
                  {wine.name}
                </Link>
              </h3>
            )}
            {showName && (
              <p className="label mt-1 [overflow-wrap:break-word]">
                {[wine.producer, wineOrigin(wine)].filter(Boolean).join(" · ")}
              </p>
            )}
          </div>
          {here === true && <span className="chip chip-on shrink-0">Your venue</span>}
          {secondary && <span className="chip shrink-0">Other sites</span>}
        </header>
        <div className={cn(showName && "mt-2")}>
          <Locations pairing={pairing} />
        </div>
      </div>
      {(lead || sections.length > 0) && (
        <div
          className={cn(
            "mt-4 grid min-w-0 gap-x-8 gap-y-4",
            photo && "col-span-2 md:col-span-1 md:col-start-2",
            lead && sections.length > 0 && "md:grid-cols-2",
          )}
        >
          {lead && (
            <div className="min-w-0 space-y-4">
              {t.summary && (
                <p
                  className={cn(
                    "text-base leading-relaxed",
                    secondary ? "text-muted-foreground" : "text-foreground/90",
                  )}
                >
                  {t.summary}
                </p>
              )}
              {t.atTable && !secondary && <AtTable text={t.atTable} />}
            </div>
          )}
          {sections.length > 0 && (
            <Accordion type="multiple" className="min-w-0 border-t border-border md:self-start">
              {sections.map((d) => (
                <AccordionItem key={d.key} value={d.key} className="border-border">
                  <AccordionTrigger className="min-h-11 py-2.5 text-base hover:no-underline hover:text-primary">
                    {d.label}
                  </AccordionTrigger>
                  <AccordionContent className="text-base leading-relaxed text-foreground/90">
                    {d.key === "atTable" ? (
                      <AtTable text={t.atTable!} muted />
                    ) : (
                      <TrainingText text={d.text} />
                    )}
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          )}
        </div>
      )}
    </article>
  );
}

/** A course's heading: number, then the full dish. */
export function CourseHeader({ course, dish, id }: { course: string; dish: string; id?: string }) {
  return (
    <header className="mb-3 border-b border-border pb-2">
      <p className="label text-primary">{courseLabel(course)}</p>
      <h2
        id={id}
        className="font-display text-xl leading-snug [overflow-wrap:anywhere] sm:text-2xl"
      >
        {dish}
      </h2>
    </header>
  );
}

/**
 * The pack's Quick Wine Cheat Sheet, from each wine's stored summary (cheatSheet: course order, the pack's order within a course). Each entry
 * jumps to that wine's card below. Folded on a phone behind "Show cheat sheet"; always open, in two columns, from md (iPad).
 */
export function WineCheatSheet({ wines }: { wines: Wine[] }) {
  const entries = cheatSheet(wines);
  const [open, setOpen] = useState(false);
  if (!entries.length) return null;
  const jump = (e: React.MouseEvent, anchor: string) => {
    const el = document.getElementById(anchor);
    if (!el) return;
    e.preventDefault();
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    history.replaceState(history.state, "", `#${anchor}`);
  };
  return (
    <section
      aria-labelledby="wine-cheat-sheet"
      className="rounded-lg border border-primary/40 bg-card p-4 sm:p-5"
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center justify-between gap-3">
          <h2 id="wine-cheat-sheet" className="font-display text-xl sm:text-2xl">
            Quick wine cheat sheet
          </h2>
          <CollapsibleTrigger className="btn-ghost min-h-11 shrink-0 md:hidden">
            {open ? "Hide" : "Show"} cheat sheet
            <ChevronDown
              aria-hidden
              className={cn("h-4 w-4 transition-transform", open && "rotate-180")}
            />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent
          forceMount
          className="data-[state=closed]:hidden md:data-[state=closed]:block"
        >
          <ol className="mt-4 grid gap-x-6 gap-y-1 md:grid-cols-2">
            {entries.map((e) => (
              <li key={e.wine.id} className="min-w-0">
                <a
                  href={`#${e.anchor}`}
                  onClick={(ev) => jump(ev, e.anchor)}
                  className="flex min-h-11 gap-3 rounded-md p-2 transition hover:bg-secondary focus-visible:bg-secondary"
                >
                  <WinePhoto wine={e.wine} className="h-20 w-11 shrink-0 p-1" />
                  <span className="min-w-0">
                    <span className="label block text-primary">{courseLabel(e.course)}</span>
                    <strong className="block font-semibold [overflow-wrap:anywhere]">
                      {e.wine.name}, {e.wine.producer}
                    </strong>
                    <span className="mt-0.5 block text-sm leading-relaxed text-muted-foreground">
                      {e.summary}
                    </span>
                  </span>
                </a>
              </li>
            ))}
          </ol>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

/** A menu's wines by course, its cheat sheet first, then each course's wine for the viewer's site first (location: that site's name as the
 *  wine list uses it). */
export function WineCourseList({ wines, location }: { wines: Wine[]; location?: string | null }) {
  const groups = courseGroups(wines, location);
  if (!groups.length) return <p className="text-muted-foreground">No wines on a course yet.</p>;
  return (
    <div className="space-y-10">
      <WineCheatSheet wines={wines} />
      {groups.map((g) => (
        <section key={g.course} aria-labelledby={`course-${g.course}`}>
          <CourseHeader course={g.course} dish={g.dish} id={`course-${g.course}`} />
          <div className="space-y-4">
            {g.entries.map((e) => (
              <WineCourseCard
                key={`${e.wine.id}-${g.course}`}
                wine={e.wine}
                pairing={e.pairing}
                here={e.here}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
