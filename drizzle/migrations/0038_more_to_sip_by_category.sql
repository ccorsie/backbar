-- More to Sip by category (9 Nov 2026): customer-facing drinks go on the QR menu's More to Sip list automatically while in stock, with no tick needed.
--  * ingredients.on_more_to_sip becomes an override: null = follow the category (src/lib/more-to-sip.ts customerFacingCategory: Beer & Cider, Water and
--    Wine / Red, White, Rosé, Sparkling, Orange are on; everything else, cocktail ingredients and mixers included, is off), true = always on, false = never.
--  * Every false becomes null: 0037's false was only its default, and nothing had been ticked when this was written. A true is kept.
--  * set_more_to_sip(_id, _on, _price) now takes a null _on (follow the category). Still Super Admin only.
-- Idempotent: ALTER ... DROP NOT NULL / SET DEFAULT can run twice, and the update only touches false.

ALTER TABLE public.ingredients ALTER COLUMN on_more_to_sip DROP NOT NULL;
ALTER TABLE public.ingredients ALTER COLUMN on_more_to_sip SET DEFAULT NULL;
UPDATE public.ingredients SET on_more_to_sip = NULL WHERE on_more_to_sip = false;

CREATE OR REPLACE FUNCTION public.set_more_to_sip(_id uuid, _on boolean, _price numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _price IS NOT NULL AND (_price < 0 OR _price >= 100000) THEN RAISE EXCEPTION 'The selling price must be 0 or more' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET on_more_to_sip = _on, sell_price = round(_price, 2), updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.set_more_to_sip(uuid, boolean, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_more_to_sip(uuid, boolean, numeric) TO authenticated, service_role;
