-- User Admin has full access (9 Nov 2026): every page and feature at every venue, prices included, exactly as the Super Admin, now and for anything added
-- later. Accounts stay protected: a User Admin still can't change or remove a Super Admin or another User Admin.
--  * has_role(_user, 'admin') is the one Super Admin check behind every policy and function (has_venue_role, has_org_role, bar_state, save_bar_state,
--    bar_state_for_editing, the inventory, purchasing and More to Sip functions, cocktail images...). It now also answers yes for a User Admin, so all of
--    them, and any written later the same way, include it. Asking for any other role is unchanged.
--  * is_super_admin(): the strict check, the Super Admin alone, for what must stay theirs: direct writes to staff links (venue_members), which for a
--    User Admin go only through the server's staff rules (setStaffVenueAs, checkStaffChange). user_roles has no write policy for anyone (unchanged).
--  * my_role() is unchanged ("user_admin"), so the server's staff rules still tell the two apart.
-- Idempotent: CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role = 'admin') $$;
REVOKE EXECUTE ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND (role = _role OR (_role = 'admin' AND role = 'user_admin'))
  )
$$;

DROP POLICY IF EXISTS "Admins manage members" ON public.venue_members;
CREATE POLICY "Admins manage members" ON public.venue_members FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin())) WITH CHECK ((SELECT public.is_super_admin()));
