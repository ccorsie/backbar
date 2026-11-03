-- Purely additive: per-venue inventory tables. Signed-in users get SELECT only (through RLS); every write goes through the security-definer functions in 0012.
CREATE TABLE public.ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> ''),
  category text,
  abv numeric CHECK (abv IS NULL OR (abv >= 0 AND abv <= 100)),
  substitutes text[] NOT NULL DEFAULT '{}',
  bottle_ml numeric CHECK (bottle_ml IS NULL OR (bottle_ml >= 0 AND bottle_ml < 'Infinity'::numeric)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One definition per organisation and name, ignoring case and extra spaces.
CREATE UNIQUE INDEX ingredients_org_name_key ON public.ingredients (organisation_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- Costs live in their own tables because row-level rules cannot hide a single column.
CREATE TABLE public.ingredient_costs (
  ingredient_id uuid PRIMARY KEY REFERENCES public.ingredients(id) ON DELETE CASCADE,
  reference_price numeric CHECK (reference_price IS NULL OR (reference_price >= 0 AND reference_price < 'Infinity'::numeric))
);

CREATE TABLE public.venue_ingredients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  ingredient_id uuid NOT NULL REFERENCES public.ingredients(id) ON DELETE RESTRICT,
  product text,
  bottle_ml numeric CHECK (bottle_ml IS NULL OR (bottle_ml >= 0 AND bottle_ml < 'Infinity'::numeric)),
  unit text,
  qty numeric CHECK (qty IS NULL OR (qty >= 0 AND qty < 'Infinity'::numeric)), -- null = not counted, 0 = out of stock
  min_qty numeric CHECK (min_qty IS NULL OR (min_qty >= 0 AND min_qty < 'Infinity'::numeric)),
  counted_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_ingredients_venue_ingredient_key UNIQUE (venue_id, ingredient_id),
  CONSTRAINT venue_ingredients_id_venue_key UNIQUE (id, venue_id)
);
CREATE INDEX venue_ingredients_ingredient_id_idx ON public.venue_ingredients (ingredient_id);

CREATE TABLE public.venue_ingredient_costs (
  venue_ingredient_id uuid PRIMARY KEY REFERENCES public.venue_ingredients(id) ON DELETE CASCADE,
  price numeric CHECK (price IS NULL OR (price >= 0 AND price < 'Infinity'::numeric)),
  supplier text,
  item_code text
);

-- Append-only history. seq gives a stable order when several changes share a timestamp.
CREATE TABLE public.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  venue_ingredient_id uuid NOT NULL,
  qty_before numeric,
  qty_after numeric,
  reason text NOT NULL CHECK (reason IN ('migrated','count','adjustment','minimum','added','removed','restored')),
  note text,
  actor_id uuid,
  actor_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The movement's venue must be the venue of the row it describes; RESTRICT so a row with history can never be deleted.
  CONSTRAINT stock_movements_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX stock_movements_vi_idx ON public.stock_movements (venue_ingredient_id, seq);
CREATE INDEX stock_movements_venue_idx ON public.stock_movements (venue_id);

-- Nobody updates, deletes or truncates history, whatever their grants.
CREATE OR REPLACE FUNCTION public.stock_movements_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN RAISE EXCEPTION 'stock_movements is append-only' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER stock_movements_no_change BEFORE UPDATE OR DELETE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION public.stock_movements_append_only();
CREATE TRIGGER stock_movements_no_truncate BEFORE TRUNCATE ON public.stock_movements FOR EACH STATEMENT EXECUTE FUNCTION public.stock_movements_append_only();
REVOKE EXECUTE ON FUNCTION public.stock_movements_append_only() FROM PUBLIC, anon, authenticated;

-- A venue can only hold its own organisation's ingredients (a venue with no organisation holds none).
-- FOR SHARE keeps the venue and ingredient rows from changing organisation until this insert commits (org_change_guard then sees the new row).
CREATE OR REPLACE FUNCTION public.venue_ingredients_org_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue_org uuid; _ingredient_org uuid;
BEGIN
  SELECT v.organisation_id INTO _venue_org FROM public.venues v WHERE v.id = NEW.venue_id FOR SHARE;
  SELECT i.organisation_id INTO _ingredient_org FROM public.ingredients i WHERE i.id = NEW.ingredient_id FOR SHARE;
  IF _venue_org IS DISTINCT FROM _ingredient_org THEN
    RAISE EXCEPTION 'A venue can only hold ingredients from its own organisation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER venue_ingredients_org_check BEFORE INSERT OR UPDATE OF venue_id, ingredient_id ON public.venue_ingredients FOR EACH ROW EXECUTE FUNCTION public.venue_ingredients_org_guard();
REVOKE EXECUTE ON FUNCTION public.venue_ingredients_org_guard() FROM PUBLIC, anon, authenticated;

-- Neither an ingredient nor a venue that already holds inventory may change organisation.
CREATE OR REPLACE FUNCTION public.org_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF NEW.organisation_id IS DISTINCT FROM OLD.organisation_id AND (
    (TG_TABLE_NAME = 'ingredients' AND EXISTS (SELECT 1 FROM public.venue_ingredients WHERE ingredient_id = OLD.id))
    OR (TG_TABLE_NAME = 'venues' AND EXISTS (SELECT 1 FROM public.venue_ingredients WHERE venue_id = OLD.id))
  ) THEN
    RAISE EXCEPTION 'Cannot change organisation while inventory exists' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ingredients_org_change BEFORE UPDATE OF organisation_id ON public.ingredients FOR EACH ROW EXECUTE FUNCTION public.org_change_guard();
CREATE TRIGGER venues_org_change BEFORE UPDATE OF organisation_id ON public.venues FOR EACH ROW EXECUTE FUNCTION public.org_change_guard();
REVOKE EXECUTE ON FUNCTION public.org_change_guard() FROM PUBLIC, anon, authenticated;

-- Grants: read only for signed-in users. service_role cannot update or delete history either.
ALTER TABLE public.ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingredient_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_ingredients ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_ingredient_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ingredients, public.ingredient_costs, public.venue_ingredients, public.venue_ingredient_costs, public.stock_movements FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.ingredients, public.ingredient_costs, public.venue_ingredients, public.venue_ingredient_costs, public.stock_movements TO authenticated;
GRANT ALL ON public.ingredients, public.ingredient_costs, public.venue_ingredients, public.venue_ingredient_costs TO service_role;
GRANT SELECT, INSERT ON public.stock_movements TO service_role;

-- Everyone in the venue (or organisation, for the shared definitions) reads; Super Admin reads all.
CREATE POLICY "Read own organisation ingredients" ON public.ingredients FOR SELECT TO authenticated
  USING (public.has_org_role(organisation_id, '{venue_manager,supervisor,bartender,viewer}'));
CREATE POLICY "Read own venue inventory" ON public.venue_ingredients FOR SELECT TO authenticated
  USING (public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender,viewer}'));
CREATE POLICY "Read own venue movements" ON public.stock_movements FOR SELECT TO authenticated
  USING (public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender,viewer}'));

-- Costs: Super Admin, and Venue Managers and Supervisors for their own venue or organisation.
CREATE POLICY "Read own organisation reference prices" ON public.ingredient_costs FOR SELECT TO authenticated
  USING (public.has_org_role((SELECT i.organisation_id FROM public.ingredients i WHERE i.id = ingredient_id), '{venue_manager,supervisor}'));
CREATE POLICY "Read own venue costs" ON public.venue_ingredient_costs FOR SELECT TO authenticated
  USING (public.has_venue_role((SELECT vi.venue_id FROM public.venue_ingredients vi WHERE vi.id = venue_ingredient_id), '{venue_manager,supervisor}'));

-- The history sequence is only advanced by inserts into stock_movements, never by clients directly.
REVOKE ALL ON SEQUENCE public.stock_movements_seq_seq FROM PUBLIC, anon, authenticated;
