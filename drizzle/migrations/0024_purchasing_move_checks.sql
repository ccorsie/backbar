-- Purchasing move checks (Plan B2, Task 8; Rulings 22 and 30). Journaled; follows 0019 to 0023. The supplier-text removal is 0026_drop_supplier_text (not in the journal, applied by hand last).
-- 1. update_venue_ingredient: setting an item's supplier (supplier_id, linked or cleared) also clears its old free-text supplier. The text only fed the move, so once someone has chosen a
--    supplier it is out of date: left in place it would read as a disagreement at the drop, and a later migrate_purchasing --apply would re-link an item a manager had just unlinked.
-- 2. migrate_purchasing (same output shape, two keys added): an old request item whose quantity isn't a whole number from 1 to 999 (the basket's limit) can't make a line, so its request
--    is left without lines and reported, like any other unmovable request; items whose supplier text (ignoring case and spacing) differs from their linked supplier's name are reported as
--    mismatches and counted in items_text_differs (text edited by the old code after the move would otherwise be lost silently at the drop); items linked to an archived supplier are
--    listed in notes, which are information, not mismatches.
-- 3. purchasing_check_supplier_text (run by 0026 before the drop) also refuses while any item's text differs from its linked supplier.

-- ---- 1. Choosing a supplier clears the old text ----

-- As 0019, plus: whenever supplier_id is written, the free-text supplier becomes null (an old client sending only 'supplier' still writes the text, as before).
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients; _supplier uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code', 'supplier_id']);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before editing it' USING ERRCODE = '22023'; END IF;
  IF _fields ->> 'supplier_id' IS NOT NULL THEN
    BEGIN
      _supplier := (_fields ->> 'supplier_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023';
    END;
    -- FOR SHARE keeps the supplier from being archived until this link commits.
    PERFORM 1 FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id
    WHERE s.id = _supplier AND v.id = _row.venue_id AND s.archived_at IS NULL FOR SHARE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.venue_ingredients SET
    product = CASE WHEN _fields ? 'product' THEN _fields ->> 'product' ELSE product END,
    unit = CASE WHEN _fields ? 'unit' THEN _fields ->> 'unit' ELSE unit END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    updated_at = now()
  WHERE id = _vi;
  IF _fields ?| ARRAY['price', 'supplier', 'item_code', 'supplier_id'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier_id' THEN NULL WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END,
      supplier_id = CASE WHEN _fields ? 'supplier_id' THEN _supplier ELSE supplier_id END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

-- ---- 2. The move ----

-- As 0023 (same keys, plus items_text_differs and notes): old quantities must be whole numbers from 1 to 999; text that differs from the linked supplier is a mismatch; archived links are notes.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _pos bigint; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
  _suppliers int := 0; _linked int := 0; _requests int := 0; _lines int := 0; _mismatches text[] := '{}'; _notes text[];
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
        ELSIF (_e ->> 'qty')::numeric > 999 OR (_e ->> 'qty')::numeric <> trunc((_e ->> 'qty')::numeric) THEN _bad := format('has a quantity of %s, not a whole number from 1 to 999', _e ->> 'qty');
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
    -- Linked items whose text names another supplier: the text changed after the link was made (the old code), so someone must decide which is right before the text goes.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) linked to %s have supplier text "%s"; choose each one''s supplier again on the Ingredients page (choosing a supplier clears the old text)', g.org_name, g.n, g.supplier, g.spelled) ORDER BY g.org_name, g.supplier, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, s.name AS supplier, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id JOIN public.organisations o ON o.id = s.organisation_id
      WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name)
      GROUP BY 1, 2, 3
    ) g;
    SELECT coalesce(array_agg(format('%s: %s item(s) are linked to %s, which is archived', g.org_name, g.n, g.supplier) ORDER BY g.org_name, g.supplier), '{}')
    INTO _notes
    FROM (
      SELECT o.name AS org_name, s.name AS supplier, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id JOIN public.organisations o ON o.id = s.organisation_id
      WHERE s.archived_at IS NOT NULL
      GROUP BY 1, 2
    ) g;
    _res := jsonb_build_object(
      'apply', _apply, 'suppliers_added', _suppliers, 'items_linked', _linked, 'requests_lined', _requests, 'request_lines_added', _lines,
      'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('organisation', o.name, 'supplier', s.name, 'items', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id = s.id)) ORDER BY o.name, s.name), '[]'::jsonb)
                    FROM public.suppliers s JOIN public.organisations o ON o.id = s.organisation_id),
      'items_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_unlinked_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_text_differs', (SELECT count(*) FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
                             WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name)),
      'requests_without_lines', (SELECT count(*) FROM public.venue_requests q WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)),
      'request_lines', (SELECT count(*) FROM public.venue_request_lines),
      'mismatches', to_jsonb(_mismatches),
      'notes', to_jsonb(_notes));
    IF NOT _apply THEN RAISE EXCEPTION 'dry run' USING ERRCODE = 'BBDRY'; END IF;
  EXCEPTION WHEN SQLSTATE 'BBDRY' THEN
    NULL; -- the dry run's writes are rolled back; _res keeps the figures
  END;
  RETURN _res;
END $$;

-- ---- 3. The check before the drop ----

-- As 0022, plus: refuses (22023) while any linked item's supplier text, ignoring case and spacing, differs from its supplier's name, naming up to five.
CREATE OR REPLACE FUNCTION public.purchasing_check_supplier_text() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _n int; _examples text;
BEGIN
  SELECT count(*) INTO _n FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '';
  IF _n > 0 THEN
    SELECT string_agg(format('%s at %s ("%s")', x.ingredient, x.venue, x.supplier), '; ') INTO _examples FROM (
      SELECT i.name AS ingredient, v.name AS venue, c.supplier FROM public.venue_ingredient_costs c
      JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id JOIN public.venues v ON v.id = vi.venue_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '' ORDER BY v.name, i.name LIMIT 5) x;
    RAISE EXCEPTION 'Not applied: % venue item(s) have supplier text but no supplier, e.g. %. Run scripts/migrate-purchasing.ts --apply, then retry.', _n, _examples USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO _n FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
  WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name);
  IF _n > 0 THEN
    SELECT string_agg(format('%s at %s (linked to %s, text "%s")', x.ingredient, x.venue, x.linked, x.supplier), '; ') INTO _examples FROM (
      SELECT i.name AS ingredient, v.name AS venue, s.name AS linked, c.supplier FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
      JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id JOIN public.venues v ON v.id = vi.venue_id
      WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name) ORDER BY v.name, i.name LIMIT 5) x;
    RAISE EXCEPTION 'Not applied: % venue item(s) have supplier text that differs from their linked supplier, e.g. %. Choose each one''s supplier again on the Ingredients page (that clears the old text), then retry.', _n, _examples USING ERRCODE = '22023';
  END IF;
END $$;

-- CREATE OR REPLACE keeps every function's grants: update_venue_ingredient for authenticated and service_role (0012); migrate_purchasing and purchasing_check_supplier_text for service_role only (0022).
