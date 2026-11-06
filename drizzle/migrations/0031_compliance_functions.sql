-- Compliance (Spec C) write functions: the only way into the tables of 0030. Security definer; the person, role and venue come from the session
-- (compliance_can, compliance_head_office), never from an argument. Plain 22023 messages for bad input, 42501 for not allowed (a missing row and a
-- forbidden one look the same). "Today" is the Europe/London date. Idempotent: CREATE OR REPLACE only.

-- A whole check's fields, cleaned: name (spaces collapsed, 1 to 200), how_to (1000), kind tick|reading; a reading's unit (20) and min/max (at least one, min <= max);
-- schedule daily|weekly|monthly|every_n_days with weekday 0-6, day_of_month 1-31 or every_n 1-365 as it needs (the others cleared); start_date when _with_start.
-- A tick's unit and range are cleared. Unknown keys and wrong types are refused (inventory_check_fields).
CREATE OR REPLACE FUNCTION public.compliance_clean_check(_f jsonb, _with_start boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public
AS $$
DECLARE _name text; _how text; _kind text; _unit text; _min numeric; _max numeric; _sched text; _wd numeric; _dom numeric; _n numeric; _start date;
BEGIN
  PERFORM public.inventory_check_fields(_f, ARRAY['min', 'max', 'weekday', 'day_of_month', 'every_n'], ARRAY['name', 'how_to', 'kind', 'unit', 'schedule', 'start_date']);
  _name := btrim(regexp_replace(coalesce(_f ->> 'name', ''), '\s+', ' ', 'g'));
  IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  _how := nullif(btrim(coalesce(_f ->> 'how_to', '')), '');
  IF length(_how) > 1000 THEN RAISE EXCEPTION 'How to must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _kind := _f ->> 'kind';
  IF _kind IS NULL OR _kind NOT IN ('tick', 'reading') THEN RAISE EXCEPTION 'Choose tick or reading' USING ERRCODE = '22023'; END IF;
  IF _kind = 'reading' THEN
    _unit := nullif(btrim(coalesce(_f ->> 'unit', '')), '');
    IF length(_unit) > 20 THEN RAISE EXCEPTION 'Unit must be 20 characters or fewer' USING ERRCODE = '22023'; END IF;
    _min := (_f ->> 'min')::numeric;
    _max := (_f ->> 'max')::numeric;
    IF _min IS NULL AND _max IS NULL THEN RAISE EXCEPTION 'A reading needs a minimum, a maximum or both' USING ERRCODE = '22023'; END IF;
    IF _min > _max THEN RAISE EXCEPTION 'The minimum can''t be above the maximum' USING ERRCODE = '22023'; END IF;
  END IF;
  _sched := _f ->> 'schedule';
  IF _sched IS NULL OR _sched NOT IN ('daily', 'weekly', 'monthly', 'every_n_days') THEN RAISE EXCEPTION 'Choose a schedule' USING ERRCODE = '22023'; END IF;
  IF _sched = 'weekly' THEN
    _wd := (_f ->> 'weekday')::numeric;
    IF _wd IS NULL OR _wd <> trunc(_wd) OR _wd < 0 OR _wd > 6 THEN RAISE EXCEPTION 'Choose a day of the week' USING ERRCODE = '22023'; END IF;
  ELSIF _sched = 'monthly' THEN
    _dom := (_f ->> 'day_of_month')::numeric;
    IF _dom IS NULL OR _dom <> trunc(_dom) OR _dom < 1 OR _dom > 31 THEN RAISE EXCEPTION 'Day of the month must be 1 to 31' USING ERRCODE = '22023'; END IF;
  ELSIF _sched = 'every_n_days' THEN
    _n := (_f ->> 'every_n')::numeric;
    IF _n IS NULL OR _n <> trunc(_n) OR _n < 1 OR _n > 365 THEN RAISE EXCEPTION 'Every how many days must be 1 to 365' USING ERRCODE = '22023'; END IF;
  END IF;
  IF _with_start THEN
    BEGIN
      _start := (_f ->> 'start_date')::date;
    EXCEPTION WHEN others THEN _start := NULL;
    END;
    IF _start IS NULL OR to_char(_start, 'YYYY-MM-DD') <> (_f ->> 'start_date') THEN RAISE EXCEPTION 'Choose a start date' USING ERRCODE = '22023'; END IF;
  END IF;
  RETURN jsonb_build_object('name', _name, 'how_to', _how, 'kind', _kind, 'unit', _unit, 'min', _min, 'max', _max, 'schedule', _sched,
    'weekday', _wd, 'day_of_month', _dom, 'every_n', _n, 'start_date', _start);
END $$;

CREATE OR REPLACE FUNCTION public.compliance_today() RETURNS date
LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Europe/London')::date $$;

-- ---- Checks ----

-- A null _id adds a check at _venue; otherwise edits it (_venue, if given, must be its venue). Venue Manager or Supervisor at their own venue, head office at any.
-- An edit sends only the fields it changes; the result is validated whole. An archived check must be restored first; a check with entries keeps its kind. Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_check(_id uuid, _venue uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks; _f jsonb;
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
      IF _f ->> 'kind' <> _row.kind AND EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.check_id = _id) THEN
        RAISE EXCEPTION 'A check with history can''t change between tick and reading' USING ERRCODE = '22023';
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

-- Archive (true) or restore (false). Same people as save. History stays; a restore is refused while another active check has the name.
CREATE OR REPLACE FUNCTION public.archive_compliance_check(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.compliance_checks WHERE id = _id FOR UPDATE;
  IF _venue IS NULL OR NOT public.compliance_can(_venue, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  BEGIN
    UPDATE public.compliance_checks SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
END $$;

-- Every venue role at its own venue, head office at any. Records one entry for today's period (or, with _corrects, for the corrected entry's period) and returns its id.
-- A tick takes no reading; a reading must be finite and needs a note when out of range (the result is the database's, compliance_entries_result).
-- A photo must already be uploaded to compliance-photos under the check's venue. Entries are never changed: a mistake is put right with a correction.
CREATE OR REPLACE FUNCTION public.complete_compliance_check(_check uuid, _reading numeric, _note text, _photo_path text, _corrects uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  -- FOR SHARE: the check can't be archived or edited until this entry commits.
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This check is archived' USING ERRCODE = '22023'; END IF;
  IF _corrects IS NOT NULL THEN
    SELECT e.period_start INTO _period FROM public.compliance_entries e WHERE e.id = _corrects AND e.check_id = _check;
    IF NOT FOUND THEN RAISE EXCEPTION 'That entry isn''t one of this check''s' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _today < _c.start_date THEN RAISE EXCEPTION 'This check starts on %', to_char(_c.start_date, 'FMDD Mon YYYY') USING ERRCODE = '22023'; END IF;
    _period := public.compliance_period_start(_c.schedule, _c.weekday, _c.every_n, _c.start_date, _today);
  END IF;
  _note := nullif(btrim(coalesce(_note, '')), '');
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  IF _c.kind = 'tick' THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    IF NOT (_reading > '-Infinity'::numeric AND _reading < 'Infinity'::numeric) THEN RAISE EXCEPTION 'The reading must be a finite number' USING ERRCODE = '22023'; END IF;
    IF _note IS NULL AND ((_c.min_value IS NOT NULL AND _reading < _c.min_value) OR (_c.max_value IS NOT NULL AND _reading > _c.max_value)) THEN
      RAISE EXCEPTION 'That''s out of range. Add a note saying what you did' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF _photo_path IS NOT NULL THEN
    IF public.compliance_path_venue(_photo_path) IS DISTINCT FROM _c.venue_id
      OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'compliance-photos' AND o.name = _photo_path) THEN
      RAISE EXCEPTION 'That photo isn''t uploaded for this venue' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.compliance_entries (check_id, venue_id, done_by, done_by_email, period_start, reading, result, note, photo_path, corrects_entry_id)
  VALUES (_check, _c.venue_id, auth.uid(), public.inventory_email(), _period, _reading, 'ok', _note, _photo_path, _corrects)
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- ---- Brand templates: head office only ----

-- A null _id creates a template in _org; otherwise renames it (_org, if given, must be its organisation). Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_template(_id uuid, _org uuid, _name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _row_org uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such brand' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.compliance_templates (organisation_id, name) VALUES (_org, _clean) RETURNING id INTO _id;
    ELSE
      SELECT organisation_id INTO _row_org FROM public.compliance_templates WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row_org THEN RAISE EXCEPTION 'A template cannot move to another brand' USING ERRCODE = '22023'; END IF;
      UPDATE public.compliance_templates SET name = _clean, updated_at = now() WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A template with this name already exists for this brand' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Deletes a template and its checks. Checks already added to venues stay, unlinked.
CREATE OR REPLACE FUNCTION public.delete_compliance_template(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  DELETE FROM public.compliance_templates WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
END $$;

-- A null _id adds a check to _template; otherwise edits it (whole fields, as save_compliance_check, with no start date). Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_template_check(_id uuid, _template uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _f jsonb; _row_template uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  _f := public.compliance_clean_check(_fields, false);
  BEGIN
    IF _id IS NULL THEN
      IF _template IS NULL OR NOT EXISTS (SELECT 1 FROM public.compliance_templates WHERE id = _template) THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.compliance_template_checks (template_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n)
      VALUES (_template, _f ->> 'name', _f ->> 'how_to', _f ->> 'kind', _f ->> 'unit', (_f ->> 'min')::numeric, (_f ->> 'max')::numeric, _f ->> 'schedule',
        (_f ->> 'weekday')::smallint, (_f ->> 'day_of_month')::smallint, (_f ->> 'every_n')::smallint)
      RETURNING id INTO _id;
    ELSE
      SELECT template_id INTO _row_template FROM public.compliance_template_checks WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such template check' USING ERRCODE = '22023'; END IF;
      IF _template IS NOT NULL AND _template <> _row_template THEN RAISE EXCEPTION 'A check cannot move to another template' USING ERRCODE = '22023'; END IF;
      UPDATE public.compliance_template_checks SET name = _f ->> 'name', how_to = _f ->> 'how_to', kind = _f ->> 'kind', unit = _f ->> 'unit', min_value = (_f ->> 'min')::numeric, max_value = (_f ->> 'max')::numeric,
        schedule = _f ->> 'schedule', weekday = (_f ->> 'weekday')::smallint, day_of_month = (_f ->> 'day_of_month')::smallint, every_n = (_f ->> 'every_n')::smallint, updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This template already has a check with this name' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.delete_compliance_template_check(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  DELETE FROM public.compliance_template_checks WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template check' USING ERRCODE = '22023'; END IF;
END $$;

-- Copies a template's checks onto venues of the template's brand, starting today. A name already active at a venue (ignoring case and spacing) is skipped.
-- Returns one object per venue, in the order sent (each venue once): {venue_id, venue_name, added, skipped: [names]}.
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
  -- All or nothing: every venue must be a live venue of the template's brand before anything is added.
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _org) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) GROUP BY u.id ORDER BY min(u.n) LOOP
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
        _skipped := _skipped || _t.name; -- added by someone else meanwhile
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Internal helpers are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_clean_check(jsonb, boolean), public.compliance_today() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.save_compliance_check(uuid, uuid, jsonb), public.archive_compliance_check(uuid, boolean), public.complete_compliance_check(uuid, numeric, text, text, uuid),
  public.save_compliance_template(uuid, uuid, text), public.delete_compliance_template(uuid), public.save_compliance_template_check(uuid, uuid, jsonb), public.delete_compliance_template_check(uuid),
  public.add_template_to_venues(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_compliance_check(uuid, uuid, jsonb), public.archive_compliance_check(uuid, boolean), public.complete_compliance_check(uuid, numeric, text, text, uuid),
  public.save_compliance_template(uuid, uuid, text), public.delete_compliance_template(uuid), public.save_compliance_template_check(uuid, uuid, jsonb), public.delete_compliance_template_check(uuid),
  public.add_template_to_venues(uuid, uuid[]) TO authenticated, service_role;
