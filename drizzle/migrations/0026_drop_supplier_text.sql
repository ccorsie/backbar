-- Plan B2 Task 4, last step: remove the free-text supplier from venue_ingredient_costs. NOT in the journal; apply it by hand, last, once (after 0025_purchasing_history_privacy).
-- Was 0023_drop_supplier_text, then 0024 (Ruling 24); renamed 0026 (Ruling 31) so the journaled move checks could take 0024.
-- Apply only when ALL of these hold:
--   1. 0022 to 0025 are applied, and scripts/migrate-purchasing.ts --apply has run, and its final --check passed. Run that --check BEFORE applying this: afterwards there is no text to check.
--   2. The new code is live (Ingredients shows the Supplier dropdown; nothing reads or writes the text any more) and no tab is open on old code (everyone has hard-refreshed).
--   3. A fresh backup of every table, venue_ingredient_costs included, has just been taken. The backup is the only copy of the text afterwards.
-- One transaction: if any part fails, nothing changes. It stops, naming up to five items, if any item still has supplier text but no supplier (run migrate-purchasing.ts --apply, then retry)
-- or supplier text that differs from its linked supplier (Ruling 22: someone edited it on the old code after the move; choose that item's supplier again on the Ingredients page, then retry).
-- update_venue_ingredient loses its 'supplier' field (a client still sending it gets "unknown field"); the move's own functions go, since they read the column.
-- migrate_inventory (0014) also names the column and has been unusable since 0018 removed its source, so it goes too (Ruling 20).
BEGIN;

-- No new text can arrive between the check and the drop.
LOCK TABLE public.venue_ingredient_costs IN SHARE ROW EXCLUSIVE MODE;
SELECT public.purchasing_check_supplier_text();

-- As 0024, without the free-text supplier.
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients; _supplier uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'item_code', 'supplier_id']);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before editing it' USING ERRCODE = '22023'; END IF;
  IF _fields ->> 'supplier_id' IS NOT NULL THEN
    BEGIN
      _supplier := (_fields ->> 'supplier_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023';
    END;
    -- FOR SHARE keeps the supplier from being archived until this link commits.
    PERFORM 1 FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id
    WHERE s.id = _supplier AND v.id = _row.venue_id AND s.archived_at IS NULL FOR SHARE OF s;
    IF NOT FOUND THEN RAISE EXCEPTION 'Supplier must be an active supplier of this venue''s organisation' USING ERRCODE = '22023'; END IF;
  END IF;
  UPDATE public.venue_ingredients SET
    product = CASE WHEN _fields ? 'product' THEN _fields ->> 'product' ELSE product END,
    unit = CASE WHEN _fields ? 'unit' THEN _fields ->> 'unit' ELSE unit END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    updated_at = now()
  WHERE id = _vi;
  IF _fields ?| ARRAY['price', 'item_code', 'supplier_id'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END,
      supplier_id = CASE WHEN _fields ? 'supplier_id' THEN _supplier ELSE supplier_id END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

ALTER TABLE public.venue_ingredient_costs DROP COLUMN supplier;
DROP FUNCTION public.migrate_purchasing(boolean);
DROP FUNCTION public.purchasing_check_supplier_text();
DROP FUNCTION public.migrate_inventory(jsonb);

COMMIT;
