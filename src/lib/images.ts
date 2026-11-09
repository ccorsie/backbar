import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Cocktail } from "./cocktails";

export const IMAGE_BUCKET = "cocktail-images";
export const MAX_UPLOAD_MB = 10;
const MAX_SIDE = 1200;

/** Check type/size, shrink to max 1200px WebP in the browser, then upload. Returns the storage path. folder: "cocktails" for the bar's cocktails,
 *  favouritePhotoFolder(venue) for a venue's Bartenders' Favourites (0048), which only that venue's managers and head office may write. */
export async function uploadCocktailImage(file: File, folder = "cocktails"): Promise<string> {
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)$/.test(file.type)) throw new Error("Please choose a JPG, PNG or WebP photo.");
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) throw new Error(`Photos must be under ${MAX_UPLOAD_MB} MB.`);
  const bmp = await createImageBitmap(file).catch(() => { throw new Error("That file isn't a readable image."); });
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * k); canvas.height = Math.round(bmp.height * k);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.82));
  if (!blob) throw new Error("Couldn't process that image.");
  const path = `${folder}/${crypto.randomUUID()}.webp`;
  const { error } = await supabase.storage.from(IMAGE_BUCKET).upload(path, blob, { contentType: "image/webp", cacheControl: "31536000" });
  if (error) throw new Error(error.message);
  return path;
}

export async function deleteCocktailImage(path?: string) {
  if (path) await supabase.storage.from(IMAGE_BUCKET).remove([path]);
}

const cache = new Map<string, Promise<string | null>>();
function sign(path: string) {
  if (!cache.has(path)) cache.set(path, supabase.storage.from(IMAGE_BUCKET).createSignedUrl(path, 60 * 60 * 24 * 7).then((r) => r.data?.signedUrl ?? null));
  return cache.get(path)!;
}

/** Image link for a cocktail: the server-provided one for venues, or a signed link for the admin. */
export function useCocktailImage(c: Pick<Cocktail, "image" | "imageUrl">): string | null | undefined {
  // undefined while a stored photo's link is being signed; null when there's no photo or it couldn't be signed.
  const [url, setUrl] = useState<string | null | undefined>(c.imageUrl ?? (c.image ? undefined : null));
  useEffect(() => {
    if (c.imageUrl) { setUrl(c.imageUrl); return; }
    if (!c.image) { setUrl(null); return; }
    let live = true;
    setUrl(undefined);
    sign(c.image).then((u) => live && setUrl(u), () => live && setUrl(null));
    return () => { live = false; };
  }, [c.image, c.imageUrl]);
  return url;
}
