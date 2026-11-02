-- New enum values must be committed before anything can use them, so this is its own migration.
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'venue_manager';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'supervisor';
ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'bartender';
