import { supabase } from "@/integrations/supabase/client";
import { PHOTO_BUCKET, PHOTO_MAX_BYTES, photoPath } from "./compliance";

const MAX_SIDE = 1600;

/**
 * Shrinks a phone photo in the browser (max 1600px JPEG, which every phone browser can encode; smaller again if it is still over 2 MiB) and uploads it to the private compliance-photos bucket
 * under the venue's id, with the signed-in user's own session: the bucket's policies allow it only for someone who can complete that venue's checks.
 * Returns the storage path to send with the entry.
 */
export async function uploadCompliancePhoto(venueId: string, file: File): Promise<string> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) throw new Error("Choose a JPG, PNG or WebP photo.");
  if (file.size > 25 * 1024 * 1024) throw new Error("That photo is too large.");
  const bmp = await createImageBitmap(file).catch(() => { throw new Error("That file isn't a readable image."); });
  let blob: Blob | null = null;
  for (const [side, quality] of [[MAX_SIDE, 0.8], [1200, 0.7], [900, 0.6]] as const) {
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * k); canvas.height = Math.round(bmp.height * k);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
    if (blob && blob.size <= PHOTO_MAX_BYTES) break;
  }
  if (!blob || blob.size > PHOTO_MAX_BYTES) throw new Error("Couldn't make that photo small enough. Try another.");
  const path = photoPath(venueId, crypto.randomUUID(), "image/jpeg");
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(path, blob, { contentType: "image/jpeg" });
  if (error) throw new Error(`Couldn't upload the photo. ${error.message}`);
  return path;
}

/** Best effort: removes a photo the uploader's entry was refused for. The bucket only lets the uploader delete a photo no entry uses (0032). */
export async function discardCompliancePhoto(path: string): Promise<void> {
  const { error } = await supabase.storage.from(PHOTO_BUCKET).remove([path]);
  if (error) console.error("[compliance photo]", error.message);
}
