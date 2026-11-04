-- Purchasing history privacy (Plan B2, Task 8 fix round 1; Ruling 32). Journaled; follows 0024. The supplier-text removal stays 0026_drop_supplier_text (not in the journal, applied by hand last).
-- Spec 3: prices and supplier details never reach Bartenders or Viewers. A delivery writes stock history every role at the venue reads, so:
-- 1. stock_movements' read policy (as 0016) hides price movements (old and new price in the note) from roles without costs: Bartender and Viewer still read every other movement.
-- 2. receive_purchase_order (as 0020) names the order and receipt in a delivery's note, not the supplier: "Delivery, order <id>, receipt <id>".
-- 3. Delivery notes already written as "Delivery from <supplier>, order ..., receipt ..." are rewritten the same way. stock_movements is append-only by trigger, so the trigger is
--    disabled for this one statement and enabled again inside this migration's transaction. Only the supplier part of a delivery note changes; live has no delivery rows.

-- ---- 1. Price movements: cost roles only ----

DROP POLICY "Read own venue movements" ON public.stock_movements;
CREATE POLICY "Read own venue movements" ON public.stock_movements FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (
    (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])
    OR ((SELECT public.my_role()) = ANY('{bartender,viewer}'::public.app_role[]) AND reason <> 'price'))));

-- ---- 2. Delivery notes name the order, not the supplier ----

-- As 0020, except the delivery movement's note: "Delivery, order <id>, receipt <id>" (the supplier is on the order, which only cost roles can read).
CREATE OR REPLACE FUNCTION public.receive_purchase_order(_order uuid, _lines jsonb, _client_key text, _version int, _note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _rid uuid; _e jsonb; _id uuid; _p numeric;
  _ids uuid[] := '{}'; _qtys numeric[] := '{}'; _prices numeric[] := '{}';
  _l record; _after numeric; _where text;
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
      PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _l.qty, _after, 'delivery', 'Delivery, ' || _where);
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

-- ---- 3. Delivery notes already written ----

ALTER TABLE public.stock_movements DISABLE TRIGGER stock_movements_no_change;
UPDATE public.stock_movements
SET note = regexp_replace(note, '^Delivery from .*, (order [0-9a-f-]{36}, receipt [0-9a-f-]{36})$', 'Delivery, \1')
WHERE reason = 'delivery' AND note ~ '^Delivery from .*, order [0-9a-f-]{36}, receipt [0-9a-f-]{36}$';
ALTER TABLE public.stock_movements ENABLE TRIGGER stock_movements_no_change;

-- CREATE OR REPLACE keeps receive_purchase_order's grants (0020): authenticated and service_role.
