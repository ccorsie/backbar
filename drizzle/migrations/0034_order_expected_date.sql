-- Plan D (notifications), Task 1: the expected delivery date on an order.
--  * purchase_orders.expected_date (date, null allowed): when the supplier is expected to deliver.
--  * send_purchase_order gains an optional third argument, _expected. It is the only way to set the date: no other function touches it and direct
--    updates stay denied (no write policies on purchase_orders). When given, the date must be today or later in Europe/London, else 22023.
--    Old two-argument calls keep working (the default is null) and store no date. Every other rule is exactly 0020's send_purchase_order.
-- Idempotent: ADD COLUMN IF NOT EXISTS, DROP FUNCTION IF EXISTS + CREATE.

ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS expected_date date;

DROP FUNCTION IF EXISTS public.send_purchase_order(uuid, int);
DROP FUNCTION IF EXISTS public.send_purchase_order(uuid, int, date);

-- Marks a draft as sent (the venue sends it the usual way), optionally with the date the delivery is expected. Refused for an archived supplier, an empty order,
-- or a line whose item has since been removed or moved to another supplier. Linked request lines become ordered. Returns the new version.
CREATE FUNCTION public.send_purchase_order(_order uuid, _version int, _expected date DEFAULT NULL) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _sup public.suppliers; _name text; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order can be sent (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _expected IS NOT NULL AND _expected < (now() AT TIME ZONE 'Europe/London')::date THEN RAISE EXCEPTION 'The expected date can''t be in the past.' USING ERRCODE = '22023'; END IF;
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
  UPDATE public.purchase_orders SET status = 'sent', sent_by = auth.uid(), sent_by_email = public.inventory_email(), sent_at = now(), expected_date = _expected, version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  UPDATE public.venue_request_lines SET status = 'ordered'
  WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'approved';
  RETURN _new;
END $$;

-- Follow 0005: execute revoked from PUBLIC and anon, granted to signed-in users and the service role.
REVOKE EXECUTE ON FUNCTION public.send_purchase_order(uuid, int, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_purchase_order(uuid, int, date) TO authenticated, service_role;
