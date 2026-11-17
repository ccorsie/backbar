import { useState } from "react";
import { Wine } from "lucide-react";
import type { Cocktail } from "@/lib/cocktails";
import { useCocktailImage } from "@/lib/images";

/** Cocktail photo, or a glass placeholder when there isn't one. placeholder={false} (the menus): no photo, or one that fails to load, renders
 *  nothing at all, so the drink's text takes the space instead of an empty frame. The editors keep the placeholder as their upload slot.
 *  fit="contain" shows the whole picture uncropped (wine bottles, tall and narrow) on the frame's own background from className. */
export function CocktailImage({ c, src, className = "", placeholder = true, fit = "cover" }: { c: Pick<Cocktail, "name" | "image" | "imageUrl">; src?: string | null | undefined; className?: string; placeholder?: boolean; fit?: "cover" | "contain" }) {
  const signed = useCocktailImage(c);
  const url = src !== undefined ? src : (signed ?? null);
  const [failed, setFailed] = useState<string | null>(null);
  const shown = url && failed !== url ? url : null;
  // A stored photo whose link is still being signed keeps its frame (no icon), so a card with a photo doesn't jump from text-only to photo.
  // Once signing finishes without a link, the frame goes too.
  const signing = src === undefined && signed === undefined;
  if (!shown && !placeholder && !signing) return null;
  return (
    <div className={`overflow-hidden rounded-md ${fit === "cover" ? "bg-secondary" : ""} ${className}`}>
      {shown ? <img src={shown} alt={c.name} loading="lazy" className={`h-full w-full ${fit === "contain" ? "object-contain" : "object-cover"}`} onError={() => setFailed(shown)} />
        : signing && !placeholder ? null
        : <div className="flex h-full w-full items-center justify-center text-muted-foreground" aria-label="No photo"><Wine className="h-1/3 w-1/3 opacity-50" /></div>}
    </div>
  );
}
