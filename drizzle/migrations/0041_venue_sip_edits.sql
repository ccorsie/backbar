-- Venue More to Sip edits (9 Nov 2026): one venue's own changes to the other drinks (beer, wine, soft drinks...) on its QR menu's More to Sip page, from
-- the Venues page's Edit Menu. Nothing else changes: the item stays on the venue's stock list, in the brand's ingredient list and at every other venue.
--  * venues.sip_removed: ingredient ids taken off this venue's More to Sip although the brand's rule lists them.
--  * venues.sip_added:   ingredient ids put on it here although the brand's rule doesn't (an item set to Never). Still only while in stock here.
--  * Each at most 500 distinct uuids (venue_sip_edits_ok). Empty for every venue.
--  * Written like venues.menu_removed / menu_added: by the Super Admin through the "Admins manage venues" policy.
-- Where they apply: src/lib/more-to-sip.ts moreToSip (its venue edits argument), read by venues.server.ts venueMoreToSip.
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.venue_sip_edits_ok(_ids text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT coalesce(cardinality(_ids), 0) <= 500
     AND NOT EXISTS (SELECT 1 FROM unnest(_ids) AS x WHERE x IS NULL OR x !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
     AND (SELECT count(*) FROM unnest(_ids)) = (SELECT count(DISTINCT lower(x)) FROM unnest(_ids) AS x)
$$;
REVOKE EXECUTE ON FUNCTION public.venue_sip_edits_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venue_sip_edits_ok(text[]) TO authenticated, service_role;

ALTER TABLE public.venues ADD COLUMN IF NOT EXISTS sip_removed text[] NOT NULL DEFAULT '{}';
ALTER TABLE public.venues ADD COLUMN IF NOT EXISTS sip_added text[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venues_sip_removed_ok') THEN
    ALTER TABLE public.venues ADD CONSTRAINT venues_sip_removed_ok CHECK (public.venue_sip_edits_ok(sip_removed));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venues_sip_added_ok') THEN
    ALTER TABLE public.venues ADD CONSTRAINT venues_sip_added_ok CHECK (public.venue_sip_edits_ok(sip_added));
  END IF;
END $$;
