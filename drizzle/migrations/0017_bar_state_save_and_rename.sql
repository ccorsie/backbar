-- Purely additive: two Super Admin functions that keep bar_state (recipes, menus, wines) apart from the inventory tables. Follows 0005 and 0012: fixed search_path, execute revoked from PUBLIC and anon, person and role from the session.
--   save_bar_state: the app's only write to bar_state. It never stores ingredients or stock (they live in the inventory tables now), and it keeps the old document's own ingredients and stock keys exactly as they were, so the old code can still be put back and the data move re-run until Plan B1 Task 9 Step 7 removes them.
--   rename_ingredient: renames a shared definition and, for the Six by Nico library that the recipes are written against, the recipe lines, stock wine links, shelf and shopping list entries that use the old name, in one transaction. Returns how many recipes changed.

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

CREATE OR REPLACE FUNCTION public.rename_ingredient(_id uuid, _name text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _old text; _org uuid; _clean text; _doc jsonb; _n integer := 0; _key text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  SELECT i.name, i.organisation_id INTO _old, _org FROM public.ingredients i WHERE i.id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  IF _old = _clean THEN RETURN 0; END IF;
  BEGIN
    UPDATE public.ingredients SET name = _clean, updated_at = now() WHERE id = _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An ingredient with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  -- Substitutes name other definitions in the same organisation.
  UPDATE public.ingredients SET substitutes = array_replace(substitutes, _old, _clean), updated_at = now() WHERE organisation_id = _org AND _old = ANY(substitutes);

  -- Recipes are one shared library written against Six by Nico's names (the admin library). Another organisation's rename leaves them alone.
  IF NOT EXISTS (SELECT 1 FROM public.organisations o WHERE o.id = _org AND o.name = 'Six by Nico') THEN RETURN 0; END IF;
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(_doc -> 'cocktails') = 'array' THEN
    SELECT count(*) INTO _n FROM jsonb_array_elements(_doc -> 'cocktails') c
    WHERE jsonb_typeof(c -> 'ingredients') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(c -> 'ingredients') r WHERE r ->> 'name' = _old);
    _doc := jsonb_set(_doc, '{cocktails}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(c -> 'ingredients') = 'array' THEN jsonb_set(c, '{ingredients}', (
        SELECT coalesce(jsonb_agg(CASE WHEN r ->> 'name' = _old THEN jsonb_set(r, '{name}', to_jsonb(_clean)) ELSE r END ORDER BY ro), '[]'::jsonb)
        FROM jsonb_array_elements(c -> 'ingredients') WITH ORDINALITY AS x(r, ro))) ELSE c END ORDER BY co), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'cocktails') WITH ORDINALITY AS y(c, co)));
  END IF;
  IF jsonb_typeof(_doc -> 'wines') = 'array' THEN
    _doc := jsonb_set(_doc, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN w ->> 'stockItem' = _old THEN jsonb_set(w, '{stockItem}', to_jsonb(_clean)) ELSE w END ORDER BY wo), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'wines') WITH ORDINALITY AS z(w, wo)));
  END IF;
  -- Shelf and shopping list: replace the name, keeping order and dropping a duplicate when the new name was already there.
  FOREACH _key IN ARRAY ARRAY['shelf', 'shopping'] LOOP
    IF jsonb_typeof(_doc -> _key) = 'array' THEN
      _doc := jsonb_set(_doc, ARRAY[_key], (
        SELECT coalesce(jsonb_agg(d.v ORDER BY d.o), '[]'::jsonb) FROM (
          SELECT DISTINCT ON (s.v) s.v, s.o FROM (
            SELECT CASE WHEN e #>> '{}' = _old THEN to_jsonb(_clean) ELSE e END AS v, o FROM jsonb_array_elements(_doc -> _key) WITH ORDINALITY AS q(e, o)
          ) s ORDER BY s.v, s.o
        ) d));
    END IF;
  END LOOP;
  UPDATE public.bar_state SET data = _doc, updated_at = now() WHERE id = 1;
  RETURN _n;
END $$;

REVOKE EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text) TO authenticated, service_role;
