-- Classics requests (9 Nov 2026): a Venue Manager or Supervisor asks for a drink from the bar's cocktail list to go on their own venue's Classics menu;
-- head office (Super Admin, User Admin) approves or rejects it. Approval changes only that venue: it records the drink as added to Classics in
-- venues.menu_added (and drops a removal of it from Classics in venues.menu_removed), the same per-venue edit as Venues -> Edit Menu (0040), so the
-- bar's cocktail list, the drink's own menus and every other venue are untouched, and the venue's QR menu lists it straight away.
--  * classics_requests: one row per request, never deleted (no delete policy or function), so history stays. cocktail_name is a copy taken when it was
--    asked for, so a later rename or deletion of the drink doesn't change the record. One pending request per venue and drink.
--  * Read: head office every venue; Venue Managers and Supervisors their own active venue (has_venue_role). No direct writes for anyone.
--  * request_classics_cocktail(_cocktail, _note): Venue Manager or Supervisor, own active venue from the session, which must have Classics switched on;
--    the drink must be in the bar's cocktail list. Person, email, role and venue come from the session.
--  * review_classics_request(_request, _approve, _note): head office only (has_role admin, which includes the User Admin since 0043); pending only. An
--    approval needs the drink still in the cocktail list and the venue live with Classics switched on.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already decided. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE TABLE IF NOT EXISTS public.classics_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id),
  cocktail_id text NOT NULL CHECK (btrim(cocktail_id) <> '' AND char_length(cocktail_id) <= 200),
  cocktail_name text NOT NULL CHECK (btrim(cocktail_name) <> '' AND char_length(cocktail_name) <= 200),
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
  CONSTRAINT classics_requests_reviewed CHECK ((status = 'pending') = (reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS classics_requests_one_pending ON public.classics_requests (venue_id, cocktail_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS classics_requests_venue_created ON public.classics_requests (venue_id, created_at DESC);

ALTER TABLE public.classics_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Head office and venue managers read classics requests" ON public.classics_requests;
CREATE POLICY "Head office and venue managers read classics requests" ON public.classics_requests FOR SELECT TO authenticated
  USING ((SELECT public.has_venue_role(venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[])));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.classics_requests FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.request_classics_cocktail(_cocktail text, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _name text; _id uuid; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.menus @> ARRAY['Classics']) THEN
    RAISE EXCEPTION 'Your venue doesn''t have the Classics menu switched on. Ask head office.' USING ERRCODE = '22023';
  END IF;
  SELECT btrim(c ->> 'name') INTO _name FROM public.bar_state b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.data -> 'cocktails') = 'array' THEN b.data -> 'cocktails' ELSE '[]'::jsonb END) c
    WHERE b.id = 1 AND c ->> 'id' = _cocktail LIMIT 1;
  IF _name IS NULL OR _name = '' THEN RAISE EXCEPTION 'That drink is no longer in the cocktail list.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.classics_requests r WHERE r.venue_id = _venue AND r.cocktail_id = _cocktail AND r.status = 'pending') THEN
    RAISE EXCEPTION 'This drink has already been requested for your venue.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.classics_requests (venue_id, cocktail_id, cocktail_name, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _cocktail, left(_name, 200), _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.review_classics_request(_request uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _r public.classics_requests; _v public.venues; _edit jsonb; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _r FROM public.classics_requests WHERE id = _request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That request wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _r.status <> 'pending' THEN RAISE EXCEPTION 'This request has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve THEN
    SELECT * INTO _v FROM public.venues WHERE id = _r.venue_id FOR UPDATE;
    IF _v.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023'; END IF;
    IF NOT (_v.menus @> ARRAY['Classics']) THEN
      RAISE EXCEPTION '% has the Classics menu switched off. Switch it on on the Venues page first.', _v.name USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.bar_state b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.data -> 'cocktails') = 'array' THEN b.data -> 'cocktails' ELSE '[]'::jsonb END) c
                   WHERE b.id = 1 AND c ->> 'id' = _r.cocktail_id) THEN
      RAISE EXCEPTION 'That drink is no longer in the cocktail list, so it can only be rejected.' USING ERRCODE = '22023';
    END IF;
    _edit := jsonb_build_object('cocktailId', _r.cocktail_id, 'menu', 'Classics');
    UPDATE public.venues SET
      menu_removed = (SELECT coalesce(jsonb_agg(e ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(menu_removed) WITH ORDINALITY AS q(e, n)
                      WHERE NOT (e ->> 'cocktailId' = _r.cocktail_id AND e ->> 'menu' = 'Classics')),
      menu_added = CASE WHEN menu_added @> jsonb_build_array(_edit) THEN menu_added ELSE menu_added || jsonb_build_array(_edit) END
      WHERE id = _r.venue_id;
  END IF;
  UPDATE public.classics_requests SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _request;
END $$;

REVOKE EXECUTE ON FUNCTION public.request_classics_cocktail(text, text), public.review_classics_request(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_classics_cocktail(text, text), public.review_classics_request(uuid, boolean, text) TO authenticated, service_role;
