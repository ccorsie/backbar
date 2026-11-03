-- Additive only: role helpers, a manager read policy, and the three existing staff accounts become venue managers.
CREATE OR REPLACE FUNCTION public.my_role() RETURNS public.app_role
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT r.role FROM public.user_roles r WHERE r.user_id = auth.uid() ORDER BY r.role LIMIT 1 $$;

CREATE OR REPLACE FUNCTION public.has_venue_role(_venue uuid, _roles public.app_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT coalesce(public.has_role(auth.uid(), 'admin') OR (_venue IS NOT NULL AND public.my_venue_id() = _venue AND public.my_role() = ANY(_roles)), false) $$;

REVOKE EXECUTE ON FUNCTION public.my_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_role() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_venue_role(uuid, public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_venue_role(uuid, public.app_role[]) TO authenticated, service_role;

CREATE POLICY "Managers read own venue members" ON public.venue_members FOR SELECT TO authenticated
  USING (public.has_venue_role(venue_id, '{venue_manager}'));

UPDATE public.user_roles SET role = 'venue_manager'
WHERE role = 'viewer' AND user_id IN (SELECT id FROM auth.users WHERE email IN ('ccorsie11@gmail.com', 'listo0502@gmail.com', 'ccorsie@proton.me'));
