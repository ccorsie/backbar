import { Link } from "@tanstack/react-router";
import { MapPin } from "lucide-react";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { cn } from "@/lib/utils";
import {
  courseGroups,
  trainingOf,
  wineOrigin,
  type Wine,
  type WinePairing,
  type WineText,
} from "@/lib/wines";

/** "03" -> "Course 3", as the pack prints it. */
export const courseLabel = (course: string) =>
  `Course ${/^\d+$/.test(course) ? Number(course) : course}`;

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
 * One wine on one course: name, producer and origin, the summary, then At table as a highlighted quote, then the details (Where, Who, Grape,
 * How it's made, Taste, Why it matches) as an accordion. here: true = the viewer's site pours it (highlighted), false = another site's
 * (secondary: quieter, with At table folded into the accordion too), null = no site to compare. Only fields with content are shown.
 * On a phone it's one column; from md (iPad portrait up) At table and the summary sit left of the details.
 */
export function WineCourseCard({
  wine,
  pairing,
  here = null,
  showName = true,
}: {
  wine: Wine;
  pairing: WinePairing;
  here?: boolean | null;
  showName?: boolean;
}) {
  const t = trainingOf(pairing);
  const secondary = here === false;
  const sections = [
    ...(secondary && t.atTable
      ? [{ key: "atTable", label: "At table", text: [t.atTable] as WineText }]
      : []),
    ...t.details,
  ];
  return (
    <article
      className={cn(
        "min-w-0 rounded-lg border bg-card p-4 sm:p-5",
        here === true
          ? "border-primary/70 shadow-glow"
          : secondary
            ? "border-border/70 bg-card/60"
            : "border-border",
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          {showName && (
            <h3
              className={cn(
                "font-display leading-tight [overflow-wrap:anywhere]",
                secondary ? "text-xl text-muted-foreground" : "text-2xl",
              )}
            >
              <Link to="/wines/$id" params={{ id: wine.id }} className="hover:text-primary">
                {wine.name}
              </Link>
            </h3>
          )}
          {showName && (
            <p className="label mt-1 [overflow-wrap:anywhere]">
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
      {(t.summary || t.atTable || sections.length > 0) && (
        <div
          className={cn(
            "mt-4 grid gap-x-8 gap-y-4",
            (t.summary || (t.atTable && !secondary)) && sections.length > 0 && "md:grid-cols-2",
          )}
        >
          {(t.summary || (t.atTable && !secondary)) && (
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

/** A menu's wines by course, each course's wine for the viewer's site first (location: that site's name as the wine list uses it). */
export function WineCourseList({ wines, location }: { wines: Wine[]; location?: string | null }) {
  const groups = courseGroups(wines, location);
  if (!groups.length) return <p className="text-muted-foreground">No wines on a course yet.</p>;
  return (
    <div className="space-y-10">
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
