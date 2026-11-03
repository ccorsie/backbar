-- Purchasing (Plan B2, Task 3): supply requests are sent and reviewed through functions. submit_venue_request takes the venue, venue name, user and email from the session and makes one
-- request line per basket line; review_request_line lets the venue's own Venue Manager and Supervisors approve, amend or reject each line. Signed-in users lose direct insert and update on venue_requests.
-- Refusals raise 22023 with a plain sentence (as 0020); a caller who may not act gets inventory_deny(). Lock order matches 0020: request lines in id order, then requests.

-- Marks Fulfilled each of these requests that is still open once all its orderable lines (those with an item) are received or rejected. Locks the requests in id order first.
-- 0020's purchasing_fulfil_requests(order) now uses this, so receiving, closing and rejecting share one rule.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_request_ids(_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _ids IS NULL OR cardinality(_ids) = 0 THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'));
END $$;

CREATE OR REPLACE FUNCTION public.purchasing_fulfil_requests(_order uuid) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  PERFORM public.purchasing_fulfil_request_ids((SELECT array_agg(DISTINCT rl.request_id) FROM public.venue_request_lines rl JOIN public.purchase_order_lines l ON l.id = rl.order_line_id WHERE l.order_id = _order));
END $$;

-- Venue Manager, Supervisor and Bartender at their own venue (and a Super Admin who has one). Each item is { kind, id, name, qty, detail, item_name? }: kind ingredient, wine or cocktail,
-- a whole quantity from 1 to 999 (as the basket), and item_name the venue item it is for. An ingredient or wine line whose item_name matches one of the venue's active items
-- (ignoring case and spacing) is linked to it; cocktails and anything unmatched stay as note-only lines. The items are kept on the request as sent, without item_name.
-- A repeated client key from the same person returns the request already saved and changes nothing. Returns the request id.
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _venue uuid; _venue_name text; _e jsonb; _qty numeric; _vi uuid;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') AND coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
  _venue := public.my_venue_id();
  IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
  SELECT name INTO _venue_name FROM public.venues WHERE id = _venue;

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

  -- ON CONFLICT: a retry racing the first send waits for it, then finds its row.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_venue, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    _vi := NULL;
    IF _items_for[_i] IS NOT NULL THEN
      SELECT vi.id INTO _vi FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id
      WHERE vi.venue_id = _venue AND vi.removed_at IS NULL AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_items_for[_i]);
    END IF;
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), _vi, _qtys[_i]);
  END LOOP;
  RETURN _id;
END $$;

-- Venue Manager and Supervisor at the request's own venue only: the Super Admin's view of requests is read-only (spec section 3). _approve true approves the line at _quantity
-- (null = the quantity asked; otherwise a whole number above zero), false rejects it; _reason is optional either way. A line with no item (a cocktail or an unmatched name) can only
-- be rejected. A line already reviewed, or already on an order, can't be reviewed again. The first review moves the request from submitted to in progress; a reject that leaves every
-- orderable line received or rejected makes the request fulfilled.
CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric;
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.venue_request_lines WHERE id = _line;
  IF _venue IS NULL OR public.my_venue_id() IS DISTINCT FROM _venue OR coalesce(public.my_role() = ANY('{venue_manager,supervisor}'::public.app_role[]), false) IS NOT TRUE THEN
    PERFORM public.inventory_deny();
  END IF;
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
    _qty := coalesce(_quantity, _row.qty_requested);
    IF _qty = 'NaN'::numeric OR _qty <= 0 OR _qty >= 'Infinity'::numeric OR _qty <> trunc(_qty) THEN
      RAISE EXCEPTION 'Quantities must be whole numbers above zero' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.venue_request_lines
  SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, qty_approved = CASE WHEN _approve THEN _qty END,
      reason = _reason, reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now()
  WHERE id = _line;
  IF _req.status = 'submitted' THEN UPDATE public.venue_requests SET status = 'in_progress', updated_at = now() WHERE id = _req.id; END IF;
  IF NOT _approve THEN PERFORM public.purchasing_fulfil_request_ids(ARRAY[_req.id]); END IF;
END $$;

-- Requests are now written only by these functions (and the service role). Reads are unchanged.
DROP POLICY "Venue submits requests" ON public.venue_requests;
DROP POLICY "Admins update requests" ON public.venue_requests;
REVOKE INSERT, UPDATE ON public.venue_requests FROM authenticated;

-- Follow 0005: fixed search_path above; helpers not callable by clients; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.purchasing_fulfil_request_ids(uuid[]), public.purchasing_fulfil_requests(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text), public.review_request_line(uuid, boolean, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text), public.review_request_line(uuid, boolean, numeric, text) TO authenticated, service_role;
