-- User Admin (head office, no venue): edits recipes, wines, menus, collections and their photos in bar_state, without ever seeing or changing a price, and the
-- recipe editor adds new ingredient names to the Six by Nico library as definitions only (no price). Follows 0027, which adds the enum value.
-- Staff changes need nothing here: they go through the app server (service role) after checkStaffChange. Every other rule is unchanged: has_venue_role, my_role,
-- my_venue_id and the stock, cost, purchasing, request and venue-write policies don't know user_admin, so it gets nothing there.
-- Idempotent: functions are CREATE OR REPLACE, policies DROP POLICY IF EXISTS + CREATE. The role is matched as text ('user_admin'), never as an enum literal,
-- so this also runs in the same transaction as 0027 (a new enum value can't be used before it is committed).
--
-- bar_state itself gets no read policy for User Admin: the stored document holds wine prices and the price list. They read it through bar_state_for_editing,
-- which leaves those out, and save_bar_state keeps the stored ones whatever a User Admin sends.

CREATE OR REPLACE FUNCTION public.is_user_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role::text = 'user_admin') $$;

-- The recipe library's organisation, found by name as the app does (LIBRARY_ORGANISATION).
CREATE OR REPLACE FUNCTION public.library_org_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT o.id FROM public.organisations o WHERE o.name = 'Six by Nico' $$;

-- ---- bar_state: read without prices, save keeping the stored prices ----

-- Super Admin: the document as stored (less any old ingredients and stock). User Admin: the same with every wine's price null and the price list empty.
CREATE OR REPLACE FUNCTION public.bar_state_for_editing() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _doc jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1;
  IF _doc IS NULL OR jsonb_typeof(_doc) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  _doc := _doc - 'ingredients' - 'stock' - 'venueStock';
  IF _admin THEN RETURN _doc; END IF;
  _doc := _doc || '{"menu": []}'::jsonb;
  IF jsonb_typeof(_doc -> 'wines') = 'array' THEN
    _doc := jsonb_set(_doc, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || '{"price": null}'::jsonb ELSE w END ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'wines') WITH ORDINALITY AS q(w, n)));
  END IF;
  RETURN _doc;
END $$;

-- As 0017, plus User Admin. For a User Admin the price list is always the stored one, and each wine keeps the stored price of the wine with the same id
-- (a new wine has none until the Super Admin sets one), so prices can't be changed or wiped by a document read without them.
CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _old jsonb; _old_wines jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  IF NOT _admin THEN
    SELECT b.data INTO _old FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
    _old := CASE WHEN jsonb_typeof(_old) = 'object' THEN _old ELSE '{}'::jsonb END;
    _data := _data - 'menu';
    IF _old ? 'menu' THEN _data := _data || jsonb_build_object('menu', _old -> 'menu'); END IF;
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

-- ---- The recipe editor's library path: names only ----

-- As 0015, plus User Admin: only in the library organisation and never with a reference price.
CREATE OR REPLACE FUNCTION public.add_ingredient_definition(_org uuid, _name text, _category text DEFAULT NULL, _abv numeric DEFAULT NULL, _bottle_ml numeric DEFAULT NULL, _reference_price numeric DEFAULT NULL, _substitutes text[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    IF NOT public.is_user_admin() OR _org IS DISTINCT FROM public.library_org_id() OR _reference_price IS NOT NULL THEN PERFORM public.inventory_deny(); END IF;
  END IF;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, NULL, NULL, NULL);
  IF _abv IS NOT NULL AND NOT (_abv >= 0 AND _abv <= 100) THEN RAISE EXCEPTION 'ABV must be between 0 and 100' USING ERRCODE = '22023'; END IF;
  IF _bottle_ml IS NOT NULL AND NOT (_bottle_ml >= 0 AND _bottle_ml < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Bottle size must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reference_price IS NOT NULL AND NOT (_reference_price >= 0 AND _reference_price < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Price must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.ingredients (organisation_id, name, category, abv, bottle_ml, substitutes) VALUES (_org, _clean, _category, _abv, _bottle_ml, coalesce(_substitutes, '{}')) RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An ingredient with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  IF _reference_price IS NOT NULL THEN INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, _reference_price); END IF;
  RETURN _id;
END $$;

-- ---- Reads: the library's definitions (never its prices: ingredient_costs is unchanged) and the venue list for the Accounts page ----

DROP POLICY IF EXISTS "Admins and members read organisation" ON public.organisations;
CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR id = (SELECT public.my_org_id()) OR ((SELECT public.is_user_admin()) AND id = (SELECT public.library_org_id())));

DROP POLICY IF EXISTS "Read own organisation ingredients" ON public.ingredients;
CREATE POLICY "Read own organisation ingredients" ON public.ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin'))
    OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[]))
    OR ((SELECT public.is_user_admin()) AND organisation_id = (SELECT public.library_org_id())));

DROP POLICY IF EXISTS "User admins read venues" ON public.venues;
CREATE POLICY "User admins read venues" ON public.venues FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Photos in the private cocktail-images bucket (as 0003 and 0004, plus User Admin) ----

DROP POLICY IF EXISTS "Admins read cocktail images" ON storage.objects;
CREATE POLICY "Admins read cocktail images" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins upload cocktail images" ON storage.objects;
CREATE POLICY "Admins upload cocktail images" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins update cocktail images" ON storage.objects;
CREATE POLICY "Admins update cocktail images" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins delete cocktail images" ON storage.objects;
CREATE POLICY "Admins delete cocktail images" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps save_bar_state's and add_ingredient_definition's grants.
REVOKE EXECUTE ON FUNCTION public.is_user_admin(), public.library_org_id(), public.bar_state_for_editing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_admin(), public.library_org_id(), public.bar_state_for_editing() TO authenticated, service_role;
