-- Plan B1 Task 9 Step 7: the inventory switch. NOT in the journal; apply it by hand, last, once. Applied to live (and the test project) on 3 Nov 2026.
-- Apply only when ALL of these hold:
--   1. The new code is live and Cam has confirmed the new Ingredients and Stock pages work.
--   2. No tab is open on old code (everyone has hard-refreshed), so nothing still writes bar_state directly or relies on its ingredients and stock.
--   3. A fresh backup of every table, bar_state included, has just been taken.
-- After this, scripts/migrate-inventory.ts can't be re-run: bar_state no longer holds ingredients or stock, so it has nothing to move or check against. Run its final --check BEFORE applying this.
-- One transaction: if any part fails, nothing changes. If a venue has no organisation it stops with a clear error; link that venue to its organisation (Venues page, or an UPDATE by hand), then retry.
-- Policy names were read from the test project's pg_policies on 3 Nov 2026: "Admins insert bar", "Admins update bar" (and "Admins read bar", which stays). Plain DROP POLICY, so a different name fails loudly instead of being skipped.
BEGIN;

DO $$
DECLARE _missing text;
BEGIN
  LOCK TABLE public.venues IN SHARE ROW EXCLUSIVE MODE;
  SELECT string_agg(format('%s (%s)', name, id), ', ' ORDER BY name) INTO _missing FROM public.venues WHERE organisation_id IS NULL;
  IF _missing IS NOT NULL THEN
    RAISE EXCEPTION 'Not applied: these venues have no organisation: %. Link each to its organisation, then retry.', _missing USING ERRCODE = '22023';
  END IF;
END $$;
ALTER TABLE public.venues ALTER COLUMN organisation_id SET NOT NULL;

-- bar_state is written only through save_bar_state (migration 0017) from now on.
DROP POLICY "Admins insert bar" ON public.bar_state;
DROP POLICY "Admins update bar" ON public.bar_state;

-- The old copies; the backup keeps them.
UPDATE public.bar_state SET data = data - 'ingredients' - 'stock' - 'venueStock' WHERE id = 1;

COMMIT;
