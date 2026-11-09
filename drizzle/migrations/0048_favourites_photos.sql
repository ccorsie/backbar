-- Bartenders' Favourites photos (9 Nov 2026): each entry in a venue's Bartenders' Favourites can have its own photo, shown beside it on that venue's QR
-- menu and pages. The photo belongs to that one entry (venue_cocktail_submissions.photo_path), so the same cocktail at another venue keeps its own.
--  * Stored in the existing private cocktail-images bucket under favourites/<venue id>/<file>.webp (the browser shrinks it to WebP first, as for
--    cocktail photos). photo_path must sit under its own row's venue folder (constraint), so a photo can't be shared across venues.
--  * Storage: head office already reads, uploads and deletes anything in the bucket (0004 + 0029). Venue Managers and Supervisors may also read and
--    upload in their own venue's favourites folder, and delete a file there only while no entry uses it (so replacing or removing goes: point the entry
--    at the new photo or none, then delete the old file).
--  * set_venue_favourite_photo(_submission, _path): head office at any venue, a Venue Manager or Supervisor at their own; _path null removes the photo.
--    The file must already be uploaded under that entry's venue folder. Returns the previous path, for the page to delete.
-- Errors: 42501 not allowed, 22023 a plain message. Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraint, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.favourite_path_venue(_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT CASE WHEN _name ~ '^favourites/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{1,100}\.webp$' THEN split_part(_name, '/', 2)::uuid END
$$;
REVOKE EXECUTE ON FUNCTION public.favourite_path_venue(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.favourite_path_venue(text) TO authenticated, service_role;

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS photo_path text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_cocktail_submissions_photo_ok') THEN
    ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_photo_ok
      CHECK (photo_path IS NULL OR public.favourite_path_venue(photo_path) = venue_id);
  END IF;
END $$;

-- Whether any entry uses this file (security definer: the delete policy must see every row, not only the caller's).
CREATE OR REPLACE FUNCTION public.favourite_photo_in_use(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.photo_path = _name) $$;
REVOKE EXECUTE ON FUNCTION public.favourite_photo_in_use(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.favourite_photo_in_use(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Venue managers read favourite photos" ON storage.objects;
CREATE POLICY "Venue managers read favourite photos" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[]));
DROP POLICY IF EXISTS "Venue managers upload favourite photos" ON storage.objects;
CREATE POLICY "Venue managers upload favourite photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[]));
DROP POLICY IF EXISTS "Venue managers delete unused favourite photos" ON storage.objects;
CREATE POLICY "Venue managers delete unused favourite photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[])
         AND NOT public.favourite_photo_in_use(name));

CREATE OR REPLACE FUNCTION public.set_venue_favourite_photo(_submission uuid, _path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _p text := nullif(btrim(coalesce(_path, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF NOT public.has_venue_role(_s.venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  IF _p IS NOT NULL THEN
    IF public.favourite_path_venue(_p) IS DISTINCT FROM _s.venue_id THEN RAISE EXCEPTION 'That photo isn''t in this venue''s folder.' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'cocktail-images' AND o.name = _p) THEN
      RAISE EXCEPTION 'Upload the photo first.' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET photo_path = _p WHERE id = _submission;
  RETURN _s.photo_path;
END $$;
REVOKE EXECUTE ON FUNCTION public.set_venue_favourite_photo(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_venue_favourite_photo(uuid, text) TO authenticated, service_role;
