-- Bartenders' Favourites creator attribution (9 Nov 2026): every cocktail in a venue's Bartenders' Favourites carries who created it and their title
-- (e.g. "Bartender", "Head Bartender"), shown on that venue's QR menu as "Created by <name> · <title>".
--  * venue_cocktail_submissions.created_by_title: required (1 to 100 characters) on every row, like created_by. The migration refuses if any row has
--    none yet (fill those in by hand first); live had no rows when this was written.
--  * submit_venue_cocktail and add_venue_favourite gain a last argument _created_by_title (default null, so a call from code without it gets a plain
--    22023 message rather than a missing-function error), and refuse a missing or too long one. Who may call them is unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraint, DROP FUNCTION IF EXISTS for the old argument lists.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS created_by_title text;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions WHERE created_by_title IS NULL OR btrim(created_by_title) = '') THEN
    RAISE EXCEPTION 'Some Bartenders'' Favourites have no creator title yet. Fill them in by hand, then run this again.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_cocktail_submissions_title_ok') THEN
    ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_title_ok CHECK (btrim(created_by_title) <> '' AND char_length(created_by_title) <= 100);
  END IF;
END $$;
ALTER TABLE public.venue_cocktail_submissions ALTER COLUMN created_by_title SET NOT NULL;

DROP FUNCTION IF EXISTS public.submit_venue_cocktail(text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.submit_venue_cocktail(_name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL, _created_by_title text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _id uuid;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.venue_id = _venue AND s.status = 'pending' AND public.inventory_norm_name(s.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'A cocktail with this name is already waiting for head office.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, created_by_title, recipe, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _n, _by, _title, _recipe, _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

DROP FUNCTION IF EXISTS public.add_venue_favourite(uuid, text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.add_venue_favourite(_venue uuid, _name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL, _created_by_title text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid; _email text := public.inventory_email();
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL) THEN RAISE EXCEPTION 'That venue wasn''t found. Choose another.' USING ERRCODE = '22023'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, created_by_title, recipe, note, status, requested_by, requester_email, requester_role,
      reviewed_by, reviewer_email, reviewed_at, added_directly)
    VALUES (_venue, _n, _by, _title, _recipe, _clean, 'approved', auth.uid(), _email, public.my_role(), auth.uid(), _email, now(), true) RETURNING id INTO _id;
  RETURN _id;
END $$;

REVOKE EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text, text), public.add_venue_favourite(uuid, text, text, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text, text), public.add_venue_favourite(uuid, text, text, jsonb, text, text) TO authenticated, service_role;
