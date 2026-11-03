-- Purely additive: requests for a new stock item or a quantity change at a venue, approved by a Venue Manager, Supervisor or Super Admin. Follows 0010 to 0012: signed-in users get SELECT only through RLS; every write goes through the security-definer functions below, which take the person, role and email from the session, never from an argument.

-- Internal helpers: not callable by clients (execute revoked below).
-- The same name matching as the unique index on ingredients (0011): ignore case and runs of spaces.
CREATE OR REPLACE FUNCTION public.inventory_norm_name(_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT lower(btrim(regexp_replace(_name, '\s+', ' ', 'g'))) $$;

-- The session user's email, from auth.users. Empty when there is none.
CREATE OR REPLACE FUNCTION public.inventory_email() RETURNS text
LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT coalesce((SELECT u.email FROM auth.users u WHERE u.id = auth.uid()), '') $$;

-- Text a client sends to the write functions, capped at the same lengths as the server function validators (src/lib/inventory.ts): category and product 200, unit 50, note and reason 1000.
CREATE OR REPLACE FUNCTION public.inventory_check_text(_category text, _product text, _unit text, _note text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF length(_category) > 200 THEN RAISE EXCEPTION 'Category is too long' USING ERRCODE = '22023'; END IF;
  IF length(_product) > 200 THEN RAISE EXCEPTION 'Product is too long' USING ERRCODE = '22023'; END IF;
  IF length(_unit) > 50 THEN RAISE EXCEPTION 'Unit is too long' USING ERRCODE = '22023'; END IF;
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note is too long' USING ERRCODE = '22023'; END IF;
END $$;

CREATE TABLE public.stock_item_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('new', 'quantity')),
  name text CHECK (name IS NULL OR btrim(name) <> ''), -- for a quantity request, a copy of the item's name
  category text,
  product text,
  unit text,
  note text,
  quantity numeric NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric), -- what was asked for
  approved_quantity numeric CHECK (approved_quantity IS NULL OR (approved_quantity > 0 AND approved_quantity < 'Infinity'::numeric)), -- what the approver applied (may be amended)
  requested_by uuid NOT NULL,
  requester_email text NOT NULL CHECK (btrim(requester_email) <> ''),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  reason text,
  venue_ingredient_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The item must belong to the request's venue; a row that has been requested about can never be deleted.
  CONSTRAINT stock_item_requests_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT stock_item_requests_new_has_name CHECK (kind <> 'new' OR name IS NOT NULL),
  CONSTRAINT stock_item_requests_quantity_has_item CHECK (kind <> 'quantity' OR venue_ingredient_id IS NOT NULL),
  CONSTRAINT stock_item_requests_reviewed_together CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT stock_item_requests_approved_quantity CHECK ((status = 'approved') = (approved_quantity IS NOT NULL))
);
CREATE INDEX stock_item_requests_venue_status_idx ON public.stock_item_requests (venue_id, status);
CREATE INDEX stock_item_requests_vi_idx ON public.stock_item_requests (venue_ingredient_id);
-- One pending request per venue for the same item: a new item by normalised name, an existing item by its row.
CREATE UNIQUE INDEX stock_item_requests_pending_new_key ON public.stock_item_requests (venue_id, public.inventory_norm_name(name)) WHERE status = 'pending' AND kind = 'new';
CREATE UNIQUE INDEX stock_item_requests_pending_quantity_key ON public.stock_item_requests (venue_ingredient_id) WHERE status = 'pending' AND kind = 'quantity';

ALTER TABLE public.stock_item_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_item_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.stock_item_requests TO authenticated;
GRANT ALL ON public.stock_item_requests TO service_role;
-- Everyone at the venue reads its requests (a requester sees the status); Super Admin reads all.
CREATE POLICY "Read own venue requests" ON public.stock_item_requests FOR SELECT TO authenticated
  USING (public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender,viewer}'));

-- Anyone at the venue (Super Admin: any venue) asks for a new item, or, with _venue_ingredient, for an existing item's quantity. Returns the request id.
CREATE OR REPLACE FUNCTION public.request_stock_item(_venue uuid, _name text, _category text, _product text, _unit text, _note text, _quantity numeric, _venue_ingredient uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _email text; _id uuid; _vi public.venue_ingredients; _clean text; _org uuid; _held public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor', 'bartender', 'viewer']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  IF _quantity IS NULL OR NOT (_quantity > 0 AND _quantity < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number above zero' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, _product, _unit, _note);
  BEGIN
    IF _venue_ingredient IS NOT NULL THEN
      -- A missing item and an item at another venue look the same.
      SELECT * INTO _vi FROM public.venue_ingredients WHERE id = _venue_ingredient AND venue_id = _venue;
      IF NOT FOUND THEN PERFORM public.inventory_deny(); END IF;
      IF _vi.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; ask a Venue Manager to restore it' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.stock_item_requests (venue_id, kind, name, note, quantity, requested_by, requester_email, venue_ingredient_id)
      VALUES (_venue, 'quantity', (SELECT i.name FROM public.ingredients i WHERE i.id = _vi.ingredient_id), _note, _quantity, auth.uid(), _email, _vi.id) RETURNING id INTO _id;
    ELSE
      _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
      IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
      SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue;
      IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
      SELECT vi.* INTO _held FROM public.ingredients i JOIN public.venue_ingredients vi ON vi.ingredient_id = i.id AND vi.venue_id = _venue
      WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      IF FOUND THEN
        IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; ask a Venue Manager to restore it' USING ERRCODE = '22023'; END IF;
        RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.stock_item_requests (venue_id, kind, name, category, product, unit, note, quantity, requested_by, requester_email)
      VALUES (_venue, 'new', _clean, _category, _product, _unit, _note, _quantity, auth.uid(), _email) RETURNING id INTO _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'There is already a pending request for this item at this venue' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Venue Manager or Supervisor at the venue, or Super Admin. One transaction, under a lock on the request: a second review sees it already decided. The approver may amend the quantity.
CREATE OR REPLACE FUNCTION public.review_stock_item(_id uuid, _approve boolean, _reason text DEFAULT NULL, _quantity numeric DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _r public.stock_item_requests; _email text; _qty numeric; _note text; _org uuid; _ing uuid; _clean text; _held public.venue_ingredients; _vid uuid;
BEGIN
  IF auth.uid() IS NULL OR _approve IS NULL THEN PERFORM public.inventory_deny(); END IF;
  -- A missing request and a forbidden one look the same.
  SELECT venue_id INTO _venue FROM public.stock_item_requests WHERE id = _id;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  IF length(_reason) > 1000 THEN RAISE EXCEPTION 'Reason is too long' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _r FROM public.stock_item_requests WHERE id = _id FOR UPDATE;
  IF _r.status <> 'pending' THEN RAISE EXCEPTION 'This request has already been reviewed' USING ERRCODE = '22023'; END IF;

  IF NOT _approve THEN
    UPDATE public.stock_item_requests SET status = 'rejected', reviewed_by = auth.uid(), reviewer_email = _email, reviewed_at = now(), reason = _reason WHERE id = _id;
    RETURN;
  END IF;

  _qty := coalesce(_quantity, _r.quantity);
  IF NOT (_qty > 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number above zero' USING ERRCODE = '22023'; END IF;
  _note := 'Requested by ' || _r.requester_email || '; approved by ' || _email || coalesce('; ' || nullif(btrim(_r.note), ''), '');

  IF _r.kind = 'quantity' THEN
    -- The same locked path as a direct count: row lock, quantity and movement in one transaction. It refuses a removed item, which rolls everything back.
    PERFORM public.adjust_stock(_r.venue_ingredient_id, _qty, 'count', _note);
    _vid := _r.venue_ingredient_id;
  ELSE
    SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _r.venue_id FOR SHARE;
    IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
    _clean := btrim(regexp_replace(_r.name, '\s+', ' ', 'g'));
    -- Link to the organisation's shared definition when the name exists; otherwise create it (with no reference price).
    SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category) VALUES (_org, _clean, _r.category) ON CONFLICT DO NOTHING RETURNING id INTO _ing;
      IF _ing IS NULL THEN
        SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      END IF;
    END IF;
    SELECT * INTO _held FROM public.venue_ingredients WHERE venue_id = _r.venue_id AND ingredient_id = _ing FOR UPDATE;
    IF FOUND THEN
      IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; restore it instead' USING ERRCODE = '22023'; END IF;
      RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
    END IF;
    -- Joins this venue only, with no cost row, counted at the approved quantity.
    INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, unit, qty, counted_at) VALUES (_r.venue_id, _ing, _r.product, _r.unit, _qty, now()) RETURNING id INTO _vid;
    PERFORM public.inventory_log(_vid, _r.venue_id, NULL, _qty, 'added', _note);
  END IF;

  UPDATE public.stock_item_requests SET status = 'approved', approved_quantity = _qty, reviewed_by = auth.uid(), reviewer_email = _email, reviewed_at = now(), reason = _reason, venue_ingredient_id = _vid WHERE id = _id;
END $$;

-- Acts directly for Venue Manager, Supervisor and Super Admin (their email on both sides of the movement); creates a pending request for everyone else. Returns the request id in both cases.
CREATE OR REPLACE FUNCTION public.add_venue_ingredient(_venue uuid, _name text, _category text, _product text, _unit text, _note text, _quantity numeric) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid;
BEGIN
  _id := public.request_stock_item(_venue, _name, _category, _product, _unit, _note, _quantity, NULL);
  IF public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.review_stock_item(_id, true, NULL, NULL); END IF;
  RETURN _id;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.inventory_norm_name(text), public.inventory_email(), public.inventory_check_text(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.request_stock_item(uuid, text, text, text, text, text, numeric, uuid), public.review_stock_item(uuid, boolean, text, numeric), public.add_venue_ingredient(uuid, text, text, text, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_stock_item(uuid, text, text, text, text, text, numeric, uuid), public.review_stock_item(uuid, boolean, text, numeric), public.add_venue_ingredient(uuid, text, text, text, text, text, numeric) TO authenticated, service_role;
