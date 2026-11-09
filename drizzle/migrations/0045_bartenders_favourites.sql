-- Bartenders' Favourites (9 Nov 2026): a cocktail a venue's bartenders created, which the Venue Manager or Supervisor submits for that venue's own
-- menu; head office (Super Admin, User Admin) approves or rejects it. An approved one is served on that venue's Classics menu only: the server adds it
-- to that venue's view and QR menu from this table (src/lib/favourites.ts favouriteCocktail). It never goes into bar_state, so the bar's cocktail
-- list and every other venue are untouched.
--  * venue_cocktail_submissions: one row per submission, never deleted (history), with the recipe as submitted (name, created_by: the bartender(s)
--    credited, recipe: glass, method, garnish, steps, ingredients). One pending submission per venue and name, ignoring case and spacing.
--  * Read: head office every venue; Venue Managers and Supervisors their own active venue (has_venue_role). No direct writes for anyone.
--  * submit_venue_cocktail(_name, _created_by, _recipe, _note): Venue Manager or Supervisor, own active venue from the session, which must have
--    Classics switched on. Person, email, role and venue come from the session. The server validates the recipe in full first (favourites.ts);
--    this checks its shape and size again.
--  * review_venue_cocktail(_submission, _approve, _note): head office only (has_role admin, which includes the User Admin since 0043); pending only
--    (BB409 otherwise). An approval needs the venue live with Classics switched on.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already decided. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.venue_cocktail_recipe_ok(_r jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT jsonb_typeof(_r) = 'object'
     AND pg_column_size(_r) <= 20000
     AND jsonb_typeof(_r -> 'ingredients') = 'array'
     AND jsonb_array_length(_r -> 'ingredients') BETWEEN 1 AND 30
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(_r -> 'ingredients') AS i
       WHERE jsonb_typeof(i) <> 'object' OR jsonb_typeof(i -> 'name') IS DISTINCT FROM 'string' OR btrim(i ->> 'name') = '' OR char_length(i ->> 'name') > 200
          OR jsonb_typeof(i -> 'amount') IS DISTINCT FROM 'number' OR jsonb_typeof(i -> 'unit') IS DISTINCT FROM 'string'
     )
$$;
REVOKE EXECUTE ON FUNCTION public.venue_cocktail_recipe_ok(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venue_cocktail_recipe_ok(jsonb) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.venue_cocktail_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id),
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  created_by text NOT NULL CHECK (btrim(created_by) <> '' AND char_length(created_by) <= 200),
  recipe jsonb NOT NULL CHECK (public.venue_cocktail_recipe_ok(recipe)),
  note text CHECK (note IS NULL OR char_length(note) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL,
  requester_email text NOT NULL DEFAULT '',
  requester_role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 1000),
  CONSTRAINT venue_cocktail_submissions_reviewed CHECK ((status = 'pending') = (reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_cocktail_submissions_one_pending ON public.venue_cocktail_submissions (venue_id, public.inventory_norm_name(name)) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS venue_cocktail_submissions_venue_created ON public.venue_cocktail_submissions (venue_id, created_at DESC);

ALTER TABLE public.venue_cocktail_submissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Head office and venue managers read venue cocktails" ON public.venue_cocktail_submissions;
CREATE POLICY "Head office and venue managers read venue cocktails" ON public.venue_cocktail_submissions FOR SELECT TO authenticated
  USING ((SELECT public.has_venue_role(venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[])));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.venue_cocktail_submissions FROM anon, authenticated;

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
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.menus @> ARRAY['Classics']) THEN
    RAISE EXCEPTION 'Your venue doesn''t have the Classics menu switched on. Ask head office.' USING ERRCODE = '22023';
  END IF;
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
DECLARE _s public.venue_cocktail_submissions; _v public.venues; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That submission wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status <> 'pending' THEN RAISE EXCEPTION 'This submission has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve THEN
    SELECT * INTO _v FROM public.venues WHERE id = _s.venue_id;
    IF _v.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023'; END IF;
    IF NOT (_v.menus @> ARRAY['Classics']) THEN
      RAISE EXCEPTION '% has the Classics menu switched off. Switch it on on the Venues page first.', _v.name USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _submission;
END $$;

REVOKE EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text), public.review_venue_cocktail(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text), public.review_venue_cocktail(uuid, boolean, text) TO authenticated, service_role;
