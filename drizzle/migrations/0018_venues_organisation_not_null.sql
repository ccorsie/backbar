-- NOTE: renumbered three times (0015 to 0016 to 0017 to 0018) as migrations were added before it. Still not in the journal.
-- DO NOT APPLY YET. Apply only after Plan B1 Task 9 Step 7, once Cam has confirmed the new pages work and the data move has been run and checked on live (every venue has an organisation).
-- Until then venues.organisation_id stays nullable (0010), because venues can be added from the old code between the move and the switch.
-- If any venue still has no organisation this fails and changes nothing; run scripts/migrate-inventory.ts again first, then retry.
ALTER TABLE public.venues ALTER COLUMN organisation_id SET NOT NULL;
