-- Keep admin_exists public: /auth calls it before sign-in to detect initial setup.
REVOKE EXECUTE ON FUNCTION public.admin_exists() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_exists() TO anon, authenticated, service_role;
-- RLS helpers are required by authenticated policies, not anonymous callers.
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.my_venue_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_venue_id() TO authenticated, service_role;
-- Trigger execution uses the existing trigger/owner, not client RPC privileges.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.handle_new_user() TO service_role;