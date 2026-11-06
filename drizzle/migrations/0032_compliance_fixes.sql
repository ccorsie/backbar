-- Compliance review fixes (after 0030 and 0031). Idempotent: CREATE OR REPLACE, DROP POLICY IF EXISTS + CREATE; grants kept.
-- 1. save_compliance_check: once a check has entries its schedule and start date can't change (its periods would move under its history); archive it and add a new one.
-- 2. archive_compliance_check: a restore starts the check from today (never earlier than its own start), so it isn't overdue for the time it was archived.
-- 3. add_template_to_venues: inactive venues of the brand are skipped (left out of the result); deleted or other brands' venues are still refused as a whole.
-- 4. Photos: the person who uploaded a photo may delete it while no entry uses it, so a photo whose entry the database refused doesn't linger. A photo on an entry stays for good.

CREATE OR REPLACE FUNCTION public.save_compliance_check(_id uuid, _venue uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks; _f jsonb; _history boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  BEGIN
    IF _id IS NULL THEN
      IF NOT public.compliance_can(_venue, true) THEN PERFORM public.inventory_deny(); END IF;
      _f := public.compliance_clean_check(_fields, true);
      INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, created_by, created_by_email)
      VALUES (_venue, _f ->> 'name', _f ->> 'how_to', _f ->> 'kind', _f ->> 'unit', (_f ->> 'min')::numeric, (_f ->> 'max')::numeric, _f ->> 'schedule',
        (_f ->> 'weekday')::smallint, (_f ->> 'day_of_month')::smallint, (_f ->> 'every_n')::smallint, (_f ->> 'start_date')::date, auth.uid(), public.inventory_email())
      RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.compliance_checks WHERE id = _id FOR UPDATE;
      IF NOT FOUND OR NOT public.compliance_can(_row.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
      IF _venue IS NOT NULL AND _venue <> _row.venue_id THEN RAISE EXCEPTION 'A check cannot move to another venue' USING ERRCODE = '22023'; END IF;
      IF _row.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this check before editing it' USING ERRCODE = '22023'; END IF;
      IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
      _f := public.compliance_clean_check(jsonb_build_object('name', _row.name, 'how_to', _row.how_to, 'kind', _row.kind, 'unit', _row.unit, 'min', _row.min_value, 'max', _row.max_value,
        'schedule', _row.schedule, 'weekday', _row.weekday, 'day_of_month', _row.day_of_month, 'every_n', _row.every_n, 'start_date', to_char(_row.start_date, 'YYYY-MM-DD')) || _fields, true);
      _history := EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.check_id = _id);
      IF _history AND _f ->> 'kind' <> _row.kind THEN
        RAISE EXCEPTION 'A check with history can''t change between tick and reading' USING ERRCODE = '22023';
      END IF;
      IF _history AND (_f ->> 'schedule' IS DISTINCT FROM _row.schedule OR (_f ->> 'weekday')::smallint IS DISTINCT FROM _row.weekday
        OR (_f ->> 'day_of_month')::smallint IS DISTINCT FROM _row.day_of_month OR (_f ->> 'every_n')::smallint IS DISTINCT FROM _row.every_n
        OR (_f ->> 'start_date')::date IS DISTINCT FROM _row.start_date) THEN
        RAISE EXCEPTION 'This check has history, so its schedule and start date can''t change. Archive it and add a new one' USING ERRCODE = '22023';
      END IF;
      UPDATE public.compliance_checks SET name = _f ->> 'name', how_to = _f ->> 'how_to', kind = _f ->> 'kind', unit = _f ->> 'unit', min_value = (_f ->> 'min')::numeric, max_value = (_f ->> 'max')::numeric,
        schedule = _f ->> 'schedule', weekday = (_f ->> 'weekday')::smallint, day_of_month = (_f ->> 'day_of_month')::smallint, every_n = (_f ->> 'every_n')::smallint,
        start_date = (_f ->> 'start_date')::date, updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.archive_compliance_check(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.compliance_checks WHERE id = _id FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_row.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  BEGIN
    IF _archived THEN
      UPDATE public.compliance_checks SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE id = _id;
    ELSIF _row.archived_at IS NOT NULL THEN
      UPDATE public.compliance_checks SET archived_at = NULL, start_date = greatest(start_date, public.compliance_today()), updated_at = now() WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
END $$;

CREATE OR REPLACE FUNCTION public.add_template_to_venues(_template uuid, _venues uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid; _v uuid; _vname text; _t public.compliance_template_checks; _added int; _skipped text[]; _out jsonb := '[]'::jsonb; _today date := public.compliance_today();
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  SELECT organisation_id INTO _org FROM public.compliance_templates WHERE id = _template FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
  IF _venues IS NULL OR cardinality(_venues) = 0 THEN RAISE EXCEPTION 'Choose at least one venue' USING ERRCODE = '22023'; END IF;
  IF cardinality(_venues) > 500 THEN RAISE EXCEPTION 'Choose 500 venues or fewer' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _org) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  -- Inactive venues are skipped: nobody works there to do the checks.
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) JOIN public.venues v ON v.id = u.id AND v.active GROUP BY u.id ORDER BY min(u.n) LOOP
    SELECT name INTO _vname FROM public.venues WHERE id = _v FOR SHARE;
    _added := 0; _skipped := '{}';
    FOR _t IN SELECT * FROM public.compliance_template_checks WHERE template_id = _template ORDER BY name, id LOOP
      IF EXISTS (SELECT 1 FROM public.compliance_checks c WHERE c.venue_id = _v AND c.archived_at IS NULL AND public.inventory_norm_name(c.name) = public.inventory_norm_name(_t.name)) THEN
        _skipped := _skipped || _t.name;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, template_check_id, created_by, created_by_email)
        VALUES (_v, _t.name, _t.how_to, _t.kind, _t.unit, _t.min_value, _t.max_value, _t.schedule, _t.weekday, _t.day_of_month, _t.every_n, _today, _t.id, auth.uid(), public.inventory_email());
        _added := _added + 1;
      EXCEPTION WHEN unique_violation THEN
        _skipped := _skipped || _t.name;
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Is a stored photo on any entry? Definer, so the storage policy sees every entry whatever the caller may read.
CREATE OR REPLACE FUNCTION public.compliance_photo_in_use(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.photo_path = _name) $$;
REVOKE EXECUTE ON FUNCTION public.compliance_photo_in_use(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_photo_in_use(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Delete own unused compliance photos" ON storage.objects;
CREATE POLICY "Delete own unused compliance photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'compliance-photos' AND owner_id = (SELECT auth.uid()::text) AND NOT public.compliance_photo_in_use(name));
