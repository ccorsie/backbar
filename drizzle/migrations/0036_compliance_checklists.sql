-- Compliance checklists (8 Nov 2026): a venue's list of ordinary compliance checks in sections (the Bar Opening Checklist), recorded one day at a time as a
-- submission that staff sign and a manager signs off, plus weekly tasks tracked on their own. Builds on 0030 to 0033: list items are compliance_checks and
-- each tick or reading is a compliance_entries row, so the append-only log, the database's own ok/failed result and compliance_can's venue rule all apply.
-- A brand template can be a checklist; adding it to a venue makes the venue's list and copies its items. Additive and idempotent: IF NOT EXISTS,
-- CREATE OR REPLACE, DROP ... IF EXISTS + CREATE. The role is matched as text, as 0028.
--
-- Rules:
-- * List items are daily (the day's checklist) or weekly ending Sunday (Monday-to-Sunday tasks, never in a daily submission). optional_weekdays (0 = Sunday)
--   are days a daily item isn't required but may still be ticked.
-- * A daily item's entries belong to that day's submission (one per list per London date, made by the first entry). A reading needs initials. An untick is
--   an entry with cleared = true. An out-of-range reading on a checklist is recorded and flagged; it doesn't need a note.
-- * Staff sign today's submission (any venue role who may complete checks), writing any shortages or issues. A Venue Manager, Supervisor or head office then
--   signs it off (never the person who signed it as staff). At sign-off the database works out completed and has_issues (checklist_summary) and stores them;
--   from then on the submission and its entries can't change, whoever asks (service key included).
-- * Venue Managers may add their own brand's templates to their own venue (enabling a checklist there); head office still adds to any venue.

-- ---- Lists ----

CREATE TABLE IF NOT EXISTS public.compliance_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  instruction text CHECK (length(instruction) <= 1000),
  template_id uuid REFERENCES public.compliance_templates(id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_by uuid,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_lists_id_venue_key UNIQUE (id, venue_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_lists_venue_name_key ON public.compliance_lists (venue_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))) WHERE archived_at IS NULL;

ALTER TABLE public.compliance_templates ADD COLUMN IF NOT EXISTS instruction text;
ALTER TABLE public.compliance_templates ADD COLUMN IF NOT EXISTS is_checklist boolean NOT NULL DEFAULT false;
ALTER TABLE public.compliance_templates DROP CONSTRAINT IF EXISTS compliance_templates_instruction_len;
ALTER TABLE public.compliance_templates ADD CONSTRAINT compliance_templates_instruction_len CHECK (length(instruction) <= 1000);

-- Section, order and optional weekdays, on template checks and venue checks alike.
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS position int;
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS optional_weekdays smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE public.compliance_template_checks DROP CONSTRAINT IF EXISTS compliance_template_checks_list_fields;
ALTER TABLE public.compliance_template_checks ADD CONSTRAINT compliance_template_checks_list_fields
  CHECK (length(section) <= 200 AND optional_weekdays <@ '{0,1,2,3,4,5,6}'::smallint[] AND cardinality(optional_weekdays) <= 7);

ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS list_id uuid;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS position int;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS optional_weekdays smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE public.compliance_checks DROP CONSTRAINT IF EXISTS compliance_checks_list_fkey;
-- A list item's list is at its own venue (the check's venue never changes, 0030).
ALTER TABLE public.compliance_checks ADD CONSTRAINT compliance_checks_list_fkey FOREIGN KEY (list_id, venue_id) REFERENCES public.compliance_lists (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.compliance_checks DROP CONSTRAINT IF EXISTS compliance_checks_list_fields;
ALTER TABLE public.compliance_checks ADD CONSTRAINT compliance_checks_list_fields
  CHECK (length(section) <= 200 AND optional_weekdays <@ '{0,1,2,3,4,5,6}'::smallint[] AND cardinality(optional_weekdays) <= 7
    AND (list_id IS NULL OR schedule = 'daily' OR (schedule = 'weekly' AND weekday = 0)));
CREATE INDEX IF NOT EXISTS compliance_checks_list_idx ON public.compliance_checks (list_id);

-- ---- Submissions: one per list per London date ----

CREATE TABLE IF NOT EXISTS public.compliance_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  on_date date NOT NULL,
  started_by uuid,
  started_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issues text CHECK (length(issues) <= 2000),
  staff_signed_by uuid,
  staff_signed_email text,
  staff_signed_at timestamptz,
  manager_signed_by uuid,
  manager_signed_email text,
  manager_signed_at timestamptz,
  completed boolean,
  has_issues boolean,
  CONSTRAINT compliance_submissions_list_fkey FOREIGN KEY (list_id, venue_id) REFERENCES public.compliance_lists (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_submissions_list_date_key UNIQUE (list_id, on_date),
  CONSTRAINT compliance_submissions_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT compliance_submissions_staff CHECK ((staff_signed_at IS NULL) = (staff_signed_by IS NULL)),
  CONSTRAINT compliance_submissions_manager CHECK ((manager_signed_at IS NULL) = (manager_signed_by IS NULL)
    AND (manager_signed_at IS NULL OR (staff_signed_at IS NOT NULL AND manager_signed_by <> staff_signed_by AND completed IS NOT NULL AND has_issues IS NOT NULL)))
);
CREATE INDEX IF NOT EXISTS compliance_submissions_venue_date_idx ON public.compliance_submissions (venue_id, on_date);

-- Signed off means fixed: no update once a manager has signed, and no delete or truncate ever (history for inspections).
CREATE OR REPLACE FUNCTION public.compliance_submissions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.manager_signed_at IS NULL THEN
    IF NEW.list_id IS DISTINCT FROM OLD.list_id OR NEW.venue_id IS DISTINCT FROM OLD.venue_id OR NEW.on_date IS DISTINCT FROM OLD.on_date THEN
      RAISE EXCEPTION 'A checklist can''t move to another list, venue or day' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
  RAISE EXCEPTION 'Checklists are kept for good' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS compliance_submissions_no_change ON public.compliance_submissions;
CREATE TRIGGER compliance_submissions_no_change BEFORE UPDATE OR DELETE ON public.compliance_submissions FOR EACH ROW EXECUTE FUNCTION public.compliance_submissions_guard();
DROP TRIGGER IF EXISTS compliance_submissions_no_truncate ON public.compliance_submissions;
CREATE TRIGGER compliance_submissions_no_truncate BEFORE TRUNCATE ON public.compliance_submissions FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_submissions_guard();

-- ---- Entries: the submission, initials and unticks ----

ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS submission_id uuid;
ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS initials text;
ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS cleared boolean NOT NULL DEFAULT false;
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_submission_fkey;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_submission_fkey FOREIGN KEY (submission_id, venue_id) REFERENCES public.compliance_submissions (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_list_fields;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_list_fields
  CHECK ((initials IS NULL OR initials ~ '^[A-Z]{1,5}$') AND (NOT cleared OR (reading IS NULL AND corrects_entry_id IS NULL)));
-- 0030 required a note on every failed entry. A checklist's out-of-range reading is flagged to the manager instead, so it may have none.
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_failed_note;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_failed_note CHECK (result <> 'failed' OR btrim(coalesce(note, '')) <> '' OR submission_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS compliance_entries_submission_idx ON public.compliance_entries (submission_id, seq);

-- 0030's result trigger, now also for unticks (always ok, no reading), and refusing entries on a signed-off submission or another list's submission.
CREATE OR REPLACE FUNCTION public.compliance_entries_result() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _s public.compliance_submissions;
BEGIN
  SELECT * INTO _c FROM public.compliance_checks WHERE id = NEW.check_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key refuses it
  IF NEW.submission_id IS NOT NULL THEN
    SELECT * INTO _s FROM public.compliance_submissions WHERE id = NEW.submission_id;
    IF FOUND THEN
      IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
      IF _c.list_id IS DISTINCT FROM _s.list_id OR _c.schedule <> 'daily' THEN RAISE EXCEPTION 'That item isn''t on this checklist' USING ERRCODE = '22023'; END IF;
    END IF;
  END IF;
  IF NEW.cleared THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'An untick takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSIF _c.kind = 'tick' THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSE
    IF NEW.reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    NEW.result := CASE WHEN (_c.min_value IS NOT NULL AND NEW.reading < _c.min_value) OR (_c.max_value IS NOT NULL AND NEW.reading > _c.max_value) THEN 'failed' ELSE 'ok' END;
  END IF;
  RETURN NEW;
END $$;

-- ---- Grants and reads: as compliance_checks (0030) ----
ALTER TABLE public.compliance_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.compliance_lists, public.compliance_submissions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.compliance_lists, public.compliance_submissions TO authenticated;
GRANT ALL ON public.compliance_lists TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.compliance_submissions TO service_role;

DROP POLICY IF EXISTS "Read own venue compliance lists" ON public.compliance_lists;
CREATE POLICY "Read own venue compliance lists" ON public.compliance_lists FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Read own venue compliance submissions" ON public.compliance_submissions;
CREATE POLICY "Read own venue compliance submissions" ON public.compliance_submissions FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

-- A Venue Manager reads their own brand's checklist templates (to turn one on at their venue); other templates stay head office's. Definer helper: the organisation of the caller's own active venue.
CREATE OR REPLACE FUNCTION public.compliance_my_org() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT v.organisation_id FROM public.venues v WHERE v.id = public.my_venue_id() AND v.deleted_at IS NULL $$;
DROP POLICY IF EXISTS "Venue managers read own brand compliance templates" ON public.compliance_templates;
CREATE POLICY "Venue managers read own brand compliance templates" ON public.compliance_templates FOR SELECT TO authenticated
  USING (is_checklist AND (SELECT public.my_role())::text = 'venue_manager' AND organisation_id = (SELECT public.compliance_my_org()));

-- ---- Functions ----

-- completed: every daily item of the list that had started by that date, isn't archived and isn't optional on that weekday has a latest entry in the
-- submission that isn't an untick. has_issues: any latest daily reading out of range, or shortages / issues written. Mirrors checklistCompletion.
CREATE OR REPLACE FUNCTION public.checklist_summary(_submission uuid) RETURNS TABLE (completed boolean, has_issues boolean)
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH s AS (SELECT * FROM public.compliance_submissions WHERE id = _submission),
  latest AS (
    SELECT DISTINCT ON (e.check_id) e.check_id, e.cleared, e.result
    FROM public.compliance_entries e JOIN s ON e.submission_id = s.id
    ORDER BY e.check_id, e.seq DESC
  ),
  required AS (
    SELECT c.id FROM public.compliance_checks c JOIN s ON c.list_id = s.list_id
    WHERE c.schedule = 'daily' AND c.archived_at IS NULL AND c.start_date <= s.on_date AND NOT (extract(dow FROM s.on_date)::smallint = ANY (c.optional_weekdays))
  )
  SELECT
    NOT EXISTS (SELECT 1 FROM required r LEFT JOIN latest l ON l.check_id = r.id WHERE l.check_id IS NULL OR l.cleared),
    EXISTS (SELECT 1 FROM latest l WHERE NOT l.cleared AND l.result = 'failed') OR EXISTS (SELECT 1 FROM s WHERE btrim(coalesce(s.issues, '')) <> '')
  FROM s
$$;

-- Today's submission for a list, made if there isn't one yet, locked for this transaction.
CREATE OR REPLACE FUNCTION public.checklist_today_submission(_list public.compliance_lists) RETURNS public.compliance_submissions
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _s public.compliance_submissions; _today date := public.compliance_today();
BEGIN
  INSERT INTO public.compliance_submissions (list_id, venue_id, on_date, started_by, started_by_email)
  VALUES (_list.id, _list.venue_id, _today, auth.uid(), public.inventory_email())
  ON CONFLICT (list_id, on_date) DO NOTHING;
  SELECT * INTO _s FROM public.compliance_submissions WHERE list_id = _list.id AND on_date = _today FOR UPDATE;
  RETURN _s;
END $$;

-- Tick, untick (_cleared) or record a reading for a list item, today. Every venue role at its own venue, head office at any (compliance_can).
-- Daily items go on today's submission (refused once signed off); weekly items on this week. A reading needs initials. Returns the entry id.
CREATE OR REPLACE FUNCTION public.checklist_record_item(_check uuid, _reading numeric, _initials text, _note text, _cleared boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _l public.compliance_lists; _s public.compliance_submissions; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NULL THEN RAISE EXCEPTION 'That check isn''t on a checklist' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _c.list_id FOR SHARE;
  IF _l.archived_at IS NOT NULL OR _c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This item is archived' USING ERRCODE = '22023'; END IF;
  IF _today < _c.start_date THEN RAISE EXCEPTION 'This item starts on %', to_char(_c.start_date, 'FMDD Mon YYYY') USING ERRCODE = '22023'; END IF;
  IF _cleared IS NULL THEN RAISE EXCEPTION 'Cleared must be true or false' USING ERRCODE = '22023'; END IF;
  _note := nullif(btrim(coalesce(_note, '')), '');
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _initials := nullif(upper(btrim(coalesce(_initials, ''))), '');
  IF _initials IS NOT NULL AND _initials !~ '^[A-Z]{1,5}$' THEN RAISE EXCEPTION 'Initials are 1 to 5 letters' USING ERRCODE = '22023'; END IF;
  IF _cleared THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'An untick takes no reading' USING ERRCODE = '22023'; END IF;
  ELSIF _c.kind = 'tick' THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'A tick takes no reading' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _reading IS NULL OR NOT (_reading > '-Infinity'::numeric AND _reading < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Enter the temperature' USING ERRCODE = '22023'; END IF;
    IF _initials IS NULL THEN RAISE EXCEPTION 'Enter your initials' USING ERRCODE = '22023'; END IF;
  END IF;
  IF _c.schedule = 'daily' THEN
    _s := public.checklist_today_submission(_l);
    IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
    _period := _today;
  ELSE
    _period := public.compliance_period_start(_c.schedule, _c.weekday, _c.every_n, _c.start_date, _today);
  END IF;
  INSERT INTO public.compliance_entries (check_id, venue_id, done_by, done_by_email, period_start, reading, result, note, submission_id, initials, cleared)
  VALUES (_check, _c.venue_id, auth.uid(), public.inventory_email(), _period, CASE WHEN _cleared THEN NULL ELSE _reading END, 'ok', _note, _s.id, _initials, _cleared)
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Staff signature on today's checklist, with any shortages, issues or maintenance needed. The signer is the opening staff member. Signing again before the
-- manager signs off replaces the signature and the text (the latest signer stands). Returns the submission id.
CREATE OR REPLACE FUNCTION public.checklist_staff_sign(_list uuid, _issues text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists; _s public.compliance_submissions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _l.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is archived' USING ERRCODE = '22023'; END IF;
  _issues := nullif(btrim(coalesce(_issues, '')), '');
  IF length(_issues) > 2000 THEN RAISE EXCEPTION 'Shortages and issues must be 2000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _s := public.checklist_today_submission(_l);
  IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
  UPDATE public.compliance_submissions SET issues = _issues, staff_signed_by = auth.uid(), staff_signed_email = public.inventory_email(), staff_signed_at = clock_timestamp()
  WHERE id = _s.id;
  RETURN _s.id;
END $$;

-- Manager sign-off: Venue Manager or Supervisor at the venue, or head office (compliance_can manage), never the staff signer. Any day's staff-signed
-- checklist. Stores the database's own completed and has_issues; the submission and its entries are then fixed.
CREATE OR REPLACE FUNCTION public.checklist_manager_sign(_submission uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.compliance_submissions; _sum record;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.compliance_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_s.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is already signed off' USING ERRCODE = '22023'; END IF;
  IF _s.staff_signed_at IS NULL THEN RAISE EXCEPTION 'The opening staff member signs first' USING ERRCODE = '22023'; END IF;
  IF _s.staff_signed_by = auth.uid() THEN RAISE EXCEPTION 'Someone else must sign off your checklist' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _sum FROM public.checklist_summary(_submission);
  UPDATE public.compliance_submissions SET manager_signed_by = auth.uid(), manager_signed_email = public.inventory_email(), manager_signed_at = clock_timestamp(),
    completed = _sum.completed, has_issues = _sum.has_issues
  WHERE id = _submission;
END $$;

-- Add an item to a list: the check fields of save_compliance_check (starting today) plus its section, place and optional weekdays. Daily, or weekly
-- (ending Sunday). Venue Manager or Supervisor at the list's venue, head office at any. Returns the id.
CREATE OR REPLACE FUNCTION public.checklist_add_item(_list uuid, _fields jsonb, _section text, _position int, _optional smallint[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _l.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is archived' USING ERRCODE = '22023'; END IF;
  IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
  IF coalesce(_fields ->> 'schedule', '') NOT IN ('daily', 'weekly') THEN RAISE EXCEPTION 'A checklist item is daily or weekly' USING ERRCODE = '22023'; END IF;
  _id := public.save_compliance_check(NULL, _l.venue_id, (_fields - 'weekday' - 'start_date') || jsonb_build_object('start_date', to_char(public.compliance_today(), 'YYYY-MM-DD'))
    || CASE WHEN _fields ->> 'schedule' = 'weekly' THEN '{"weekday": 0}'::jsonb ELSE '{}'::jsonb END);
  PERFORM public.checklist_place_item(_id, _section, _position, _optional, _list);
  RETURN _id;
END $$;

-- An item's section, place and optional weekdays (_list: only when adding). Same people as checklist_add_item.
CREATE OR REPLACE FUNCTION public.checklist_place_item(_check uuid, _section text, _position int, _optional smallint[], _list uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NULL AND _list IS NULL THEN RAISE EXCEPTION 'That check isn''t on a checklist' USING ERRCODE = '22023'; END IF;
  IF _c.list_id IS NOT NULL AND _list IS NOT NULL AND _list <> _c.list_id THEN RAISE EXCEPTION 'An item cannot move to another checklist' USING ERRCODE = '22023'; END IF;
  _section := nullif(btrim(regexp_replace(coalesce(_section, ''), '\s+', ' ', 'g')), '');
  IF length(_section) > 200 THEN RAISE EXCEPTION 'Section must be 200 characters or fewer' USING ERRCODE = '22023'; END IF;
  IF _position IS NOT NULL AND (_position < 0 OR _position > 100000) THEN RAISE EXCEPTION 'Position must be 0 to 100000' USING ERRCODE = '22023'; END IF;
  _optional := coalesce(_optional, '{}');
  IF NOT (_optional <@ '{0,1,2,3,4,5,6}'::smallint[]) THEN RAISE EXCEPTION 'Optional days are 0 (Sunday) to 6' USING ERRCODE = '22023'; END IF;
  UPDATE public.compliance_checks SET list_id = coalesce(_c.list_id, _list), section = _section, position = _position,
    optional_weekdays = ARRAY(SELECT DISTINCT d FROM unnest(_optional) d ORDER BY d), updated_at = now()
  WHERE id = _check;
END $$;

-- Turn a checklist off at a venue: the list and its items are archived (history stays). Same people as checklist_add_item. Adding the template again makes a new list.
CREATE OR REPLACE FUNCTION public.archive_compliance_list(_list uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  UPDATE public.compliance_checks SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE list_id = _list AND archived_at IS NULL;
  UPDATE public.compliance_lists SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE id = _list;
END $$;

-- Ordinary checks are done with complete_compliance_check (0031); list items only through checklist_record_item.
CREATE OR REPLACE FUNCTION public.complete_compliance_check(_check uuid, _reading numeric, _note text, _photo_path text, _corrects uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NOT NULL THEN RAISE EXCEPTION 'Record this on its checklist' USING ERRCODE = '22023'; END IF;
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

-- 0032's add_template_to_venues, plus: a Venue Manager may add their own brand's template to their own venue; a checklist template makes the venue's
-- list (skipped, with every item, when the venue already has an active list from that template or of that name) and copies the items into it in order.
CREATE OR REPLACE FUNCTION public.add_template_to_venues(_template uuid, _venues uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _tpl public.compliance_templates; _v uuid; _vname text; _t public.compliance_template_checks; _added int; _skipped text[]; _out jsonb := '[]'::jsonb;
  _today date := public.compliance_today(); _list uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.compliance_head_office() AND NOT (public.my_role()::text = 'venue_manager' AND public.my_venue_id() IS NOT NULL AND _venues IS NOT NULL
    AND cardinality(_venues) > 0 AND NOT EXISTS (SELECT 1 FROM unnest(_venues) u(id) WHERE u.id IS DISTINCT FROM public.my_venue_id())) THEN
    PERFORM public.inventory_deny();
  END IF;
  SELECT * INTO _tpl FROM public.compliance_templates WHERE id = _template FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
  IF _venues IS NULL OR cardinality(_venues) = 0 THEN RAISE EXCEPTION 'Choose at least one venue' USING ERRCODE = '22023'; END IF;
  IF cardinality(_venues) > 500 THEN RAISE EXCEPTION 'Choose 500 venues or fewer' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _tpl.organisation_id) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) JOIN public.venues v ON v.id = u.id AND v.active GROUP BY u.id ORDER BY min(u.n) LOOP
    SELECT name INTO _vname FROM public.venues WHERE id = _v FOR SHARE;
    _added := 0; _skipped := '{}'; _list := NULL;
    IF _tpl.is_checklist THEN
      IF EXISTS (SELECT 1 FROM public.compliance_lists l WHERE l.venue_id = _v AND l.archived_at IS NULL
        AND (l.template_id = _template OR public.inventory_norm_name(l.name) = public.inventory_norm_name(_tpl.name))) THEN
        _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', 0,
          'skipped', to_jsonb(ARRAY(SELECT t.name FROM public.compliance_template_checks t WHERE t.template_id = _template ORDER BY t.position NULLS LAST, t.name)));
        CONTINUE;
      END IF;
      INSERT INTO public.compliance_lists (venue_id, name, instruction, template_id, created_by, created_by_email)
      VALUES (_v, _tpl.name, _tpl.instruction, _template, auth.uid(), public.inventory_email()) RETURNING id INTO _list;
    END IF;
    FOR _t IN SELECT * FROM public.compliance_template_checks WHERE template_id = _template ORDER BY position NULLS LAST, name, id LOOP
      IF EXISTS (SELECT 1 FROM public.compliance_checks c WHERE c.venue_id = _v AND c.archived_at IS NULL AND public.inventory_norm_name(c.name) = public.inventory_norm_name(_t.name)) THEN
        _skipped := _skipped || _t.name;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, template_check_id,
          created_by, created_by_email, list_id, section, position, optional_weekdays)
        VALUES (_v, _t.name, _t.how_to, _t.kind, _t.unit, _t.min_value, _t.max_value, _t.schedule, _t.weekday, _t.day_of_month, _t.every_n, _today, _t.id,
          auth.uid(), public.inventory_email(), _list, CASE WHEN _list IS NULL THEN NULL ELSE _t.section END, CASE WHEN _list IS NULL THEN NULL ELSE _t.position END,
          CASE WHEN _list IS NULL THEN '{}'::smallint[] ELSE _t.optional_weekdays END);
        _added := _added + 1;
      EXCEPTION WHEN unique_violation OR check_violation THEN
        _skipped := _skipped || _t.name; -- added by someone else meanwhile, or not daily / weekly-by-Sunday for a list
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Internal helpers and trigger functions are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_submissions_guard(), public.checklist_today_submission(public.compliance_lists) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.checklist_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checklist_summary(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.compliance_my_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_my_org() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.checklist_record_item(uuid, numeric, text, text, boolean), public.checklist_staff_sign(uuid, text), public.checklist_manager_sign(uuid),
  public.checklist_add_item(uuid, jsonb, text, int, smallint[]), public.checklist_place_item(uuid, text, int, smallint[], uuid), public.archive_compliance_list(uuid),
  public.complete_compliance_check(uuid, numeric, text, text, uuid), public.add_template_to_venues(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checklist_record_item(uuid, numeric, text, text, boolean), public.checklist_staff_sign(uuid, text), public.checklist_manager_sign(uuid),
  public.checklist_add_item(uuid, jsonb, text, int, smallint[]), public.checklist_place_item(uuid, text, int, smallint[], uuid), public.archive_compliance_list(uuid),
  public.complete_compliance_check(uuid, numeric, text, text, uuid), public.add_template_to_venues(uuid, uuid[]) TO authenticated, service_role;
