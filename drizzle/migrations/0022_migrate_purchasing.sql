-- Purchasing (Plan B2, Task 4): the data move, called by scripts/migrate-purchasing.ts. Purely additive apart from submit_venue_request, which now shares its item matching with the move.
-- migrate_purchasing (service role only) does everything in one transaction: one supplier per distinct non-blank supplier text per organisation (ignoring case and spacing, as the
-- suppliers' unique name), every item with text linked to it, and request lines for requests saved before 0021. It is re-runnable: a second run finds nothing left to do.
-- 0023_drop_supplier_text (kept out of the journal, applied by hand last) runs purchasing_check_supplier_text before removing the text column.

-- The venue's active item with this name, ignoring case and spacing, or null. Shared by submit_venue_request and the move, so old and new requests link the same way.
CREATE OR REPLACE FUNCTION public.purchasing_match_item(_venue uuid, _name text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT vi.id FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id
  WHERE _name IS NOT NULL AND vi.venue_id = _venue AND vi.removed_at IS NULL AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_name)
  LIMIT 1
$$;

-- As 0021, with the item lookup moved into purchasing_match_item.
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
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_venue, _items_for[_i]), _qtys[_i]);
  END LOOP;
  RETURN _id;
END $$;

-- _apply false is a dry run: the same work is done inside a block that is then rolled back, so the plan and the real run report exactly the same figures and nothing is written.
-- Returns { apply, suppliers_added, items_linked, requests_lined, request_lines_added } for this run, then what the tables hold afterwards (for a dry run, would hold):
-- suppliers (organisation, supplier, items linked to it), items_with_text, items_unlinked_with_text, requests_without_lines, request_lines, and mismatches (plain sentences).
-- Suppliers: one per organisation and distinct supplier text, named with the text's most common spelling (spacing tidied); an existing supplier of that name (archived or not) is reused.
-- Only unlinked items are touched; an item already linked keeps its link whatever its text says. Blank text stays unlinked. Removed items are linked too (0023 needs every texted item linked).
-- Request lines: only for requests with items and no lines yet. Each item becomes one line as submit_venue_request makes it: kind, trimmed name, quantity, and the venue's active item
-- matched by name (an ingredient by its own name, a wine by its bar_state stockItem, found by wine id; cocktails never link). Lines of submitted and in-progress requests are pending;
-- lines of fulfilled and cancelled requests are rejected, "Closed before purchasing", so they never reach a queue or an order. Requests themselves are never changed. A request with any
-- item that can't make a valid line is left without lines and reported, never half moved.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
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
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, status, reason, reviewer_email, reviewed_at, created_at)
        VALUES (r.id, r.venue_id, _e ->> 'kind', btrim(_e ->> 'name'),
          public.purchasing_match_item(r.venue_id, CASE _e ->> 'kind'
            WHEN 'ingredient' THEN _e ->> 'name'
            WHEN 'wine' THEN (SELECT w ->> 'stockItem' FROM jsonb_array_elements(_wines) w WHERE jsonb_typeof(w) = 'object' AND w ->> 'id' = _e ->> 'id' LIMIT 1)
          END),
          (_e ->> 'qty')::numeric, _status,
          CASE WHEN _status = 'rejected' THEN 'Closed before purchasing' END,
          CASE WHEN _status = 'rejected' THEN 'system' END,
          CASE WHEN _status = 'rejected' THEN now() END,
          r.created_at);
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

-- Refuses (22023) while any venue item has supplier text but no supplier, naming up to five; 0023 calls it before dropping the text column.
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
END $$;

-- Follow 0005: fixed search_path above. The move and its check are service role only; the matching helper isn't callable by clients. CREATE OR REPLACE keeps submit_venue_request's grants.
REVOKE EXECUTE ON FUNCTION public.purchasing_match_item(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.migrate_purchasing(boolean), public.purchasing_check_supplier_text() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.migrate_purchasing(boolean), public.purchasing_check_supplier_text() TO service_role;
