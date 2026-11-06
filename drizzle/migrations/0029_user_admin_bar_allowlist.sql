-- User Admin follow-up to 0028 (review fix). Idempotent: CREATE OR REPLACE only, grants kept.
-- 1. bar_state_for_editing builds a User Admin's document from an allowlist of keys (anything else stored in bar_state, now or later, never reaches them),
--    with the price list empty and every wine's price null. The Super Admin still gets the stored document less old ingredients and stock.
-- 2. save_bar_state for a User Admin also keeps the stored currency and menuName, as it keeps the price list and the wine prices. The role is matched as text
--    (is_user_admin, 0028), never as an enum literal.

CREATE OR REPLACE FUNCTION public.bar_state_for_editing() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _doc jsonb; _out jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1;
  IF _doc IS NULL OR jsonb_typeof(_doc) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  IF _admin THEN RETURN _doc - 'ingredients' - 'stock' - 'venueStock'; END IF;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO _out FROM jsonb_each(_doc) e
  WHERE e.key IN ('cocktails', 'wines', 'sections', 'collections', 'shelf', 'shopping', 'favs', 'ratings', 'notes', 'menuName', 'currency');
  _out := _out || '{"menu": []}'::jsonb;
  IF jsonb_typeof(_out -> 'wines') = 'array' THEN
    _out := jsonb_set(_out, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || '{"price": null}'::jsonb ELSE w END ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(_out -> 'wines') WITH ORDINALITY AS q(w, n)));
  END IF;
  RETURN _out;
END $$;

-- As 0028, plus: for a User Admin the stored currency and menuName are kept too (each removed from what was sent, then put back if stored).
CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _old jsonb; _old_wines jsonb; _key text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  IF NOT _admin THEN
    SELECT b.data INTO _old FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
    _old := CASE WHEN jsonb_typeof(_old) = 'object' THEN _old ELSE '{}'::jsonb END;
    FOREACH _key IN ARRAY ARRAY['menu', 'currency', 'menuName'] LOOP
      _data := _data - _key;
      IF _old ? _key THEN _data := _data || jsonb_build_object(_key, _old -> _key); END IF;
    END LOOP;
    _old_wines := CASE WHEN jsonb_typeof(_old -> 'wines') = 'array' THEN _old -> 'wines' ELSE '[]'::jsonb END;
    IF jsonb_typeof(_data -> 'wines') = 'array' THEN
      _data := jsonb_set(_data, '{wines}', (
        SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || jsonb_build_object('price', (
          SELECT o -> 'price' FROM jsonb_array_elements(_old_wines) o WHERE jsonb_typeof(o) = 'object' AND o ->> 'id' = w ->> 'id' LIMIT 1)) ELSE w END ORDER BY n), '[]'::jsonb)
        FROM jsonb_array_elements(_data -> 'wines') WITH ORDINALITY AS q(w, n)));
    END IF;
  END IF;
  INSERT INTO public.bar_state AS b (id, data, updated_at) VALUES (1, _data - 'ingredients' - 'stock' - 'venueStock', now())
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data || (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(b.data) e WHERE e.key IN ('ingredients', 'stock')),
    updated_at = now();
END $$;
