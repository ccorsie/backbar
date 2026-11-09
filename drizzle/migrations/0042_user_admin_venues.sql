-- User Admin manages venues (9 Nov 2026): head office gets the whole Venues page, as the Super Admin has it, so it can run every venue's menus
-- (switch them on or off, the venue's own Edit Menu) and its venues (add, rename, deactivate, archive or delete), at every venue, now and in future.
--  * venues: a User Admin may insert, update and delete, beside the Super Admin's "Admins manage venues". It already reads every venue (0028).
--  * Nothing else changes for anyone: staff links still go only through the server's staff rules (src/lib/users.server.ts setStaffVenueAs, checkStaffChange),
--    which never let a User Admin touch a Super Admin or another User Admin; venue_members keeps no write policy for a User Admin. Prices stay hidden from
--    it in the app and on the server (seeCosts), as before.
-- Idempotent: DROP POLICY IF EXISTS, CREATE POLICY.

DROP POLICY IF EXISTS "User admins add venues" ON public.venues;
CREATE POLICY "User admins add venues" ON public.venues FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins change venues" ON public.venues;
CREATE POLICY "User admins change venues" ON public.venues FOR UPDATE TO authenticated USING ((SELECT public.is_user_admin())) WITH CHECK ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins remove venues" ON public.venues;
CREATE POLICY "User admins remove venues" ON public.venues FOR DELETE TO authenticated USING ((SELECT public.is_user_admin()));
