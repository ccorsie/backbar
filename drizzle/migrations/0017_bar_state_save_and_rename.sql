-- Super Admin functions that keep bar_state (recipes, menus, wines) apart from the inventory tables. Follows 0005 and 0012: fixed search_path, execute revoked from PUBLIC and anon, person and role from the session.
--   save_bar_state: the app's only write to bar_state. It never stores ingredients or stock (they live in the inventory tables now), and it keeps the old document's own ingredients and stock keys exactly as they were, so the old code can still be put back and the data move re-run until Plan B1 Task 9 Step 7 removes them.
--   rename_ingredient: renames a shared definition, the same-named definition in every other organisation (recipes are one shared library linked by name), and every recipe line, stock wine link, shelf and shopping entry using the old name, in one transaction. Returns how many recipes changed.
--   rename_ingredient_impact: the organisations a rename would change, for the confirm dialog.
--   update_ingredient (replaces 0012's): no longer accepts name, so a rename can only go through rename_ingredient.

CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.bar_state AS b (id, data, updated_at) VALUES (1, _data - 'ingredients' - 'stock' - 'venueStock', now())
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data || (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(b.data) e WHERE e.key IN ('ingredients', 'stock')),
    updated_at = now();
END $$;

-- Organisations holding a definition whose name matches this one's (ignoring case and spacing), this one's included, sorted by name.
CREATE OR REPLACE FUNCTION public.rename_ingredient_impact(_id uuid) RETURNS TABLE (organisation text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _old text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT i.name INTO _old FROM public.ingredients i WHERE i.id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT DISTINCT o.name FROM public.ingredients i JOIN public.organisations o ON o.id = i.organisation_id
    WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY o.name;
END $$;

CREATE OR REPLACE FUNCTION public.rename_ingredient(_id uuid, _name text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _old text; _clean text; _doc jsonb; _n integer := 0; _key text; _d record; _clash text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _old FROM public.ingredients i WHERE i.id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  IF _old = _clean THEN RETURN 0; END IF;
  -- Every organisation's definition with the old name (ignoring case and spacing), locked in id order so two renames can't deadlock.
  PERFORM 1 FROM public.ingredients i WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY i.id FOR UPDATE;
  -- Refuse the whole rename if the new name is already another definition in any organisation involved.
  SELECT o.name INTO _clash FROM public.ingredients i JOIN public.organisations o ON o.id = i.organisation_id
  WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean) AND public.inventory_norm_name(i.name) <> public.inventory_norm_name(_old)
    AND i.organisation_id IN (SELECT m.organisation_id FROM public.ingredients m WHERE public.inventory_norm_name(m.name) = public.inventory_norm_name(_old))
  ORDER BY o.name LIMIT 1;
  IF _clash IS NOT NULL THEN RAISE EXCEPTION 'An ingredient named % already exists in %', _clean, _clash USING ERRCODE = '22023'; END IF;
  FOR _d IN SELECT i.id, i.name, i.organisation_id FROM public.ingredients i WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY i.id LOOP
    BEGIN
      UPDATE public.ingredients SET name = _clean, updated_at = now() WHERE id = _d.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'An ingredient named % already exists in %', _clean, (SELECT o.name FROM public.organisations o WHERE o.id = _d.organisation_id) USING ERRCODE = '22023';
    END;
    -- Substitutes name other definitions in the same organisation, by that organisation's spelling.
    UPDATE public.ingredients SET substitutes = array_replace(substitutes, _d.name, _clean), updated_at = now() WHERE organisation_id = _d.organisation_id AND _d.name = ANY(substitutes);
  END LOOP;

  -- Recipes, stock wine links, shelf and shopping list: every entry whose name matches the old one (ignoring case and spacing) takes the new name.
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(_doc -> 'cocktails') = 'array' THEN
    SELECT count(*) INTO _n FROM jsonb_array_elements(_doc -> 'cocktails') c
    WHERE jsonb_typeof(c -> 'ingredients') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(c -> 'ingredients') r WHERE public.inventory_norm_name(r ->> 'name') = public.inventory_norm_name(_old));
    _doc := jsonb_set(_doc, '{cocktails}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(c -> 'ingredients') = 'array' THEN jsonb_set(c, '{ingredients}', (
        SELECT coalesce(jsonb_agg(CASE WHEN public.inventory_norm_name(r ->> 'name') = public.inventory_norm_name(_old) THEN jsonb_set(r, '{name}', to_jsonb(_clean)) ELSE r END ORDER BY ro), '[]'::jsonb)
        FROM jsonb_array_elements(c -> 'ingredients') WITH ORDINALITY AS x(r, ro))) ELSE c END ORDER BY co), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'cocktails') WITH ORDINALITY AS y(c, co)));
  END IF;
  IF jsonb_typeof(_doc -> 'wines') = 'array' THEN
    _doc := jsonb_set(_doc, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN public.inventory_norm_name(w ->> 'stockItem') = public.inventory_norm_name(_old) THEN jsonb_set(w, '{stockItem}', to_jsonb(_clean)) ELSE w END ORDER BY wo), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'wines') WITH ORDINALITY AS z(w, wo)));
  END IF;
  -- Shelf and shopping list: replace the name, keeping order and dropping a duplicate when the new name was already there.
  FOREACH _key IN ARRAY ARRAY['shelf', 'shopping'] LOOP
    IF jsonb_typeof(_doc -> _key) = 'array' THEN
      _doc := jsonb_set(_doc, ARRAY[_key], (
        SELECT coalesce(jsonb_agg(d.v ORDER BY d.o), '[]'::jsonb) FROM (
          SELECT DISTINCT ON (s.v) s.v, s.o FROM (
            SELECT CASE WHEN public.inventory_norm_name(e #>> '{}') = public.inventory_norm_name(_old) THEN to_jsonb(_clean) ELSE e END AS v, o FROM jsonb_array_elements(_doc -> _key) WITH ORDINALITY AS q(e, o)
          ) s ORDER BY s.v, s.o
        ) d));
    END IF;
  END LOOP;
  UPDATE public.bar_state SET data = _doc, updated_at = now() WHERE id = 1;
  RETURN _n;
END $$;

-- Super Admin only: the shared definition. Fields: category, abv, substitutes, bottle_ml, and reference_price (cost table). Not name: see rename_ingredient.
CREATE OR REPLACE FUNCTION public.update_ingredient(_id uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY['abv', 'bottle_ml', 'reference_price'], ARRAY['category'], ARRAY['substitutes']);
  PERFORM 1 FROM public.ingredients WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET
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

REVOKE EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text), public.rename_ingredient_impact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text), public.rename_ingredient_impact(uuid) TO authenticated, service_role;
