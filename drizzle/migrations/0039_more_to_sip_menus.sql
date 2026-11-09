-- More to Sip menus (9 Nov 2026): which of the bar's menus a More to Sip drink belongs to, for the menu filters on the QR menu's More to Sip page.
--  * ingredients.sip_menus: menu names (bar_state sections), per shared definition, so per brand. Empty for every item: nothing is guessed.
--    At most 50 names of at most 200 characters, no blanks or repeats (sip_menus_ok).
--  * set_more_to_sip_menus(_id, _menus): Super Admin only, like set_more_to_sip. Trims names and drops blanks and repeats (ignoring case).
--  * "All" on the page doesn't use this: it lists every in-stock item but syrups. A menu filter lists the items with that menu here.
-- Idempotent: IF NOT EXISTS, CREATE OR REPLACE.

CREATE OR REPLACE FUNCTION public.sip_menus_ok(_menus text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT coalesce(cardinality(_menus), 0) <= 50
     AND NOT EXISTS (SELECT 1 FROM unnest(_menus) AS m WHERE m IS NULL OR btrim(m) = '' OR char_length(m) > 200)
     AND (SELECT count(*) FROM unnest(_menus)) = (SELECT count(DISTINCT lower(m)) FROM unnest(_menus) AS m)
$$;
REVOKE EXECUTE ON FUNCTION public.sip_menus_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sip_menus_ok(text[]) TO authenticated, service_role;

ALTER TABLE public.ingredients ADD COLUMN IF NOT EXISTS sip_menus text[] NOT NULL DEFAULT '{}';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ingredients_sip_menus_ok') THEN
    ALTER TABLE public.ingredients ADD CONSTRAINT ingredients_sip_menus_ok CHECK (public.sip_menus_ok(sip_menus));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.set_more_to_sip_menus(_id uuid, _menus text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text[];
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT coalesce(array_agg(m ORDER BY first_at), '{}') INTO _clean FROM (
    SELECT DISTINCT ON (lower(btrim(x))) btrim(x) AS m, ord AS first_at
    FROM unnest(coalesce(_menus, '{}')) WITH ORDINALITY AS t(x, ord)
    WHERE x IS NOT NULL AND btrim(x) <> ''
    ORDER BY lower(btrim(x)), ord
  ) d;
  IF NOT public.sip_menus_ok(_clean) THEN RAISE EXCEPTION 'At most 50 menus, each up to 200 characters' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET sip_menus = _clean, updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.set_more_to_sip_menus(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_more_to_sip_menus(uuid, text[]) TO authenticated, service_role;
