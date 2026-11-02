import { Wine } from "lucide-react";
import type { Cocktail } from "@/lib/cocktails";
import { useCocktailImage } from "@/lib/images";

/** Cocktail photo, or a glass placeholder when there isn't one. */
export function CocktailImage({ c, src, className = "" }: { c: Pick<Cocktail, "name" | "image" | "imageUrl">; src?: string | null | undefined; className?: string }) {
  const signed = useCocktailImage(c);
  const url = src !== undefined ? src : signed;
  return (
    <div className={`overflow-hidden rounded-md bg-secondary ${className}`}>
      {url ? <img src={url} alt={c.name} loading="lazy" className="h-full w-full object-cover" />
        : <div className="flex h-full w-full items-center justify-center text-muted-foreground" aria-label="No photo"><Wine className="h-1/3 w-1/3 opacity-50" /></div>}
    </div>
  );
}
