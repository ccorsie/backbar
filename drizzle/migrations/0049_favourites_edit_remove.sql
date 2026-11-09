-- Bartenders' Favourites: head office edits and deletes (9 Nov 2026). On the Bartenders' Favourites page the Super Admin and User Admin can edit any
-- venue's entry (name, creator and title, recipe, note; the photo has its own function, 0048) or delete it. Only that venue's entry changes: the
-- bar's drinks list (bar_state) never holds favourites, and other venues have their own rows.
--  * Delete is a removal, not a row delete: status 'removed' with who removed it and when, so the venue's collection and QR menu drop it at once (only
--    approved rows are listed there) while the record stays as history, like every other row in this table. A removed entry can't be edited, reviewed
--    or given a photo.
--  * edit_venue_favourite(_submission, _name, _created_by, _created_by_title, _recipe, _note): head office, any status but removed; the same checks as
--    adding (name 200, creator name 200 and title 100 both required, recipe 1 to 30 ingredients, note 1000). Records updated_at and updater_email.
--  * remove_venue_favourite(_submission): head office, any status but removed.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already removed. Idempotent: guarded constraints, ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS updater_email text;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS removed_by uuid;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS remover_email text;

ALTER TABLE public.venue_cocktail_submissions DROP CONSTRAINT IF EXISTS venue_cocktail_submissions_status_check;
ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'removed'));
-- Pending has no review; approved and rejected have one; a removed entry may have been either (it keeps what it had) and must say when it was removed.
ALTER TABLE public.venue_cocktail_submissions DROP CONSTRAINT IF EXISTS venue_cocktail_submissions_reviewed;
ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_reviewed CHECK (
  (status = 'pending' AND reviewed_at IS NULL AND removed_at IS NULL)
  OR (status IN ('approved', 'rejected') AND reviewed_at IS NOT NULL AND removed_at IS NULL)
  OR (status = 'removed' AND removed_at IS NOT NULL));

CREATE OR REPLACE FUNCTION public.edit_venue_favourite(_submission uuid, _name text, _created_by text, _created_by_title text, _recipe jsonb, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has been deleted from the venue''s Bartenders'' Favourites. Reload the page.' USING ERRCODE = 'BB409'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'pending' AND EXISTS (SELECT 1 FROM public.venue_cocktail_submissions o WHERE o.venue_id = _s.venue_id AND o.id <> _s.id AND o.status = 'pending'
      AND public.inventory_norm_name(o.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'Another cocktail with this name is already waiting at this venue.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.venue_cocktail_submissions SET name = _n, created_by = _by, created_by_title = _title, recipe = _recipe, note = _clean,
    updated_at = now(), updater_email = public.inventory_email()
    WHERE id = _submission;
END $$;

CREATE OR REPLACE FUNCTION public.remove_venue_favourite(_submission uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has already been deleted. Reload the page.' USING ERRCODE = 'BB409'; END IF;
  UPDATE public.venue_cocktail_submissions SET status = 'removed', removed_at = now(), removed_by = auth.uid(), remover_email = public.inventory_email()
    WHERE id = _submission;
END $$;

-- As 0048, but a deleted entry can't be given a photo (it can still lose one, so nothing is left behind).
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
    IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has been deleted, so it can''t have a new photo.' USING ERRCODE = '22023'; END IF;
    IF public.favourite_path_venue(_p) IS DISTINCT FROM _s.venue_id THEN RAISE EXCEPTION 'That photo isn''t in this venue''s folder.' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'cocktail-images' AND o.name = _p) THEN
      RAISE EXCEPTION 'Upload the photo first.' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET photo_path = _p WHERE id = _submission;
  RETURN _s.photo_path;
END $$;

REVOKE EXECUTE ON FUNCTION public.edit_venue_favourite(uuid, text, text, text, jsonb, text), public.remove_venue_favourite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_venue_favourite(uuid, text, text, text, jsonb, text), public.remove_venue_favourite(uuid) TO authenticated, service_role;
