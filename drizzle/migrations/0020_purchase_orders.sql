-- Purchasing (Plan B2, Task 2): create, fill, send, cancel, receive and close supplier orders. Purely additive: functions only.
-- Who may act: has_venue_role(venue, Venue Manager or Supervisor), so the Super Admin at any venue, recorded as themself; Bartenders and Viewers never.
-- Every change bumps the order's version: a stale version raises BB409 ("This order changed, reload") and writes nothing. Refusals raise 22023 with a plain sentence.
-- Lock order, the same in every function so two of them never deadlock: the order row, then item rows in id order, then the supplier, then request lines in id order, then requests.

-- Authorises the caller for an order and returns it locked. A missing order and a forbidden one look the same. Callers check the version themselves (receive looks up its client key first).
CREATE OR REPLACE FUNCTION public.purchasing_lock_order(_order uuid) RETURNS public.purchase_orders
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.purchase_orders;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.purchase_orders WHERE id = _order;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.purchase_orders WHERE id = _order FOR UPDATE;
  RETURN _row;
END $$;

CREATE OR REPLACE FUNCTION public.purchasing_check_version(_row public.purchase_orders, _version int) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _version IS NULL OR _row.version <> _version THEN RAISE EXCEPTION 'This order changed, reload' USING ERRCODE = 'BB409'; END IF;
END $$;

-- An order's status in words, for messages.
CREATE OR REPLACE FUNCTION public.purchasing_status_text(_status text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT CASE _status WHEN 'draft' THEN 'a draft' WHEN 'part_received' THEN 'part received' ELSE _status END $$;

-- A uuid sent as a JSON string, or a 22023 with the given message.
CREATE OR REPLACE FUNCTION public.purchasing_uuid(_v jsonb, _message text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF _v IS NULL OR jsonb_typeof(_v) <> 'string' THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  RETURN (_v #>> '{}')::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION '%', _message USING ERRCODE = '22023';
END $$;

-- A whole number of at least _min sent as a JSON number (NaN and Infinity arrive as null, so they are refused), or a 22023 with the given message.
CREATE OR REPLACE FUNCTION public.purchasing_whole(_v jsonb, _min numeric, _message text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE _q numeric;
BEGIN
  IF _v IS NULL OR jsonb_typeof(_v) <> 'number' THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  _q := (_v #>> '{}')::numeric;
  IF _q < _min OR _q <> trunc(_q) THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  RETURN _q;
END $$;

-- Marks Fulfilled each open request with a line on this order once all its orderable lines (those with an item) are received or rejected.
-- The requests are locked first, so two orders finishing the last lines of one request at once can't both miss the other's line.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_requests(_order uuid) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _ids uuid[];
BEGIN
  SELECT array_agg(DISTINCT rl.request_id) INTO _ids FROM public.venue_request_lines rl JOIN public.purchase_order_lines l ON l.id = rl.order_line_id WHERE l.order_id = _order;
  IF _ids IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'));
END $$;

-- Supervisor and above at the venue. A new draft (version 1) with one of the venue's organisation's active suppliers.
CREATE OR REPLACE FUNCTION public.create_purchase_order(_venue uuid, _supplier uuid, _notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _sup public.suppliers; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 1000);
  -- FOR SHARE keeps the supplier from being archived until the order commits.
  SELECT s.* INTO _sup FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id WHERE s.id = _supplier AND v.id = _venue FOR SHARE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose one of this venue''s suppliers' USING ERRCODE = '22023'; END IF;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived and can''t take new orders', _sup.name USING ERRCODE = '22023'; END IF;
  INSERT INTO public.purchase_orders (venue_id, supplier_id, notes, created_by, created_by_email)
  VALUES (_venue, _supplier, _notes, auth.uid(), public.inventory_email()) RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Replaces a draft's lines. Each line is { vi, qty, request_line? }: an active item of the venue supplied by the order's supplier, a whole quantity above zero, and optionally an approved,
-- unlinked request line of the venue for the same item, which is linked both ways. Expected price, product and item code are copied from the item. Returns the new version.
CREATE OR REPLACE FUNCTION public.set_order_lines(_order uuid, _lines jsonb, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _e jsonb; _vi uuid; _rl uuid;
  _vis uuid[] := '{}'; _qtys numeric[] := '{}'; _rls uuid[] := '{}';
  _item record; _req public.venue_request_lines; _line uuid; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order''s lines can be changed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['vi', 'qty', 'request_line'])) THEN
      RAISE EXCEPTION 'Each line needs an item and a quantity, and may name a request line' USING ERRCODE = '22023';
    END IF;
    _vi := public.purchasing_uuid(_e -> 'vi', 'Each line needs an item');
    IF _vi = ANY(_vis) THEN RAISE EXCEPTION 'Each item can only be on an order once' USING ERRCODE = '22023'; END IF;
    _rl := CASE WHEN coalesce(jsonb_typeof(_e -> 'request_line'), 'null') = 'null' THEN NULL ELSE public.purchasing_uuid(_e -> 'request_line', 'That request line can''t be found') END;
    IF _rl = ANY(_rls) THEN RAISE EXCEPTION 'A request line can only go on one order line' USING ERRCODE = '22023'; END IF;
    _vis := array_append(_vis, _vi);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 1, 'Quantities must be whole numbers above zero'));
    _rls := array_append(_rls, _rl);
  END LOOP;

  -- FOR SHARE: an item's supplier can't change (update_venue_ingredient locks the item) and it can't be removed until this commits.
  PERFORM 1 FROM public.venue_ingredients WHERE id = ANY(_vis) ORDER BY id FOR SHARE;
  -- The request lines this order links now and those it is about to link, in id order.
  PERFORM 1 FROM public.venue_request_lines
  WHERE id = ANY(_rls) OR order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;

  -- Unlink the old lines' request lines first (their link to the order line is RESTRICT), then drop the old lines.
  UPDATE public.venue_request_lines SET order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  DELETE FROM public.purchase_order_lines WHERE order_id = _order;

  FOR _i IN 1 .. coalesce(array_length(_vis, 1), 0) LOOP
    SELECT vi.venue_id, vi.removed_at, vi.product, i.name, c.price, c.item_code, c.supplier_id INTO _item
    FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE vi.id = _vis[_i];
    IF NOT FOUND OR _item.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'One of these items isn''t on this venue''s list' USING ERRCODE = '22023'; END IF;
    IF _item.removed_at IS NOT NULL THEN RAISE EXCEPTION '% is removed from this venue''s list; restore it first', _item.name USING ERRCODE = '22023'; END IF;
    IF _item.supplier_id IS DISTINCT FROM _row.supplier_id THEN
      RAISE EXCEPTION '% isn''t supplied by %', _item.name, (SELECT s.name FROM public.suppliers s WHERE s.id = _row.supplier_id) USING ERRCODE = '22023';
    END IF;
    IF _rls[_i] IS NOT NULL THEN
      SELECT * INTO _req FROM public.venue_request_lines WHERE id = _rls[_i];
      IF NOT FOUND OR _req.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'That request line can''t be found' USING ERRCODE = '22023'; END IF;
      IF _req.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved request line can go on an order' USING ERRCODE = '22023'; END IF;
      IF _req.order_line_id IS NOT NULL THEN RAISE EXCEPTION 'This request line is already on another order' USING ERRCODE = '22023'; END IF;
      IF _req.venue_ingredient_id IS DISTINCT FROM _vis[_i] THEN RAISE EXCEPTION 'A request line can only go on a line for the same item' USING ERRCODE = '22023'; END IF;
    END IF;
    INSERT INTO public.purchase_order_lines (order_id, venue_id, venue_ingredient_id, qty_ordered, expected_price, product, item_code, request_line_id)
    VALUES (_order, _row.venue_id, _vis[_i], _qtys[_i], _item.price, _item.product, _item.item_code, _rls[_i]) RETURNING id INTO _line;
    IF _rls[_i] IS NOT NULL THEN UPDATE public.venue_request_lines SET order_line_id = _line WHERE id = _rls[_i]; END IF;
  END LOOP;

  UPDATE public.purchase_orders SET version = version + 1, updated_at = now() WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Marks a draft as sent (the venue sends it the usual way). Refused for an archived supplier, an empty order, or a line whose item has since been removed or moved to another supplier.
-- Linked request lines become ordered. Returns the new version.
CREATE OR REPLACE FUNCTION public.send_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _sup public.suppliers; _name text; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order can be sent (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_order_lines WHERE order_id = _order) THEN RAISE EXCEPTION 'Add at least one line before sending this order' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR SHARE;
  SELECT * INTO _sup FROM public.suppliers WHERE id = _row.supplier_id FOR SHARE;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived, so this order can''t be sent', _sup.name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  WHERE l.order_id = _order AND vi.removed_at IS NOT NULL ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% has been removed from this venue''s list; restore it or take it off the order before sending', _name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
  WHERE l.order_id = _order AND c.supplier_id IS DISTINCT FROM _row.supplier_id ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% is no longer supplied by %; take it off the order before sending', _name, _sup.name USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = 'sent', sent_by = auth.uid(), sent_by_email = public.inventory_email(), sent_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  UPDATE public.venue_request_lines SET status = 'ordered'
  WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'approved';
  RETURN _new;
END $$;

-- Cancels a draft or sent order while nothing has been received. Linked request lines go back to approved and both links are cleared, so they can go on another order. Returns the new version.
CREATE OR REPLACE FUNCTION public.cancel_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status IN ('part_received', 'received') OR EXISTS (SELECT 1 FROM public.goods_receipts WHERE order_id = _order) THEN
    RAISE EXCEPTION 'Something has already been received on this order, so it can''t be cancelled' USING ERRCODE = '22023';
  END IF;
  IF _row.status = 'cancelled' THEN RAISE EXCEPTION 'This order is already cancelled' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_request_lines WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;
  UPDATE public.venue_request_lines SET status = 'approved', order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  UPDATE public.purchase_order_lines SET request_line_id = NULL WHERE order_id = _order AND request_line_id IS NOT NULL;
  UPDATE public.purchase_orders SET status = 'cancelled', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Receives a delivery on a sent or part-received order in one transaction. Lines are { line, qty, price? }: a line of this order, the whole quantity received (0 = missing, more than ordered is allowed),
-- and the invoice price when it differs (omitted = as expected). Each received quantity is added to stock as a 'delivery' movement (Not counted becomes the received quantity); a price that differs
-- from the item's updates it with a 'price' movement keeping the old one. A repeated submit with the same client key returns the first receipt and writes nothing. Returns the receipt id.
CREATE OR REPLACE FUNCTION public.receive_purchase_order(_order uuid, _lines jsonb, _client_key text, _version int, _note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _rid uuid; _e jsonb; _id uuid; _p numeric;
  _ids uuid[] := '{}'; _qtys numeric[] := '{}'; _prices numeric[] := '{}';
  _l record; _after numeric; _supplier text; _where text;
BEGIN
  _row := public.purchasing_lock_order(_order);
  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Client key must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Note', _note, 1000);
  -- A retry or double click: the order lock makes the second call wait, then it finds the first one's receipt.
  SELECT id INTO _rid FROM public.goods_receipts WHERE order_id = _order AND client_key = _client_key;
  IF FOUND THEN RETURN _rid; END IF;
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status = 'draft' THEN RAISE EXCEPTION 'Mark this order as sent before receiving it' USING ERRCODE = '22023'; END IF;
  IF _row.status NOT IN ('sent', 'part_received') THEN RAISE EXCEPTION 'This order is already %, so it can''t be received', _row.status USING ERRCODE = '22023'; END IF;

  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'Enter at least one line to receive' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['line', 'qty', 'price'])) THEN
      RAISE EXCEPTION 'Each line needs an order line and a quantity, and may give a price' USING ERRCODE = '22023';
    END IF;
    _id := public.purchasing_uuid(_e -> 'line', 'Each line needs an order line');
    IF _id = ANY(_ids) THEN RAISE EXCEPTION 'Each order line can only be received once per delivery' USING ERRCODE = '22023'; END IF;
    _p := NULL;
    IF coalesce(jsonb_typeof(_e -> 'price'), 'null') <> 'null' THEN
      IF jsonb_typeof(_e -> 'price') <> 'number' THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
      _p := (_e ->> 'price')::numeric;
      IF _p < 0 THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
    END IF;
    _ids := array_append(_ids, _id);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 0, 'Quantities received must be whole numbers, zero or more'));
    _prices := array_append(_prices, _p);
  END LOOP;
  IF (SELECT count(*) FROM public.purchase_order_lines WHERE id = ANY(_ids) AND order_id = _order) <> array_length(_ids, 1) THEN
    RAISE EXCEPTION 'One of these lines isn''t on this order' USING ERRCODE = '22023';
  END IF;

  -- A sent order's lines can't change (set_order_lines needs a draft and we hold the order), so lock their items, in id order, before writing.
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE id = ANY(_ids)) ORDER BY id FOR UPDATE;
  SELECT s.name INTO _supplier FROM public.suppliers s WHERE s.id = _row.supplier_id;
  INSERT INTO public.goods_receipts (order_id, venue_id, client_key, note, received_by, received_by_email)
  VALUES (_order, _row.venue_id, _client_key, _note, auth.uid(), public.inventory_email()) RETURNING id INTO _rid;
  _where := 'order ' || _order || ', receipt ' || _rid;

  FOR _i IN 1 .. array_length(_ids, 1) LOOP
    SELECT l.id, l.venue_ingredient_id, l.expected_price, vi.qty, vi.removed_at, i.name, c.price INTO _l
    FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
    LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE l.id = _ids[_i];
    -- An item moved to another supplier is still received; a removed one only once restored (a missing line, 0 with no price, is still recorded).
    IF _l.removed_at IS NOT NULL AND (_qtys[_i] > 0 OR _prices[_i] IS NOT NULL) THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to receive it', _l.name USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.goods_receipt_lines (receipt_id, order_id, venue_id, order_line_id, qty_received, invoice_price)
    VALUES (_rid, _order, _row.venue_id, _l.id, _qtys[_i], coalesce(_prices[_i], _l.expected_price));
    IF _qtys[_i] > 0 THEN
      _after := coalesce(_l.qty, 0) + _qtys[_i];
      UPDATE public.venue_ingredients SET qty = _after, counted_at = CASE WHEN qty IS NULL THEN now() ELSE counted_at END, updated_at = now() WHERE id = _l.venue_ingredient_id;
      PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _l.qty, _after, 'delivery', 'Delivery from ' || coalesce(_supplier, 'supplier') || ', ' || _where);
      IF _prices[_i] IS NOT NULL AND _prices[_i] IS DISTINCT FROM _l.price THEN
        INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_l.venue_ingredient_id) ON CONFLICT DO NOTHING;
        UPDATE public.venue_ingredient_costs SET price = _prices[_i] WHERE venue_ingredient_id = _l.venue_ingredient_id;
        PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _after, _after, 'price', 'price ' || coalesce(_l.price::text, 'none') || ' to ' || _prices[_i]::text || ', ' || _where);
      END IF;
    END IF;
  END LOOP;

  -- Linked request lines whose order line is now fully received.
  UPDATE public.venue_request_lines rl SET status = 'received'
  FROM public.purchase_order_lines l
  WHERE rl.order_line_id = l.id AND l.order_id = _order AND rl.status = 'ordered'
    AND l.qty_ordered <= (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id);
  PERFORM public.purchasing_fulfil_requests(_order);
  UPDATE public.purchase_orders SET
    status = CASE WHEN EXISTS (
      SELECT 1 FROM public.purchase_order_lines l WHERE l.order_id = _order
        AND l.qty_ordered > (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id)
    ) THEN 'part_received' ELSE 'received' END,
    version = version + 1, updated_at = now()
  WHERE id = _order;
  RETURN _rid;
END $$;

-- "The rest isn't coming": sets a part-received order to received and records who closed it. Its remaining linked request lines become received. Returns the new version.
CREATE OR REPLACE FUNCTION public.close_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'part_received' THEN RAISE EXCEPTION 'Only a part-received order can be closed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_request_lines SET status = 'received' WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'ordered';
  PERFORM public.purchasing_fulfil_requests(_order);
  UPDATE public.purchase_orders SET status = 'received', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Follow 0005: fixed search_path above; helpers not callable by clients; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.purchasing_lock_order(uuid), public.purchasing_check_version(public.purchase_orders, int), public.purchasing_status_text(text), public.purchasing_uuid(jsonb, text), public.purchasing_whole(jsonb, numeric, text), public.purchasing_fulfil_requests(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.create_purchase_order(uuid, uuid, text), public.set_order_lines(uuid, jsonb, int), public.send_purchase_order(uuid, int), public.cancel_purchase_order(uuid, int), public.receive_purchase_order(uuid, jsonb, text, int, text), public.close_purchase_order(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_order(uuid, uuid, text), public.set_order_lines(uuid, jsonb, int), public.send_purchase_order(uuid, int), public.cancel_purchase_order(uuid, int), public.receive_purchase_order(uuid, jsonb, text, int, text), public.close_purchase_order(uuid, int) TO authenticated, service_role;
