-- User Admin (head office, below Super Admin). A new enum value must be committed before anything can use it, so this is its own migration (as 0007).
-- AFTER 'admin' so my_role(), which picks by enum order, ranks it directly under the Super Admin. Idempotent: running it again changes nothing.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'user_admin' AFTER 'admin';
