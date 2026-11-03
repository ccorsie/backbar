-- Purely additive: two more write paths into the inventory tables, following 0012 and 0013 (person and role from the session via auth.uid and has_venue_role, never from an argument).
--   add_venue_ingredient_direct: Venue Manager and Supervisor at their venue, and Super Admin at any venue, add an item with no request. The quantity may be null (Not counted) or zero or more. Returns the new venue_ingredients id.
--   add_ingredient_definition: Super Admin only, for the recipe editor. Creates only the shared definition in an organisation, held by no venue. Returns the new ingredients id.

CREATE OR REPLACE FUNCTION public.add_venue_ingredient_direct(_venue uuid, _name text, _category text DEFAULT NULL, _product text DEFAULT NULL, _unit text DEFAULT NULL, _note text DEFAULT NULL, _quantity numeric DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _email text; _clean text; _org uuid; _ing uuid; _held public.venue_ingredients; _vid uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  -- null = Not counted; zero = Out of stock.
  IF _quantity IS NOT NULL AND NOT (_quantity >= 0 AND _quantity < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, _product, _unit, _note);
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
  BEGIN
    -- Link to the organisation's shared definition when the name exists; otherwise create it (with no reference price).
    SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category) VALUES (_org, _clean, _category) ON CONFLICT DO NOTHING RETURNING id INTO _ing;
      IF _ing IS NULL THEN
        SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      END IF;
    END IF;
    SELECT * INTO _held FROM public.venue_ingredients WHERE venue_id = _venue AND ingredient_id = _ing FOR UPDATE;
    IF FOUND THEN
      IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; restore it instead' USING ERRCODE = '22023'; END IF;
      RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, unit, qty, counted_at)
    VALUES (_venue, _ing, _product, _unit, _quantity, CASE WHEN _quantity IS NULL THEN NULL ELSE now() END) RETURNING id INTO _vid;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
  END;
  PERFORM public.inventory_log(_vid, _venue, NULL, _quantity, 'added', 'Added by ' || _email || coalesce('; ' || nullif(btrim(_note), ''), ''));
  RETURN _vid;
END $$;

CREATE OR REPLACE FUNCTION public.add_ingredient_definition(_org uuid, _name text, _category text DEFAULT NULL, _abv numeric DEFAULT NULL, _bottle_ml numeric DEFAULT NULL, _reference_price numeric DEFAULT NULL, _substitutes text[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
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

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.add_venue_ingredient_direct(uuid, text, text, text, text, text, numeric), public.add_ingredient_definition(uuid, text, text, numeric, numeric, numeric, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_venue_ingredient_direct(uuid, text, text, text, text, text, numeric), public.add_ingredient_definition(uuid, text, text, numeric, numeric, numeric, text[]) TO authenticated, service_role;
