-- Purely additive: the one function the data move (scripts/migrate-inventory.ts) calls, so every table is written in one transaction. service_role only; nobody signed in can call it.
-- It is re-runnable. Rows still exactly as the move left them (updated_at = created_at, not removed, no history other than 'migrated') follow the document, so later changes to it are picked up; any row someone has edited through the app since is left alone and counted as skipped.
-- A quantity or minimum that changes on an unedited row writes one more 'migrated' movement. Nothing is ever deleted: items that left the document stay in the tables.
CREATE OR REPLACE FUNCTION public.migrate_inventory(_plan jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r jsonb; _org uuid; _ing public.ingredients; _id uuid; _cur public.venue_ingredients; _cost public.venue_ingredient_costs; _vorg uuid; _vi uuid; _before numeric;
  _subs text[]; _changed boolean; _edited boolean;
  _c jsonb := jsonb_build_object('organisations_added', 0, 'venues_linked', 0, 'ingredients_added', 0, 'ingredients_updated', 0, 'ingredients_unchanged', 0, 'ingredients_skipped', 0,
                                  'rows_added', 0, 'rows_updated', 0, 'rows_unchanged', 0, 'rows_skipped', 0, 'movements_added', 0);
  _n text;
BEGIN
  IF _plan IS NULL OR jsonb_typeof(_plan) <> 'object' THEN RAISE EXCEPTION 'Plan must be an object' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_inventory'));

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'organisations', '[]')) LOOP
    INSERT INTO public.organisations (name) VALUES (r #>> '{}') ON CONFLICT (name) DO NOTHING;
    IF FOUND THEN _c := jsonb_set(_c, '{organisations_added}', to_jsonb((_c ->> 'organisations_added')::int + 1)); END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'venue_orgs', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    IF _org IS NULL THEN RAISE EXCEPTION 'Unknown organisation %', r ->> 'organisation' USING ERRCODE = '22023'; END IF;
    SELECT organisation_id INTO _vorg FROM public.venues WHERE id = (r ->> 'venue_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown venue %', r ->> 'venue_id' USING ERRCODE = '22023'; END IF;
    IF _vorg IS NULL THEN
      UPDATE public.venues SET organisation_id = _org WHERE id = (r ->> 'venue_id')::uuid;
      _c := jsonb_set(_c, '{venues_linked}', to_jsonb((_c ->> 'venues_linked')::int + 1));
    ELSIF _vorg <> _org THEN RAISE EXCEPTION 'Venue % already belongs to another organisation', r ->> 'venue_id' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'ingredients', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    IF _org IS NULL THEN RAISE EXCEPTION 'Unknown organisation %', r ->> 'organisation' USING ERRCODE = '22023'; END IF;
    _subs := ARRAY(SELECT jsonb_array_elements_text(coalesce(r -> 'substitutes', '[]')));
    SELECT * INTO _ing FROM public.ingredients WHERE organisation_id = _org AND lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) = lower(btrim(regexp_replace(r ->> 'name', '\s+', ' ', 'g'))) FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category, abv, substitutes, bottle_ml) VALUES (_org, r ->> 'name', r ->> 'category', (r ->> 'abv')::numeric, _subs, (r ->> 'bottle_ml')::numeric) RETURNING id INTO _id;
      INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, (r ->> 'reference_price')::numeric);
      _c := jsonb_set(_c, '{ingredients_added}', to_jsonb((_c ->> 'ingredients_added')::int + 1));
    ELSIF _ing.updated_at <> _ing.created_at THEN
      _c := jsonb_set(_c, '{ingredients_skipped}', to_jsonb((_c ->> 'ingredients_skipped')::int + 1));
    ELSE
      SELECT c.reference_price IS DISTINCT FROM (r ->> 'reference_price')::numeric INTO _changed FROM (SELECT (SELECT reference_price FROM public.ingredient_costs WHERE ingredient_id = _ing.id) AS reference_price) c;
      IF _changed OR _ing.name IS DISTINCT FROM r ->> 'name' OR _ing.category IS DISTINCT FROM r ->> 'category' OR _ing.abv IS DISTINCT FROM (r ->> 'abv')::numeric OR _ing.bottle_ml IS DISTINCT FROM (r ->> 'bottle_ml')::numeric OR _ing.substitutes IS DISTINCT FROM _subs
         OR NOT EXISTS (SELECT 1 FROM public.ingredient_costs WHERE ingredient_id = _ing.id) THEN
        -- updated_at is deliberately left alone: it is what marks a row as edited through the app.
        UPDATE public.ingredients SET name = r ->> 'name', category = r ->> 'category', abv = (r ->> 'abv')::numeric, bottle_ml = (r ->> 'bottle_ml')::numeric, substitutes = _subs WHERE id = _ing.id;
        INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_ing.id, (r ->> 'reference_price')::numeric) ON CONFLICT (ingredient_id) DO UPDATE SET reference_price = EXCLUDED.reference_price;
        _c := jsonb_set(_c, '{ingredients_updated}', to_jsonb((_c ->> 'ingredients_updated')::int + 1));
      ELSE _c := jsonb_set(_c, '{ingredients_unchanged}', to_jsonb((_c ->> 'ingredients_unchanged')::int + 1));
      END IF;
    END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'venue_ingredients', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    SELECT * INTO _ing FROM public.ingredients WHERE organisation_id = _org AND lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) = lower(btrim(regexp_replace(r ->> 'name', '\s+', ' ', 'g')));
    IF NOT FOUND THEN RAISE EXCEPTION 'No ingredient % for the stock row', r ->> 'name' USING ERRCODE = '22023'; END IF;
    SELECT * INTO _cur FROM public.venue_ingredients WHERE venue_id = (r ->> 'venue_id')::uuid AND ingredient_id = _ing.id FOR UPDATE;
    IF NOT FOUND THEN
      -- The organisation trigger refuses a venue that has no organisation or a different one.
      INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, bottle_ml, unit, qty, min_qty, counted_at)
      VALUES ((r ->> 'venue_id')::uuid, _ing.id, r ->> 'product', (r ->> 'bottle_ml')::numeric, r ->> 'unit', (r ->> 'qty')::numeric, (r ->> 'min_qty')::numeric, (r ->> 'counted_at')::timestamptz) RETURNING id INTO _vi;
      INSERT INTO public.venue_ingredient_costs (venue_ingredient_id, price, supplier, item_code) VALUES (_vi, (r ->> 'price')::numeric, r ->> 'supplier', r ->> 'item_code');
      INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_email) VALUES ((r ->> 'venue_id')::uuid, _vi, NULL, (r ->> 'qty')::numeric, 'migrated', 'Moved from the old document', 'system');
      _c := jsonb_set(jsonb_set(_c, '{rows_added}', to_jsonb((_c ->> 'rows_added')::int + 1)), '{movements_added}', to_jsonb((_c ->> 'movements_added')::int + 1));
    ELSE
      _edited := _cur.updated_at <> _cur.created_at OR _cur.removed_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.venue_ingredient_id = _cur.id AND m.reason <> 'migrated');
      IF _edited THEN
        _c := jsonb_set(_c, '{rows_skipped}', to_jsonb((_c ->> 'rows_skipped')::int + 1));
      ELSE
        SELECT * INTO _cost FROM public.venue_ingredient_costs WHERE venue_ingredient_id = _cur.id;
        IF NOT FOUND OR _cur.product IS DISTINCT FROM r ->> 'product' OR _cur.bottle_ml IS DISTINCT FROM (r ->> 'bottle_ml')::numeric OR _cur.unit IS DISTINCT FROM r ->> 'unit' OR _cur.qty IS DISTINCT FROM (r ->> 'qty')::numeric
           OR _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric OR _cur.counted_at IS DISTINCT FROM (r ->> 'counted_at')::timestamptz
           OR _cost.price IS DISTINCT FROM (r ->> 'price')::numeric OR _cost.supplier IS DISTINCT FROM r ->> 'supplier' OR _cost.item_code IS DISTINCT FROM r ->> 'item_code' THEN
          UPDATE public.venue_ingredients SET product = r ->> 'product', bottle_ml = (r ->> 'bottle_ml')::numeric, unit = r ->> 'unit', qty = (r ->> 'qty')::numeric, min_qty = (r ->> 'min_qty')::numeric, counted_at = (r ->> 'counted_at')::timestamptz WHERE id = _cur.id;
          INSERT INTO public.venue_ingredient_costs (venue_ingredient_id, price, supplier, item_code) VALUES (_cur.id, (r ->> 'price')::numeric, r ->> 'supplier', r ->> 'item_code')
            ON CONFLICT (venue_ingredient_id) DO UPDATE SET price = EXCLUDED.price, supplier = EXCLUDED.supplier, item_code = EXCLUDED.item_code;
          IF _cur.qty IS DISTINCT FROM (r ->> 'qty')::numeric OR _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric THEN
            INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_email)
            VALUES (_cur.venue_id, _cur.id, _cur.qty, (r ->> 'qty')::numeric, 'migrated', 'Updated from the old document' || CASE WHEN _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric THEN '; minimum ' || coalesce(_cur.min_qty::text, 'none') || ' to ' || coalesce(r ->> 'min_qty', 'none') ELSE '' END, 'system');
            _c := jsonb_set(_c, '{movements_added}', to_jsonb((_c ->> 'movements_added')::int + 1));
          END IF;
          _c := jsonb_set(_c, '{rows_updated}', to_jsonb((_c ->> 'rows_updated')::int + 1));
        ELSE _c := jsonb_set(_c, '{rows_unchanged}', to_jsonb((_c ->> 'rows_unchanged')::int + 1));
        END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN _c;
END $$;

REVOKE EXECUTE ON FUNCTION public.migrate_inventory(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.migrate_inventory(jsonb) TO service_role;
