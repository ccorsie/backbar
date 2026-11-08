-- More to Sip: the drinks a guest can order as they are (beer, wine, soft drinks), listed on the QR menu while the venue has them in stock.
--  * ingredients.on_more_to_sip: one tick per shared definition, so per brand (organisation). Off for every existing item: nothing is guessed from categories.
--  * ingredients.sell_price: the optional selling price shown with it, null = none set (never shown as zero). It is a menu price, not a cost: the cost
--    tables are untouched, and the QR menu never reads them.
--  * set_more_to_sip(_id, _on, _price): Super Admin only, like update_ingredient. Writes both at once.
-- Which venues list an item stays the stock records' job: an active (not removed) venue_ingredients row counted above 0 (In stock or Running low).
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.ingredients ADD COLUMN IF NOT EXISTS on_more_to_sip boolean NOT NULL DEFAULT false;
ALTER TABLE public.ingredients ADD COLUMN IF NOT EXISTS sell_price numeric;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ingredients_sell_price_ok') THEN
    ALTER TABLE public.ingredients ADD CONSTRAINT ingredients_sell_price_ok CHECK (sell_price IS NULL OR (sell_price >= 0 AND sell_price < 100000));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.set_more_to_sip(_id uuid, _on boolean, _price numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _on IS NULL THEN RAISE EXCEPTION 'Say whether it is on More to Sip' USING ERRCODE = '22023'; END IF;
  IF _price IS NOT NULL AND (_price < 0 OR _price >= 100000) THEN RAISE EXCEPTION 'The selling price must be 0 or more' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET on_more_to_sip = _on, sell_price = round(_price, 2), updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.set_more_to_sip(uuid, boolean, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_more_to_sip(uuid, boolean, numeric) TO authenticated, service_role;
