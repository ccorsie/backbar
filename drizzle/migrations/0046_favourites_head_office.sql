-- Bartenders' Favourites, head office additions (9 Nov 2026). A venue's Bartenders' Favourites are now its own collection, shown in a Bartenders'
-- Favourites section of that venue's staff screens and QR menu (src/lib/favourites.ts), not under Classics. So:
--  * add_venue_favourite(_venue, _name, _created_by, _recipe, _note): head office (has_role admin, which includes the User Admin since 0043) adds a
--    cocktail straight to one venue's collection, any live (not deleted) venue. It is stored like an approved submission (status approved, reviewed by
--    the same person at the same time) with added_directly true, so the venue's page and QR menu show it at once, and nothing else changes.
--  * submit_venue_cocktail and review_venue_cocktail as 0045, without the Classics check: the collection doesn't depend on any menu being switched on.
--    Who may submit (Venue Manager or Supervisor, own venue) and review (head office, pending only) is unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS added_directly boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.submit_venue_cocktail(_name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _id uuid;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Say which bartender created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.venue_id = _venue AND s.status = 'pending' AND public.inventory_norm_name(s.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'A cocktail with this name is already waiting for head office.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, recipe, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _n, _by, _recipe, _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.review_venue_cocktail(_submission uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That submission wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status <> 'pending' THEN RAISE EXCEPTION 'This submission has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _s.venue_id AND v.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.venue_cocktail_submissions SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _submission;
END $$;

CREATE OR REPLACE FUNCTION public.add_venue_favourite(_venue uuid, _name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid; _email text := public.inventory_email();
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL) THEN RAISE EXCEPTION 'That venue wasn''t found. Choose another.' USING ERRCODE = '22023'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Say who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, recipe, note, status, requested_by, requester_email, requester_role,
      reviewed_by, reviewer_email, reviewed_at, added_directly)
    VALUES (_venue, _n, _by, _recipe, _clean, 'approved', auth.uid(), _email, public.my_role(), auth.uid(), _email, now(), true) RETURNING id INTO _id;
  RETURN _id;
END $$;

REVOKE EXECUTE ON FUNCTION public.add_venue_favourite(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_venue_favourite(uuid, text, text, jsonb, text) TO authenticated, service_role;
