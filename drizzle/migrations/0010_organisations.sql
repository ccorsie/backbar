-- Purely additive: organisations, a nullable venues.organisation_id, and two helpers. The not-null constraint on venues.organisation_id comes only after the data move.
CREATE TABLE public.organisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organisations_name_key UNIQUE (name)
);
ALTER TABLE public.organisations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organisations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organisations TO authenticated;
GRANT ALL ON public.organisations TO service_role;

ALTER TABLE public.venues ADD COLUMN organisation_id uuid REFERENCES public.organisations(id) ON DELETE RESTRICT;
CREATE INDEX venues_organisation_id_idx ON public.venues (organisation_id);

-- The organisation of the caller's own, active venue. Comes from the session, never from the browser.
CREATE OR REPLACE FUNCTION public.my_org_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT v.organisation_id FROM public.venues v WHERE v.id = public.my_venue_id() $$;

-- Super Admin, or a member of that organisation (through an active venue) holding one of the roles.
CREATE OR REPLACE FUNCTION public.has_org_role(_org uuid, _roles public.app_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT coalesce(public.has_role(auth.uid(), 'admin') OR (_org IS NOT NULL AND public.my_org_id() = _org AND public.my_role() = ANY(_roles)), false) $$;

REVOKE EXECUTE ON FUNCTION public.my_org_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_org_id() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_org_role(uuid, public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_org_role(uuid, public.app_role[]) TO authenticated, service_role;

CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR id = public.my_org_id());
