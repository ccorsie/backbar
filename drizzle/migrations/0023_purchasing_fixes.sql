-- Purchasing fixes (Plan B2, Task 5 fix round 1). Journaled; follows 0019 to 0022. The supplier-text removal is now 0026_drop_supplier_text (renamed again in Task 8) (not in the journal, applied by hand last).
-- 1. Ruling 23: several approved request lines for one item all go on that item's order line. venue_request_lines.order_line_id is the one link (many request lines to one order line);
--    purchase_order_lines.request_line_id is dropped, so the two can never disagree. set_order_lines takes request_lines (a list) per line, and still the single request_line.
--    send, receive and close already work per request line through order_line_id; cancel is redefined only to stop touching the dropped column.
-- 2. Ruling 25: each order line keeps a copy of the item's unit, taken when the line is added, so a later unit change never re-values an order, its deliveries or what is on order.
-- 3. Ruling 21: request lines keep the basket's item order in position (1, 2, ...), set by submit_venue_request and migrate_purchasing; existing lines are numbered in id order per request.
-- 4. Ruling 16: a request with no orderable lines (all notes) is not Fulfilled while any of its lines is still pending.
-- 5. review_request_line: an amended quantity above 999 (the basket's limit) is refused; a line whose item has been removed can't be approved; a blank reason is stored as null.

-- ---- 1. Request lines to order lines: one link ----

-- Every link the order line held is also held by its request line (Task 2 set both); make sure before dropping the order line's copy.
UPDATE public.venue_request_lines rl SET order_line_id = l.id
FROM public.purchase_order_lines l
WHERE l.request_line_id = rl.id AND rl.order_line_id IS NULL;
-- Dropping the column drops its foreign key and its unique index.
ALTER TABLE public.purchase_order_lines DROP COLUMN request_line_id;

-- ---- 2. The order line's unit ----

ALTER TABLE public.purchase_order_lines ADD COLUMN unit text;
UPDATE public.purchase_order_lines l SET unit = vi.unit FROM public.venue_ingredients vi WHERE vi.id = l.venue_ingredient_id;

-- As 0020, plus: each line may name several request lines (request_lines, a list of ids, and/or the single request_line), all approved, of this venue, for the same item and on no other order;
-- each is linked to the line through its order_line_id. The item's unit is copied with its price, product and item code. Items are locked only when they are this venue's. Returns the new version.
CREATE OR REPLACE FUNCTION public.set_order_lines(_order uuid, _lines jsonb, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _e jsonb; _r jsonb; _vi uuid; _rl uuid; _n int := 0;
  _vis uuid[] := '{}'; _qtys numeric[] := '{}'; _rls uuid[] := '{}'; _rl_of int[] := '{}';
  _item record; _req public.venue_request_lines; _line uuid; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order''s lines can be changed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['vi', 'qty', 'request_line', 'request_lines']))
      OR coalesce(jsonb_typeof(_e -> 'request_lines'), 'null') NOT IN ('array', 'null') THEN
      RAISE EXCEPTION 'Each line needs an item and a quantity, and may name request lines' USING ERRCODE = '22023';
    END IF;
    _n := _n + 1;
    _vi := public.purchasing_uuid(_e -> 'vi', 'Each line needs an item');
    IF _vi = ANY(_vis) THEN RAISE EXCEPTION 'Each item can only be on an order once' USING ERRCODE = '22023'; END IF;
    _vis := array_append(_vis, _vi);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 1, 'Quantities must be whole numbers above zero'));
    FOR _r IN SELECT t.x FROM jsonb_array_elements(
        CASE WHEN coalesce(jsonb_typeof(_e -> 'request_line'), 'null') = 'null' THEN '[]'::jsonb ELSE jsonb_build_array(_e -> 'request_line') END
        || CASE WHEN jsonb_typeof(_e -> 'request_lines') = 'array' THEN _e -> 'request_lines' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(x, n) ORDER BY t.n LOOP
      _rl := public.purchasing_uuid(_r, 'That request line can''t be found');
      IF _rl = ANY(_rls) THEN RAISE EXCEPTION 'A request line can only go on one order line' USING ERRCODE = '22023'; END IF;
      _rls := array_append(_rls, _rl);
      _rl_of := array_append(_rl_of, _n);
    END LOOP;
  END LOOP;

  -- FOR SHARE: an item's supplier can't change (update_venue_ingredient locks the item) and it can't be removed until this commits. Only this venue's items; others are refused below.
  PERFORM 1 FROM public.venue_ingredients WHERE id = ANY(_vis) AND venue_id = _row.venue_id ORDER BY id FOR SHARE;
  -- The request lines this order links now and those it is about to link, in id order.
  PERFORM 1 FROM public.venue_request_lines
  WHERE id = ANY(_rls) OR order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;

  -- Unlink the old lines' request lines first (their link to the order line is RESTRICT), then drop the old lines.
  UPDATE public.venue_request_lines SET order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  DELETE FROM public.purchase_order_lines WHERE order_id = _order;

  FOR _i IN 1 .. coalesce(array_length(_vis, 1), 0) LOOP
    SELECT vi.venue_id, vi.removed_at, vi.product, vi.unit, i.name, c.price, c.item_code, c.supplier_id INTO _item
    FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE vi.id = _vis[_i];
    IF NOT FOUND OR _item.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'One of these items isn''t on this venue''s list' USING ERRCODE = '22023'; END IF;
    IF _item.removed_at IS NOT NULL THEN RAISE EXCEPTION '% is removed from this venue''s list; restore it first', _item.name USING ERRCODE = '22023'; END IF;
    IF _item.supplier_id IS DISTINCT FROM _row.supplier_id THEN
      RAISE EXCEPTION '% isn''t supplied by %', _item.name, (SELECT s.name FROM public.suppliers s WHERE s.id = _row.supplier_id) USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.purchase_order_lines (order_id, venue_id, venue_ingredient_id, qty_ordered, expected_price, product, item_code, unit)
    VALUES (_order, _row.venue_id, _vis[_i], _qtys[_i], _item.price, _item.product, _item.item_code, _item.unit) RETURNING id INTO _line;
    FOR _j IN 1 .. coalesce(array_length(_rls, 1), 0) LOOP
      CONTINUE WHEN _rl_of[_j] <> _i;
      SELECT * INTO _req FROM public.venue_request_lines WHERE id = _rls[_j];
      IF NOT FOUND OR _req.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'That request line can''t be found' USING ERRCODE = '22023'; END IF;
      IF _req.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved request line can go on an order' USING ERRCODE = '22023'; END IF;
      -- This order's links were cleared above, so any link left is to another order.
      IF _req.order_line_id IS NOT NULL THEN RAISE EXCEPTION 'This request line is already on another order' USING ERRCODE = '22023'; END IF;
      IF _req.venue_ingredient_id IS DISTINCT FROM _vis[_i] THEN RAISE EXCEPTION 'A request line can only go on a line for the same item' USING ERRCODE = '22023'; END IF;
      UPDATE public.venue_request_lines SET order_line_id = _line WHERE id = _rls[_j];
    END LOOP;
  END LOOP;

  UPDATE public.purchase_orders SET version = version + 1, updated_at = now() WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- As 0020, without the dropped purchase_order_lines.request_line_id: linked request lines go back to approved and are unlinked, so they can go on another order. Returns the new version.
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
  UPDATE public.purchase_orders SET status = 'cancelled', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- ---- 3. Request line order ----

ALTER TABLE public.venue_request_lines ADD COLUMN position int NOT NULL DEFAULT 0 CHECK (position >= 0);
UPDATE public.venue_request_lines rl SET position = x.n
FROM (SELECT id, row_number() OVER (PARTITION BY request_id ORDER BY id) AS n FROM public.venue_request_lines) x
WHERE x.id = rl.id;
CREATE INDEX venue_request_lines_request_position_idx ON public.venue_request_lines (request_id, position, id);

-- As 0022, plus each line's position (1, 2, ... in basket order).
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _venue uuid; _venue_name text; _e jsonb; _qty numeric;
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
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, position)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_venue, _items_for[_i]), _qtys[_i], _i);
  END LOOP;
  RETURN _id;
END $$;

-- As 0022 (same output shape), plus each new line's position in item order.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _pos bigint; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
  _suppliers int := 0; _linked int := 0; _requests int := 0; _lines int := 0; _mismatches text[] := '{}';
BEGIN
  IF _apply IS NULL THEN RAISE EXCEPTION 'Say whether to apply (true) or only plan (false)' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_purchasing'));
  BEGIN
    -- 1. Suppliers for supplier text that has no supplier of that name yet in the item's organisation.
    FOR r IN
      SELECT DISTINCT ON (x.org, x.norm) x.org, x.norm, x.spelled, o.name AS org_name
      FROM (
        SELECT v.organisation_id AS org, public.inventory_norm_name(c.supplier) AS norm, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
        FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id
        WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
        GROUP BY 1, 2, 3
      ) x JOIN public.organisations o ON o.id = x.org
      WHERE NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.organisation_id = x.org AND public.inventory_norm_name(s.name) = x.norm)
      ORDER BY x.org, x.norm, x.n DESC, x.spelled
    LOOP
      IF length(r.spelled) > 200 THEN
        _mismatches := array_append(_mismatches, format('%s: supplier text "%s..." is longer than 200 characters, so no supplier was made for it', r.org_name, left(r.spelled, 60)));
      ELSE
        INSERT INTO public.suppliers (organisation_id, name) VALUES (r.org, r.spelled);
        _suppliers := _suppliers + 1;
      END IF;
    END LOOP;

    -- 2. Link each unlinked item with text to its organisation's supplier of that name (the organisation trigger checks every row again).
    UPDATE public.venue_ingredient_costs c SET supplier_id = s.id
    FROM public.venue_ingredients vi, public.venues v, public.suppliers s
    WHERE vi.id = c.venue_ingredient_id AND v.id = vi.venue_id AND s.organisation_id = v.organisation_id
      AND c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      AND public.inventory_norm_name(s.name) = public.inventory_norm_name(c.supplier);
    GET DIAGNOSTICS _linked = ROW_COUNT;

    -- 3. Request lines.
    SELECT CASE WHEN jsonb_typeof(data -> 'wines') = 'array' THEN data -> 'wines' ELSE '[]'::jsonb END INTO _wines FROM public.bar_state WHERE id = 1;
    _wines := coalesce(_wines, '[]'::jsonb);
    FOR r IN
      SELECT q.id, q.venue_id, q.venue_name, q.status, q.items, q.created_at FROM public.venue_requests q
      WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)
      ORDER BY q.id FOR UPDATE
    LOOP
      _bad := NULL; _n := 0;
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        _n := _n + 1;
        -- Nested so each test only runs once the one before it holds (a cast never meets a non-number).
        IF jsonb_typeof(_e) <> 'object' THEN _bad := 'is not an item';
        ELSIF coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail') THEN _bad := 'has no kind (ingredient, wine or cocktail)';
        ELSIF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN _bad := 'has no name';
        ELSIF length(btrim(_e ->> 'name')) > 200 THEN _bad := 'has a name over 200 characters';
        ELSIF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN _bad := 'has no quantity';
        ELSIF (_e ->> 'qty')::numeric <= 0 THEN _bad := 'has a quantity of zero or less';
        END IF;
        IF _bad IS NOT NULL THEN EXIT; END IF;
      END LOOP;
      IF _bad IS NOT NULL THEN
        _mismatches := array_append(_mismatches, format('Request %s at %s: item %s %s, so the request was left without lines', r.id, r.venue_name, _n, _bad));
        CONTINUE;
      END IF;

      _status := CASE WHEN r.status IN ('submitted', 'in_progress') THEN 'pending' ELSE 'rejected' END;
      FOR _e, _pos IN SELECT t.e, t.n FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, status, reason, reviewer_email, reviewed_at, created_at, position)
        VALUES (r.id, r.venue_id, _e ->> 'kind', btrim(_e ->> 'name'),
          public.purchasing_match_item(r.venue_id, CASE _e ->> 'kind'
            WHEN 'ingredient' THEN _e ->> 'name'
            WHEN 'wine' THEN (SELECT w ->> 'stockItem' FROM jsonb_array_elements(_wines) w WHERE jsonb_typeof(w) = 'object' AND w ->> 'id' = _e ->> 'id' LIMIT 1)
          END),
          (_e ->> 'qty')::numeric, _status,
          CASE WHEN _status = 'rejected' THEN 'Closed before purchasing' END,
          CASE WHEN _status = 'rejected' THEN 'system' END,
          CASE WHEN _status = 'rejected' THEN now() END,
          r.created_at, _pos);
        _lines := _lines + 1;
      END LOOP;
      _requests := _requests + 1;
    END LOOP;

    -- 4. What the tables hold now, and anything still not moved.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) with supplier text "%s" have no supplier', g.org_name, g.n, g.spelled) ORDER BY g.org_name, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id JOIN public.organisations o ON o.id = v.organisation_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      GROUP BY 1, 2
    ) g;
    _res := jsonb_build_object(
      'apply', _apply, 'suppliers_added', _suppliers, 'items_linked', _linked, 'requests_lined', _requests, 'request_lines_added', _lines,
      'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('organisation', o.name, 'supplier', s.name, 'items', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id = s.id)) ORDER BY o.name, s.name), '[]'::jsonb)
                    FROM public.suppliers s JOIN public.organisations o ON o.id = s.organisation_id),
      'items_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_unlinked_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'requests_without_lines', (SELECT count(*) FROM public.venue_requests q WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)),
      'request_lines', (SELECT count(*) FROM public.venue_request_lines),
      'mismatches', to_jsonb(_mismatches));
    IF NOT _apply THEN RAISE EXCEPTION 'dry run' USING ERRCODE = 'BBDRY'; END IF;
  EXCEPTION WHEN SQLSTATE 'BBDRY' THEN
    NULL; -- the dry run's writes are rolled back; _res keeps the figures
  END;
  RETURN _res;
END $$;

-- ---- 4. Fulfilled ----

-- As 0021, plus: a request with no orderable lines (every line a note) is fulfilled only once none of its lines is pending.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_request_ids(_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _ids IS NULL OR cardinality(_ids) = 0 THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'))
    AND (EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL)
         OR NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.status = 'pending'));
END $$;

-- ---- 5. Reviewing a request line ----

-- As 0021, plus: an approved quantity must be from 1 to 999 (the basket's limit); a line whose item has since been removed can't be approved; a blank reason is stored as null.
CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric; _item record;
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

-- CREATE OR REPLACE keeps every function's grants (0020, 0021, 0022): set_order_lines, cancel_purchase_order, submit_venue_request and review_request_line for authenticated and
-- service_role; migrate_purchasing for service_role only; purchasing_fulfil_request_ids for none.
