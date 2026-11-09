-- Venue menu edits (9 Nov 2026): one venue's own changes to what its menus list, from the Venues page's Edit button. Nothing else changes: the drink
-- stays in the bar's list and on its menus everywhere else.
--  * venues.menu_removed: [{ "cocktailId", "menu" }] drinks taken off one of this venue's menus here.
--  * venues.menu_added:   [{ "cocktailId", "menu" }] drinks put on one of this venue's menus here although they aren't on that menu in the bar's list.
--  * Each at most 500 entries; cocktailId and menu non-empty strings of at most 200 characters (venue_menu_edits_ok). Empty for every venue.
--  * Written like venues.menus: by the Super Admin through the existing "Admins manage venues" policy. Staff read their own venue's row as before.
-- Where the edits apply: src/lib/venue-menu.ts placementsAt, used by venueView (the venue's staff screens) and customerMenu (its QR menu).
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.venue_menu_edits_ok(_edits jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT jsonb_typeof(_edits) = 'array'
     AND jsonb_array_length(_edits) <= 500
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(_edits) AS e
       WHERE jsonb_typeof(e) <> 'object'
          OR jsonb_typeof(e -> 'cocktailId') IS DISTINCT FROM 'string' OR jsonb_typeof(e -> 'menu') IS DISTINCT FROM 'string'
          OR btrim(e ->> 'cocktailId') = '' OR btrim(e ->> 'menu') = ''
          OR char_length(e ->> 'cocktailId') > 200 OR char_length(e ->> 'menu') > 200
     )
$$;
REVOKE EXECUTE ON FUNCTION public.venue_menu_edits_ok(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venue_menu_edits_ok(jsonb) TO authenticated, service_role;

ALTER TABLE public.venues ADD COLUMN IF NOT EXISTS menu_removed jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE public.venues ADD COLUMN IF NOT EXISTS menu_added jsonb NOT NULL DEFAULT '[]'::jsonb;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venues_menu_removed_ok') THEN
    ALTER TABLE public.venues ADD CONSTRAINT venues_menu_removed_ok CHECK (public.venue_menu_edits_ok(menu_removed));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venues_menu_added_ok') THEN
    ALTER TABLE public.venues ADD CONSTRAINT venues_menu_added_ok CHECK (public.venue_menu_edits_ok(menu_added));
  END IF;
END $$;
