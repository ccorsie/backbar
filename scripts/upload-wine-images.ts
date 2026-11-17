/**
 * Put the seed's wine photos (supabase/seed/wine-images/<wine id>.webp, written by
 * scripts/import_christmas_carol_wines.py) into storage at wines/<wine id>.webp in the private
 * cocktail-images bucket, where Wine.image points: the same bucket and signing as cocktail photos.
 *
 *   bun scripts/upload-wine-images.ts            dry run: lists what would go where
 *   bun scripts/upload-wine-images.ts --apply    uploads (replacing a file of the same name)
 *
 * Uses SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from .env, so it writes to whichever project
 * that file names; the target is printed first.
 */
import { readdirSync, readFileSync } from "node:fs";

const apply = process.argv.includes("--apply");
const url = process.env.SUPABASE_URL,
  key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed (.env)");
const dir = new URL("../supabase/seed/wine-images/", import.meta.url);
const files = readdirSync(dir)
  .filter((f) => /^[a-z0-9-]+\.webp$/.test(f))
  .sort();
const { wines } = JSON.parse(
  readFileSync(
    new URL("../supabase/seed/six-by-nico-christmas-carol-wines.json", import.meta.url),
    "utf8",
  ),
) as { wines: { id: string; image?: string }[] };

// Every seed wine's image must have its file, and every file must belong to a seed wine.
const wanted = new Set(wines.map((w) => w.image).filter(Boolean));
const have = new Set(files.map((f) => `wines/${f}`));
const missing = [...wanted].filter((p) => !have.has(p!));
const stray = [...have].filter((p) => !wanted.has(p));
if (missing.length || stray.length)
  throw new Error(
    `Seed and files differ. Missing: ${missing.join(", ") || "none"}; not in the seed: ${stray.join(", ") || "none"}`,
  );

console.log(`Target: ${new URL(url).host} (bucket cocktail-images)`);
for (const f of files) {
  const path = `wines/${f}`;
  const body = readFileSync(new URL(f, dir));
  if (!apply) {
    console.log(`  would upload ${path} (${Math.round(body.length / 1024)} KB)`);
    continue;
  }
  const res = await fetch(`${url}/storage/v1/object/cocktail-images/${path}`, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "image/webp",
      "x-upsert": "true",
      "cache-control": "max-age=3600",
    },
    body,
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  console.log(`  uploaded ${path}`);
}
if (!apply) console.log("Dry run: nothing uploaded. Add --apply to upload.");
