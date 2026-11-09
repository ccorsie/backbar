import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { cleanFavourite, isFavouritePhotoPath, type FavouriteInput } from "./favourites";
import { id } from "./inventory";

// Thin wrappers: the logic is in favourites.server.ts. Venue and role always come from the session there, never from what the browser sends.

/** Bartenders' Favourites the caller may see, by venue. */
export const getFavourites = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await import("./favourites.server")).listFavouritesAs(context));

/** A Venue Manager or Supervisor submits a cocktail for their own venue's menu. */
export const submitFavourite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: FavouriteInput) => cleanFavourite(d))
  .handler(async ({ data, context }) => (await import("./favourites.server")).submitFavouriteAs(context, data));

/** Head office approves or rejects a submission. */
export const reviewFavourite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string; approve: boolean; note?: string }) => {
    if (typeof d?.approve !== "boolean") throw new Error("Choose approve or reject.");
    if (d.note !== undefined && (typeof d.note !== "string" || d.note.length > 1000)) throw new Error("Keep the note to 1000 characters.");
    return { submissionId: id(d.submissionId, "submission"), approve: d.approve, note: d.note };
  })
  .handler(async ({ data, context }) => (await import("./favourites.server")).reviewFavouriteAs(context, data));

/** Head office adds a cocktail straight to the venue it chose. */
export const addFavourite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: FavouriteInput & { venueId: string }) => ({ ...cleanFavourite(d), venueId: id(d?.venueId, "venue") }))
  .handler(async ({ data, context }) => (await import("./favourites.server")).addFavouriteAs(context, data));

/** Set or remove (path null) one entry's photo. */
export const setFavouritePhoto = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string; path: string | null }) => {
    if (d?.path !== null && (typeof d?.path !== "string" || !isFavouritePhotoPath(d.path))) throw new Error("Invalid photo.");
    return { submissionId: id(d.submissionId, "cocktail"), path: d.path };
  })
  .handler(async ({ data, context }) => (await import("./favourites.server")).setFavouritePhotoAs(context, data));

/** Head office edits one venue's entry. */
export const editFavourite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: FavouriteInput & { submissionId: string }) => ({ ...cleanFavourite(d), submissionId: id(d?.submissionId, "cocktail") }))
  .handler(async ({ data, context }) => (await import("./favourites.server")).editFavouriteAs(context, data));

/** Head office deletes one venue's entry. */
export const removeFavourite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { submissionId: string }) => ({ submissionId: id(d?.submissionId, "cocktail") }))
  .handler(async ({ data, context }) => (await import("./favourites.server")).removeFavouriteAs(context, data));
