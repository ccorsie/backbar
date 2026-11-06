-- Compliance (Spec C): checks per venue, an append-only log of entries, brand templates, and a private photo bucket. Additive only.
-- Follows 0011 to 0029: RLS on every table, signed-in users get SELECT only, helpers wrapped in scalar subqueries (one InitPlan per query), every write through the
-- security-definer functions in 0031, which take the person and role from the session. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS + CREATE.
--
-- Who may do what (spec): head office (Super Admin, User Admin) at every venue; Venue Managers and Supervisors add, edit and archive at their own venue;
-- every venue role sees and completes its own venue's sheet. Brand templates are head office only. Nothing here holds a price.
-- The role is matched as text, never as an enum literal, so this runs in any transaction (as 0028).

-- Head office: Super Admin or User Admin.
CREATE OR REPLACE FUNCTION public.compliance_head_office() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role::text IN ('admin', 'user_admin')) $$;

-- May the session user act on this venue's sheet? _manage: add, edit, archive (Venue Manager, Supervisor); otherwise see and complete (every venue role).
-- Head office may act at any venue that isn't deleted; staff only at their own active venue (my_venue_id is null for an inactive or deleted one).
CREATE OR REPLACE FUNCTION public.compliance_can(_venue uuid, _manage boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT coalesce(_venue IS NOT NULL AND (
    (public.compliance_head_office() AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL))
    OR (public.my_venue_id() = _venue AND public.my_role()::text = ANY(CASE WHEN _manage THEN ARRAY['venue_manager', 'supervisor'] ELSE ARRAY['venue_manager', 'supervisor', 'bartender', 'viewer'] END))
  ), false)
$$;

-- The venue a photo path belongs to: "<venue id>/<file>.jpg|png|webp", one folder deep. Null for any other shape, so storage policies refuse it.
CREATE OR REPLACE FUNCTION public.compliance_path_venue(_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT CASE WHEN _name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{1,100}\.(jpg|png|webp)$' THEN split_part(_name, '/', 1)::uuid END
$$;

-- The first day of the period a date counts for (mirrors periodOf in src/lib/compliance.ts): daily the day; weekly the 7 days ending on _weekday (0 = Sunday);
-- monthly the calendar month; every N days the N-day blocks from the start date. Never before the check's start date.
CREATE OR REPLACE FUNCTION public.compliance_period_start(_schedule text, _weekday int, _every_n int, _start date, _on date) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT greatest(_start, CASE _schedule
    WHEN 'daily' THEN _on
    WHEN 'weekly' THEN _on + (((_weekday - extract(dow FROM _on)::int) % 7 + 7) % 7) - 6
    WHEN 'monthly' THEN date_trunc('month', _on)::date
    WHEN 'every_n_days' THEN _start + (floor((_on - _start)::numeric / _every_n)::int * _every_n)
  END)
$$;

-- ---- Checks ----

CREATE TABLE IF NOT EXISTS public.compliance_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_templates_org_name_key ON public.compliance_templates (organisation_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- A template's checks carry the same fields as a venue's, less the venue and start date (a copy starts the day it is added).
CREATE TABLE IF NOT EXISTS public.compliance_template_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.compliance_templates(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  how_to text CHECK (length(how_to) <= 1000),
  kind text NOT NULL CHECK (kind IN ('tick', 'reading')),
  unit text CHECK (length(unit) <= 20),
  min_value numeric CHECK (min_value IS NULL OR (min_value > '-Infinity'::numeric AND min_value < 'Infinity'::numeric)),
  max_value numeric CHECK (max_value IS NULL OR (max_value > '-Infinity'::numeric AND max_value < 'Infinity'::numeric)),
  schedule text NOT NULL CHECK (schedule IN ('daily', 'weekly', 'monthly', 'every_n_days')),
  weekday smallint CHECK (weekday BETWEEN 0 AND 6),
  day_of_month smallint CHECK (day_of_month BETWEEN 1 AND 31),
  every_n smallint CHECK (every_n BETWEEN 1 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_template_checks_range CHECK (CASE kind WHEN 'tick' THEN unit IS NULL AND min_value IS NULL AND max_value IS NULL
    ELSE (min_value IS NOT NULL OR max_value IS NOT NULL) AND (min_value IS NULL OR max_value IS NULL OR min_value <= max_value) END),
  CONSTRAINT compliance_template_checks_schedule CHECK ((weekday IS NOT NULL) = (schedule = 'weekly') AND (day_of_month IS NOT NULL) = (schedule = 'monthly') AND (every_n IS NOT NULL) = (schedule = 'every_n_days'))
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_template_checks_name_key ON public.compliance_template_checks (template_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

CREATE TABLE IF NOT EXISTS public.compliance_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  how_to text CHECK (length(how_to) <= 1000),
  kind text NOT NULL CHECK (kind IN ('tick', 'reading')),
  unit text CHECK (length(unit) <= 20),
  min_value numeric CHECK (min_value IS NULL OR (min_value > '-Infinity'::numeric AND min_value < 'Infinity'::numeric)),
  max_value numeric CHECK (max_value IS NULL OR (max_value > '-Infinity'::numeric AND max_value < 'Infinity'::numeric)),
  schedule text NOT NULL CHECK (schedule IN ('daily', 'weekly', 'monthly', 'every_n_days')),
  weekday smallint CHECK (weekday BETWEEN 0 AND 6),
  day_of_month smallint CHECK (day_of_month BETWEEN 1 AND 31),
  every_n smallint CHECK (every_n BETWEEN 1 AND 365),
  start_date date NOT NULL,
  archived_at timestamptz,
  template_check_id uuid REFERENCES public.compliance_template_checks(id) ON DELETE SET NULL,
  created_by uuid,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_checks_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT compliance_checks_range CHECK (CASE kind WHEN 'tick' THEN unit IS NULL AND min_value IS NULL AND max_value IS NULL
    ELSE (min_value IS NOT NULL OR max_value IS NOT NULL) AND (min_value IS NULL OR max_value IS NULL OR min_value <= max_value) END),
  CONSTRAINT compliance_checks_schedule CHECK ((weekday IS NOT NULL) = (schedule = 'weekly') AND (day_of_month IS NOT NULL) = (schedule = 'monthly') AND (every_n IS NOT NULL) = (schedule = 'every_n_days'))
);
-- One active check per venue and name, ignoring case and runs of spaces. Archived ones may repeat a name.
CREATE UNIQUE INDEX IF NOT EXISTS compliance_checks_venue_name_key ON public.compliance_checks (venue_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS compliance_checks_template_check_idx ON public.compliance_checks (template_check_id);

-- ---- Entries: append-only. seq gives a stable "latest" when several share a timestamp. ----
-- The entry's venue must be its check's venue (composite key), and a correction must correct an entry of the same check.
CREATE TABLE IF NOT EXISTS public.compliance_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  check_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  done_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_by uuid,
  done_by_email text NOT NULL DEFAULT '',
  period_start date NOT NULL,
  reading numeric CHECK (reading IS NULL OR (reading > '-Infinity'::numeric AND reading < 'Infinity'::numeric)),
  result text NOT NULL CHECK (result IN ('ok', 'failed')),
  note text CHECK (length(note) <= 1000),
  photo_path text CHECK (length(photo_path) <= 300),
  corrects_entry_id uuid,
  CONSTRAINT compliance_entries_id_check_key UNIQUE (id, check_id),
  CONSTRAINT compliance_entries_check_fkey FOREIGN KEY (check_id, venue_id) REFERENCES public.compliance_checks (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_entries_corrects_fkey FOREIGN KEY (corrects_entry_id, check_id) REFERENCES public.compliance_entries (id, check_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_entries_failed_note CHECK (result <> 'failed' OR btrim(coalesce(note, '')) <> ''),
  CONSTRAINT compliance_entries_photo_venue CHECK (photo_path IS NULL OR public.compliance_path_venue(photo_path) = venue_id)
);
CREATE INDEX IF NOT EXISTS compliance_entries_check_idx ON public.compliance_entries (check_id, seq);
CREATE INDEX IF NOT EXISTS compliance_entries_venue_period_idx ON public.compliance_entries (venue_id, period_start);

-- Nobody updates, deletes or truncates entries, whatever their grants.
CREATE OR REPLACE FUNCTION public.compliance_entries_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN RAISE EXCEPTION 'compliance_entries is append-only' USING ERRCODE = '42501'; END $$;
DROP TRIGGER IF EXISTS compliance_entries_no_change ON public.compliance_entries;
CREATE TRIGGER compliance_entries_no_change BEFORE UPDATE OR DELETE ON public.compliance_entries FOR EACH ROW EXECUTE FUNCTION public.compliance_entries_append_only();
DROP TRIGGER IF EXISTS compliance_entries_no_truncate ON public.compliance_entries;
CREATE TRIGGER compliance_entries_no_truncate BEFORE TRUNCATE ON public.compliance_entries FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_entries_append_only();

-- The result is the database's, whoever inserts (service key included): a tick is ok, a reading is failed outside the check's range. A tick takes no reading; a reading needs one.
CREATE OR REPLACE FUNCTION public.compliance_entries_result() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _c public.compliance_checks;
BEGIN
  SELECT * INTO _c FROM public.compliance_checks WHERE id = NEW.check_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key refuses it
  IF _c.kind = 'tick' THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSE
    IF NEW.reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    NEW.result := CASE WHEN (_c.min_value IS NOT NULL AND NEW.reading < _c.min_value) OR (_c.max_value IS NOT NULL AND NEW.reading > _c.max_value) THEN 'failed' ELSE 'ok' END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS compliance_entries_set_result ON public.compliance_entries;
CREATE TRIGGER compliance_entries_set_result BEFORE INSERT ON public.compliance_entries FOR EACH ROW EXECUTE FUNCTION public.compliance_entries_result();

-- A check's venue never changes, and template checks only add to a venue of the template's organisation (checked in add_template_to_venues).
CREATE OR REPLACE FUNCTION public.compliance_checks_venue_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN IF NEW.venue_id IS DISTINCT FROM OLD.venue_id THEN RAISE EXCEPTION 'A check cannot move to another venue' USING ERRCODE = '22023'; END IF; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS compliance_checks_venue_change ON public.compliance_checks;
CREATE TRIGGER compliance_checks_venue_change BEFORE UPDATE OF venue_id ON public.compliance_checks FOR EACH ROW EXECUTE FUNCTION public.compliance_checks_venue_fixed();

-- ---- Grants and reads ----
ALTER TABLE public.compliance_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_template_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks, public.compliance_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks, public.compliance_entries TO authenticated;
GRANT ALL ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks TO service_role;
GRANT SELECT, INSERT ON public.compliance_entries TO service_role;
REVOKE ALL ON SEQUENCE public.compliance_entries_seq_seq FROM PUBLIC, anon, authenticated;

-- Head office reads every venue's sheet; venue staff their own active venue's. Templates: head office only.
DROP POLICY IF EXISTS "Read own venue compliance checks" ON public.compliance_checks;
CREATE POLICY "Read own venue compliance checks" ON public.compliance_checks FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Read own venue compliance entries" ON public.compliance_entries;
CREATE POLICY "Read own venue compliance entries" ON public.compliance_entries FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Head office reads compliance templates" ON public.compliance_templates;
CREATE POLICY "Head office reads compliance templates" ON public.compliance_templates FOR SELECT TO authenticated USING ((SELECT public.compliance_head_office()));
DROP POLICY IF EXISTS "Head office reads compliance template checks" ON public.compliance_template_checks;
CREATE POLICY "Head office reads compliance template checks" ON public.compliance_template_checks FOR SELECT TO authenticated USING ((SELECT public.compliance_head_office()));

-- A User Admin chooses venues by brand on the Compliance pages, so reads every organisation's name (as the Super Admin; nothing else is in that table).
DROP POLICY IF EXISTS "User admins read organisations" ON public.organisations;
CREATE POLICY "User admins read organisations" ON public.organisations FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Photos: private bucket, JPG, PNG or WebP up to 2 MiB, stored as "<venue id>/<file>" ----
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('compliance-photos', 'compliance-photos', false, 2097152, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- Read (signed links, made by the server with the caller's own session) and upload: whoever can see and complete that venue's sheet. No update or delete: a photo is evidence.
DROP POLICY IF EXISTS "Read compliance photos" ON storage.objects;
CREATE POLICY "Read compliance photos" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'compliance-photos' AND public.compliance_can(public.compliance_path_venue(name), false));
DROP POLICY IF EXISTS "Upload compliance photos" ON storage.objects;
CREATE POLICY "Upload compliance photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'compliance-photos' AND public.compliance_can(public.compliance_path_venue(name), false));

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Trigger functions are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_entries_append_only(), public.compliance_entries_result(), public.compliance_checks_venue_fixed() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.compliance_head_office(), public.compliance_can(uuid, boolean), public.compliance_path_venue(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_head_office(), public.compliance_can(uuid, boolean), public.compliance_path_venue(text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.compliance_period_start(text, int, int, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compliance_period_start(text, int, int, date, date) TO service_role;
