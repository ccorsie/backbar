-- Back Bar database schema. Run once against a fresh Supabase (hosted or self-hosted) project.
-- Same order as the migrations, because my_role() picks by enum order.
create type public.app_role as enum ('admin', 'viewer', 'venue_manager', 'supervisor', 'bartender');

create table public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.app_role not null,
  unique (user_id, role)
);
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;
alter table public.user_roles enable row level security;
create policy "Users read own roles" on public.user_roles for select to authenticated using (user_id = auth.uid());

create table public.bar_state (
  id integer primary key default 1,
  data jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.bar_state to authenticated;
grant all on public.bar_state to service_role;
alter table public.bar_state enable row level security;

create or replace function public.has_role(_user_id uuid, _role public.app_role) returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where user_id = _user_id and role = _role) $$;

create or replace function public.admin_exists() returns boolean
language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.user_roles where role = 'admin') $$;
grant execute on function public.admin_exists() to anon, authenticated;

create policy "Signed-in users read bar" on public.bar_state for select to authenticated using (true);
create policy "Admins insert bar" on public.bar_state for insert to authenticated with check (public.has_role(auth.uid(), 'admin'));
create policy "Admins update bar" on public.bar_state for update to authenticated
  using (public.has_role(auth.uid(), 'admin')) with check (public.has_role(auth.uid(), 'admin'));

-- First account becomes admin; every later account is read-only.
-- Close public sign-up in auth settings (GOTRUE_DISABLE_SIGNUP=true) after the admin exists.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if not exists (select 1 from public.user_roles where role = 'admin') then
    insert into public.user_roles (user_id, role) values (new.id, 'admin');
  else
    insert into public.user_roles (user_id, role) values (new.id, 'viewer');
  end if;
  return new;
end;
$$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

alter publication supabase_realtime add table public.bar_state;

-- ===== Venues, venue menus and supply requests =====
create table public.venues (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  menus text[] not null default '{}',
  created_at timestamptz not null default now()
);
grant select, insert, update on public.venues to authenticated;
grant all on public.venues to service_role;
alter table public.venues enable row level security;

create table public.venue_members (
  user_id uuid primary key,
  venue_id uuid not null references public.venues(id) on delete cascade,
  created_at timestamptz not null default now()
);
grant select, insert, update, delete on public.venue_members to authenticated;
grant all on public.venue_members to service_role;
alter table public.venue_members enable row level security;

create table public.venue_requests (
  id uuid primary key default gen_random_uuid(),
  venue_id uuid not null references public.venues(id) on delete cascade,
  venue_name text not null,
  user_id uuid not null,
  user_email text not null default '',
  status text not null default 'submitted' check (status in ('submitted','in_progress','fulfilled','cancelled')),
  notes text not null default '',
  items jsonb not null default '[]'::jsonb,
  client_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update on public.venue_requests to authenticated;
grant all on public.venue_requests to service_role;
alter table public.venue_requests enable row level security;

create or replace function public.my_venue_id() returns uuid
language sql stable security definer set search_path = public
as $$ select m.venue_id from public.venue_members m join public.venues v on v.id = m.venue_id where m.user_id = auth.uid() and v.active $$;
grant execute on function public.my_venue_id() to authenticated;

create or replace function public.my_role() returns public.app_role
language sql stable security definer set search_path = public
as $$ select r.role from public.user_roles r where r.user_id = auth.uid() order by r.role limit 1 $$;

create or replace function public.has_venue_role(_venue uuid, _roles public.app_role[]) returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce(public.has_role(auth.uid(), 'admin') or (_venue is not null and public.my_venue_id() = _venue and public.my_role() = any(_roles)), false) $$;

revoke execute on function public.my_role() from public, anon;
grant execute on function public.my_role() to authenticated, service_role;
revoke execute on function public.has_venue_role(uuid, public.app_role[]) from public, anon;
grant execute on function public.has_venue_role(uuid, public.app_role[]) to authenticated, service_role;

create policy "Admins manage venues" on public.venues for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Members read own venue" on public.venues for select to authenticated using (id = public.my_venue_id());
create policy "Admins manage members" on public.venue_members for all to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Users read own membership" on public.venue_members for select to authenticated using (user_id = auth.uid());
create policy "Managers read own venue members" on public.venue_members for select to authenticated
  using (public.has_venue_role(venue_id, '{venue_manager}'));
create policy "Admins read requests" on public.venue_requests for select to authenticated using (public.has_role(auth.uid(),'admin'));
create policy "Admins update requests" on public.venue_requests for update to authenticated
  using (public.has_role(auth.uid(),'admin')) with check (public.has_role(auth.uid(),'admin'));
create policy "Venue reads own requests" on public.venue_requests for select to authenticated using (venue_id = public.my_venue_id());
create policy "Venue submits requests" on public.venue_requests for insert to authenticated
  with check (user_id = auth.uid() and public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender}') and status = 'submitted');

-- Venue accounts no longer read the whole bar; the app server hands them only their menus.
drop policy "Signed-in users read bar" on public.bar_state;
create policy "Admins read bar" on public.bar_state for select to authenticated using (public.has_role(auth.uid(),'admin'));

-- ===== Customer QR menus, venue delete/archive, cocktail photos =====
alter table public.venues add column public_token uuid not null default gen_random_uuid();
alter table public.venues add column deleted_at timestamptz;
create unique index venues_public_token_key on public.venues(public_token);
grant delete on public.venues to authenticated;
create or replace function public.my_venue_id() returns uuid
language sql stable security definer set search_path = public
as $$ select m.venue_id from public.venue_members m join public.venues v on v.id = m.venue_id where m.user_id = auth.uid() and v.active and v.deleted_at is null $$;
-- Create a PRIVATE storage bucket named "cocktail-images" (2 MB limit) first, then:
create policy "Admins read cocktail images" on storage.objects for select to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins upload cocktail images" on storage.objects for insert to authenticated with check (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins update cocktail images" on storage.objects for update to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));
create policy "Admins delete cocktail images" on storage.objects for delete to authenticated using (bucket_id = 'cocktail-images' and public.has_role(auth.uid(),'admin'));

-- ===== Phase 1A narrowly scoped function privileges =====
revoke execute on function public.admin_exists() from public;
grant execute on function public.admin_exists() to anon, authenticated, service_role;
revoke execute on function public.has_role(uuid, public.app_role) from public, anon;
grant execute on function public.has_role(uuid, public.app_role) to authenticated, service_role;
revoke execute on function public.my_venue_id() from public, anon;
grant execute on function public.my_venue_id() to authenticated, service_role;
revoke execute on function public.handle_new_user() from public, anon, authenticated;
grant execute on function public.handle_new_user() to service_role;

-- ===== Multi-venue inventory (Plan B1): organisations, ingredients, venue stock, costs, history and stock item requests =====
-- Migrations 0010 to 0017, unchanged and in order. Writes go only through the security-definer functions below; nobody has direct write access to these tables.
-- On an existing database, run only from this section once. scripts/migrate-inventory.ts then moves ingredients and stock lists out of bar_state.
-- A fresh database also needs its organisations created here, "Six by Nico" at least (see SELF_HOSTING.md).

-- ---- 0010_organisations.sql ----
-- Purely additive: organisations, a nullable venues.organisation_id, and two helpers. The not-null constraint on venues.organisation_id comes only after the data move.
CREATE TABLE public.organisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT organisations_name_key UNIQUE (name)
);
ALTER TABLE public.organisations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organisations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.organisations TO authenticated;
GRANT ALL ON public.organisations TO service_role;

ALTER TABLE public.venues ADD COLUMN organisation_id uuid REFERENCES public.organisations(id) ON DELETE RESTRICT;
CREATE INDEX venues_organisation_id_idx ON public.venues (organisation_id);

-- The organisation of the caller's own, active venue. Comes from the session, never from the browser.
CREATE OR REPLACE FUNCTION public.my_org_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT v.organisation_id FROM public.venues v WHERE v.id = public.my_venue_id() $$;

-- Super Admin, or a member of that organisation (through an active venue) holding one of the roles.
CREATE OR REPLACE FUNCTION public.has_org_role(_org uuid, _roles public.app_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT coalesce(public.has_role(auth.uid(), 'admin') OR (_org IS NOT NULL AND public.my_org_id() = _org AND public.my_role() = ANY(_roles)), false) $$;

REVOKE EXECUTE ON FUNCTION public.my_org_id() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_org_id() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.has_org_role(uuid, public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_org_role(uuid, public.app_role[]) TO authenticated, service_role;

CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'admin') OR id = public.my_org_id());

-- ---- 0011_inventory.sql ----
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

-- ---- 0012_stock_functions.sql ----
-- Purely additive: the only write path into the inventory tables. Every function takes the person and role from the session (auth.uid, has_venue_role), never from an argument.

-- Internal helpers: not callable by clients (execute revoked below). Definer functions that call them run as the owner.
CREATE OR REPLACE FUNCTION public.inventory_deny() RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END $$;

-- Authorises the caller for a venue_ingredients row and returns it locked. A missing row and a forbidden row look the same.
CREATE OR REPLACE FUNCTION public.inventory_lock_row(_vi uuid, _roles public.app_role[]) RETURNS public.venue_ingredients
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_ingredients;
BEGIN
  SELECT venue_id INTO _venue FROM public.venue_ingredients WHERE id = _vi;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, _roles) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_ingredients WHERE id = _vi FOR UPDATE;
  RETURN _row;
END $$;

-- Appends one movement naming the session's user. Call only while holding the row lock.
CREATE OR REPLACE FUNCTION public.inventory_log(_vi uuid, _venue uuid, _before numeric, _after numeric, _reason text, _note text) RETURNS void
LANGUAGE sql SET search_path = public
AS $$
  INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_id, actor_email, created_at)
  VALUES (_venue, _vi, _before, _after, _reason, _note, auth.uid(), coalesce((SELECT u.email FROM auth.users u WHERE u.id = auth.uid()), ''), clock_timestamp())
$$;

-- Rejects unknown keys and wrong value types in a jsonb field map.
CREATE OR REPLACE FUNCTION public.inventory_check_fields(_fields jsonb, _numeric text[], _text text[], _arrays text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE _k text; _t text;
BEGIN
  IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
  FOR _k IN SELECT jsonb_object_keys(_fields) LOOP
    _t := jsonb_typeof(_fields -> _k);
    IF _k = ANY(_numeric) THEN
      IF _t NOT IN ('number', 'null') THEN RAISE EXCEPTION 'Field % must be a number', _k USING ERRCODE = '22023'; END IF;
    ELSIF _k = ANY(_text) THEN
      IF _t NOT IN ('string', 'null') THEN RAISE EXCEPTION 'Field % must be text', _k USING ERRCODE = '22023'; END IF;
    ELSIF _k = ANY(_arrays) THEN
      IF _t <> 'array' OR EXISTS (SELECT 1 FROM jsonb_array_elements(_fields -> _k) e WHERE jsonb_typeof(e) <> 'string') THEN RAISE EXCEPTION 'Field % must be a list of text', _k USING ERRCODE = '22023'; END IF;
    ELSE
      RAISE EXCEPTION 'Unknown field %', _k USING ERRCODE = '22023';
    END IF;
  END LOOP;
END $$;

-- Sets a counted quantity. Locks the row, writes the quantity and the movement in one transaction, so concurrent updates both land in history.
CREATE OR REPLACE FUNCTION public.adjust_stock(_vi uuid, _qty numeric, _reason text, _note text DEFAULT NULL, _expected numeric DEFAULT NULL, _check_expected boolean DEFAULT false) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _qty IS NULL OR NOT (_qty >= 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reason IS NULL OR _reason NOT IN ('count', 'adjustment') THEN RAISE EXCEPTION 'Reason must be count or adjustment' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing its stock' USING ERRCODE = '22023'; END IF;
  -- Optimistic check for the page: when asked, refuse (SQLSTATE BB409, nothing written) if someone changed the quantity since the caller read _expected. null means Not counted.
  IF _check_expected AND _row.qty IS DISTINCT FROM _expected THEN RAISE EXCEPTION 'Quantity changed by someone else' USING ERRCODE = 'BB409'; END IF;
  UPDATE public.venue_ingredients SET qty = _qty, counted_at = now(), updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _qty, _reason, _note);
  RETURN _qty;
END $$;

CREATE OR REPLACE FUNCTION public.set_stock_minimum(_vi uuid, _min numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

-- Venue Manager and Super Admin only. Venue fields: product, bottle_ml, unit. Cost fields (price, supplier, item_code) go to the cost table.
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code']);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before editing it' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET
    product = CASE WHEN _fields ? 'product' THEN _fields ->> 'product' ELSE product END,
    unit = CASE WHEN _fields ? 'unit' THEN _fields ->> 'unit' ELSE unit END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    updated_at = now()
  WHERE id = _vi;
  IF _fields ?| ARRAY['price', 'supplier', 'item_code'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.remove_venue_ingredient(_vi uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Already removed' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET removed_at = now(), updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'removed', NULL);
END $$;

CREATE OR REPLACE FUNCTION public.restore_venue_ingredient(_vi uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  IF _row.removed_at IS NULL THEN RAISE EXCEPTION 'Not removed' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET removed_at = NULL, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'restored', NULL);
END $$;

-- Super Admin only: the shared definition. Fields: name, category, abv, substitutes, bottle_ml, and reference_price (cost table).
CREATE OR REPLACE FUNCTION public.update_ingredient(_id uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY['abv', 'bottle_ml', 'reference_price'], ARRAY['name', 'category'], ARRAY['substitutes']);
  PERFORM 1 FROM public.ingredients WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET
    name = CASE WHEN _fields ? 'name' THEN _fields ->> 'name' ELSE name END,
    category = CASE WHEN _fields ? 'category' THEN _fields ->> 'category' ELSE category END,
    abv = CASE WHEN _fields ? 'abv' THEN (_fields ->> 'abv')::numeric ELSE abv END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    substitutes = CASE WHEN _fields ? 'substitutes' THEN ARRAY(SELECT jsonb_array_elements_text(_fields -> 'substitutes')) ELSE substitutes END,
    updated_at = now()
  WHERE id = _id;
  IF _fields ? 'reference_price' THEN
    INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, (_fields ->> 'reference_price')::numeric)
    ON CONFLICT (ingredient_id) DO UPDATE SET reference_price = EXCLUDED.reference_price;
  END IF;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.inventory_deny(), public.inventory_lock_row(uuid, public.app_role[]), public.inventory_log(uuid, uuid, numeric, numeric, text, text), public.inventory_check_fields(jsonb, text[], text[], text[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric, text, text, numeric, boolean), public.set_stock_minimum(uuid, numeric), public.update_venue_ingredient(uuid, jsonb), public.remove_venue_ingredient(uuid), public.restore_venue_ingredient(uuid), public.update_ingredient(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_stock(uuid, numeric, text, text, numeric, boolean), public.set_stock_minimum(uuid, numeric), public.update_venue_ingredient(uuid, jsonb), public.remove_venue_ingredient(uuid), public.restore_venue_ingredient(uuid), public.update_ingredient(uuid, jsonb) TO authenticated, service_role;

-- ---- 0013_stock_item_requests.sql ----
-- Purely additive: requests for a new stock item or a quantity change at a venue, approved by a Venue Manager, Supervisor or Super Admin. Follows 0010 to 0012: signed-in users get SELECT only through RLS; every write goes through the security-definer functions below, which take the person, role and email from the session, never from an argument.

-- Internal helpers: not callable by clients (execute revoked below).
-- The same name matching as the unique index on ingredients (0011): ignore case and runs of spaces.
CREATE OR REPLACE FUNCTION public.inventory_norm_name(_name text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT lower(btrim(regexp_replace(_name, '\s+', ' ', 'g'))) $$;

-- The session user's email, from auth.users. Empty when there is none.
CREATE OR REPLACE FUNCTION public.inventory_email() RETURNS text
LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT coalesce((SELECT u.email FROM auth.users u WHERE u.id = auth.uid()), '') $$;

-- Text a client sends to the write functions, capped at the same lengths as the server function validators (src/lib/inventory.ts): category and product 200, unit 50, note and reason 1000.
CREATE OR REPLACE FUNCTION public.inventory_check_text(_category text, _product text, _unit text, _note text) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF length(_category) > 200 THEN RAISE EXCEPTION 'Category is too long' USING ERRCODE = '22023'; END IF;
  IF length(_product) > 200 THEN RAISE EXCEPTION 'Product is too long' USING ERRCODE = '22023'; END IF;
  IF length(_unit) > 50 THEN RAISE EXCEPTION 'Unit is too long' USING ERRCODE = '22023'; END IF;
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note is too long' USING ERRCODE = '22023'; END IF;
END $$;

CREATE TABLE public.stock_item_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  kind text NOT NULL CHECK (kind IN ('new', 'quantity')),
  name text CHECK (name IS NULL OR btrim(name) <> ''), -- for a quantity request, a copy of the item's name
  category text,
  product text,
  unit text,
  note text,
  quantity numeric NOT NULL CHECK (quantity > 0 AND quantity < 'Infinity'::numeric), -- what was asked for
  approved_quantity numeric CHECK (approved_quantity IS NULL OR (approved_quantity > 0 AND approved_quantity < 'Infinity'::numeric)), -- what the approver applied (may be amended)
  requested_by uuid NOT NULL,
  requester_email text NOT NULL CHECK (btrim(requester_email) <> ''),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  reason text,
  venue_ingredient_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- The item must belong to the request's venue; a row that has been requested about can never be deleted.
  CONSTRAINT stock_item_requests_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT stock_item_requests_new_has_name CHECK (kind <> 'new' OR name IS NOT NULL),
  CONSTRAINT stock_item_requests_quantity_has_item CHECK (kind <> 'quantity' OR venue_ingredient_id IS NOT NULL),
  CONSTRAINT stock_item_requests_reviewed_together CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT stock_item_requests_approved_quantity CHECK ((status = 'approved') = (approved_quantity IS NOT NULL))
);
CREATE INDEX stock_item_requests_venue_status_idx ON public.stock_item_requests (venue_id, status);
CREATE INDEX stock_item_requests_vi_idx ON public.stock_item_requests (venue_ingredient_id);
-- One pending request per venue for the same item: a new item by normalised name, an existing item by its row.
CREATE UNIQUE INDEX stock_item_requests_pending_new_key ON public.stock_item_requests (venue_id, public.inventory_norm_name(name)) WHERE status = 'pending' AND kind = 'new';
CREATE UNIQUE INDEX stock_item_requests_pending_quantity_key ON public.stock_item_requests (venue_ingredient_id) WHERE status = 'pending' AND kind = 'quantity';

ALTER TABLE public.stock_item_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.stock_item_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.stock_item_requests TO authenticated;
GRANT ALL ON public.stock_item_requests TO service_role;
-- Everyone at the venue reads its requests (a requester sees the status); Super Admin reads all.
CREATE POLICY "Read own venue requests" ON public.stock_item_requests FOR SELECT TO authenticated
  USING (public.has_venue_role(venue_id, '{venue_manager,supervisor,bartender,viewer}'));

-- Anyone at the venue (Super Admin: any venue) asks for a new item, or, with _venue_ingredient, for an existing item's quantity. Returns the request id.
CREATE OR REPLACE FUNCTION public.request_stock_item(_venue uuid, _name text, _category text, _product text, _unit text, _note text, _quantity numeric, _venue_ingredient uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _email text; _id uuid; _vi public.venue_ingredients; _clean text; _org uuid; _held public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor', 'bartender', 'viewer']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  IF _quantity IS NULL OR NOT (_quantity > 0 AND _quantity < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number above zero' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, _product, _unit, _note);
  BEGIN
    IF _venue_ingredient IS NOT NULL THEN
      -- A missing item and an item at another venue look the same.
      SELECT * INTO _vi FROM public.venue_ingredients WHERE id = _venue_ingredient AND venue_id = _venue;
      IF NOT FOUND THEN PERFORM public.inventory_deny(); END IF;
      IF _vi.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; ask a Venue Manager to restore it' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.stock_item_requests (venue_id, kind, name, note, quantity, requested_by, requester_email, venue_ingredient_id)
      VALUES (_venue, 'quantity', (SELECT i.name FROM public.ingredients i WHERE i.id = _vi.ingredient_id), _note, _quantity, auth.uid(), _email, _vi.id) RETURNING id INTO _id;
    ELSE
      _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
      IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
      SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue;
      IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
      SELECT vi.* INTO _held FROM public.ingredients i JOIN public.venue_ingredients vi ON vi.ingredient_id = i.id AND vi.venue_id = _venue
      WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      IF FOUND THEN
        IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; ask a Venue Manager to restore it' USING ERRCODE = '22023'; END IF;
        RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.stock_item_requests (venue_id, kind, name, category, product, unit, note, quantity, requested_by, requester_email)
      VALUES (_venue, 'new', _clean, _category, _product, _unit, _note, _quantity, auth.uid(), _email) RETURNING id INTO _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'There is already a pending request for this item at this venue' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Venue Manager or Supervisor at the venue, or Super Admin. One transaction, under a lock on the request: a second review sees it already decided. The approver may amend the quantity.
CREATE OR REPLACE FUNCTION public.review_stock_item(_id uuid, _approve boolean, _reason text DEFAULT NULL, _quantity numeric DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _r public.stock_item_requests; _email text; _qty numeric; _note text; _org uuid; _ing uuid; _clean text; _held public.venue_ingredients; _vid uuid;
BEGIN
  IF auth.uid() IS NULL OR _approve IS NULL THEN PERFORM public.inventory_deny(); END IF;
  -- A missing request and a forbidden one look the same.
  SELECT venue_id INTO _venue FROM public.stock_item_requests WHERE id = _id;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  IF length(_reason) > 1000 THEN RAISE EXCEPTION 'Reason is too long' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _r FROM public.stock_item_requests WHERE id = _id FOR UPDATE;
  IF _r.status <> 'pending' THEN RAISE EXCEPTION 'This request has already been reviewed' USING ERRCODE = '22023'; END IF;

  IF NOT _approve THEN
    UPDATE public.stock_item_requests SET status = 'rejected', reviewed_by = auth.uid(), reviewer_email = _email, reviewed_at = now(), reason = _reason WHERE id = _id;
    RETURN;
  END IF;

  _qty := coalesce(_quantity, _r.quantity);
  IF NOT (_qty > 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number above zero' USING ERRCODE = '22023'; END IF;
  _note := 'Requested by ' || _r.requester_email || '; approved by ' || _email || coalesce('; ' || nullif(btrim(_r.note), ''), '');

  IF _r.kind = 'quantity' THEN
    -- The same locked path as a direct count: row lock, quantity and movement in one transaction. It refuses a removed item, which rolls everything back.
    PERFORM public.adjust_stock(_r.venue_ingredient_id, _qty, 'count', _note);
    _vid := _r.venue_ingredient_id;
  ELSE
    SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _r.venue_id FOR SHARE;
    IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
    _clean := btrim(regexp_replace(_r.name, '\s+', ' ', 'g'));
    -- Link to the organisation's shared definition when the name exists; otherwise create it (with no reference price).
    SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category) VALUES (_org, _clean, _r.category) ON CONFLICT DO NOTHING RETURNING id INTO _ing;
      IF _ing IS NULL THEN
        SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      END IF;
    END IF;
    SELECT * INTO _held FROM public.venue_ingredients WHERE venue_id = _r.venue_id AND ingredient_id = _ing FOR UPDATE;
    IF FOUND THEN
      IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; restore it instead' USING ERRCODE = '22023'; END IF;
      RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
    END IF;
    -- Joins this venue only, with no cost row, counted at the approved quantity.
    INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, unit, qty, counted_at) VALUES (_r.venue_id, _ing, _r.product, _r.unit, _qty, now()) RETURNING id INTO _vid;
    PERFORM public.inventory_log(_vid, _r.venue_id, NULL, _qty, 'added', _note);
  END IF;

  UPDATE public.stock_item_requests SET status = 'approved', approved_quantity = _qty, reviewed_by = auth.uid(), reviewer_email = _email, reviewed_at = now(), reason = _reason, venue_ingredient_id = _vid WHERE id = _id;
END $$;

-- Acts directly for Venue Manager, Supervisor and Super Admin (their email on both sides of the movement); creates a pending request for everyone else. Returns the request id in both cases.
CREATE OR REPLACE FUNCTION public.add_venue_ingredient(_venue uuid, _name text, _category text, _product text, _unit text, _note text, _quantity numeric) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid;
BEGIN
  _id := public.request_stock_item(_venue, _name, _category, _product, _unit, _note, _quantity, NULL);
  IF public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.review_stock_item(_id, true, NULL, NULL); END IF;
  RETURN _id;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.inventory_norm_name(text), public.inventory_email(), public.inventory_check_text(text, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.request_stock_item(uuid, text, text, text, text, text, numeric, uuid), public.review_stock_item(uuid, boolean, text, numeric), public.add_venue_ingredient(uuid, text, text, text, text, text, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_stock_item(uuid, text, text, text, text, text, numeric, uuid), public.review_stock_item(uuid, boolean, text, numeric), public.add_venue_ingredient(uuid, text, text, text, text, text, numeric) TO authenticated, service_role;

-- ---- 0014_migrate_inventory.sql ----
-- Purely additive: the one function the data move (scripts/migrate-inventory.ts) calls, so every table is written in one transaction. service_role only; nobody signed in can call it.
-- It is re-runnable. Rows still exactly as the move left them (updated_at = created_at, not removed, no history other than 'migrated') follow the document, so later changes to it are picked up; any row someone has edited through the app since is left alone and counted as skipped.
-- A quantity or minimum that changes on an unedited row writes one more 'migrated' movement. Nothing is ever deleted: items that left the document stay in the tables.
CREATE OR REPLACE FUNCTION public.migrate_inventory(_plan jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r jsonb; _org uuid; _ing public.ingredients; _id uuid; _cur public.venue_ingredients; _cost public.venue_ingredient_costs; _vorg uuid; _vi uuid; _before numeric;
  _subs text[]; _changed boolean; _edited boolean;
  _c jsonb := jsonb_build_object('organisations_added', 0, 'venues_linked', 0, 'ingredients_added', 0, 'ingredients_updated', 0, 'ingredients_unchanged', 0, 'ingredients_skipped', 0,
                                  'rows_added', 0, 'rows_updated', 0, 'rows_unchanged', 0, 'rows_skipped', 0, 'movements_added', 0);
  _n text;
BEGIN
  IF _plan IS NULL OR jsonb_typeof(_plan) <> 'object' THEN RAISE EXCEPTION 'Plan must be an object' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_inventory'));

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'organisations', '[]')) LOOP
    INSERT INTO public.organisations (name) VALUES (r #>> '{}') ON CONFLICT (name) DO NOTHING;
    IF FOUND THEN _c := jsonb_set(_c, '{organisations_added}', to_jsonb((_c ->> 'organisations_added')::int + 1)); END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'venue_orgs', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    IF _org IS NULL THEN RAISE EXCEPTION 'Unknown organisation %', r ->> 'organisation' USING ERRCODE = '22023'; END IF;
    SELECT organisation_id INTO _vorg FROM public.venues WHERE id = (r ->> 'venue_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Unknown venue %', r ->> 'venue_id' USING ERRCODE = '22023'; END IF;
    IF _vorg IS NULL THEN
      UPDATE public.venues SET organisation_id = _org WHERE id = (r ->> 'venue_id')::uuid;
      _c := jsonb_set(_c, '{venues_linked}', to_jsonb((_c ->> 'venues_linked')::int + 1));
    ELSIF _vorg <> _org THEN RAISE EXCEPTION 'Venue % already belongs to another organisation', r ->> 'venue_id' USING ERRCODE = '23514';
    END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'ingredients', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    IF _org IS NULL THEN RAISE EXCEPTION 'Unknown organisation %', r ->> 'organisation' USING ERRCODE = '22023'; END IF;
    _subs := ARRAY(SELECT jsonb_array_elements_text(coalesce(r -> 'substitutes', '[]')));
    SELECT * INTO _ing FROM public.ingredients WHERE organisation_id = _org AND lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) = lower(btrim(regexp_replace(r ->> 'name', '\s+', ' ', 'g'))) FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category, abv, substitutes, bottle_ml) VALUES (_org, r ->> 'name', r ->> 'category', (r ->> 'abv')::numeric, _subs, (r ->> 'bottle_ml')::numeric) RETURNING id INTO _id;
      INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, (r ->> 'reference_price')::numeric);
      _c := jsonb_set(_c, '{ingredients_added}', to_jsonb((_c ->> 'ingredients_added')::int + 1));
    ELSIF _ing.updated_at <> _ing.created_at THEN
      _c := jsonb_set(_c, '{ingredients_skipped}', to_jsonb((_c ->> 'ingredients_skipped')::int + 1));
    ELSE
      SELECT c.reference_price IS DISTINCT FROM (r ->> 'reference_price')::numeric INTO _changed FROM (SELECT (SELECT reference_price FROM public.ingredient_costs WHERE ingredient_id = _ing.id) AS reference_price) c;
      IF _changed OR _ing.name IS DISTINCT FROM r ->> 'name' OR _ing.category IS DISTINCT FROM r ->> 'category' OR _ing.abv IS DISTINCT FROM (r ->> 'abv')::numeric OR _ing.bottle_ml IS DISTINCT FROM (r ->> 'bottle_ml')::numeric OR _ing.substitutes IS DISTINCT FROM _subs
         OR NOT EXISTS (SELECT 1 FROM public.ingredient_costs WHERE ingredient_id = _ing.id) THEN
        -- updated_at is deliberately left alone: it is what marks a row as edited through the app.
        UPDATE public.ingredients SET name = r ->> 'name', category = r ->> 'category', abv = (r ->> 'abv')::numeric, bottle_ml = (r ->> 'bottle_ml')::numeric, substitutes = _subs WHERE id = _ing.id;
        INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_ing.id, (r ->> 'reference_price')::numeric) ON CONFLICT (ingredient_id) DO UPDATE SET reference_price = EXCLUDED.reference_price;
        _c := jsonb_set(_c, '{ingredients_updated}', to_jsonb((_c ->> 'ingredients_updated')::int + 1));
      ELSE _c := jsonb_set(_c, '{ingredients_unchanged}', to_jsonb((_c ->> 'ingredients_unchanged')::int + 1));
      END IF;
    END IF;
  END LOOP;

  FOR r IN SELECT value FROM jsonb_array_elements(coalesce(_plan -> 'venue_ingredients', '[]')) LOOP
    SELECT id INTO _org FROM public.organisations WHERE name = r ->> 'organisation';
    SELECT * INTO _ing FROM public.ingredients WHERE organisation_id = _org AND lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))) = lower(btrim(regexp_replace(r ->> 'name', '\s+', ' ', 'g')));
    IF NOT FOUND THEN RAISE EXCEPTION 'No ingredient % for the stock row', r ->> 'name' USING ERRCODE = '22023'; END IF;
    SELECT * INTO _cur FROM public.venue_ingredients WHERE venue_id = (r ->> 'venue_id')::uuid AND ingredient_id = _ing.id FOR UPDATE;
    IF NOT FOUND THEN
      -- The organisation trigger refuses a venue that has no organisation or a different one.
      INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, bottle_ml, unit, qty, min_qty, counted_at)
      VALUES ((r ->> 'venue_id')::uuid, _ing.id, r ->> 'product', (r ->> 'bottle_ml')::numeric, r ->> 'unit', (r ->> 'qty')::numeric, (r ->> 'min_qty')::numeric, (r ->> 'counted_at')::timestamptz) RETURNING id INTO _vi;
      INSERT INTO public.venue_ingredient_costs (venue_ingredient_id, price, supplier, item_code) VALUES (_vi, (r ->> 'price')::numeric, r ->> 'supplier', r ->> 'item_code');
      INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_email) VALUES ((r ->> 'venue_id')::uuid, _vi, NULL, (r ->> 'qty')::numeric, 'migrated', 'Moved from the old document', 'system');
      _c := jsonb_set(jsonb_set(_c, '{rows_added}', to_jsonb((_c ->> 'rows_added')::int + 1)), '{movements_added}', to_jsonb((_c ->> 'movements_added')::int + 1));
    ELSE
      _edited := _cur.updated_at <> _cur.created_at OR _cur.removed_at IS NOT NULL OR EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.venue_ingredient_id = _cur.id AND m.reason <> 'migrated');
      IF _edited THEN
        _c := jsonb_set(_c, '{rows_skipped}', to_jsonb((_c ->> 'rows_skipped')::int + 1));
      ELSE
        SELECT * INTO _cost FROM public.venue_ingredient_costs WHERE venue_ingredient_id = _cur.id;
        IF NOT FOUND OR _cur.product IS DISTINCT FROM r ->> 'product' OR _cur.bottle_ml IS DISTINCT FROM (r ->> 'bottle_ml')::numeric OR _cur.unit IS DISTINCT FROM r ->> 'unit' OR _cur.qty IS DISTINCT FROM (r ->> 'qty')::numeric
           OR _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric OR _cur.counted_at IS DISTINCT FROM (r ->> 'counted_at')::timestamptz
           OR _cost.price IS DISTINCT FROM (r ->> 'price')::numeric OR _cost.supplier IS DISTINCT FROM r ->> 'supplier' OR _cost.item_code IS DISTINCT FROM r ->> 'item_code' THEN
          UPDATE public.venue_ingredients SET product = r ->> 'product', bottle_ml = (r ->> 'bottle_ml')::numeric, unit = r ->> 'unit', qty = (r ->> 'qty')::numeric, min_qty = (r ->> 'min_qty')::numeric, counted_at = (r ->> 'counted_at')::timestamptz WHERE id = _cur.id;
          INSERT INTO public.venue_ingredient_costs (venue_ingredient_id, price, supplier, item_code) VALUES (_cur.id, (r ->> 'price')::numeric, r ->> 'supplier', r ->> 'item_code')
            ON CONFLICT (venue_ingredient_id) DO UPDATE SET price = EXCLUDED.price, supplier = EXCLUDED.supplier, item_code = EXCLUDED.item_code;
          IF _cur.qty IS DISTINCT FROM (r ->> 'qty')::numeric OR _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric THEN
            INSERT INTO public.stock_movements (venue_id, venue_ingredient_id, qty_before, qty_after, reason, note, actor_email)
            VALUES (_cur.venue_id, _cur.id, _cur.qty, (r ->> 'qty')::numeric, 'migrated', 'Updated from the old document' || CASE WHEN _cur.min_qty IS DISTINCT FROM (r ->> 'min_qty')::numeric THEN '; minimum ' || coalesce(_cur.min_qty::text, 'none') || ' to ' || coalesce(r ->> 'min_qty', 'none') ELSE '' END, 'system');
            _c := jsonb_set(_c, '{movements_added}', to_jsonb((_c ->> 'movements_added')::int + 1));
          END IF;
          _c := jsonb_set(_c, '{rows_updated}', to_jsonb((_c ->> 'rows_updated')::int + 1));
        ELSE _c := jsonb_set(_c, '{rows_unchanged}', to_jsonb((_c ->> 'rows_unchanged')::int + 1));
        END IF;
      END IF;
    END IF;
  END LOOP;
  RETURN _c;
END $$;

REVOKE EXECUTE ON FUNCTION public.migrate_inventory(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.migrate_inventory(jsonb) TO service_role;

-- ---- 0015_direct_add_and_definitions.sql ----
-- Purely additive: two more write paths into the inventory tables, following 0012 and 0013 (person and role from the session via auth.uid and has_venue_role, never from an argument).
--   add_venue_ingredient_direct: Venue Manager and Supervisor at their venue, and Super Admin at any venue, add an item with no request. The quantity may be null (Not counted) or zero or more. Returns the new venue_ingredients id.
--   add_ingredient_definition: Super Admin only, for the recipe editor. Creates only the shared definition in an organisation, held by no venue. Returns the new ingredients id.

CREATE OR REPLACE FUNCTION public.add_venue_ingredient_direct(_venue uuid, _name text, _category text DEFAULT NULL, _product text DEFAULT NULL, _unit text DEFAULT NULL, _note text DEFAULT NULL, _quantity numeric DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _email text; _clean text; _org uuid; _ing uuid; _held public.venue_ingredients; _vid uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  _email := public.inventory_email();
  IF _email = '' THEN PERFORM public.inventory_deny(); END IF;
  -- null = Not counted; zero = Out of stock.
  IF _quantity IS NOT NULL AND NOT (_quantity >= 0 AND _quantity < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, _product, _unit, _note);
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL THEN RAISE EXCEPTION 'This venue has no organisation' USING ERRCODE = '22023'; END IF;
  BEGIN
    -- Link to the organisation's shared definition when the name exists; otherwise create it (with no reference price).
    SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
    IF NOT FOUND THEN
      INSERT INTO public.ingredients (organisation_id, name, category) VALUES (_org, _clean, _category) ON CONFLICT DO NOTHING RETURNING id INTO _ing;
      IF _ing IS NULL THEN
        SELECT i.id INTO _ing FROM public.ingredients i WHERE i.organisation_id = _org AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean);
      END IF;
    END IF;
    SELECT * INTO _held FROM public.venue_ingredients WHERE venue_id = _venue AND ingredient_id = _ing FOR UPDATE;
    IF FOUND THEN
      IF _held.removed_at IS NOT NULL THEN RAISE EXCEPTION 'This item is removed at this venue; restore it instead' USING ERRCODE = '22023'; END IF;
      RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.venue_ingredients (venue_id, ingredient_id, product, unit, qty, counted_at)
    VALUES (_venue, _ing, _product, _unit, _quantity, CASE WHEN _quantity IS NULL THEN NULL ELSE now() END) RETURNING id INTO _vid;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This item is already in this venue''s catalogue' USING ERRCODE = '22023';
  END;
  PERFORM public.inventory_log(_vid, _venue, NULL, _quantity, 'added', 'Added by ' || _email || coalesce('; ' || nullif(btrim(_note), ''), ''));
  RETURN _vid;
END $$;

CREATE OR REPLACE FUNCTION public.add_ingredient_definition(_org uuid, _name text, _category text DEFAULT NULL, _abv numeric DEFAULT NULL, _bottle_ml numeric DEFAULT NULL, _reference_price numeric DEFAULT NULL, _substitutes text[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _id uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.inventory_check_text(_category, NULL, NULL, NULL);
  IF _abv IS NOT NULL AND NOT (_abv >= 0 AND _abv <= 100) THEN RAISE EXCEPTION 'ABV must be between 0 and 100' USING ERRCODE = '22023'; END IF;
  IF _bottle_ml IS NOT NULL AND NOT (_bottle_ml >= 0 AND _bottle_ml < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Bottle size must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reference_price IS NOT NULL AND NOT (_reference_price >= 0 AND _reference_price < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Price must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  BEGIN
    INSERT INTO public.ingredients (organisation_id, name, category, abv, bottle_ml, substitutes) VALUES (_org, _clean, _category, _abv, _bottle_ml, coalesce(_substitutes, '{}')) RETURNING id INTO _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An ingredient with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  IF _reference_price IS NOT NULL THEN INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, _reference_price); END IF;
  RETURN _id;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.add_venue_ingredient_direct(uuid, text, text, text, text, text, numeric), public.add_ingredient_definition(uuid, text, text, numeric, numeric, numeric, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_venue_ingredient_direct(uuid, text, text, text, text, text, numeric), public.add_ingredient_definition(uuid, text, text, numeric, numeric, numeric, text[]) TO authenticated, service_role;

-- ---- 0016_inventory_rls_initplan.sql ----
-- Same access rules as 0010, 0011 and 0013, rewritten so the session helpers run once per query instead of once per row. Each helper call is wrapped in a scalar subquery, which Postgres evaluates once (an InitPlan). Meaning is unchanged: Super Admin reads all; everyone else reads their own active venue or organisation only, and only for the listed roles. A venue-less user, or one at an inactive or deleted venue, still gets nothing, because my_venue_id() and my_org_id() are then null and a comparison with null is never true.

DROP POLICY "Admins and members read organisation" ON public.organisations;
CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR id = (SELECT public.my_org_id()));

DROP POLICY "Read own organisation ingredients" ON public.ingredients;
CREATE POLICY "Read own organisation ingredients" ON public.ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue inventory" ON public.venue_ingredients;
CREATE POLICY "Read own venue inventory" ON public.venue_ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue movements" ON public.stock_movements;
CREATE POLICY "Read own venue movements" ON public.stock_movements FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

DROP POLICY "Read own venue requests" ON public.stock_item_requests;
CREATE POLICY "Read own venue requests" ON public.stock_item_requests FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

-- Costs: Super Admin, and Venue Managers and Supervisors for their own venue or organisation.
DROP POLICY "Read own organisation reference prices" ON public.ingredient_costs;
CREATE POLICY "Read own organisation reference prices" ON public.ingredient_costs FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (EXISTS (SELECT 1 FROM public.ingredients i WHERE i.id = ingredient_id AND i.organisation_id = (SELECT public.my_org_id())) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));

DROP POLICY "Read own venue costs" ON public.venue_ingredient_costs;
CREATE POLICY "Read own venue costs" ON public.venue_ingredient_costs FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (EXISTS (SELECT 1 FROM public.venue_ingredients vi WHERE vi.id = venue_ingredient_id AND vi.venue_id = (SELECT public.my_venue_id())) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));

-- ---- 0017_bar_state_save_and_rename.sql ----
-- Super Admin functions that keep bar_state (recipes, menus, wines) apart from the inventory tables. Follows 0005 and 0012: fixed search_path, execute revoked from PUBLIC and anon, person and role from the session.
--   save_bar_state: the app's only write to bar_state. It never stores ingredients or stock (they live in the inventory tables now), and it keeps the old document's own ingredients and stock keys exactly as they were, so the old code can still be put back and the data move re-run until Plan B1 Task 9 Step 7 removes them.
--   rename_ingredient: renames a shared definition, the same-named definition in every other organisation (recipes are one shared library linked by name), and every recipe line, stock wine link, shelf and shopping entry using the old name, in one transaction. Returns how many recipes changed.
--   rename_ingredient_impact: the organisations a rename would change, for the confirm dialog.
--   update_ingredient (replaces 0012's): no longer accepts name, so a rename can only go through rename_ingredient.

CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.bar_state AS b (id, data, updated_at) VALUES (1, _data - 'ingredients' - 'stock' - 'venueStock', now())
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data || (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(b.data) e WHERE e.key IN ('ingredients', 'stock')),
    updated_at = now();
END $$;

-- Organisations holding a definition whose name matches this one's (ignoring case and spacing), this one's included, sorted by name.
CREATE OR REPLACE FUNCTION public.rename_ingredient_impact(_id uuid) RETURNS TABLE (organisation text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _old text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT i.name INTO _old FROM public.ingredients i WHERE i.id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT DISTINCT o.name FROM public.ingredients i JOIN public.organisations o ON o.id = i.organisation_id
    WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY o.name;
END $$;

CREATE OR REPLACE FUNCTION public.rename_ingredient(_id uuid, _name text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _old text; _clean text; _doc jsonb; _n integer := 0; _key text; _d record; _clash text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _old FROM public.ingredients i WHERE i.id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  IF _old = _clean THEN RETURN 0; END IF;
  -- Every organisation's definition with the old name (ignoring case and spacing), locked in id order so two renames can't deadlock.
  PERFORM 1 FROM public.ingredients i WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY i.id FOR UPDATE;
  -- Refuse the whole rename if the new name is already another definition in any organisation involved.
  SELECT o.name INTO _clash FROM public.ingredients i JOIN public.organisations o ON o.id = i.organisation_id
  WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_clean) AND public.inventory_norm_name(i.name) <> public.inventory_norm_name(_old)
    AND i.organisation_id IN (SELECT m.organisation_id FROM public.ingredients m WHERE public.inventory_norm_name(m.name) = public.inventory_norm_name(_old))
  ORDER BY o.name LIMIT 1;
  IF _clash IS NOT NULL THEN RAISE EXCEPTION 'An ingredient named % already exists in %', _clean, _clash USING ERRCODE = '22023'; END IF;
  FOR _d IN SELECT i.id, i.name, i.organisation_id FROM public.ingredients i WHERE public.inventory_norm_name(i.name) = public.inventory_norm_name(_old) ORDER BY i.id LOOP
    BEGIN
      UPDATE public.ingredients SET name = _clean, updated_at = now() WHERE id = _d.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'An ingredient named % already exists in %', _clean, (SELECT o.name FROM public.organisations o WHERE o.id = _d.organisation_id) USING ERRCODE = '22023';
    END;
    -- Substitutes name other definitions in the same organisation, by that organisation's spelling.
    UPDATE public.ingredients SET substitutes = array_replace(substitutes, _d.name, _clean), updated_at = now() WHERE organisation_id = _d.organisation_id AND _d.name = ANY(substitutes);
  END LOOP;

  -- Recipes, stock wine links, shelf and shopping list: every entry whose name matches the old one (ignoring case and spacing) takes the new name.
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  IF jsonb_typeof(_doc -> 'cocktails') = 'array' THEN
    SELECT count(*) INTO _n FROM jsonb_array_elements(_doc -> 'cocktails') c
    WHERE jsonb_typeof(c -> 'ingredients') = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(c -> 'ingredients') r WHERE public.inventory_norm_name(r ->> 'name') = public.inventory_norm_name(_old));
    _doc := jsonb_set(_doc, '{cocktails}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(c -> 'ingredients') = 'array' THEN jsonb_set(c, '{ingredients}', (
        SELECT coalesce(jsonb_agg(CASE WHEN public.inventory_norm_name(r ->> 'name') = public.inventory_norm_name(_old) THEN jsonb_set(r, '{name}', to_jsonb(_clean)) ELSE r END ORDER BY ro), '[]'::jsonb)
        FROM jsonb_array_elements(c -> 'ingredients') WITH ORDINALITY AS x(r, ro))) ELSE c END ORDER BY co), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'cocktails') WITH ORDINALITY AS y(c, co)));
  END IF;
  IF jsonb_typeof(_doc -> 'wines') = 'array' THEN
    _doc := jsonb_set(_doc, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN public.inventory_norm_name(w ->> 'stockItem') = public.inventory_norm_name(_old) THEN jsonb_set(w, '{stockItem}', to_jsonb(_clean)) ELSE w END ORDER BY wo), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'wines') WITH ORDINALITY AS z(w, wo)));
  END IF;
  -- Shelf and shopping list: replace the name, keeping order and dropping a duplicate when the new name was already there.
  FOREACH _key IN ARRAY ARRAY['shelf', 'shopping'] LOOP
    IF jsonb_typeof(_doc -> _key) = 'array' THEN
      _doc := jsonb_set(_doc, ARRAY[_key], (
        SELECT coalesce(jsonb_agg(d.v ORDER BY d.o), '[]'::jsonb) FROM (
          SELECT DISTINCT ON (s.v) s.v, s.o FROM (
            SELECT CASE WHEN public.inventory_norm_name(e #>> '{}') = public.inventory_norm_name(_old) THEN to_jsonb(_clean) ELSE e END AS v, o FROM jsonb_array_elements(_doc -> _key) WITH ORDINALITY AS q(e, o)
          ) s ORDER BY s.v, s.o
        ) d));
    END IF;
  END LOOP;
  UPDATE public.bar_state SET data = _doc, updated_at = now() WHERE id = 1;
  RETURN _n;
END $$;

-- Super Admin only: the shared definition. Fields: category, abv, substitutes, bottle_ml, and reference_price (cost table). Not name: see rename_ingredient.
CREATE OR REPLACE FUNCTION public.update_ingredient(_id uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY['abv', 'bottle_ml', 'reference_price'], ARRAY['category'], ARRAY['substitutes']);
  PERFORM 1 FROM public.ingredients WHERE id = _id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such ingredient' USING ERRCODE = '22023'; END IF;
  UPDATE public.ingredients SET
    category = CASE WHEN _fields ? 'category' THEN _fields ->> 'category' ELSE category END,
    abv = CASE WHEN _fields ? 'abv' THEN (_fields ->> 'abv')::numeric ELSE abv END,
    bottle_ml = CASE WHEN _fields ? 'bottle_ml' THEN (_fields ->> 'bottle_ml')::numeric ELSE bottle_ml END,
    substitutes = CASE WHEN _fields ? 'substitutes' THEN ARRAY(SELECT jsonb_array_elements_text(_fields -> 'substitutes')) ELSE substitutes END,
    updated_at = now()
  WHERE id = _id;
  IF _fields ? 'reference_price' THEN
    INSERT INTO public.ingredient_costs (ingredient_id, reference_price) VALUES (_id, (_fields ->> 'reference_price')::numeric)
    ON CONFLICT (ingredient_id) DO UPDATE SET reference_price = EXCLUDED.reference_price;
  END IF;
END $$;

REVOKE EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text), public.rename_ingredient_impact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_bar_state(jsonb), public.rename_ingredient(uuid, text), public.rename_ingredient_impact(uuid) TO authenticated, service_role;

-- ---- 0018_inventory_switch.sql: NOT included here; applied to live by hand on 3 Nov 2026. Run it last on a fresh project. ----
-- On a database moved from the old document it is the last step (Plan B1 Task 9 Step 7): venues.organisation_id NOT NULL, the direct bar_state write policies dropped,
-- and the old ingredients and stock removed from bar_state, in one transaction. Read its header first and run it from drizzle/migrations/0018_inventory_switch.sql.
