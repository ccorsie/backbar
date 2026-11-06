-- Head office (approved 6 Nov 2026). Super Admin and User Admin have no venue of their own and work at every venue through the venue dropdown:
--  * both review supply request lines at any venue (reverses "Super Admin read-only"); Venue Managers and Supervisors still review only their own venue's;
--  * a User Admin gets full purchasing with prices, as the Super Admin: orders, deliveries (invoice prices), spend, par, on order, the brand supplier list and
--    venue supplier details, plus stock counts (quantity, minimum, par) and prices on Stock. Still not: catalogue prices or items (update_venue_ingredient,
--    update_ingredient, add/remove/restore, item requests), venues, rename, backup restore, CSV import or reset (all unchanged here);
--  * head office sends a supply request for a venue it chooses (submit_venue_request's new _venue, honoured only for head office; staff never send for another venue).
-- Follows 0028 and 0030: the role is matched as text through is_user_admin() and compliance_head_office(); read policies are added alongside the existing ones
-- (permissive, so they OR together), with the helper in a scalar subquery so it runs once per query. Idempotent: CREATE OR REPLACE, DROP ... IF EXISTS + CREATE.

-- ---- Helpers ----

-- has_venue_role, plus a User Admin at any venue that isn't deleted (a Super Admin already passes has_venue_role everywhere).
CREATE OR REPLACE FUNCTION public.head_office_can(_venue uuid, _roles public.app_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT coalesce(_venue IS NOT NULL AND (
    public.has_venue_role(_venue, _roles)
    OR (public.is_user_admin() AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL))
  ), false)
$$;

-- inventory_lock_row (0012) with head_office_can: for stock counts, minimums and pars only. Catalogue writes keep inventory_lock_row, so a User Admin gets none of them.
CREATE OR REPLACE FUNCTION public.inventory_lock_row_ho(_vi uuid, _roles public.app_role[]) RETURNS public.venue_ingredients
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_ingredients;
BEGIN
  SELECT venue_id INTO _venue FROM public.venue_ingredients WHERE id = _vi;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, _roles) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_ingredients WHERE id = _vi FOR UPDATE;
  RETURN _row;
END $$;

-- ---- Reads: a User Admin reads what the Super Admin reads for stock and purchasing ----

DROP POLICY IF EXISTS "User admins read ingredients" ON public.ingredients;
CREATE POLICY "User admins read ingredients" ON public.ingredients FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read reference prices" ON public.ingredient_costs;
CREATE POLICY "User admins read reference prices" ON public.ingredient_costs FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read inventory" ON public.venue_ingredients;
CREATE POLICY "User admins read inventory" ON public.venue_ingredients FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read venue costs" ON public.venue_ingredient_costs;
CREATE POLICY "User admins read venue costs" ON public.venue_ingredient_costs FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read movements" ON public.stock_movements;
CREATE POLICY "User admins read movements" ON public.stock_movements FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read item requests" ON public.stock_item_requests;
CREATE POLICY "User admins read item requests" ON public.stock_item_requests FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read suppliers" ON public.suppliers;
CREATE POLICY "User admins read suppliers" ON public.suppliers FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read venue supplier details" ON public.venue_suppliers;
CREATE POLICY "User admins read venue supplier details" ON public.venue_suppliers FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read orders" ON public.purchase_orders;
CREATE POLICY "User admins read orders" ON public.purchase_orders FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read order lines" ON public.purchase_order_lines;
CREATE POLICY "User admins read order lines" ON public.purchase_order_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read receipts" ON public.goods_receipts;
CREATE POLICY "User admins read receipts" ON public.goods_receipts FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read receipt lines" ON public.goods_receipt_lines;
CREATE POLICY "User admins read receipt lines" ON public.goods_receipt_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read requests" ON public.venue_requests;
CREATE POLICY "User admins read requests" ON public.venue_requests FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read request lines" ON public.venue_request_lines;
CREATE POLICY "User admins read request lines" ON public.venue_request_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Stock counts, minimums and pars (as 0012 and 0019, with inventory_lock_row_ho) ----

CREATE OR REPLACE FUNCTION public.adjust_stock(_vi uuid, _qty numeric, _reason text, _note text DEFAULT NULL, _expected numeric DEFAULT NULL, _check_expected boolean DEFAULT false) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _qty IS NULL OR NOT (_qty >= 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reason IS NULL OR _reason NOT IN ('count', 'adjustment') THEN RAISE EXCEPTION 'Reason must be count or adjustment' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing its stock' USING ERRCODE = '22023'; END IF;
  IF _check_expected AND _row.qty IS DISTINCT FROM _expected THEN RAISE EXCEPTION 'Quantity changed by someone else' USING ERRCODE = 'BB409'; END IF;
  UPDATE public.venue_ingredients SET qty = _qty, counted_at = now(), updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _qty, _reason, _note);
  RETURN _qty;
END $$;

CREATE OR REPLACE FUNCTION public.set_stock_minimum(_vi uuid, _min numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _min IS NOT NULL AND _row.par_qty IS NOT NULL AND _min > _row.par_qty THEN RAISE EXCEPTION 'Minimum cannot be above the par' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

CREATE OR REPLACE FUNCTION public.set_stock_par(_vi uuid, _par numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _par IS NOT NULL AND NOT (_par >= 0 AND _par < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Par must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _par IS NOT NULL AND _row.min_qty IS NOT NULL AND _par < _row.min_qty THEN RAISE EXCEPTION 'Par cannot be below the minimum' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET par_qty = _par, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'par ' || coalesce(_row.par_qty::text, 'none') || ' to ' || coalesce(_par::text, 'none'));
END $$;

-- ---- Suppliers (as 0019): the brand list for head office; venue details for head office and the venue's own Venue Manager ----

CREATE OR REPLACE FUNCTION public.save_supplier(_id uuid, _org uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.suppliers; _name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['name', 'phone', 'email', 'website', 'notes']);
  PERFORM public.purchasing_check_text('Phone', _fields ->> 'phone', 200);
  PERFORM public.purchasing_check_text('Email', _fields ->> 'email', 200);
  PERFORM public.purchasing_check_text('Website', _fields ->> 'website', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  IF _id IS NULL OR _fields ? 'name' THEN
    _name := btrim(regexp_replace(coalesce(_fields ->> 'name', ''), '\s+', ' ', 'g'));
    IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.suppliers (organisation_id, name, phone, email, website, notes)
      VALUES (_org, _name, _fields ->> 'phone', _fields ->> 'email', _fields ->> 'website', _fields ->> 'notes') RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.suppliers WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row.organisation_id THEN RAISE EXCEPTION 'A supplier cannot move to another organisation' USING ERRCODE = '22023'; END IF;
      UPDATE public.suppliers SET
        name = CASE WHEN _fields ? 'name' THEN _name ELSE name END,
        phone = CASE WHEN _fields ? 'phone' THEN _fields ->> 'phone' ELSE phone END,
        email = CASE WHEN _fields ? 'email' THEN _fields ->> 'email' ELSE email END,
        website = CASE WHEN _fields ? 'website' THEN _fields ->> 'website' ELSE website END,
        notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
        updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A supplier with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.archive_supplier(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  UPDATE public.suppliers SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.save_venue_supplier(_venue uuid, _supplier uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['account_number', 'contact', 'order_cutoff', 'delivery_days', 'notes']);
  PERFORM public.purchasing_check_text('Account number', _fields ->> 'account_number', 200);
  PERFORM public.purchasing_check_text('Contact', _fields ->> 'contact', 200);
  PERFORM public.purchasing_check_text('Order cut-off', _fields ->> 'order_cutoff', 200);
  PERFORM public.purchasing_check_text('Delivery days', _fields ->> 'delivery_days', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = _supplier AND s.organisation_id = _org) THEN
    RAISE EXCEPTION 'No such supplier for this venue''s organisation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_suppliers (venue_id, supplier_id) VALUES (_venue, _supplier) ON CONFLICT DO NOTHING;
  UPDATE public.venue_suppliers SET
    account_number = CASE WHEN _fields ? 'account_number' THEN _fields ->> 'account_number' ELSE account_number END,
    contact = CASE WHEN _fields ? 'contact' THEN _fields ->> 'contact' ELSE contact END,
    order_cutoff = CASE WHEN _fields ? 'order_cutoff' THEN _fields ->> 'order_cutoff' ELSE order_cutoff END,
    delivery_days = CASE WHEN _fields ? 'delivery_days' THEN _fields ->> 'delivery_days' ELSE delivery_days END,
    notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
    updated_at = now()
  WHERE venue_id = _venue AND supplier_id = _supplier;
END $$;

-- ---- Orders (as 0020): create, and every order function through purchasing_lock_order ----

CREATE OR REPLACE FUNCTION public.purchasing_lock_order(_order uuid) RETURNS public.purchase_orders
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.purchase_orders;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.purchase_orders WHERE id = _order;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.purchase_orders WHERE id = _order FOR UPDATE;
  RETURN _row;
END $$;

CREATE OR REPLACE FUNCTION public.create_purchase_order(_venue uuid, _supplier uuid, _notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _sup public.suppliers; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 1000);
  -- FOR SHARE keeps the supplier from being archived until the order commits.
  SELECT s.* INTO _sup FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id WHERE s.id = _supplier AND v.id = _venue FOR SHARE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose one of this venue''s suppliers' USING ERRCODE = '22023'; END IF;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived and can''t take new orders', _sup.name USING ERRCODE = '22023'; END IF;
  INSERT INTO public.purchase_orders (venue_id, supplier_id, notes, created_by, created_by_email)
  VALUES (_venue, _supplier, _notes, auth.uid(), public.inventory_email()) RETURNING id INTO _id;
  RETURN _id;
END $$;

-- ---- Request lines (as 0023): head office reviews at any venue, Venue Managers and Supervisors at their own ----

CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric; _item record;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.venue_request_lines WHERE id = _line;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_request_lines WHERE id = _line FOR UPDATE;
  SELECT * INTO _req FROM public.venue_requests WHERE id = _row.request_id FOR UPDATE;

  IF _row.order_line_id IS NOT NULL OR _row.status IN ('ordered', 'received') THEN RAISE EXCEPTION 'This line is already on an order, so it can''t be reviewed' USING ERRCODE = '22023'; END IF;
  IF _row.status <> 'pending' THEN RAISE EXCEPTION 'This line has already been reviewed' USING ERRCODE = '22023'; END IF;
  IF _req.status = 'cancelled' THEN RAISE EXCEPTION 'This request is cancelled' USING ERRCODE = '22023'; END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Reason', _reason, 1000);

  IF _approve THEN
    IF _row.venue_ingredient_id IS NULL THEN
      RAISE EXCEPTION '% isn''t on the venue''s list, so it can''t be approved; reject it or leave it as a note', _row.name USING ERRCODE = '22023';
    END IF;
    SELECT vi.removed_at, i.name INTO _item FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id WHERE vi.id = _row.venue_ingredient_id;
    IF _item.removed_at IS NOT NULL THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to approve this line', _item.name USING ERRCODE = '22023';
    END IF;
    _qty := coalesce(_quantity, _row.qty_requested);
    IF _qty = 'NaN'::numeric OR _qty <= 0 OR _qty >= 'Infinity'::numeric OR _qty <> trunc(_qty) THEN
      RAISE EXCEPTION 'Quantities must be whole numbers above zero' USING ERRCODE = '22023';
    END IF;
    IF _qty > 999 THEN RAISE EXCEPTION 'Quantities must be between 1 and 999' USING ERRCODE = '22023'; END IF;
  END IF;

  UPDATE public.venue_request_lines
  SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, qty_approved = CASE WHEN _approve THEN _qty END,
      reason = CASE WHEN btrim(_reason) = '' THEN NULL ELSE _reason END, reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now()
  WHERE id = _line;
  IF _req.status = 'submitted' THEN UPDATE public.venue_requests SET status = 'in_progress', updated_at = now() WHERE id = _req.id; END IF;
  IF NOT _approve THEN PERFORM public.purchasing_fulfil_request_ids(ARRAY[_req.id]); END IF;
END $$;

-- ---- The basket (as 0023), with the venue head office chooses. Staff: their own active venue only; a different _venue is refused. ----

DROP FUNCTION IF EXISTS public.submit_venue_request(jsonb, text, text);
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text, _venue uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _for uuid; _venue_name text; _e jsonb; _qty numeric;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF public.compliance_head_office() THEN
    -- Head office has no venue: it names the one the request is for, which must be live.
    IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Choose the venue this request is for.' USING ERRCODE = '22023'; END IF;
    SELECT v.id, v.name INTO _for, _venue_name FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL AND v.active;
    IF _for IS NULL THEN RAISE EXCEPTION 'That venue isn''t active. Choose another.' USING ERRCODE = '22023'; END IF;
  ELSE
    IF coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
    _for := public.my_venue_id();
    IF _venue IS NOT NULL AND _venue IS DISTINCT FROM _for THEN PERFORM public.inventory_deny(); END IF;
    IF _for IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
    SELECT name INTO _venue_name FROM public.venues WHERE id = _for;
  END IF;

  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 2000);
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) > 200 THEN RAISE EXCEPTION 'Invalid basket.' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Your basket is empty.' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['kind', 'id', 'name', 'qty', 'detail', 'item_name']))
      OR coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail')
      OR jsonb_typeof(_e -> 'id') IS DISTINCT FROM 'string' OR length(_e ->> 'id') > 200
      OR coalesce(jsonb_typeof(_e -> 'detail'), 'null') NOT IN ('string', 'null')
      OR coalesce(jsonb_typeof(_e -> 'item_name'), 'null') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Each item needs a kind (ingredient, wine or cocktail), an id, a name and a quantity, and may name a venue item' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN RAISE EXCEPTION 'Each item needs a name' USING ERRCODE = '22023'; END IF;
    PERFORM public.purchasing_check_text('Item name', _e ->> 'name', 200);
    PERFORM public.purchasing_check_text('Item detail', _e ->> 'detail', 1000);
    PERFORM public.purchasing_check_text('Venue item name', _e ->> 'item_name', 200);
    IF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _qty := (_e ->> 'qty')::numeric;
    IF _qty < 1 OR _qty > 999 OR _qty <> trunc(_qty) THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _kinds := array_append(_kinds, _e ->> 'kind');
    _names := array_append(_names, _e ->> 'name');
    _qtys := array_append(_qtys, _qty);
    _items_for := array_append(_items_for, CASE WHEN _e ->> 'kind' = 'cocktail' THEN NULL ELSE _e ->> 'item_name' END);
    _copy := _copy || jsonb_build_array(_e - 'item_name');
  END LOOP;

  -- Recorded under the sender (user and email from the session), at the venue it is for.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_for, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, position)
    VALUES (_id, _for, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_for, _items_for[_i]), _qtys[_i], _i);
  END LOOP;
  RETURN _id;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps the other functions' grants; the new ones get theirs here.
REVOKE EXECUTE ON FUNCTION public.head_office_can(uuid, public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.head_office_can(uuid, public.app_role[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.inventory_lock_row_ho(uuid, public.app_role[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text, uuid) TO authenticated, service_role;
