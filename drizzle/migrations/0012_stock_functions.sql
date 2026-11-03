-- Purely additive: the only write path into the inventory tables. Every function takes the person and role from the session (auth.uid, has_venue_role), never from an argument.

-- Internal helpers: not callable by clients (execute revoked below). Definer functions that call them run as the owner.
CREATE OR REPLACE FUNCTION public.inventory_deny() RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END $$;

-- Authorises the caller for a venue_ingredients row and returns it locked. A missing row and a forbidden row look the same.
CREATE OR REPLACE FUNCTION public.inventory_lock_row(_vi uuid, _roles public.app_role[]) RETURNS public.venue_ingredients
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_ingredients;
BEGIN
  SELECT venue_id INTO _venue FROM public.venue_ingredients WHERE id = _vi;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, _roles) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_ingredients WHERE id = _vi FOR UPDATE;
  RETURN _row;
END $$;

-- Appends one movement naming the session's user. Call only while holding the row lock.
CREATE OR REPLACE FUNCTION public.inventory_log(_vi uuid, _venue uuid, _before numeric, _after numeric, _reason text, _note text) RETURNS void
LANGUAGE sql SET search_path = public
AS $$
  INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_id, actor_email, created_at)
  VALUES (_venue, _vi, _before, _after, _reason, _note, auth.uid(), coalesce((SELECT u.email FROM auth.users u WHERE u.id = auth.uid()), ''), clock_timestamp())
$$;

-- Rejects unknown keys and wrong value types in a jsonb field map.
CREATE OR REPLACE FUNCTION public.inventory_check_fields(_fields jsonb, _numeric text[], _text text[], _arrays text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE _k text; _t text;
BEGIN
  IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
  FOR _k IN SELECT jsonb_object_keys(_fields) LOOP
    _t := jsonb_typeof(_fields -> _k);
    IF _k = ANY(_numeric) THEN
      IF _t NOT IN ('number', 'null') THEN RAISE EXCEPTION 'Field % must be a number', _k USING ERRCODE = '22023'; END IF;
    ELSIF _k = ANY(_text) THEN
      IF _t NOT IN ('string', 'null') THEN RAISE EXCEPTION 'Field % must be text', _k USING ERRCODE = '22023'; END IF;
    ELSIF _k = ANY(_arrays) THEN
      IF _t <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(_fields -> _k) e WHERE jsonb_typeof(e) <> 'string') THEN RAISE EXCEPTION 'Field % must be a list of text', _k USING ERRCODE = '22023'; END IF;
    ELSE
      RAISE EXCEPTION 'Unknown field %', _k USING ERRCODE = '22023';
    END IF;
  END LOOP;
END $$;

-- Sets a counted quantity. Locks the row, writes the quantity and the movement in one transaction, so concurrent updates both land in history.
CREATE OR REPLACE FUNCTION public.adjust_stock(_vi uuid, _qty numeric, _reason text, _note text DEFAULT NULL, _expected numeric DEFAULT NULL, _check_expected boolean DEFAULT false) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _qty IS NULL OR NOT (_qty >= 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reason IS NULL OR _reason NOT IN ('count', 'adjustment') THEN RAISE EXCEPTION 'Reason must be count or adjustment' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing its stock' USING ERRCODE = '22023'; END IF;
  -- Optimistic check for the page: when asked, refuse (SQLSTATE BB409, nothing written) if someone changed the quantity since the caller read _expected. null means Not counted.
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
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

-- Venue Manager and Super Admin only. Venue fields: product, bottle_ml, unit. Cost fields (price, supplier, item_code) go to the cost table.
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code']);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before editing it' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET
    product = CASE WHEN _fields ? 'product' THEN _fields ->> 'product' ELSE product END,
    unit = CASE WHEN _fields ? 'unit' THEN _fields ->> 'unit' ELSE unit END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    updated_at = now()
  WHERE id = _vi;
  IF _fields ?| ARRAY['price', 'supplier', 'item_code'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.remove_venue_ingredient(_vi uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Already removed' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET removed_at = now(), updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'removed', NULL);
END $$;

CREATE OR REPLACE FUNCTION public.restore_venue_ingredient(_vi uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  IF _row.removed_at IS NULL THEN RAISE EXCEPTION 'Not removed' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET removed_at = NULL, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'restored', NULL);
END $$;

-- Super Admin only: the shared definition. Fields: name, category, abv, substitutes, bottle_ml, and reference_price (cost table).
CREATE OR REPLACE FUNCTION public.update_ingredient(_id uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY['abv', 'bottle_ml', 'reference_price'], ARRAY['name', 'category'], ARRAY['substitutes']);
  PERFORM 1 FROM public.ingredients WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET
    name = CASE WHEN _fields ? 'name' THEN _fields ->> 'name' ELSE name END,
    category = CASE WHEN _fields ? 'category' THEN _fields ->> 'category' ELSE category END,
    abv = CASE WHEN _fields ? 'abv' THEN (_fields ->> 'abv')::numeric ELSE abv END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    substitutes = CASE WHEN _fields ? 'substitutes' THEN ARRAY(SELECT jsonb_array_elements_text(_fields -> 'substitutes')) ELSE substitutes END,
    updated_at = now()
  WHERE id = _id;
  IF _fields ? 'reference_price' THEN
    INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, (_fields ->> 'reference_price')::numeric)
    ON CONFLICT (ingredient_id) DO UPDATE SET reference_price = EXCLUDED.reference_price;
  END IF;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.inventory_deny(), public.inventory_lock_row(uuid, public.app_role[]), public.inventory_log(uuid, uuid, numeric, numeric, text, text), public.inventory_check_fields(jsonb, text[], text[], text[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric, text, text, numeric, boolean), public.set_stock_minimum(uuid, numeric), public.update_venue_ingredient(uuid, jsonb), public.remove_venue_ingredient(uuid), public.restore_venue_ingredient(uuid), public.update_ingredient(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric, text, text, numeric, boolean), public.set_stock_minimum(uuid, numeric), public.update_venue_ingredient(uuid, jsonb), public.remove_venue_ingredient(uuid), public.restore_venue_ingredient(uuid), public.update_ingredient(uuid, jsonb) TO authenticated, service_role;
