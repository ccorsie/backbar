-- Back Bar database schema. Run once against a fresh Supabase (hosted or self-hosted) project.
-- Same order as the migrations, because my_role() picks by enum order.
create type public.app_role as enum ('admin', 'user_admin', 'viewer', 'venue_manager', 'supervisor', 'bartender'); -- user_admin: 0027 adds it after 'admin' on an existing project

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

-- ---- 0018_inventory_switch.sql: NOT included here; applied to live by hand on 3 Nov 2026. On a fresh project run it after this file, before 0026. ----
-- On a database moved from the old document it is the last step (Plan B1 Task 9 Step 7): venues.organisation_id NOT NULL, the direct bar_state write policies dropped,
-- and the old ingredients and stock removed from bar_state, in one transaction. Read its header first and run it from drizzle/migrations/0018_inventory_switch.sql.

-- ===== Purchasing (Plan B2): suppliers, venue supplier details, par levels, orders, deliveries and request lines =====
-- Migrations 0019 to 0025, unchanged and in order. Writes go only through the security-definer functions below; nobody has direct write access to these tables.
-- On an existing database, run only from this section once, then scripts/migrate-purchasing.ts (dry run, --apply, --check) and, last, 0026 by hand (see below).

-- ---- 0019_purchasing_tables.sql ----
-- Purchasing (Plan B2, Task 1): suppliers, venue supplier details, orders, deliveries and request lines, a supplier link on each venue item's costs, and a par level next to the minimum. Additive apart from widening the stock_movements reason list and redefining set_stock_minimum and update_venue_ingredient (all existing behaviour kept).
-- Follows 0011 to 0016: RLS on every table, signed-in users get SELECT only, helpers wrapped in scalar subqueries (one InitPlan per query), every write through a security-definer function taking the person and role from the session.
-- Order, delivery and request-line functions come in later tasks; the tables carry their columns now.

-- Text caps for purchasing writes: names and short fields 200, notes 1000 (spec section 2).
CREATE OR REPLACE FUNCTION public.purchasing_check_text(_label text, _value text, _max int) RETURNS void
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF length(_value) > _max THEN RAISE EXCEPTION '% is too long', _label USING ERRCODE = '22023'; END IF;
END $$;

-- Brand supplier list, managed by the Super Admin. Archived suppliers stay on old orders and links but can't be newly linked or ordered from.
CREATE TABLE public.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  phone text CHECK (length(phone) <= 200),
  email text CHECK (length(email) <= 200),
  website text CHECK (length(website) <= 200),
  notes text CHECK (length(notes) <= 1000),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- One name per organisation, ignoring case and runs of spaces (the same matching as ingredients).
CREATE UNIQUE INDEX suppliers_org_name_key ON public.suppliers (organisation_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- A venue's own account with a supplier of its organisation. One row per venue and supplier.
CREATE TABLE public.venue_suppliers (
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  account_number text CHECK (length(account_number) <= 200),
  contact text CHECK (length(contact) <= 200),
  order_cutoff text CHECK (length(order_cutoff) <= 200),
  delivery_days text CHECK (length(delivery_days) <= 200),
  notes text CHECK (length(notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (venue_id, supplier_id)
);
CREATE INDEX venue_suppliers_supplier_idx ON public.venue_suppliers (supplier_id);

-- Each venue item's supplier (replaces the free-text supplier, which stays until the data move has linked every item).
ALTER TABLE public.venue_ingredient_costs ADD COLUMN supplier_id uuid REFERENCES public.suppliers(id) ON DELETE RESTRICT;
CREATE INDEX venue_ingredient_costs_supplier_idx ON public.venue_ingredient_costs (supplier_id);

-- Par: the level a suggested order fills up to. Never below the minimum when both are set.
ALTER TABLE public.venue_ingredients ADD COLUMN par_qty numeric CHECK (par_qty IS NULL OR (par_qty >= 0 AND par_qty < 'Infinity'::numeric));
ALTER TABLE public.venue_ingredients ADD CONSTRAINT venue_ingredients_par_at_least_min CHECK (par_qty IS NULL OR min_qty IS NULL OR par_qty >= min_qty);

-- History gains deliveries and price changes (still append-only).
ALTER TABLE public.stock_movements DROP CONSTRAINT stock_movements_reason_check;
ALTER TABLE public.stock_movements ADD CONSTRAINT stock_movements_reason_check CHECK (reason IN ('migrated','count','adjustment','minimum','added','removed','restored','delivery','price'));

-- Orders: draft -> sent -> part_received -> received; cancelled from draft or sent. version starts at 1 and is bumped by every change, for conflict checks.
-- closed_by/at record who cancelled an order or closed a part-received one.
CREATE TABLE public.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  supplier_id uuid NOT NULL REFERENCES public.suppliers(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'part_received', 'received', 'cancelled')),
  notes text CHECK (length(notes) <= 1000),
  version int NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by uuid NOT NULL,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_by uuid,
  sent_by_email text,
  sent_at timestamptz,
  closed_by uuid,
  closed_by_email text,
  closed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_orders_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT purchase_orders_draft_unsent CHECK (status <> 'draft' OR (sent_at IS NULL AND closed_at IS NULL)),
  CONSTRAINT purchase_orders_sent_has_time CHECK (status NOT IN ('sent', 'part_received', 'received') OR sent_at IS NOT NULL),
  CONSTRAINT purchase_orders_cancelled_closed CHECK (status <> 'cancelled' OR closed_at IS NOT NULL)
);
CREATE INDEX purchase_orders_venue_status_idx ON public.purchase_orders (venue_id, status);
CREATE INDEX purchase_orders_supplier_idx ON public.purchase_orders (supplier_id);

-- Request lines: one row per line of a venue_requests basket. The item link is set when the line matches the venue's list; cocktails and unmatched lines stay as notes.
-- venue_requests gets a (id, venue_id) key so a line's venue must be its request's venue.
ALTER TABLE public.venue_requests ADD CONSTRAINT venue_requests_id_venue_key UNIQUE (id, venue_id);
CREATE TABLE public.venue_request_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('ingredient', 'wine', 'cocktail')),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200), -- a copy of the line's name, as sent
  venue_ingredient_id uuid,
  qty_requested numeric NOT NULL CHECK (qty_requested > 0 AND qty_requested < 'Infinity'::numeric),
  qty_approved numeric CHECK (qty_approved IS NULL OR (qty_approved > 0 AND qty_approved < 'Infinity'::numeric)),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'ordered', 'received')),
  note text CHECK (length(note) <= 1000), -- the requester's
  reason text CHECK (length(reason) <= 1000), -- the reviewer's
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  order_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT venue_request_lines_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT venue_request_lines_request_fkey FOREIGN KEY (request_id, venue_id) REFERENCES public.venue_requests (id, venue_id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT venue_request_lines_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT venue_request_lines_reviewed_together CHECK ((status = 'pending') = (reviewed_at IS NULL)),
  CONSTRAINT venue_request_lines_approved_quantity CHECK (status NOT IN ('approved', 'ordered', 'received') OR qty_approved IS NOT NULL),
  CONSTRAINT venue_request_lines_ordered_has_line CHECK (status NOT IN ('ordered', 'received') OR order_line_id IS NOT NULL)
);
CREATE INDEX venue_request_lines_request_idx ON public.venue_request_lines (request_id);
CREATE INDEX venue_request_lines_venue_status_idx ON public.venue_request_lines (venue_id, status);
CREATE INDEX venue_request_lines_vi_idx ON public.venue_request_lines (venue_ingredient_id);

-- Order lines: product, item code and expected price are copies taken when the line is added, so later catalogue edits don't rewrite the order.
CREATE TABLE public.purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  venue_ingredient_id uuid NOT NULL,
  qty_ordered numeric NOT NULL CHECK (qty_ordered > 0 AND qty_ordered < 'Infinity'::numeric AND qty_ordered = trunc(qty_ordered)),
  expected_price numeric CHECK (expected_price IS NULL OR (expected_price >= 0 AND expected_price < 'Infinity'::numeric)),
  product text CHECK (length(product) <= 200),
  item_code text CHECK (length(item_code) <= 200),
  request_line_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT purchase_order_lines_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT purchase_order_lines_id_order_venue_key UNIQUE (id, order_id, venue_id),
  CONSTRAINT purchase_order_lines_order_fkey FOREIGN KEY (order_id, venue_id) REFERENCES public.purchase_orders (id, venue_id) ON DELETE CASCADE ON UPDATE RESTRICT,
  CONSTRAINT purchase_order_lines_vi_fkey FOREIGN KEY (venue_ingredient_id, venue_id) REFERENCES public.venue_ingredients (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT purchase_order_lines_request_line_fkey FOREIGN KEY (request_line_id, venue_id) REFERENCES public.venue_request_lines (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX purchase_order_lines_order_idx ON public.purchase_order_lines (order_id);
CREATE INDEX purchase_order_lines_vi_idx ON public.purchase_order_lines (venue_ingredient_id);
-- A request line goes into at most one order line.
CREATE UNIQUE INDEX purchase_order_lines_request_line_key ON public.purchase_order_lines (request_line_id) WHERE request_line_id IS NOT NULL;
ALTER TABLE public.venue_request_lines ADD CONSTRAINT venue_request_lines_order_line_fkey FOREIGN KEY (order_line_id, venue_id) REFERENCES public.purchase_order_lines (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
CREATE INDEX venue_request_lines_order_line_idx ON public.venue_request_lines (order_line_id);

-- Deliveries. The client key makes a retried submit a no-op: unique per order.
CREATE TABLE public.goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  client_key text NOT NULL CHECK (btrim(client_key) <> '' AND length(client_key) <= 200),
  note text CHECK (length(note) <= 1000),
  received_by uuid NOT NULL,
  received_by_email text NOT NULL DEFAULT '',
  received_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT goods_receipts_order_client_key UNIQUE (order_id, client_key),
  CONSTRAINT goods_receipts_id_order_venue_key UNIQUE (id, order_id, venue_id),
  CONSTRAINT goods_receipts_order_fkey FOREIGN KEY (order_id, venue_id) REFERENCES public.purchase_orders (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX goods_receipts_venue_idx ON public.goods_receipts (venue_id);

-- A receipt line's order line must belong to the receipt's order (both keys carry order and venue).
CREATE TABLE public.goods_receipt_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL,
  order_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  order_line_id uuid NOT NULL,
  qty_received numeric NOT NULL CHECK (qty_received >= 0 AND qty_received < 'Infinity'::numeric),
  invoice_price numeric CHECK (invoice_price IS NULL OR (invoice_price >= 0 AND invoice_price < 'Infinity'::numeric)),
  CONSTRAINT goods_receipt_lines_receipt_line_key UNIQUE (receipt_id, order_line_id),
  CONSTRAINT goods_receipt_lines_receipt_fkey FOREIGN KEY (receipt_id, order_id, venue_id) REFERENCES public.goods_receipts (id, order_id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT goods_receipt_lines_order_line_fkey FOREIGN KEY (order_line_id, order_id, venue_id) REFERENCES public.purchase_order_lines (id, order_id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT
);
CREATE INDEX goods_receipt_lines_order_line_idx ON public.goods_receipt_lines (order_line_id);
CREATE INDEX goods_receipt_lines_venue_idx ON public.goods_receipt_lines (venue_id);

-- A venue only deals with its own organisation's suppliers, whoever writes (service key included). FOR SHARE keeps the venue and supplier from changing organisation until this write commits.
CREATE OR REPLACE FUNCTION public.purchasing_supplier_org_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _venue_org uuid; _supplier_org uuid;
BEGIN
  IF NEW.supplier_id IS NULL THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'venue_ingredient_costs' THEN
    SELECT vi.venue_id INTO _venue FROM public.venue_ingredients vi WHERE vi.id = NEW.venue_ingredient_id;
  ELSE
    _venue := NEW.venue_id;
  END IF;
  SELECT v.organisation_id INTO _venue_org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  SELECT s.organisation_id INTO _supplier_org FROM public.suppliers s WHERE s.id = NEW.supplier_id FOR SHARE;
  IF _venue_org IS NULL OR _venue_org IS DISTINCT FROM _supplier_org THEN
    RAISE EXCEPTION 'A venue can only use suppliers from its own organisation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER venue_suppliers_org_check BEFORE INSERT OR UPDATE OF venue_id, supplier_id ON public.venue_suppliers FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
CREATE TRIGGER purchase_orders_org_check BEFORE INSERT OR UPDATE OF venue_id, supplier_id ON public.purchase_orders FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
CREATE TRIGGER venue_ingredient_costs_supplier_org_check BEFORE INSERT OR UPDATE OF venue_ingredient_id, supplier_id ON public.venue_ingredient_costs FOR EACH ROW EXECUTE FUNCTION public.purchasing_supplier_org_guard();
REVOKE EXECUTE ON FUNCTION public.purchasing_supplier_org_guard() FROM PUBLIC, anon, authenticated;

-- A supplier in use can't move to another organisation; neither can a venue that has suppliers or orders (org_change_guard covers venues holding inventory).
CREATE OR REPLACE FUNCTION public.purchasing_org_change_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF NEW.organisation_id IS DISTINCT FROM OLD.organisation_id AND (
    (TG_TABLE_NAME = 'suppliers' AND (EXISTS (SELECT 1 FROM public.venue_suppliers WHERE supplier_id = OLD.id) OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE supplier_id = OLD.id) OR EXISTS (SELECT 1 FROM public.venue_ingredient_costs WHERE supplier_id = OLD.id)))
    OR (TG_TABLE_NAME = 'venues' AND (EXISTS (SELECT 1 FROM public.venue_suppliers WHERE venue_id = OLD.id) OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE venue_id = OLD.id)))
  ) THEN
    RAISE EXCEPTION 'Cannot change organisation while suppliers or orders use it' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER suppliers_org_change BEFORE UPDATE OF organisation_id ON public.suppliers FOR EACH ROW EXECUTE FUNCTION public.purchasing_org_change_guard();
CREATE TRIGGER venues_purchasing_org_change BEFORE UPDATE OF organisation_id ON public.venues FOR EACH ROW EXECUTE FUNCTION public.purchasing_org_change_guard();
REVOKE EXECUTE ON FUNCTION public.purchasing_org_change_guard() FROM PUBLIC, anon, authenticated;

-- Grants: read only for signed-in users, through the policies below.
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.goods_receipt_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.venue_request_lines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines TO authenticated;
GRANT ALL ON public.suppliers, public.venue_suppliers, public.purchase_orders, public.purchase_order_lines, public.goods_receipts, public.goods_receipt_lines, public.venue_request_lines TO service_role;

-- Super Admin reads all; Venue Managers and Supervisors read their own organisation's suppliers and their own venue's rows. Bartenders and Viewers read none.
CREATE POLICY "Read own organisation suppliers" ON public.suppliers FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue supplier details" ON public.venue_suppliers FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue orders" ON public.purchase_orders FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue order lines" ON public.purchase_order_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue receipts" ON public.goods_receipts FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue receipt lines" ON public.goods_receipt_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));
CREATE POLICY "Read own venue request lines" ON public.venue_request_lines FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])));

-- Super Admin only. A null _id creates a supplier in _org; otherwise edits it (_org, if given, must be its organisation). Fields: name, phone, email, website, notes. Returns the id.
CREATE OR REPLACE FUNCTION public.save_supplier(_id uuid, _org uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.suppliers; _name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['name', 'phone', 'email', 'website', 'notes']);
  PERFORM public.purchasing_check_text('Phone', _fields ->> 'phone', 200);
  PERFORM public.purchasing_check_text('Email', _fields ->> 'email', 200);
  PERFORM public.purchasing_check_text('Website', _fields ->> 'website', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  IF _id IS NULL OR _fields ? 'name' THEN
    _name := btrim(regexp_replace(coalesce(_fields ->> 'name', ''), '\s+', ' ', 'g'));
    IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.suppliers (organisation_id, name, phone, email, website, notes)
      VALUES (_org, _name, _fields ->> 'phone', _fields ->> 'email', _fields ->> 'website', _fields ->> 'notes') RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.suppliers WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row.organisation_id THEN RAISE EXCEPTION 'A supplier cannot move to another organisation' USING ERRCODE = '22023'; END IF;
      UPDATE public.suppliers SET
        name = CASE WHEN _fields ? 'name' THEN _name ELSE name END,
        phone = CASE WHEN _fields ? 'phone' THEN _fields ->> 'phone' ELSE phone END,
        email = CASE WHEN _fields ? 'email' THEN _fields ->> 'email' ELSE email END,
        website = CASE WHEN _fields ? 'website' THEN _fields ->> 'website' ELSE website END,
        notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
        updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A supplier with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Super Admin only. Archiving keeps the supplier on old orders and links; restoring clears it.
CREATE OR REPLACE FUNCTION public.archive_supplier(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  UPDATE public.suppliers SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
END $$;

-- Venue Manager at the venue, or Super Admin. Creates or edits the venue's details with one of its organisation's suppliers. Fields: account_number, contact, order_cutoff, delivery_days, notes.
CREATE OR REPLACE FUNCTION public.save_venue_supplier(_venue uuid, _supplier uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['account_number', 'contact', 'order_cutoff', 'delivery_days', 'notes']);
  PERFORM public.purchasing_check_text('Account number', _fields ->> 'account_number', 200);
  PERFORM public.purchasing_check_text('Contact', _fields ->> 'contact', 200);
  PERFORM public.purchasing_check_text('Order cut-off', _fields ->> 'order_cutoff', 200);
  PERFORM public.purchasing_check_text('Delivery days', _fields ->> 'delivery_days', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = _supplier AND s.organisation_id = _org) THEN
    RAISE EXCEPTION 'No such supplier for this venue''s organisation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_suppliers (venue_id, supplier_id) VALUES (_venue, _supplier) ON CONFLICT DO NOTHING;
  UPDATE public.venue_suppliers SET
    account_number = CASE WHEN _fields ? 'account_number' THEN _fields ->> 'account_number' ELSE account_number END,
    contact = CASE WHEN _fields ? 'contact' THEN _fields ->> 'contact' ELSE contact END,
    order_cutoff = CASE WHEN _fields ? 'order_cutoff' THEN _fields ->> 'order_cutoff' ELSE order_cutoff END,
    delivery_days = CASE WHEN _fields ? 'delivery_days' THEN _fields ->> 'delivery_days' ELSE delivery_days END,
    notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
    updated_at = now()
  WHERE venue_id = _venue AND supplier_id = _supplier;
END $$;

-- Supervisor and above, like minimums. null clears the par; a par needs no minimum, but is never below one. Recorded as a 'minimum' movement whose note starts with "par".
CREATE OR REPLACE FUNCTION public.set_stock_par(_vi uuid, _par numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _par IS NOT NULL AND NOT (_par >= 0 AND _par < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Par must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _par IS NOT NULL AND _row.min_qty IS NOT NULL AND _par < _row.min_qty THEN RAISE EXCEPTION 'Par cannot be below the minimum' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET par_qty = _par, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'par ' || coalesce(_row.par_qty::text, 'none') || ' to ' || coalesce(_par::text, 'none'));
END $$;

-- As 0012, plus: a minimum above the item's par is refused, so the par check holds both ways.
CREATE OR REPLACE FUNCTION public.set_stock_minimum(_vi uuid, _min numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _min IS NOT NULL AND _row.par_qty IS NOT NULL AND _min > _row.par_qty THEN RAISE EXCEPTION 'Minimum cannot be above the par' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

-- As 0012, plus the supplier_id cost field: null unlinks; otherwise it must be a non-archived supplier of the venue's organisation.
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients; _supplier uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code', 'supplier_id']);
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
  IF _fields ?| ARRAY['price', 'supplier', 'item_code', 'supplier_id'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END,
      supplier_id = CASE WHEN _fields ? 'supplier_id' THEN _supplier ELSE supplier_id END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps the grants on set_stock_minimum and update_venue_ingredient.
REVOKE EXECUTE ON FUNCTION public.purchasing_check_text(text, text, int) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.save_supplier(uuid, uuid, jsonb), public.archive_supplier(uuid, boolean), public.save_venue_supplier(uuid, uuid, jsonb), public.set_stock_par(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_supplier(uuid, uuid, jsonb), public.archive_supplier(uuid, boolean), public.save_venue_supplier(uuid, uuid, jsonb), public.set_stock_par(uuid, numeric) TO authenticated, service_role;

-- ---- 0020_purchase_orders.sql ----
-- Purchasing (Plan B2, Task 2): create, fill, send, cancel, receive and close supplier orders. Purely additive: functions only.
-- Who may act: has_venue_role(venue, Venue Manager or Supervisor), so the Super Admin at any venue, recorded as themself; Bartenders and Viewers never.
-- Every change bumps the order's version: a stale version raises BB409 ("This order changed, reload") and writes nothing. Refusals raise 22023 with a plain sentence.
-- Lock order, the same in every function so two of them never deadlock: the order row, then item rows in id order, then the supplier, then request lines in id order, then requests.

-- Authorises the caller for an order and returns it locked. A missing order and a forbidden one look the same. Callers check the version themselves (receive looks up its client key first).
CREATE OR REPLACE FUNCTION public.purchasing_lock_order(_order uuid) RETURNS public.purchase_orders
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.purchase_orders;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.purchase_orders WHERE id = _order;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.purchase_orders WHERE id = _order FOR UPDATE;
  RETURN _row;
END $$;

CREATE OR REPLACE FUNCTION public.purchasing_check_version(_row public.purchase_orders, _version int) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _version IS NULL OR _row.version <> _version THEN RAISE EXCEPTION 'This order changed, reload' USING ERRCODE = 'BB409'; END IF;
END $$;

-- An order's status in words, for messages.
CREATE OR REPLACE FUNCTION public.purchasing_status_text(_status text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT CASE _status WHEN 'draft' THEN 'a draft' WHEN 'part_received' THEN 'part received' ELSE _status END $$;

-- A uuid sent as a JSON string, or a 22023 with the given message.
CREATE OR REPLACE FUNCTION public.purchasing_uuid(_v jsonb, _message text) RETURNS uuid
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
BEGIN
  IF _v IS NULL OR jsonb_typeof(_v) <> 'string' THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  RETURN (_v #>> '{}')::uuid;
EXCEPTION WHEN invalid_text_representation THEN
  RAISE EXCEPTION '%', _message USING ERRCODE = '22023';
END $$;

-- A whole number of at least _min sent as a JSON number (NaN and Infinity arrive as null, so they are refused), or a 22023 with the given message.
CREATE OR REPLACE FUNCTION public.purchasing_whole(_v jsonb, _min numeric, _message text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE SET search_path = public
AS $$
DECLARE _q numeric;
BEGIN
  IF _v IS NULL OR jsonb_typeof(_v) <> 'number' THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  _q := (_v #>> '{}')::numeric;
  IF _q < _min OR _q <> trunc(_q) THEN RAISE EXCEPTION '%', _message USING ERRCODE = '22023'; END IF;
  RETURN _q;
END $$;

-- Marks Fulfilled each open request with a line on this order once all its orderable lines (those with an item) are received or rejected.
-- The requests are locked first, so two orders finishing the last lines of one request at once can't both miss the other's line.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_requests(_order uuid) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _ids uuid[];
BEGIN
  SELECT array_agg(DISTINCT rl.request_id) INTO _ids FROM public.venue_request_lines rl JOIN public.purchase_order_lines l ON l.id = rl.order_line_id WHERE l.order_id = _order;
  IF _ids IS NULL THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'));
END $$;

-- Supervisor and above at the venue. A new draft (version 1) with one of the venue's organisation's active suppliers.
CREATE OR REPLACE FUNCTION public.create_purchase_order(_venue uuid, _supplier uuid, _notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _sup public.suppliers; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.has_venue_role(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 1000);
  -- FOR SHARE keeps the supplier from being archived until the order commits.
  SELECT s.* INTO _sup FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id WHERE s.id = _supplier AND v.id = _venue FOR SHARE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose one of this venue''s suppliers' USING ERRCODE = '22023'; END IF;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived and can''t take new orders', _sup.name USING ERRCODE = '22023'; END IF;
  INSERT INTO public.purchase_orders (venue_id, supplier_id, notes, created_by, created_by_email)
  VALUES (_venue, _supplier, _notes, auth.uid(), public.inventory_email()) RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Replaces a draft's lines. Each line is { vi, qty, request_line? }: an active item of the venue supplied by the order's supplier, a whole quantity above zero, and optionally an approved,
-- unlinked request line of the venue for the same item, which is linked both ways. Expected price, product and item code are copied from the item. Returns the new version.
CREATE OR REPLACE FUNCTION public.set_order_lines(_order uuid, _lines jsonb, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _e jsonb; _vi uuid; _rl uuid;
  _vis uuid[] := '{}'; _qtys numeric[] := '{}'; _rls uuid[] := '{}';
  _item record; _req public.venue_request_lines; _line uuid; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order''s lines can be changed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['vi', 'qty', 'request_line'])) THEN
      RAISE EXCEPTION 'Each line needs an item and a quantity, and may name a request line' USING ERRCODE = '22023';
    END IF;
    _vi := public.purchasing_uuid(_e -> 'vi', 'Each line needs an item');
    IF _vi = ANY(_vis) THEN RAISE EXCEPTION 'Each item can only be on an order once' USING ERRCODE = '22023'; END IF;
    _rl := CASE WHEN coalesce(jsonb_typeof(_e -> 'request_line'), 'null') = 'null' THEN NULL ELSE public.purchasing_uuid(_e -> 'request_line', 'That request line can''t be found') END;
    IF _rl = ANY(_rls) THEN RAISE EXCEPTION 'A request line can only go on one order line' USING ERRCODE = '22023'; END IF;
    _vis := array_append(_vis, _vi);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 1, 'Quantities must be whole numbers above zero'));
    _rls := array_append(_rls, _rl);
  END LOOP;

  -- FOR SHARE: an item's supplier can't change (update_venue_ingredient locks the item) and it can't be removed until this commits.
  PERFORM 1 FROM public.venue_ingredients WHERE id = ANY(_vis) ORDER BY id FOR SHARE;
  -- The request lines this order links now and those it is about to link, in id order.
  PERFORM 1 FROM public.venue_request_lines
  WHERE id = ANY(_rls) OR order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;

  -- Unlink the old lines' request lines first (their link to the order line is RESTRICT), then drop the old lines.
  UPDATE public.venue_request_lines SET order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  DELETE FROM public.purchase_order_lines WHERE order_id = _order;

  FOR _i IN 1 .. coalesce(array_length(_vis, 1), 0) LOOP
    SELECT vi.venue_id, vi.removed_at, vi.product, i.name, c.price, c.item_code, c.supplier_id INTO _item
    FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE vi.id = _vis[_i];
    IF NOT FOUND OR _item.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'One of these items isn''t on this venue''s list' USING ERRCODE = '22023'; END IF;
    IF _item.removed_at IS NOT NULL THEN RAISE EXCEPTION '% is removed from this venue''s list; restore it first', _item.name USING ERRCODE = '22023'; END IF;
    IF _item.supplier_id IS DISTINCT FROM _row.supplier_id THEN
      RAISE EXCEPTION '% isn''t supplied by %', _item.name, (SELECT s.name FROM public.suppliers s WHERE s.id = _row.supplier_id) USING ERRCODE = '22023';
    END IF;
    IF _rls[_i] IS NOT NULL THEN
      SELECT * INTO _req FROM public.venue_request_lines WHERE id = _rls[_i];
      IF NOT FOUND OR _req.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'That request line can''t be found' USING ERRCODE = '22023'; END IF;
      IF _req.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved request line can go on an order' USING ERRCODE = '22023'; END IF;
      IF _req.order_line_id IS NOT NULL THEN RAISE EXCEPTION 'This request line is already on another order' USING ERRCODE = '22023'; END IF;
      IF _req.venue_ingredient_id IS DISTINCT FROM _vis[_i] THEN RAISE EXCEPTION 'A request line can only go on a line for the same item' USING ERRCODE = '22023'; END IF;
    END IF;
    INSERT INTO public.purchase_order_lines (order_id, venue_id, venue_ingredient_id, qty_ordered, expected_price, product, item_code, request_line_id)
    VALUES (_order, _row.venue_id, _vis[_i], _qtys[_i], _item.price, _item.product, _item.item_code, _rls[_i]) RETURNING id INTO _line;
    IF _rls[_i] IS NOT NULL THEN UPDATE public.venue_request_lines SET order_line_id = _line WHERE id = _rls[_i]; END IF;
  END LOOP;

  UPDATE public.purchase_orders SET version = version + 1, updated_at = now() WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Marks a draft as sent (the venue sends it the usual way). Refused for an archived supplier, an empty order, or a line whose item has since been removed or moved to another supplier.
-- Linked request lines become ordered. Returns the new version.
CREATE OR REPLACE FUNCTION public.send_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _sup public.suppliers; _name text; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order can be sent (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_order_lines WHERE order_id = _order) THEN RAISE EXCEPTION 'Add at least one line before sending this order' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR SHARE;
  SELECT * INTO _sup FROM public.suppliers WHERE id = _row.supplier_id FOR SHARE;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived, so this order can''t be sent', _sup.name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  WHERE l.order_id = _order AND vi.removed_at IS NOT NULL ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% has been removed from this venue''s list; restore it or take it off the order before sending', _name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
  WHERE l.order_id = _order AND c.supplier_id IS DISTINCT FROM _row.supplier_id ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% is no longer supplied by %; take it off the order before sending', _name, _sup.name USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = 'sent', sent_by = auth.uid(), sent_by_email = public.inventory_email(), sent_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  UPDATE public.venue_request_lines SET status = 'ordered'
  WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'approved';
  RETURN _new;
END $$;

-- Cancels a draft or sent order while nothing has been received. Linked request lines go back to approved and both links are cleared, so they can go on another order. Returns the new version.
CREATE OR REPLACE FUNCTION public.cancel_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status IN ('part_received', 'received') OR EXISTS (SELECT 1 FROM public.goods_receipts WHERE order_id = _order) THEN
    RAISE EXCEPTION 'Something has already been received on this order, so it can''t be cancelled' USING ERRCODE = '22023';
  END IF;
  IF _row.status = 'cancelled' THEN RAISE EXCEPTION 'This order is already cancelled' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_request_lines WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;
  UPDATE public.venue_request_lines SET status = 'approved', order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  UPDATE public.purchase_order_lines SET request_line_id = NULL WHERE order_id = _order AND request_line_id IS NOT NULL;
  UPDATE public.purchase_orders SET status = 'cancelled', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Receives a delivery on a sent or part-received order in one transaction. Lines are { line, qty, price? }: a line of this order, the whole quantity received (0 = missing, more than ordered is allowed),
-- and the invoice price when it differs (omitted = as expected). Each received quantity is added to stock as a 'delivery' movement (Not counted becomes the received quantity); a price that differs
-- from the item's updates it with a 'price' movement keeping the old one. A repeated submit with the same client key returns the first receipt and writes nothing. Returns the receipt id.
CREATE OR REPLACE FUNCTION public.receive_purchase_order(_order uuid, _lines jsonb, _client_key text, _version int, _note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _rid uuid; _e jsonb; _id uuid; _p numeric;
  _ids uuid[] := '{}'; _qtys numeric[] := '{}'; _prices numeric[] := '{}';
  _l record; _after numeric; _supplier text; _where text;
BEGIN
  _row := public.purchasing_lock_order(_order);
  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Client key must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Note', _note, 1000);
  -- A retry or double click: the order lock makes the second call wait, then it finds the first one's receipt.
  SELECT id INTO _rid FROM public.goods_receipts WHERE order_id = _order AND client_key = _client_key;
  IF FOUND THEN RETURN _rid; END IF;
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status = 'draft' THEN RAISE EXCEPTION 'Mark this order as sent before receiving it' USING ERRCODE = '22023'; END IF;
  IF _row.status NOT IN ('sent', 'part_received') THEN RAISE EXCEPTION 'This order is already %, so it can''t be received', _row.status USING ERRCODE = '22023'; END IF;

  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'Enter at least one line to receive' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['line', 'qty', 'price'])) THEN
      RAISE EXCEPTION 'Each line needs an order line and a quantity, and may give a price' USING ERRCODE = '22023';
    END IF;
    _id := public.purchasing_uuid(_e -> 'line', 'Each line needs an order line');
    IF _id = ANY(_ids) THEN RAISE EXCEPTION 'Each order line can only be received once per delivery' USING ERRCODE = '22023'; END IF;
    _p := NULL;
    IF coalesce(jsonb_typeof(_e -> 'price'), 'null') <> 'null' THEN
      IF jsonb_typeof(_e -> 'price') <> 'number' THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
      _p := (_e ->> 'price')::numeric;
      IF _p < 0 THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
    END IF;
    _ids := array_append(_ids, _id);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 0, 'Quantities received must be whole numbers, zero or more'));
    _prices := array_append(_prices, _p);
  END LOOP;
  IF (SELECT count(*) FROM public.purchase_order_lines WHERE id = ANY(_ids) AND order_id = _order) <> array_length(_ids, 1) THEN
    RAISE EXCEPTION 'One of these lines isn''t on this order' USING ERRCODE = '22023';
  END IF;

  -- A sent order's lines can't change (set_order_lines needs a draft and we hold the order), so lock their items, in id order, before writing.
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE id = ANY(_ids)) ORDER BY id FOR UPDATE;
  SELECT s.name INTO _supplier FROM public.suppliers s WHERE s.id = _row.supplier_id;
  INSERT INTO public.goods_receipts (order_id, venue_id, client_key, note, received_by, received_by_email)
  VALUES (_order, _row.venue_id, _client_key, _note, auth.uid(), public.inventory_email()) RETURNING id INTO _rid;
  _where := 'order ' || _order || ', receipt ' || _rid;

  FOR _i IN 1 .. array_length(_ids, 1) LOOP
    SELECT l.id, l.venue_ingredient_id, l.expected_price, vi.qty, vi.removed_at, i.name, c.price INTO _l
    FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
    LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE l.id = _ids[_i];
    -- An item moved to another supplier is still received; a removed one only once restored (a missing line, 0 with no price, is still recorded).
    IF _l.removed_at IS NOT NULL AND (_qtys[_i] > 0 OR _prices[_i] IS NOT NULL) THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to receive it', _l.name USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.goods_receipt_lines (receipt_id, order_id, venue_id, order_line_id, qty_received, invoice_price)
    VALUES (_rid, _order, _row.venue_id, _l.id, _qtys[_i], coalesce(_prices[_i], _l.expected_price));
    IF _qtys[_i] > 0 THEN
      _after := coalesce(_l.qty, 0) + _qtys[_i];
      UPDATE public.venue_ingredients SET qty = _after, counted_at = CASE WHEN qty IS NULL THEN now() ELSE counted_at END, updated_at = now() WHERE id = _l.venue_ingredient_id;
      PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _l.qty, _after, 'delivery', 'Delivery from ' || coalesce(_supplier, 'supplier') || ', ' || _where);
      IF _prices[_i] IS NOT NULL AND _prices[_i] IS DISTINCT FROM _l.price THEN
        INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_l.venue_ingredient_id) ON CONFLICT DO NOTHING;
        UPDATE public.venue_ingredient_costs SET price = _prices[_i] WHERE venue_ingredient_id = _l.venue_ingredient_id;
        PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _after, _after, 'price', 'price ' || coalesce(_l.price::text, 'none') || ' to ' || _prices[_i]::text || ', ' || _where);
      END IF;
    END IF;
  END LOOP;

  -- Linked request lines whose order line is now fully received.
  UPDATE public.venue_request_lines rl SET status = 'received'
  FROM public.purchase_order_lines l
  WHERE rl.order_line_id = l.id AND l.order_id = _order AND rl.status = 'ordered'
    AND l.qty_ordered <= (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id);
  PERFORM public.purchasing_fulfil_requests(_order);
  UPDATE public.purchase_orders SET
    status = CASE WHEN EXISTS (
      SELECT 1 FROM public.purchase_order_lines l WHERE l.order_id = _order
        AND l.qty_ordered > (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id)
    ) THEN 'part_received' ELSE 'received' END,
    version = version + 1, updated_at = now()
  WHERE id = _order;
  RETURN _rid;
END $$;

-- "The rest isn't coming": sets a part-received order to received and records who closed it. Its remaining linked request lines become received. Returns the new version.
CREATE OR REPLACE FUNCTION public.close_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'part_received' THEN RAISE EXCEPTION 'Only a part-received order can be closed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_request_lines SET status = 'received' WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'ordered';
  PERFORM public.purchasing_fulfil_requests(_order);
  UPDATE public.purchase_orders SET status = 'received', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- Follow 0005: fixed search_path above; helpers not callable by clients; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.purchasing_lock_order(uuid), public.purchasing_check_version(public.purchase_orders, int), public.purchasing_status_text(text), public.purchasing_uuid(jsonb, text), public.purchasing_whole(jsonb, numeric, text), public.purchasing_fulfil_requests(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.create_purchase_order(uuid, uuid, text), public.set_order_lines(uuid, jsonb, int), public.send_purchase_order(uuid, int), public.cancel_purchase_order(uuid, int), public.receive_purchase_order(uuid, jsonb, text, int, text), public.close_purchase_order(uuid, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_purchase_order(uuid, uuid, text), public.set_order_lines(uuid, jsonb, int), public.send_purchase_order(uuid, int), public.cancel_purchase_order(uuid, int), public.receive_purchase_order(uuid, jsonb, text, int, text), public.close_purchase_order(uuid, int) TO authenticated, service_role;

-- ---- 0021_request_lines.sql ----
-- Purchasing (Plan B2, Task 3): supply requests are sent and reviewed through functions. submit_venue_request takes the venue, venue name, user and email from the session and makes one
-- request line per basket line; review_request_line lets the venue's own Venue Manager and Supervisors approve, amend or reject each line. Signed-in users lose direct insert and update on venue_requests.
-- Refusals raise 22023 with a plain sentence (as 0020); a caller who may not act gets inventory_deny(). Lock order matches 0020: request lines in id order, then requests.

-- Marks Fulfilled each of these requests that is still open once all its orderable lines (those with an item) are received or rejected. Locks the requests in id order first.
-- 0020's purchasing_fulfil_requests(order) now uses this, so receiving, closing and rejecting share one rule.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_request_ids(_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _ids IS NULL OR cardinality(_ids) = 0 THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'));
END $$;

CREATE OR REPLACE FUNCTION public.purchasing_fulfil_requests(_order uuid) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  PERFORM public.purchasing_fulfil_request_ids((SELECT array_agg(DISTINCT rl.request_id) FROM public.venue_request_lines rl JOIN public.purchase_order_lines l ON l.id = rl.order_line_id WHERE l.order_id = _order));
END $$;

-- Venue Manager, Supervisor and Bartender at their own venue (and a Super Admin who has one). Each item is { kind, id, name, qty, detail, item_name? }: kind ingredient, wine or cocktail,
-- a whole quantity from 1 to 999 (as the basket), and item_name the venue item it is for. An ingredient or wine line whose item_name matches one of the venue's active items
-- (ignoring case and spacing) is linked to it; cocktails and anything unmatched stay as note-only lines. The items are kept on the request as sent, without item_name.
-- A repeated client key from the same person returns the request already saved and changes nothing. Returns the request id.
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _venue uuid; _venue_name text; _e jsonb; _qty numeric; _vi uuid;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') AND coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
  _venue := public.my_venue_id();
  IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
  SELECT name INTO _venue_name FROM public.venues WHERE id = _venue;

  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 2000);
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) > 200 THEN RAISE EXCEPTION 'Invalid basket.' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Your basket is empty.' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['kind', 'id', 'name', 'qty', 'detail', 'item_name']))
      OR coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail')
      OR jsonb_typeof(_e -> 'id') IS DISTINCT FROM 'string' OR length(_e ->> 'id') > 200
      OR coalesce(jsonb_typeof(_e -> 'detail'), 'null') NOT IN ('string', 'null')
      OR coalesce(jsonb_typeof(_e -> 'item_name'), 'null') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Each item needs a kind (ingredient, wine or cocktail), an id, a name and a quantity, and may name a venue item' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN RAISE EXCEPTION 'Each item needs a name' USING ERRCODE = '22023'; END IF;
    PERFORM public.purchasing_check_text('Item name', _e ->> 'name', 200);
    PERFORM public.purchasing_check_text('Item detail', _e ->> 'detail', 1000);
    PERFORM public.purchasing_check_text('Venue item name', _e ->> 'item_name', 200);
    IF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _qty := (_e ->> 'qty')::numeric;
    IF _qty < 1 OR _qty > 999 OR _qty <> trunc(_qty) THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _kinds := array_append(_kinds, _e ->> 'kind');
    _names := array_append(_names, _e ->> 'name');
    _qtys := array_append(_qtys, _qty);
    _items_for := array_append(_items_for, CASE WHEN _e ->> 'kind' = 'cocktail' THEN NULL ELSE _e ->> 'item_name' END);
    _copy := _copy || jsonb_build_array(_e - 'item_name');
  END LOOP;

  -- ON CONFLICT: a retry racing the first send waits for it, then finds its row.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_venue, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    _vi := NULL;
    IF _items_for[_i] IS NOT NULL THEN
      SELECT vi.id INTO _vi FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id
      WHERE vi.venue_id = _venue AND vi.removed_at IS NULL AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_items_for[_i]);
    END IF;
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), _vi, _qtys[_i]);
  END LOOP;
  RETURN _id;
END $$;

-- Venue Manager and Supervisor at the request's own venue only: the Super Admin's view of requests is read-only (spec section 3). _approve true approves the line at _quantity
-- (null = the quantity asked; otherwise a whole number above zero), false rejects it; _reason is optional either way. A line with no item (a cocktail or an unmatched name) can only
-- be rejected. A line already reviewed, or already on an order, can't be reviewed again. The first review moves the request from submitted to in progress; a reject that leaves every
-- orderable line received or rejected makes the request fulfilled.
CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric;
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.venue_request_lines WHERE id = _line;
  IF _venue IS NULL OR public.my_venue_id() IS DISTINCT FROM _venue OR coalesce(public.my_role() = ANY('{venue_manager,supervisor}'::public.app_role[]), false) IS NOT TRUE THEN
    PERFORM public.inventory_deny();
  END IF;
  SELECT * INTO _row FROM public.venue_request_lines WHERE id = _line FOR UPDATE;
  SELECT * INTO _req FROM public.venue_requests WHERE id = _row.request_id FOR UPDATE;

  IF _row.order_line_id IS NOT NULL OR _row.status IN ('ordered', 'received') THEN RAISE EXCEPTION 'This line is already on an order, so it can''t be reviewed' USING ERRCODE = '22023'; END IF;
  IF _row.status <> 'pending' THEN RAISE EXCEPTION 'This line has already been reviewed' USING ERRCODE = '22023'; END IF;
  IF _req.status = 'cancelled' THEN RAISE EXCEPTION 'This request is cancelled' USING ERRCODE = '22023'; END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Reason', _reason, 1000);

  IF _approve THEN
    IF _row.venue_ingredient_id IS NULL THEN
      RAISE EXCEPTION '% isn''t on the venue''s list, so it can''t be approved; reject it or leave it as a note', _row.name USING ERRCODE = '22023';
    END IF;
    _qty := coalesce(_quantity, _row.qty_requested);
    IF _qty = 'NaN'::numeric OR _qty <= 0 OR _qty >= 'Infinity'::numeric OR _qty <> trunc(_qty) THEN
      RAISE EXCEPTION 'Quantities must be whole numbers above zero' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.venue_request_lines
  SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, qty_approved = CASE WHEN _approve THEN _qty END,
      reason = _reason, reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now()
  WHERE id = _line;
  IF _req.status = 'submitted' THEN UPDATE public.venue_requests SET status = 'in_progress', updated_at = now() WHERE id = _req.id; END IF;
  IF NOT _approve THEN PERFORM public.purchasing_fulfil_request_ids(ARRAY[_req.id]); END IF;
END $$;

-- Requests are now written only by these functions (and the service role). Reads are unchanged.
DROP POLICY "Venue submits requests" ON public.venue_requests;
DROP POLICY "Admins update requests" ON public.venue_requests;
REVOKE INSERT, UPDATE ON public.venue_requests FROM authenticated;

-- Follow 0005: fixed search_path above; helpers not callable by clients; execute revoked from PUBLIC and anon.
REVOKE EXECUTE ON FUNCTION public.purchasing_fulfil_request_ids(uuid[]), public.purchasing_fulfil_requests(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text), public.review_request_line(uuid, boolean, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text), public.review_request_line(uuid, boolean, numeric, text) TO authenticated, service_role;

-- ---- 0022_migrate_purchasing.sql ----
-- Purchasing (Plan B2, Task 4): the data move, called by scripts/migrate-purchasing.ts. Purely additive apart from submit_venue_request, which now shares its item matching with the move.
-- migrate_purchasing (service role only) does everything in one transaction: one supplier per distinct non-blank supplier text per organisation (ignoring case and spacing, as the
-- suppliers' unique name), every item with text linked to it, and request lines for requests saved before 0021. It is re-runnable: a second run finds nothing left to do.
-- 0026_drop_supplier_text (kept out of the journal, applied by hand last) runs purchasing_check_supplier_text before removing the text column.

-- The venue's active item with this name, ignoring case and spacing, or null. Shared by submit_venue_request and the move, so old and new requests link the same way.
CREATE OR REPLACE FUNCTION public.purchasing_match_item(_venue uuid, _name text) RETURNS uuid
LANGUAGE sql STABLE SET search_path = public
AS $$
  SELECT vi.id FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id
  WHERE _name IS NOT NULL AND vi.venue_id = _venue AND vi.removed_at IS NULL AND public.inventory_norm_name(i.name) = public.inventory_norm_name(_name)
  LIMIT 1
$$;

-- As 0021, with the item lookup moved into purchasing_match_item.
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _venue uuid; _venue_name text; _e jsonb; _qty numeric;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') AND coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
  _venue := public.my_venue_id();
  IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
  SELECT name INTO _venue_name FROM public.venues WHERE id = _venue;

  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 2000);
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) > 200 THEN RAISE EXCEPTION 'Invalid basket.' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Your basket is empty.' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['kind', 'id', 'name', 'qty', 'detail', 'item_name']))
      OR coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail')
      OR jsonb_typeof(_e -> 'id') IS DISTINCT FROM 'string' OR length(_e ->> 'id') > 200
      OR coalesce(jsonb_typeof(_e -> 'detail'), 'null') NOT IN ('string', 'null')
      OR coalesce(jsonb_typeof(_e -> 'item_name'), 'null') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Each item needs a kind (ingredient, wine or cocktail), an id, a name and a quantity, and may name a venue item' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN RAISE EXCEPTION 'Each item needs a name' USING ERRCODE = '22023'; END IF;
    PERFORM public.purchasing_check_text('Item name', _e ->> 'name', 200);
    PERFORM public.purchasing_check_text('Item detail', _e ->> 'detail', 1000);
    PERFORM public.purchasing_check_text('Venue item name', _e ->> 'item_name', 200);
    IF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _qty := (_e ->> 'qty')::numeric;
    IF _qty < 1 OR _qty > 999 OR _qty <> trunc(_qty) THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _kinds := array_append(_kinds, _e ->> 'kind');
    _names := array_append(_names, _e ->> 'name');
    _qtys := array_append(_qtys, _qty);
    _items_for := array_append(_items_for, CASE WHEN _e ->> 'kind' = 'cocktail' THEN NULL ELSE _e ->> 'item_name' END);
    _copy := _copy || jsonb_build_array(_e - 'item_name');
  END LOOP;

  -- ON CONFLICT: a retry racing the first send waits for it, then finds its row.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_venue, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_venue, _items_for[_i]), _qtys[_i]);
  END LOOP;
  RETURN _id;
END $$;

-- _apply false is a dry run: the same work is done inside a block that is then rolled back, so the plan and the real run report exactly the same figures and nothing is written.
-- Returns { apply, suppliers_added, items_linked, requests_lined, request_lines_added } for this run, then what the tables hold afterwards (for a dry run, would hold):
-- suppliers (organisation, supplier, items linked to it), items_with_text, items_unlinked_with_text, requests_without_lines, request_lines, and mismatches (plain sentences).
-- Suppliers: one per organisation and distinct supplier text, named with the text's most common spelling (spacing tidied); an existing supplier of that name (archived or not) is reused.
-- Only unlinked items are touched; an item already linked keeps its link whatever its text says. Blank text stays unlinked. Removed items are linked too (0026 needs every texted item linked).
-- Request lines: only for requests with items and no lines yet. Each item becomes one line as submit_venue_request makes it: kind, trimmed name, quantity, and the venue's active item
-- matched by name (an ingredient by its own name, a wine by its bar_state stockItem, found by wine id; cocktails never link). Lines of submitted and in-progress requests are pending;
-- lines of fulfilled and cancelled requests are rejected, "Closed before purchasing", so they never reach a queue or an order. Requests themselves are never changed. A request with any
-- item that can't make a valid line is left without lines and reported, never half moved.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
  _suppliers int := 0; _linked int := 0; _requests int := 0; _lines int := 0; _mismatches text[] := '{}';
BEGIN
  IF _apply IS NULL THEN RAISE EXCEPTION 'Say whether to apply (true) or only plan (false)' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_purchasing'));
  BEGIN
    -- 1. Suppliers for supplier text that has no supplier of that name yet in the item's organisation.
    FOR r IN
      SELECT DISTINCT ON (x.org, x.norm) x.org, x.norm, x.spelled, o.name AS org_name
      FROM (
        SELECT v.organisation_id AS org, public.inventory_norm_name(c.supplier) AS norm, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
        FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id
        WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
        GROUP BY 1, 2, 3
      ) x JOIN public.organisations o ON o.id = x.org
      WHERE NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.organisation_id = x.org AND public.inventory_norm_name(s.name) = x.norm)
      ORDER BY x.org, x.norm, x.n DESC, x.spelled
    LOOP
      IF length(r.spelled) > 200 THEN
        _mismatches := array_append(_mismatches, format('%s: supplier text "%s..." is longer than 200 characters, so no supplier was made for it', r.org_name, left(r.spelled, 60)));
      ELSE
        INSERT INTO public.suppliers (organisation_id, name) VALUES (r.org, r.spelled);
        _suppliers := _suppliers + 1;
      END IF;
    END LOOP;

    -- 2. Link each unlinked item with text to its organisation's supplier of that name (the organisation trigger checks every row again).
    UPDATE public.venue_ingredient_costs c SET supplier_id = s.id
    FROM public.venue_ingredients vi, public.venues v, public.suppliers s
    WHERE vi.id = c.venue_ingredient_id AND v.id = vi.venue_id AND s.organisation_id = v.organisation_id
      AND c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      AND public.inventory_norm_name(s.name) = public.inventory_norm_name(c.supplier);
    GET DIAGNOSTICS _linked = ROW_COUNT;

    -- 3. Request lines.
    SELECT CASE WHEN jsonb_typeof(data -> 'wines') = 'array' THEN data -> 'wines' ELSE '[]'::jsonb END INTO _wines FROM public.bar_state WHERE id = 1;
    _wines := coalesce(_wines, '[]'::jsonb);
    FOR r IN
      SELECT q.id, q.venue_id, q.venue_name, q.status, q.items, q.created_at FROM public.venue_requests q
      WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)
      ORDER BY q.id FOR UPDATE
    LOOP
      _bad := NULL; _n := 0;
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        _n := _n + 1;
        -- Nested so each test only runs once the one before it holds (a cast never meets a non-number).
        IF jsonb_typeof(_e) <> 'object' THEN _bad := 'is not an item';
        ELSIF coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail') THEN _bad := 'has no kind (ingredient, wine or cocktail)';
        ELSIF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN _bad := 'has no name';
        ELSIF length(btrim(_e ->> 'name')) > 200 THEN _bad := 'has a name over 200 characters';
        ELSIF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN _bad := 'has no quantity';
        ELSIF (_e ->> 'qty')::numeric <= 0 THEN _bad := 'has a quantity of zero or less';
        END IF;
        IF _bad IS NOT NULL THEN EXIT; END IF;
      END LOOP;
      IF _bad IS NOT NULL THEN
        _mismatches := array_append(_mismatches, format('Request %s at %s: item %s %s, so the request was left without lines', r.id, r.venue_name, _n, _bad));
        CONTINUE;
      END IF;

      _status := CASE WHEN r.status IN ('submitted', 'in_progress') THEN 'pending' ELSE 'rejected' END;
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, status, reason, reviewer_email, reviewed_at, created_at)
        VALUES (r.id, r.venue_id, _e ->> 'kind', btrim(_e ->> 'name'),
          public.purchasing_match_item(r.venue_id, CASE _e ->> 'kind'
            WHEN 'ingredient' THEN _e ->> 'name'
            WHEN 'wine' THEN (SELECT w ->> 'stockItem' FROM jsonb_array_elements(_wines) w WHERE jsonb_typeof(w) = 'object' AND w ->> 'id' = _e ->> 'id' LIMIT 1)
          END),
          (_e ->> 'qty')::numeric, _status,
          CASE WHEN _status = 'rejected' THEN 'Closed before purchasing' END,
          CASE WHEN _status = 'rejected' THEN 'system' END,
          CASE WHEN _status = 'rejected' THEN now() END,
          r.created_at);
        _lines := _lines + 1;
      END LOOP;
      _requests := _requests + 1;
    END LOOP;

    -- 4. What the tables hold now, and anything still not moved.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) with supplier text "%s" have no supplier', g.org_name, g.n, g.spelled) ORDER BY g.org_name, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id JOIN public.organisations o ON o.id = v.organisation_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      GROUP BY 1, 2
    ) g;
    _res := jsonb_build_object(
      'apply', _apply, 'suppliers_added', _suppliers, 'items_linked', _linked, 'requests_lined', _requests, 'request_lines_added', _lines,
      'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('organisation', o.name, 'supplier', s.name, 'items', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id = s.id)) ORDER BY o.name, s.name), '[]'::jsonb)
                    FROM public.suppliers s JOIN public.organisations o ON o.id = s.organisation_id),
      'items_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_unlinked_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'requests_without_lines', (SELECT count(*) FROM public.venue_requests q WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)),
      'request_lines', (SELECT count(*) FROM public.venue_request_lines),
      'mismatches', to_jsonb(_mismatches));
    IF NOT _apply THEN RAISE EXCEPTION 'dry run' USING ERRCODE = 'BBDRY'; END IF;
  EXCEPTION WHEN SQLSTATE 'BBDRY' THEN
    NULL; -- the dry run's writes are rolled back; _res keeps the figures
  END;
  RETURN _res;
END $$;

-- Refuses (22023) while any venue item has supplier text but no supplier, naming up to five; 0026 calls it before dropping the text column.
CREATE OR REPLACE FUNCTION public.purchasing_check_supplier_text() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _n int; _examples text;
BEGIN
  SELECT count(*) INTO _n FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '';
  IF _n > 0 THEN
    SELECT string_agg(format('%s at %s ("%s")', x.ingredient, x.venue, x.supplier), '; ') INTO _examples FROM (
      SELECT i.name AS ingredient, v.name AS venue, c.supplier FROM public.venue_ingredient_costs c
      JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id JOIN public.venues v ON v.id = vi.venue_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '' ORDER BY v.name, i.name LIMIT 5) x;
    RAISE EXCEPTION 'Not applied: % venue item(s) have supplier text but no supplier, e.g. %. Run scripts/migrate-purchasing.ts --apply, then retry.', _n, _examples USING ERRCODE = '22023';
  END IF;
END $$;

-- Follow 0005: fixed search_path above. The move and its check are service role only; the matching helper isn't callable by clients. CREATE OR REPLACE keeps submit_venue_request's grants.
REVOKE EXECUTE ON FUNCTION public.purchasing_match_item(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.migrate_purchasing(boolean), public.purchasing_check_supplier_text() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.migrate_purchasing(boolean), public.purchasing_check_supplier_text() TO service_role;

-- ---- 0023_purchasing_fixes.sql ----
-- Purchasing fixes (Plan B2, Task 5 fix round 1). Journaled; follows 0019 to 0022. The supplier-text removal is now 0026_drop_supplier_text (renamed again in Task 8) (not in the journal, applied by hand last).
-- 1. Ruling 23: several approved request lines for one item all go on that item's order line. venue_request_lines.order_line_id is the one link (many request lines to one order line);
--    purchase_order_lines.request_line_id is dropped, so the two can never disagree. set_order_lines takes request_lines (a list) per line, and still the single request_line.
--    send, receive and close already work per request line through order_line_id; cancel is redefined only to stop touching the dropped column.
-- 2. Ruling 25: each order line keeps a copy of the item's unit, taken when the line is added, so a later unit change never re-values an order, its deliveries or what is on order.
-- 3. Ruling 21: request lines keep the basket's item order in position (1, 2, ...), set by submit_venue_request and migrate_purchasing; existing lines are numbered in id order per request.
-- 4. Ruling 16: a request with no orderable lines (all notes) is not Fulfilled while any of its lines is still pending.
-- 5. review_request_line: an amended quantity above 999 (the basket's limit) is refused; a line whose item has been removed can't be approved; a blank reason is stored as null.

-- ---- 1. Request lines to order lines: one link ----

-- Every link the order line held is also held by its request line (Task 2 set both); make sure before dropping the order line's copy.
UPDATE public.venue_request_lines rl SET order_line_id = l.id
FROM public.purchase_order_lines l
WHERE l.request_line_id = rl.id AND rl.order_line_id IS NULL;
-- Dropping the column drops its foreign key and its unique index.
ALTER TABLE public.purchase_order_lines DROP COLUMN request_line_id;

-- ---- 2. The order line's unit ----

ALTER TABLE public.purchase_order_lines ADD COLUMN unit text;
UPDATE public.purchase_order_lines l SET unit = vi.unit FROM public.venue_ingredients vi WHERE vi.id = l.venue_ingredient_id;

-- As 0020, plus: each line may name several request lines (request_lines, a list of ids, and/or the single request_line), all approved, of this venue, for the same item and on no other order;
-- each is linked to the line through its order_line_id. The item's unit is copied with its price, product and item code. Items are locked only when they are this venue's. Returns the new version.
CREATE OR REPLACE FUNCTION public.set_order_lines(_order uuid, _lines jsonb, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _e jsonb; _r jsonb; _vi uuid; _rl uuid; _n int := 0;
  _vis uuid[] := '{}'; _qtys numeric[] := '{}'; _rls uuid[] := '{}'; _rl_of int[] := '{}';
  _item record; _req public.venue_request_lines; _line uuid; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order''s lines can be changed (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['vi', 'qty', 'request_line', 'request_lines']))
      OR coalesce(jsonb_typeof(_e -> 'request_lines'), 'null') NOT IN ('array', 'null') THEN
      RAISE EXCEPTION 'Each line needs an item and a quantity, and may name request lines' USING ERRCODE = '22023';
    END IF;
    _n := _n + 1;
    _vi := public.purchasing_uuid(_e -> 'vi', 'Each line needs an item');
    IF _vi = ANY(_vis) THEN RAISE EXCEPTION 'Each item can only be on an order once' USING ERRCODE = '22023'; END IF;
    _vis := array_append(_vis, _vi);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 1, 'Quantities must be whole numbers above zero'));
    FOR _r IN SELECT t.x FROM jsonb_array_elements(
        CASE WHEN coalesce(jsonb_typeof(_e -> 'request_line'), 'null') = 'null' THEN '[]'::jsonb ELSE jsonb_build_array(_e -> 'request_line') END
        || CASE WHEN jsonb_typeof(_e -> 'request_lines') = 'array' THEN _e -> 'request_lines' ELSE '[]'::jsonb END) WITH ORDINALITY AS t(x, n) ORDER BY t.n LOOP
      _rl := public.purchasing_uuid(_r, 'That request line can''t be found');
      IF _rl = ANY(_rls) THEN RAISE EXCEPTION 'A request line can only go on one order line' USING ERRCODE = '22023'; END IF;
      _rls := array_append(_rls, _rl);
      _rl_of := array_append(_rl_of, _n);
    END LOOP;
  END LOOP;

  -- FOR SHARE: an item's supplier can't change (update_venue_ingredient locks the item) and it can't be removed until this commits. Only this venue's items; others are refused below.
  PERFORM 1 FROM public.venue_ingredients WHERE id = ANY(_vis) AND venue_id = _row.venue_id ORDER BY id FOR SHARE;
  -- The request lines this order links now and those it is about to link, in id order.
  PERFORM 1 FROM public.venue_request_lines
  WHERE id = ANY(_rls) OR order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;

  -- Unlink the old lines' request lines first (their link to the order line is RESTRICT), then drop the old lines.
  UPDATE public.venue_request_lines SET order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  DELETE FROM public.purchase_order_lines WHERE order_id = _order;

  FOR _i IN 1 .. coalesce(array_length(_vis, 1), 0) LOOP
    SELECT vi.venue_id, vi.removed_at, vi.product, vi.unit, i.name, c.price, c.item_code, c.supplier_id INTO _item
    FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE vi.id = _vis[_i];
    IF NOT FOUND OR _item.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'One of these items isn''t on this venue''s list' USING ERRCODE = '22023'; END IF;
    IF _item.removed_at IS NOT NULL THEN RAISE EXCEPTION '% is removed from this venue''s list; restore it first', _item.name USING ERRCODE = '22023'; END IF;
    IF _item.supplier_id IS DISTINCT FROM _row.supplier_id THEN
      RAISE EXCEPTION '% isn''t supplied by %', _item.name, (SELECT s.name FROM public.suppliers s WHERE s.id = _row.supplier_id) USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.purchase_order_lines (order_id, venue_id, venue_ingredient_id, qty_ordered, expected_price, product, item_code, unit)
    VALUES (_order, _row.venue_id, _vis[_i], _qtys[_i], _item.price, _item.product, _item.item_code, _item.unit) RETURNING id INTO _line;
    FOR _j IN 1 .. coalesce(array_length(_rls, 1), 0) LOOP
      CONTINUE WHEN _rl_of[_j] <> _i;
      SELECT * INTO _req FROM public.venue_request_lines WHERE id = _rls[_j];
      IF NOT FOUND OR _req.venue_id <> _row.venue_id THEN RAISE EXCEPTION 'That request line can''t be found' USING ERRCODE = '22023'; END IF;
      IF _req.status <> 'approved' THEN RAISE EXCEPTION 'Only an approved request line can go on an order' USING ERRCODE = '22023'; END IF;
      -- This order's links were cleared above, so any link left is to another order.
      IF _req.order_line_id IS NOT NULL THEN RAISE EXCEPTION 'This request line is already on another order' USING ERRCODE = '22023'; END IF;
      IF _req.venue_ingredient_id IS DISTINCT FROM _vis[_i] THEN RAISE EXCEPTION 'A request line can only go on a line for the same item' USING ERRCODE = '22023'; END IF;
      UPDATE public.venue_request_lines SET order_line_id = _line WHERE id = _rls[_j];
    END LOOP;
  END LOOP;

  UPDATE public.purchase_orders SET version = version + 1, updated_at = now() WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- As 0020, without the dropped purchase_order_lines.request_line_id: linked request lines go back to approved and are unlinked, so they can go on another order. Returns the new version.
CREATE OR REPLACE FUNCTION public.cancel_purchase_order(_order uuid, _version int) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status IN ('part_received', 'received') OR EXISTS (SELECT 1 FROM public.goods_receipts WHERE order_id = _order) THEN
    RAISE EXCEPTION 'Something has already been received on this order, so it can''t be cancelled' USING ERRCODE = '22023';
  END IF;
  IF _row.status = 'cancelled' THEN RAISE EXCEPTION 'This order is already cancelled' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_request_lines WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR UPDATE;
  UPDATE public.venue_request_lines SET status = 'approved', order_line_id = NULL WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order);
  UPDATE public.purchase_orders SET status = 'cancelled', closed_by = auth.uid(), closed_by_email = public.inventory_email(), closed_at = now(), version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  RETURN _new;
END $$;

-- ---- 3. Request line order ----

ALTER TABLE public.venue_request_lines ADD COLUMN position int NOT NULL DEFAULT 0 CHECK (position >= 0);
UPDATE public.venue_request_lines rl SET position = x.n
FROM (SELECT id, row_number() OVER (PARTITION BY request_id ORDER BY id) AS n FROM public.venue_request_lines) x
WHERE x.id = rl.id;
CREATE INDEX venue_request_lines_request_position_idx ON public.venue_request_lines (request_id, position, id);

-- As 0022, plus each line's position (1, 2, ... in basket order).
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _venue uuid; _venue_name text; _e jsonb; _qty numeric;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') AND coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
  _venue := public.my_venue_id();
  IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
  SELECT name INTO _venue_name FROM public.venues WHERE id = _venue;

  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 2000);
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) > 200 THEN RAISE EXCEPTION 'Invalid basket.' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Your basket is empty.' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['kind', 'id', 'name', 'qty', 'detail', 'item_name']))
      OR coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail')
      OR jsonb_typeof(_e -> 'id') IS DISTINCT FROM 'string' OR length(_e ->> 'id') > 200
      OR coalesce(jsonb_typeof(_e -> 'detail'), 'null') NOT IN ('string', 'null')
      OR coalesce(jsonb_typeof(_e -> 'item_name'), 'null') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Each item needs a kind (ingredient, wine or cocktail), an id, a name and a quantity, and may name a venue item' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN RAISE EXCEPTION 'Each item needs a name' USING ERRCODE = '22023'; END IF;
    PERFORM public.purchasing_check_text('Item name', _e ->> 'name', 200);
    PERFORM public.purchasing_check_text('Item detail', _e ->> 'detail', 1000);
    PERFORM public.purchasing_check_text('Venue item name', _e ->> 'item_name', 200);
    IF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _qty := (_e ->> 'qty')::numeric;
    IF _qty < 1 OR _qty > 999 OR _qty <> trunc(_qty) THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _kinds := array_append(_kinds, _e ->> 'kind');
    _names := array_append(_names, _e ->> 'name');
    _qtys := array_append(_qtys, _qty);
    _items_for := array_append(_items_for, CASE WHEN _e ->> 'kind' = 'cocktail' THEN NULL ELSE _e ->> 'item_name' END);
    _copy := _copy || jsonb_build_array(_e - 'item_name');
  END LOOP;

  -- ON CONFLICT: a retry racing the first send waits for it, then finds its row.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_venue, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, position)
    VALUES (_id, _venue, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_venue, _items_for[_i]), _qtys[_i], _i);
  END LOOP;
  RETURN _id;
END $$;

-- As 0022 (same output shape), plus each new line's position in item order.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _pos bigint; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
  _suppliers int := 0; _linked int := 0; _requests int := 0; _lines int := 0; _mismatches text[] := '{}';
BEGIN
  IF _apply IS NULL THEN RAISE EXCEPTION 'Say whether to apply (true) or only plan (false)' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_purchasing'));
  BEGIN
    -- 1. Suppliers for supplier text that has no supplier of that name yet in the item's organisation.
    FOR r IN
      SELECT DISTINCT ON (x.org, x.norm) x.org, x.norm, x.spelled, o.name AS org_name
      FROM (
        SELECT v.organisation_id AS org, public.inventory_norm_name(c.supplier) AS norm, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
        FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id
        WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
        GROUP BY 1, 2, 3
      ) x JOIN public.organisations o ON o.id = x.org
      WHERE NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.organisation_id = x.org AND public.inventory_norm_name(s.name) = x.norm)
      ORDER BY x.org, x.norm, x.n DESC, x.spelled
    LOOP
      IF length(r.spelled) > 200 THEN
        _mismatches := array_append(_mismatches, format('%s: supplier text "%s..." is longer than 200 characters, so no supplier was made for it', r.org_name, left(r.spelled, 60)));
      ELSE
        INSERT INTO public.suppliers (organisation_id, name) VALUES (r.org, r.spelled);
        _suppliers := _suppliers + 1;
      END IF;
    END LOOP;

    -- 2. Link each unlinked item with text to its organisation's supplier of that name (the organisation trigger checks every row again).
    UPDATE public.venue_ingredient_costs c SET supplier_id = s.id
    FROM public.venue_ingredients vi, public.venues v, public.suppliers s
    WHERE vi.id = c.venue_ingredient_id AND v.id = vi.venue_id AND s.organisation_id = v.organisation_id
      AND c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      AND public.inventory_norm_name(s.name) = public.inventory_norm_name(c.supplier);
    GET DIAGNOSTICS _linked = ROW_COUNT;

    -- 3. Request lines.
    SELECT CASE WHEN jsonb_typeof(data -> 'wines') = 'array' THEN data -> 'wines' ELSE '[]'::jsonb END INTO _wines FROM public.bar_state WHERE id = 1;
    _wines := coalesce(_wines, '[]'::jsonb);
    FOR r IN
      SELECT q.id, q.venue_id, q.venue_name, q.status, q.items, q.created_at FROM public.venue_requests q
      WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)
      ORDER BY q.id FOR UPDATE
    LOOP
      _bad := NULL; _n := 0;
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        _n := _n + 1;
        -- Nested so each test only runs once the one before it holds (a cast never meets a non-number).
        IF jsonb_typeof(_e) <> 'object' THEN _bad := 'is not an item';
        ELSIF coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail') THEN _bad := 'has no kind (ingredient, wine or cocktail)';
        ELSIF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN _bad := 'has no name';
        ELSIF length(btrim(_e ->> 'name')) > 200 THEN _bad := 'has a name over 200 characters';
        ELSIF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN _bad := 'has no quantity';
        ELSIF (_e ->> 'qty')::numeric <= 0 THEN _bad := 'has a quantity of zero or less';
        END IF;
        IF _bad IS NOT NULL THEN EXIT; END IF;
      END LOOP;
      IF _bad IS NOT NULL THEN
        _mismatches := array_append(_mismatches, format('Request %s at %s: item %s %s, so the request was left without lines', r.id, r.venue_name, _n, _bad));
        CONTINUE;
      END IF;

      _status := CASE WHEN r.status IN ('submitted', 'in_progress') THEN 'pending' ELSE 'rejected' END;
      FOR _e, _pos IN SELECT t.e, t.n FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, status, reason, reviewer_email, reviewed_at, created_at, position)
        VALUES (r.id, r.venue_id, _e ->> 'kind', btrim(_e ->> 'name'),
          public.purchasing_match_item(r.venue_id, CASE _e ->> 'kind'
            WHEN 'ingredient' THEN _e ->> 'name'
            WHEN 'wine' THEN (SELECT w ->> 'stockItem' FROM jsonb_array_elements(_wines) w WHERE jsonb_typeof(w) = 'object' AND w ->> 'id' = _e ->> 'id' LIMIT 1)
          END),
          (_e ->> 'qty')::numeric, _status,
          CASE WHEN _status = 'rejected' THEN 'Closed before purchasing' END,
          CASE WHEN _status = 'rejected' THEN 'system' END,
          CASE WHEN _status = 'rejected' THEN now() END,
          r.created_at, _pos);
        _lines := _lines + 1;
      END LOOP;
      _requests := _requests + 1;
    END LOOP;

    -- 4. What the tables hold now, and anything still not moved.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) with supplier text "%s" have no supplier', g.org_name, g.n, g.spelled) ORDER BY g.org_name, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id JOIN public.organisations o ON o.id = v.organisation_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      GROUP BY 1, 2
    ) g;
    _res := jsonb_build_object(
      'apply', _apply, 'suppliers_added', _suppliers, 'items_linked', _linked, 'requests_lined', _requests, 'request_lines_added', _lines,
      'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('organisation', o.name, 'supplier', s.name, 'items', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id = s.id)) ORDER BY o.name, s.name), '[]'::jsonb)
                    FROM public.suppliers s JOIN public.organisations o ON o.id = s.organisation_id),
      'items_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_unlinked_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'requests_without_lines', (SELECT count(*) FROM public.venue_requests q WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)),
      'request_lines', (SELECT count(*) FROM public.venue_request_lines),
      'mismatches', to_jsonb(_mismatches));
    IF NOT _apply THEN RAISE EXCEPTION 'dry run' USING ERRCODE = 'BBDRY'; END IF;
  EXCEPTION WHEN SQLSTATE 'BBDRY' THEN
    NULL; -- the dry run's writes are rolled back; _res keeps the figures
  END;
  RETURN _res;
END $$;

-- ---- 4. Fulfilled ----

-- As 0021, plus: a request with no orderable lines (every line a note) is fulfilled only once none of its lines is pending.
CREATE OR REPLACE FUNCTION public.purchasing_fulfil_request_ids(_ids uuid[]) RETURNS void
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF _ids IS NULL OR cardinality(_ids) = 0 THEN RETURN; END IF;
  PERFORM 1 FROM public.venue_requests WHERE id = ANY(_ids) ORDER BY id FOR UPDATE;
  UPDATE public.venue_requests r SET status = 'fulfilled', updated_at = now()
  WHERE r.id = ANY(_ids) AND r.status IN ('submitted', 'in_progress')
    AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL AND x.status NOT IN ('received', 'rejected'))
    AND (EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.venue_ingredient_id IS NOT NULL)
         OR NOT EXISTS (SELECT 1 FROM public.venue_request_lines x WHERE x.request_id = r.id AND x.status = 'pending'));
END $$;

-- ---- 5. Reviewing a request line ----

-- As 0021, plus: an approved quantity must be from 1 to 999 (the basket's limit); a line whose item has since been removed can't be approved; a blank reason is stored as null.
CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric; _item record;
BEGIN
  IF auth.uid() IS NULL OR public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.venue_request_lines WHERE id = _line;
  IF _venue IS NULL OR public.my_venue_id() IS DISTINCT FROM _venue OR coalesce(public.my_role() = ANY('{venue_manager,supervisor}'::public.app_role[]), false) IS NOT TRUE THEN
    PERFORM public.inventory_deny();
  END IF;
  SELECT * INTO _row FROM public.venue_request_lines WHERE id = _line FOR UPDATE;
  SELECT * INTO _req FROM public.venue_requests WHERE id = _row.request_id FOR UPDATE;

  IF _row.order_line_id IS NOT NULL OR _row.status IN ('ordered', 'received') THEN RAISE EXCEPTION 'This line is already on an order, so it can''t be reviewed' USING ERRCODE = '22023'; END IF;
  IF _row.status <> 'pending' THEN RAISE EXCEPTION 'This line has already been reviewed' USING ERRCODE = '22023'; END IF;
  IF _req.status = 'cancelled' THEN RAISE EXCEPTION 'This request is cancelled' USING ERRCODE = '22023'; END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Reason', _reason, 1000);

  IF _approve THEN
    IF _row.venue_ingredient_id IS NULL THEN
      RAISE EXCEPTION '% isn''t on the venue''s list, so it can''t be approved; reject it or leave it as a note', _row.name USING ERRCODE = '22023';
    END IF;
    SELECT vi.removed_at, i.name INTO _item FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id WHERE vi.id = _row.venue_ingredient_id;
    IF _item.removed_at IS NOT NULL THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to approve this line', _item.name USING ERRCODE = '22023';
    END IF;
    _qty := coalesce(_quantity, _row.qty_requested);
    IF _qty = 'NaN'::numeric OR _qty <= 0 OR _qty >= 'Infinity'::numeric OR _qty <> trunc(_qty) THEN
      RAISE EXCEPTION 'Quantities must be whole numbers above zero' USING ERRCODE = '22023';
    END IF;
    IF _qty > 999 THEN RAISE EXCEPTION 'Quantities must be between 1 and 999' USING ERRCODE = '22023'; END IF;
  END IF;

  UPDATE public.venue_request_lines
  SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, qty_approved = CASE WHEN _approve THEN _qty END,
      reason = CASE WHEN btrim(_reason) = '' THEN NULL ELSE _reason END, reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now()
  WHERE id = _line;
  IF _req.status = 'submitted' THEN UPDATE public.venue_requests SET status = 'in_progress', updated_at = now() WHERE id = _req.id; END IF;
  IF NOT _approve THEN PERFORM public.purchasing_fulfil_request_ids(ARRAY[_req.id]); END IF;
END $$;

-- CREATE OR REPLACE keeps every function's grants (0020, 0021, 0022): set_order_lines, cancel_purchase_order, submit_venue_request and review_request_line for authenticated and
-- service_role; migrate_purchasing for service_role only; purchasing_fulfil_request_ids for none.

-- ---- 0024_purchasing_move_checks.sql ----
-- Purchasing move checks (Plan B2, Task 8; Rulings 22 and 30). Journaled; follows 0019 to 0023. The supplier-text removal is 0026_drop_supplier_text (not in the journal, applied by hand last).
-- 1. update_venue_ingredient: setting an item's supplier (supplier_id, linked or cleared) also clears its old free-text supplier. The text only fed the move, so once someone has chosen a
--    supplier it is out of date: left in place it would read as a disagreement at the drop, and a later migrate_purchasing --apply would re-link an item a manager had just unlinked.
-- 2. migrate_purchasing (same output shape, two keys added): an old request item whose quantity isn't a whole number from 1 to 999 (the basket's limit) can't make a line, so its request
--    is left without lines and reported, like any other unmovable request; items whose supplier text (ignoring case and spacing) differs from their linked supplier's name are reported as
--    mismatches and counted in items_text_differs (text edited by the old code after the move would otherwise be lost silently at the drop); items linked to an archived supplier are
--    listed in notes, which are information, not mismatches.
-- 3. purchasing_check_supplier_text (run by 0026 before the drop) also refuses while any item's text differs from its linked supplier.

-- ---- 1. Choosing a supplier clears the old text ----

-- As 0019, plus: whenever supplier_id is written, the free-text supplier becomes null (an old client sending only 'supplier' still writes the text, as before).
CREATE OR REPLACE FUNCTION public.update_venue_ingredient(_vi uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients; _supplier uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row(_vi, ARRAY['venue_manager']::public.app_role[]);
  PERFORM public.inventory_check_fields(_fields, ARRAY['bottle_ml', 'price'], ARRAY['product', 'unit', 'supplier', 'item_code', 'supplier_id']);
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
  IF _fields ?| ARRAY['price', 'supplier', 'item_code', 'supplier_id'] THEN
    INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_vi) ON CONFLICT DO NOTHING;
    UPDATE public.venue_ingredient_costs SET
      price = CASE WHEN _fields ? 'price' THEN (_fields ->> 'price')::numeric ELSE price END,
      supplier = CASE WHEN _fields ? 'supplier_id' THEN NULL WHEN _fields ? 'supplier' THEN _fields ->> 'supplier' ELSE supplier END,
      item_code = CASE WHEN _fields ? 'item_code' THEN _fields ->> 'item_code' ELSE item_code END,
      supplier_id = CASE WHEN _fields ? 'supplier_id' THEN _supplier ELSE supplier_id END
    WHERE venue_ingredient_id = _vi;
  END IF;
END $$;

-- ---- 2. The move ----

-- As 0023 (same keys, plus items_text_differs and notes): old quantities must be whole numbers from 1 to 999; text that differs from the linked supplier is a mismatch; archived links are notes.
CREATE OR REPLACE FUNCTION public.migrate_purchasing(_apply boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  r record; _e jsonb; _pos bigint; _wines jsonb; _bad text; _status text; _n int; _res jsonb;
  _suppliers int := 0; _linked int := 0; _requests int := 0; _lines int := 0; _mismatches text[] := '{}'; _notes text[];
BEGIN
  IF _apply IS NULL THEN RAISE EXCEPTION 'Say whether to apply (true) or only plan (false)' USING ERRCODE = '22023'; END IF;
  -- One run at a time.
  PERFORM pg_advisory_xact_lock(hashtext('migrate_purchasing'));
  BEGIN
    -- 1. Suppliers for supplier text that has no supplier of that name yet in the item's organisation.
    FOR r IN
      SELECT DISTINCT ON (x.org, x.norm) x.org, x.norm, x.spelled, o.name AS org_name
      FROM (
        SELECT v.organisation_id AS org, public.inventory_norm_name(c.supplier) AS norm, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
        FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id
        WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
        GROUP BY 1, 2, 3
      ) x JOIN public.organisations o ON o.id = x.org
      WHERE NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.organisation_id = x.org AND public.inventory_norm_name(s.name) = x.norm)
      ORDER BY x.org, x.norm, x.n DESC, x.spelled
    LOOP
      IF length(r.spelled) > 200 THEN
        _mismatches := array_append(_mismatches, format('%s: supplier text "%s..." is longer than 200 characters, so no supplier was made for it', r.org_name, left(r.spelled, 60)));
      ELSE
        INSERT INTO public.suppliers (organisation_id, name) VALUES (r.org, r.spelled);
        _suppliers := _suppliers + 1;
      END IF;
    END LOOP;

    -- 2. Link each unlinked item with text to its organisation's supplier of that name (the organisation trigger checks every row again).
    UPDATE public.venue_ingredient_costs c SET supplier_id = s.id
    FROM public.venue_ingredients vi, public.venues v, public.suppliers s
    WHERE vi.id = c.venue_ingredient_id AND v.id = vi.venue_id AND s.organisation_id = v.organisation_id
      AND c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      AND public.inventory_norm_name(s.name) = public.inventory_norm_name(c.supplier);
    GET DIAGNOSTICS _linked = ROW_COUNT;

    -- 3. Request lines.
    SELECT CASE WHEN jsonb_typeof(data -> 'wines') = 'array' THEN data -> 'wines' ELSE '[]'::jsonb END INTO _wines FROM public.bar_state WHERE id = 1;
    _wines := coalesce(_wines, '[]'::jsonb);
    FOR r IN
      SELECT q.id, q.venue_id, q.venue_name, q.status, q.items, q.created_at FROM public.venue_requests q
      WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)
      ORDER BY q.id FOR UPDATE
    LOOP
      _bad := NULL; _n := 0;
      FOR _e IN SELECT t.e FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        _n := _n + 1;
        -- Nested so each test only runs once the one before it holds (a cast never meets a non-number).
        IF jsonb_typeof(_e) <> 'object' THEN _bad := 'is not an item';
        ELSIF coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail') THEN _bad := 'has no kind (ingredient, wine or cocktail)';
        ELSIF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN _bad := 'has no name';
        ELSIF length(btrim(_e ->> 'name')) > 200 THEN _bad := 'has a name over 200 characters';
        ELSIF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN _bad := 'has no quantity';
        ELSIF (_e ->> 'qty')::numeric <= 0 THEN _bad := 'has a quantity of zero or less';
        ELSIF (_e ->> 'qty')::numeric > 999 OR (_e ->> 'qty')::numeric <> trunc((_e ->> 'qty')::numeric) THEN _bad := format('has a quantity of %s, not a whole number from 1 to 999', _e ->> 'qty');
        END IF;
        IF _bad IS NOT NULL THEN EXIT; END IF;
      END LOOP;
      IF _bad IS NOT NULL THEN
        _mismatches := array_append(_mismatches, format('Request %s at %s: item %s %s, so the request was left without lines', r.id, r.venue_name, _n, _bad));
        CONTINUE;
      END IF;

      _status := CASE WHEN r.status IN ('submitted', 'in_progress') THEN 'pending' ELSE 'rejected' END;
      FOR _e, _pos IN SELECT t.e, t.n FROM jsonb_array_elements(r.items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
        INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, status, reason, reviewer_email, reviewed_at, created_at, position)
        VALUES (r.id, r.venue_id, _e ->> 'kind', btrim(_e ->> 'name'),
          public.purchasing_match_item(r.venue_id, CASE _e ->> 'kind'
            WHEN 'ingredient' THEN _e ->> 'name'
            WHEN 'wine' THEN (SELECT w ->> 'stockItem' FROM jsonb_array_elements(_wines) w WHERE jsonb_typeof(w) = 'object' AND w ->> 'id' = _e ->> 'id' LIMIT 1)
          END),
          (_e ->> 'qty')::numeric, _status,
          CASE WHEN _status = 'rejected' THEN 'Closed before purchasing' END,
          CASE WHEN _status = 'rejected' THEN 'system' END,
          CASE WHEN _status = 'rejected' THEN now() END,
          r.created_at, _pos);
        _lines := _lines + 1;
      END LOOP;
      _requests := _requests + 1;
    END LOOP;

    -- 4. What the tables hold now, and anything still not moved.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) with supplier text "%s" have no supplier', g.org_name, g.n, g.spelled) ORDER BY g.org_name, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.venues v ON v.id = vi.venue_id JOIN public.organisations o ON o.id = v.organisation_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''
      GROUP BY 1, 2
    ) g;
    -- Linked items whose text names another supplier: the text changed after the link was made (the old code), so someone must decide which is right before the text goes.
    SELECT _mismatches || coalesce(array_agg(format('%s: %s item(s) linked to %s have supplier text "%s"; choose each one''s supplier again on the Ingredients page (choosing a supplier clears the old text)', g.org_name, g.n, g.supplier, g.spelled) ORDER BY g.org_name, g.supplier, g.spelled), '{}')
    INTO _mismatches
    FROM (
      SELECT o.name AS org_name, s.name AS supplier, btrim(regexp_replace(c.supplier, '\s+', ' ', 'g')) AS spelled, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id JOIN public.organisations o ON o.id = s.organisation_id
      WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name)
      GROUP BY 1, 2, 3
    ) g;
    SELECT coalesce(array_agg(format('%s: %s item(s) are linked to %s, which is archived', g.org_name, g.n, g.supplier) ORDER BY g.org_name, g.supplier), '{}')
    INTO _notes
    FROM (
      SELECT o.name AS org_name, s.name AS supplier, count(*) AS n
      FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id JOIN public.organisations o ON o.id = s.organisation_id
      WHERE s.archived_at IS NOT NULL
      GROUP BY 1, 2
    ) g;
    _res := jsonb_build_object(
      'apply', _apply, 'suppliers_added', _suppliers, 'items_linked', _linked, 'requests_lined', _requests, 'request_lines_added', _lines,
      'suppliers', (SELECT coalesce(jsonb_agg(jsonb_build_object('organisation', o.name, 'supplier', s.name, 'items', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id = s.id)) ORDER BY o.name, s.name), '[]'::jsonb)
                    FROM public.suppliers s JOIN public.organisations o ON o.id = s.organisation_id),
      'items_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_unlinked_with_text', (SELECT count(*) FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> ''),
      'items_text_differs', (SELECT count(*) FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
                             WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name)),
      'requests_without_lines', (SELECT count(*) FROM public.venue_requests q WHERE jsonb_typeof(q.items) = 'array' AND jsonb_array_length(q.items) > 0 AND NOT EXISTS (SELECT 1 FROM public.venue_request_lines l WHERE l.request_id = q.id)),
      'request_lines', (SELECT count(*) FROM public.venue_request_lines),
      'mismatches', to_jsonb(_mismatches),
      'notes', to_jsonb(_notes));
    IF NOT _apply THEN RAISE EXCEPTION 'dry run' USING ERRCODE = 'BBDRY'; END IF;
  EXCEPTION WHEN SQLSTATE 'BBDRY' THEN
    NULL; -- the dry run's writes are rolled back; _res keeps the figures
  END;
  RETURN _res;
END $$;

-- ---- 3. The check before the drop ----

-- As 0022, plus: refuses (22023) while any linked item's supplier text, ignoring case and spacing, differs from its supplier's name, naming up to five.
CREATE OR REPLACE FUNCTION public.purchasing_check_supplier_text() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _n int; _examples text;
BEGIN
  SELECT count(*) INTO _n FROM public.venue_ingredient_costs c WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '';
  IF _n > 0 THEN
    SELECT string_agg(format('%s at %s ("%s")', x.ingredient, x.venue, x.supplier), '; ') INTO _examples FROM (
      SELECT i.name AS ingredient, v.name AS venue, c.supplier FROM public.venue_ingredient_costs c
      JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id JOIN public.venues v ON v.id = vi.venue_id
      WHERE c.supplier_id IS NULL AND public.inventory_norm_name(coalesce(c.supplier, '')) <> '' ORDER BY v.name, i.name LIMIT 5) x;
    RAISE EXCEPTION 'Not applied: % venue item(s) have supplier text but no supplier, e.g. %. Run scripts/migrate-purchasing.ts --apply, then retry.', _n, _examples USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO _n FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
  WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name);
  IF _n > 0 THEN
    SELECT string_agg(format('%s at %s (linked to %s, text "%s")', x.ingredient, x.venue, x.linked, x.supplier), '; ') INTO _examples FROM (
      SELECT i.name AS ingredient, v.name AS venue, s.name AS linked, c.supplier FROM public.venue_ingredient_costs c JOIN public.suppliers s ON s.id = c.supplier_id
      JOIN public.venue_ingredients vi ON vi.id = c.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id JOIN public.venues v ON v.id = vi.venue_id
      WHERE public.inventory_norm_name(coalesce(c.supplier, '')) <> '' AND public.inventory_norm_name(c.supplier) <> public.inventory_norm_name(s.name) ORDER BY v.name, i.name LIMIT 5) x;
    RAISE EXCEPTION 'Not applied: % venue item(s) have supplier text that differs from their linked supplier, e.g. %. Choose each one''s supplier again on the Ingredients page (that clears the old text), then retry.', _n, _examples USING ERRCODE = '22023';
  END IF;
END $$;

-- CREATE OR REPLACE keeps every function's grants: update_venue_ingredient for authenticated and service_role (0012); migrate_purchasing and purchasing_check_supplier_text for service_role only (0022).

-- ---- 0025_purchasing_history_privacy.sql ----
-- Purchasing history privacy (Plan B2, Task 8 fix round 1; Ruling 32). Journaled; follows 0024. The supplier-text removal stays 0026_drop_supplier_text (not in the journal, applied by hand last).
-- Spec 3: prices and supplier details never reach Bartenders or Viewers. A delivery writes stock history every role at the venue reads, so:
-- 1. stock_movements' read policy (as 0016) hides price movements (old and new price in the note) from roles without costs: Bartender and Viewer still read every other movement.
-- 2. receive_purchase_order (as 0020) names the order and receipt in a delivery's note, not the supplier: "Delivery, order <id>, receipt <id>".
-- 3. Delivery notes already written as "Delivery from <supplier>, order ..., receipt ..." are rewritten the same way. stock_movements is append-only by trigger, so the trigger is
--    disabled for this one statement and enabled again inside this migration's transaction. Only the supplier part of a delivery note changes; live has no delivery rows.

-- ---- 1. Price movements: cost roles only ----

DROP POLICY "Read own venue movements" ON public.stock_movements;
CREATE POLICY "Read own venue movements" ON public.stock_movements FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR (venue_id = (SELECT public.my_venue_id()) AND (
    (SELECT public.my_role()) = ANY('{venue_manager,supervisor}'::public.app_role[])
    OR ((SELECT public.my_role()) = ANY('{bartender,viewer}'::public.app_role[]) AND reason <> 'price'))));

-- ---- 2. Delivery notes name the order, not the supplier ----

-- As 0020, except the delivery movement's note: "Delivery, order <id>, receipt <id>" (the supplier is on the order, which only cost roles can read).
CREATE OR REPLACE FUNCTION public.receive_purchase_order(_order uuid, _lines jsonb, _client_key text, _version int, _note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _row public.purchase_orders; _rid uuid; _e jsonb; _id uuid; _p numeric;
  _ids uuid[] := '{}'; _qtys numeric[] := '{}'; _prices numeric[] := '{}';
  _l record; _after numeric; _where text;
BEGIN
  _row := public.purchasing_lock_order(_order);
  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Client key must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Note', _note, 1000);
  -- A retry or double click: the order lock makes the second call wait, then it finds the first one's receipt.
  SELECT id INTO _rid FROM public.goods_receipts WHERE order_id = _order AND client_key = _client_key;
  IF FOUND THEN RETURN _rid; END IF;
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status = 'draft' THEN RAISE EXCEPTION 'Mark this order as sent before receiving it' USING ERRCODE = '22023'; END IF;
  IF _row.status NOT IN ('sent', 'part_received') THEN RAISE EXCEPTION 'This order is already %, so it can''t be received', _row.status USING ERRCODE = '22023'; END IF;

  IF _lines IS NULL OR jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'Enter at least one line to receive' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_lines) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['line', 'qty', 'price'])) THEN
      RAISE EXCEPTION 'Each line needs an order line and a quantity, and may give a price' USING ERRCODE = '22023';
    END IF;
    _id := public.purchasing_uuid(_e -> 'line', 'Each line needs an order line');
    IF _id = ANY(_ids) THEN RAISE EXCEPTION 'Each order line can only be received once per delivery' USING ERRCODE = '22023'; END IF;
    _p := NULL;
    IF coalesce(jsonb_typeof(_e -> 'price'), 'null') <> 'null' THEN
      IF jsonb_typeof(_e -> 'price') <> 'number' THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
      _p := (_e ->> 'price')::numeric;
      IF _p < 0 THEN RAISE EXCEPTION 'Invoice prices must be numbers, zero or more' USING ERRCODE = '22023'; END IF;
    END IF;
    _ids := array_append(_ids, _id);
    _qtys := array_append(_qtys, public.purchasing_whole(_e -> 'qty', 0, 'Quantities received must be whole numbers, zero or more'));
    _prices := array_append(_prices, _p);
  END LOOP;
  IF (SELECT count(*) FROM public.purchase_order_lines WHERE id = ANY(_ids) AND order_id = _order) <> array_length(_ids, 1) THEN
    RAISE EXCEPTION 'One of these lines isn''t on this order' USING ERRCODE = '22023';
  END IF;

  -- A sent order's lines can't change (set_order_lines needs a draft and we hold the order), so lock their items, in id order, before writing.
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE id = ANY(_ids)) ORDER BY id FOR UPDATE;
  INSERT INTO public.goods_receipts (order_id, venue_id, client_key, note, received_by, received_by_email)
  VALUES (_order, _row.venue_id, _client_key, _note, auth.uid(), public.inventory_email()) RETURNING id INTO _rid;
  _where := 'order ' || _order || ', receipt ' || _rid;

  FOR _i IN 1 .. array_length(_ids, 1) LOOP
    SELECT l.id, l.venue_ingredient_id, l.expected_price, vi.qty, vi.removed_at, i.name, c.price INTO _l
    FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
    LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
    WHERE l.id = _ids[_i];
    -- An item moved to another supplier is still received; a removed one only once restored (a missing line, 0 with no price, is still recorded).
    IF _l.removed_at IS NOT NULL AND (_qtys[_i] > 0 OR _prices[_i] IS NOT NULL) THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to receive it', _l.name USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.goods_receipt_lines (receipt_id, order_id, venue_id, order_line_id, qty_received, invoice_price)
    VALUES (_rid, _order, _row.venue_id, _l.id, _qtys[_i], coalesce(_prices[_i], _l.expected_price));
    IF _qtys[_i] > 0 THEN
      _after := coalesce(_l.qty, 0) + _qtys[_i];
      UPDATE public.venue_ingredients SET qty = _after, counted_at = CASE WHEN qty IS NULL THEN now() ELSE counted_at END, updated_at = now() WHERE id = _l.venue_ingredient_id;
      PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _l.qty, _after, 'delivery', 'Delivery, ' || _where);
      IF _prices[_i] IS NOT NULL AND _prices[_i] IS DISTINCT FROM _l.price THEN
        INSERT INTO public.venue_ingredient_costs (venue_ingredient_id) VALUES (_l.venue_ingredient_id) ON CONFLICT DO NOTHING;
        UPDATE public.venue_ingredient_costs SET price = _prices[_i] WHERE venue_ingredient_id = _l.venue_ingredient_id;
        PERFORM public.inventory_log(_l.venue_ingredient_id, _row.venue_id, _after, _after, 'price', 'price ' || coalesce(_l.price::text, 'none') || ' to ' || _prices[_i]::text || ', ' || _where);
      END IF;
    END IF;
  END LOOP;

  -- Linked request lines whose order line is now fully received.
  UPDATE public.venue_request_lines rl SET status = 'received'
  FROM public.purchase_order_lines l
  WHERE rl.order_line_id = l.id AND l.order_id = _order AND rl.status = 'ordered'
    AND l.qty_ordered <= (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id);
  PERFORM public.purchasing_fulfil_requests(_order);
  UPDATE public.purchase_orders SET
    status = CASE WHEN EXISTS (
      SELECT 1 FROM public.purchase_order_lines l WHERE l.order_id = _order
        AND l.qty_ordered > (SELECT coalesce(sum(g.qty_received), 0) FROM public.goods_receipt_lines g WHERE g.order_line_id = l.id)
    ) THEN 'part_received' ELSE 'received' END,
    version = version + 1, updated_at = now()
  WHERE id = _order;
  RETURN _rid;
END $$;

-- ---- 3. Delivery notes already written ----

ALTER TABLE public.stock_movements DISABLE TRIGGER stock_movements_no_change;
UPDATE public.stock_movements
SET note = regexp_replace(note, '^Delivery from .*, (order [0-9a-f-]{36}, receipt [0-9a-f-]{36})$', 'Delivery, \1')
WHERE reason = 'delivery' AND note ~ '^Delivery from .*, order [0-9a-f-]{36}, receipt [0-9a-f-]{36}$';
ALTER TABLE public.stock_movements ENABLE TRIGGER stock_movements_no_change;

-- CREATE OR REPLACE keeps receive_purchase_order's grants (0020): authenticated and service_role.

-- ---- 0026_drop_supplier_text.sql: NOT included here; applied by hand, last, after the data move and its final --check. ----
-- It removes the free-text venue_ingredient_costs.supplier (replaced by supplier_id), in one transaction that first refuses while any item with text has no supplier or a supplier
-- of another name, and drops the move's functions and the dead migrate_inventory. Read its header first and run it from drizzle/migrations/0026_drop_supplier_text.sql.

-- ---- 0027_user_admin_role.sql ----
-- In the create type above on a fresh project; on an existing one: ALTER TYPE public.app_role ADD VALUE IF NOT EXISTS 'user_admin' AFTER 'admin';

-- ---- 0028_user_admin_access.sql ----
-- User Admin (head office, no venue): edits recipes, wines, menus, collections and their photos in bar_state, without ever seeing or changing a price, and the
-- recipe editor adds new ingredient names to the Six by Nico library as definitions only (no price). Follows 0027, which adds the enum value.
-- Staff changes need nothing here: they go through the app server (service role) after checkStaffChange. Every other rule is unchanged: has_venue_role, my_role,
-- my_venue_id and the stock, cost, purchasing, request and venue-write policies don't know user_admin, so it gets nothing there.
-- Idempotent: functions are CREATE OR REPLACE, policies DROP POLICY IF EXISTS + CREATE. The role is matched as text ('user_admin'), never as an enum literal,
-- so this also runs in the same transaction as 0027 (a new enum value can't be used before it is committed).
--
-- bar_state itself gets no read policy for User Admin: the stored document holds wine prices and the price list. They read it through bar_state_for_editing,
-- which leaves those out, and save_bar_state keeps the stored ones whatever a User Admin sends.

CREATE OR REPLACE FUNCTION public.is_user_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role::text = 'user_admin') $$;

-- The recipe library's organisation, found by name as the app does (LIBRARY_ORGANISATION).
CREATE OR REPLACE FUNCTION public.library_org_id() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT o.id FROM public.organisations o WHERE o.name = 'Six by Nico' $$;

-- ---- bar_state: read without prices, save keeping the stored prices ----

-- Super Admin: the document as stored (less any old ingredients and stock). User Admin: the same with every wine's price null and the price list empty.
CREATE OR REPLACE FUNCTION public.bar_state_for_editing() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _doc jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1;
  IF _doc IS NULL OR jsonb_typeof(_doc) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  _doc := _doc - 'ingredients' - 'stock' - 'venueStock';
  IF _admin THEN RETURN _doc; END IF;
  _doc := _doc || '{"menu": []}'::jsonb;
  IF jsonb_typeof(_doc -> 'wines') = 'array' THEN
    _doc := jsonb_set(_doc, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || '{"price": null}'::jsonb ELSE w END ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(_doc -> 'wines') WITH ORDINALITY AS q(w, n)));
  END IF;
  RETURN _doc;
END $$;

-- As 0017, plus User Admin. For a User Admin the price list is always the stored one, and each wine keeps the stored price of the wine with the same id
-- (a new wine has none until the Super Admin sets one), so prices can't be changed or wiped by a document read without them.
CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _old jsonb; _old_wines jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  IF NOT _admin THEN
    SELECT b.data INTO _old FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
    _old := CASE WHEN jsonb_typeof(_old) = 'object' THEN _old ELSE '{}'::jsonb END;
    _data := _data - 'menu';
    IF _old ? 'menu' THEN _data := _data || jsonb_build_object('menu', _old -> 'menu'); END IF;
    _old_wines := CASE WHEN jsonb_typeof(_old -> 'wines') = 'array' THEN _old -> 'wines' ELSE '[]'::jsonb END;
    IF jsonb_typeof(_data -> 'wines') = 'array' THEN
      _data := jsonb_set(_data, '{wines}', (
        SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || jsonb_build_object('price', (
          SELECT o -> 'price' FROM jsonb_array_elements(_old_wines) o WHERE jsonb_typeof(o) = 'object' AND o ->> 'id' = w ->> 'id' LIMIT 1)) ELSE w END ORDER BY n), '[]'::jsonb)
        FROM jsonb_array_elements(_data -> 'wines') WITH ORDINALITY AS q(w, n)));
    END IF;
  END IF;
  INSERT INTO public.bar_state AS b (id, data, updated_at) VALUES (1, _data - 'ingredients' - 'stock' - 'venueStock', now())
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data || (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(b.data) e WHERE e.key IN ('ingredients', 'stock')),
    updated_at = now();
END $$;

-- ---- The recipe editor's library path: names only ----

-- As 0015, plus User Admin: only in the library organisation and never with a reference price.
CREATE OR REPLACE FUNCTION public.add_ingredient_definition(_org uuid, _name text, _category text DEFAULT NULL, _abv numeric DEFAULT NULL, _bottle_ml numeric DEFAULT NULL, _reference_price numeric DEFAULT NULL, _substitutes text[] DEFAULT '{}') RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.has_role(auth.uid(), 'admin') THEN
    IF NOT public.is_user_admin() OR _org IS DISTINCT FROM public.library_org_id() OR _reference_price IS NOT NULL THEN PERFORM public.inventory_deny(); END IF;
  END IF;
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

-- ---- Reads: the library's definitions (never its prices: ingredient_costs is unchanged) and the venue list for the Accounts page ----

DROP POLICY IF EXISTS "Admins and members read organisation" ON public.organisations;
CREATE POLICY "Admins and members read organisation" ON public.organisations FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin')) OR id = (SELECT public.my_org_id()) OR ((SELECT public.is_user_admin()) AND id = (SELECT public.library_org_id())));

DROP POLICY IF EXISTS "Read own organisation ingredients" ON public.ingredients;
CREATE POLICY "Read own organisation ingredients" ON public.ingredients FOR SELECT TO authenticated
  USING ((SELECT public.has_role(auth.uid(), 'admin'))
    OR (organisation_id = (SELECT public.my_org_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[]))
    OR ((SELECT public.is_user_admin()) AND organisation_id = (SELECT public.library_org_id())));

DROP POLICY IF EXISTS "User admins read venues" ON public.venues;
CREATE POLICY "User admins read venues" ON public.venues FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Photos in the private cocktail-images bucket (as 0003 and 0004, plus User Admin) ----

DROP POLICY IF EXISTS "Admins read cocktail images" ON storage.objects;
CREATE POLICY "Admins read cocktail images" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins upload cocktail images" ON storage.objects;
CREATE POLICY "Admins upload cocktail images" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins update cocktail images" ON storage.objects;
CREATE POLICY "Admins update cocktail images" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));
DROP POLICY IF EXISTS "Admins delete cocktail images" ON storage.objects;
CREATE POLICY "Admins delete cocktail images" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'cocktail-images' AND (public.has_role(auth.uid(), 'admin') OR public.is_user_admin()));

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps save_bar_state's and add_ingredient_definition's grants.
REVOKE EXECUTE ON FUNCTION public.is_user_admin(), public.library_org_id(), public.bar_state_for_editing() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_admin(), public.library_org_id(), public.bar_state_for_editing() TO authenticated, service_role;

-- ---- 0029_user_admin_bar_allowlist.sql ----
-- User Admin follow-up to 0028 (review fix). Idempotent: CREATE OR REPLACE only, grants kept.
-- 1. bar_state_for_editing builds a User Admin's document from an allowlist of keys (anything else stored in bar_state, now or later, never reaches them),
--    with the price list empty and every wine's price null. The Super Admin still gets the stored document less old ingredients and stock.
-- 2. save_bar_state for a User Admin also keeps the stored currency and menuName, as it keeps the price list and the wine prices. The role is matched as text
--    (is_user_admin, 0028), never as an enum literal.

CREATE OR REPLACE FUNCTION public.bar_state_for_editing() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _doc jsonb; _out jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  SELECT b.data INTO _doc FROM public.bar_state b WHERE b.id = 1;
  IF _doc IS NULL OR jsonb_typeof(_doc) <> 'object' THEN RETURN '{}'::jsonb; END IF;
  IF _admin THEN RETURN _doc - 'ingredients' - 'stock' - 'venueStock'; END IF;
  SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO _out FROM jsonb_each(_doc) e
  WHERE e.key IN ('cocktails', 'wines', 'sections', 'collections', 'shelf', 'shopping', 'favs', 'ratings', 'notes', 'menuName', 'currency');
  _out := _out || '{"menu": []}'::jsonb;
  IF jsonb_typeof(_out -> 'wines') = 'array' THEN
    _out := jsonb_set(_out, '{wines}', (
      SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || '{"price": null}'::jsonb ELSE w END ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(_out -> 'wines') WITH ORDINALITY AS q(w, n)));
  END IF;
  RETURN _out;
END $$;

-- As 0028, plus: for a User Admin the stored currency and menuName are kept too (each removed from what was sent, then put back if stored).
CREATE OR REPLACE FUNCTION public.save_bar_state(_data jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _admin boolean; _old jsonb; _old_wines jsonb; _key text;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _admin := public.has_role(auth.uid(), 'admin');
  IF NOT _admin AND NOT public.is_user_admin() THEN PERFORM public.inventory_deny(); END IF;
  IF _data IS NULL OR jsonb_typeof(_data) <> 'object' THEN RAISE EXCEPTION 'The bar must be an object' USING ERRCODE = '22023'; END IF;
  IF NOT _admin THEN
    SELECT b.data INTO _old FROM public.bar_state b WHERE b.id = 1 FOR UPDATE;
    _old := CASE WHEN jsonb_typeof(_old) = 'object' THEN _old ELSE '{}'::jsonb END;
    FOREACH _key IN ARRAY ARRAY['menu', 'currency', 'menuName'] LOOP
      _data := _data - _key;
      IF _old ? _key THEN _data := _data || jsonb_build_object(_key, _old -> _key); END IF;
    END LOOP;
    _old_wines := CASE WHEN jsonb_typeof(_old -> 'wines') = 'array' THEN _old -> 'wines' ELSE '[]'::jsonb END;
    IF jsonb_typeof(_data -> 'wines') = 'array' THEN
      _data := jsonb_set(_data, '{wines}', (
        SELECT coalesce(jsonb_agg(CASE WHEN jsonb_typeof(w) = 'object' THEN w || jsonb_build_object('price', (
          SELECT o -> 'price' FROM jsonb_array_elements(_old_wines) o WHERE jsonb_typeof(o) = 'object' AND o ->> 'id' = w ->> 'id' LIMIT 1)) ELSE w END ORDER BY n), '[]'::jsonb)
        FROM jsonb_array_elements(_data -> 'wines') WITH ORDINALITY AS q(w, n)));
    END IF;
  END IF;
  INSERT INTO public.bar_state AS b (id, data, updated_at) VALUES (1, _data - 'ingredients' - 'stock' - 'venueStock', now())
  ON CONFLICT (id) DO UPDATE SET
    data = EXCLUDED.data || (SELECT coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) FROM jsonb_each(b.data) e WHERE e.key IN ('ingredients', 'stock')),
    updated_at = now();
END $$;

-- ===== Compliance (Spec C): checks per venue, append-only entries, brand templates and the compliance-photos bucket =====
-- Migrations 0030 to 0032, unchanged and in order. Additive: on an existing database run only from this section.

-- ---- 0030_compliance_tables.sql ----
-- Compliance (Spec C): checks per venue, an append-only log of entries, brand templates, and a private photo bucket. Additive only.
-- Follows 0011 to 0029: RLS on every table, signed-in users get SELECT only, helpers wrapped in scalar subqueries (one InitPlan per query), every write through the
-- security-definer functions in 0031, which take the person and role from the session. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP ... IF EXISTS + CREATE.
--
-- Who may do what (spec): head office (Super Admin, User Admin) at every venue; Venue Managers and Supervisors add, edit and archive at their own venue;
-- every venue role sees and completes its own venue's sheet. Brand templates are head office only. Nothing here holds a price.
-- The role is matched as text, never as an enum literal, so this runs in any transaction (as 0028).

-- Head office: Super Admin or User Admin.
CREATE OR REPLACE FUNCTION public.compliance_head_office() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role::text IN ('admin', 'user_admin')) $$;

-- May the session user act on this venue's sheet? _manage: add, edit, archive (Venue Manager, Supervisor); otherwise see and complete (every venue role).
-- Head office may act at any venue that isn't deleted; staff only at their own active venue (my_venue_id is null for an inactive or deleted one).
CREATE OR REPLACE FUNCTION public.compliance_can(_venue uuid, _manage boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT coalesce(_venue IS NOT NULL AND (
    (public.compliance_head_office() AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL))
    OR (public.my_venue_id() = _venue AND public.my_role()::text = ANY(CASE WHEN _manage THEN ARRAY['venue_manager', 'supervisor'] ELSE ARRAY['venue_manager', 'supervisor', 'bartender', 'viewer'] END))
  ), false)
$$;

-- The venue a photo path belongs to: "<venue id>/<file>.jpg|png|webp", one folder deep. Null for any other shape, so storage policies refuse it.
CREATE OR REPLACE FUNCTION public.compliance_path_venue(_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT CASE WHEN _name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{1,100}\.(jpg|png|webp)$' THEN split_part(_name, '/', 1)::uuid END
$$;

-- The first day of the period a date counts for (mirrors periodOf in src/lib/compliance.ts): daily the day; weekly the 7 days ending on _weekday (0 = Sunday);
-- monthly the calendar month; every N days the N-day blocks from the start date. Never before the check's start date.
CREATE OR REPLACE FUNCTION public.compliance_period_start(_schedule text, _weekday int, _every_n int, _start date, _on date) RETURNS date
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT greatest(_start, CASE _schedule
    WHEN 'daily' THEN _on
    WHEN 'weekly' THEN _on + (((_weekday - extract(dow FROM _on)::int) % 7 + 7) % 7) - 6
    WHEN 'monthly' THEN date_trunc('month', _on)::date
    WHEN 'every_n_days' THEN _start + (floor((_on - _start)::numeric / _every_n)::int * _every_n)
  END)
$$;

-- ---- Checks ----

CREATE TABLE IF NOT EXISTS public.compliance_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organisation_id uuid NOT NULL REFERENCES public.organisations(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_templates_org_name_key ON public.compliance_templates (organisation_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

-- A template's checks carry the same fields as a venue's, less the venue and start date (a copy starts the day it is added).
CREATE TABLE IF NOT EXISTS public.compliance_template_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES public.compliance_templates(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  how_to text CHECK (length(how_to) <= 1000),
  kind text NOT NULL CHECK (kind IN ('tick', 'reading')),
  unit text CHECK (length(unit) <= 20),
  min_value numeric CHECK (min_value IS NULL OR (min_value > '-Infinity'::numeric AND min_value < 'Infinity'::numeric)),
  max_value numeric CHECK (max_value IS NULL OR (max_value > '-Infinity'::numeric AND max_value < 'Infinity'::numeric)),
  schedule text NOT NULL CHECK (schedule IN ('daily', 'weekly', 'monthly', 'every_n_days')),
  weekday smallint CHECK (weekday BETWEEN 0 AND 6),
  day_of_month smallint CHECK (day_of_month BETWEEN 1 AND 31),
  every_n smallint CHECK (every_n BETWEEN 1 AND 365),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_template_checks_range CHECK (CASE kind WHEN 'tick' THEN unit IS NULL AND min_value IS NULL AND max_value IS NULL
    ELSE (min_value IS NOT NULL OR max_value IS NOT NULL) AND (min_value IS NULL OR max_value IS NULL OR min_value <= max_value) END),
  CONSTRAINT compliance_template_checks_schedule CHECK ((weekday IS NOT NULL) = (schedule = 'weekly') AND (day_of_month IS NOT NULL) = (schedule = 'monthly') AND (every_n IS NOT NULL) = (schedule = 'every_n_days'))
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_template_checks_name_key ON public.compliance_template_checks (template_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g'))));

CREATE TABLE IF NOT EXISTS public.compliance_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  how_to text CHECK (length(how_to) <= 1000),
  kind text NOT NULL CHECK (kind IN ('tick', 'reading')),
  unit text CHECK (length(unit) <= 20),
  min_value numeric CHECK (min_value IS NULL OR (min_value > '-Infinity'::numeric AND min_value < 'Infinity'::numeric)),
  max_value numeric CHECK (max_value IS NULL OR (max_value > '-Infinity'::numeric AND max_value < 'Infinity'::numeric)),
  schedule text NOT NULL CHECK (schedule IN ('daily', 'weekly', 'monthly', 'every_n_days')),
  weekday smallint CHECK (weekday BETWEEN 0 AND 6),
  day_of_month smallint CHECK (day_of_month BETWEEN 1 AND 31),
  every_n smallint CHECK (every_n BETWEEN 1 AND 365),
  start_date date NOT NULL,
  archived_at timestamptz,
  template_check_id uuid REFERENCES public.compliance_template_checks(id) ON DELETE SET NULL,
  created_by uuid,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_checks_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT compliance_checks_range CHECK (CASE kind WHEN 'tick' THEN unit IS NULL AND min_value IS NULL AND max_value IS NULL
    ELSE (min_value IS NOT NULL OR max_value IS NOT NULL) AND (min_value IS NULL OR max_value IS NULL OR min_value <= max_value) END),
  CONSTRAINT compliance_checks_schedule CHECK ((weekday IS NOT NULL) = (schedule = 'weekly') AND (day_of_month IS NOT NULL) = (schedule = 'monthly') AND (every_n IS NOT NULL) = (schedule = 'every_n_days'))
);
-- One active check per venue and name, ignoring case and runs of spaces. Archived ones may repeat a name.
CREATE UNIQUE INDEX IF NOT EXISTS compliance_checks_venue_name_key ON public.compliance_checks (venue_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))) WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS compliance_checks_template_check_idx ON public.compliance_checks (template_check_id);

-- ---- Entries: append-only. seq gives a stable "latest" when several share a timestamp. ----
-- The entry's venue must be its check's venue (composite key), and a correction must correct an entry of the same check.
CREATE TABLE IF NOT EXISTS public.compliance_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  check_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  done_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  done_by uuid,
  done_by_email text NOT NULL DEFAULT '',
  period_start date NOT NULL,
  reading numeric CHECK (reading IS NULL OR (reading > '-Infinity'::numeric AND reading < 'Infinity'::numeric)),
  result text NOT NULL CHECK (result IN ('ok', 'failed')),
  note text CHECK (length(note) <= 1000),
  photo_path text CHECK (length(photo_path) <= 300),
  corrects_entry_id uuid,
  CONSTRAINT compliance_entries_id_check_key UNIQUE (id, check_id),
  CONSTRAINT compliance_entries_check_fkey FOREIGN KEY (check_id, venue_id) REFERENCES public.compliance_checks (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_entries_corrects_fkey FOREIGN KEY (corrects_entry_id, check_id) REFERENCES public.compliance_entries (id, check_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_entries_failed_note CHECK (result <> 'failed' OR btrim(coalesce(note, '')) <> ''),
  CONSTRAINT compliance_entries_photo_venue CHECK (photo_path IS NULL OR public.compliance_path_venue(photo_path) = venue_id)
);
CREATE INDEX IF NOT EXISTS compliance_entries_check_idx ON public.compliance_entries (check_id, seq);
CREATE INDEX IF NOT EXISTS compliance_entries_venue_period_idx ON public.compliance_entries (venue_id, period_start);

-- Nobody updates, deletes or truncates entries, whatever their grants.
CREATE OR REPLACE FUNCTION public.compliance_entries_append_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN RAISE EXCEPTION 'compliance_entries is append-only' USING ERRCODE = '42501'; END $$;
DROP TRIGGER IF EXISTS compliance_entries_no_change ON public.compliance_entries;
CREATE TRIGGER compliance_entries_no_change BEFORE UPDATE OR DELETE ON public.compliance_entries FOR EACH ROW EXECUTE FUNCTION public.compliance_entries_append_only();
DROP TRIGGER IF EXISTS compliance_entries_no_truncate ON public.compliance_entries;
CREATE TRIGGER compliance_entries_no_truncate BEFORE TRUNCATE ON public.compliance_entries FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_entries_append_only();

-- The result is the database's, whoever inserts (service key included): a tick is ok, a reading is failed outside the check's range. A tick takes no reading; a reading needs one.
CREATE OR REPLACE FUNCTION public.compliance_entries_result() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _c public.compliance_checks;
BEGIN
  SELECT * INTO _c FROM public.compliance_checks WHERE id = NEW.check_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key refuses it
  IF _c.kind = 'tick' THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSE
    IF NEW.reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    NEW.result := CASE WHEN (_c.min_value IS NOT NULL AND NEW.reading < _c.min_value) OR (_c.max_value IS NOT NULL AND NEW.reading > _c.max_value) THEN 'failed' ELSE 'ok' END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS compliance_entries_set_result ON public.compliance_entries;
CREATE TRIGGER compliance_entries_set_result BEFORE INSERT ON public.compliance_entries FOR EACH ROW EXECUTE FUNCTION public.compliance_entries_result();

-- A check's venue never changes, and template checks only add to a venue of the template's organisation (checked in add_template_to_venues).
CREATE OR REPLACE FUNCTION public.compliance_checks_venue_fixed() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$ BEGIN IF NEW.venue_id IS DISTINCT FROM OLD.venue_id THEN RAISE EXCEPTION 'A check cannot move to another venue' USING ERRCODE = '22023'; END IF; RETURN NEW; END $$;
DROP TRIGGER IF EXISTS compliance_checks_venue_change ON public.compliance_checks;
CREATE TRIGGER compliance_checks_venue_change BEFORE UPDATE OF venue_id ON public.compliance_checks FOR EACH ROW EXECUTE FUNCTION public.compliance_checks_venue_fixed();

-- ---- Grants and reads ----
ALTER TABLE public.compliance_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_template_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_entries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks, public.compliance_entries FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks, public.compliance_entries TO authenticated;
GRANT ALL ON public.compliance_templates, public.compliance_template_checks, public.compliance_checks TO service_role;
GRANT SELECT, INSERT ON public.compliance_entries TO service_role;
REVOKE ALL ON SEQUENCE public.compliance_entries_seq_seq FROM PUBLIC, anon, authenticated;

-- Head office reads every venue's sheet; venue staff their own active venue's. Templates: head office only.
DROP POLICY IF EXISTS "Read own venue compliance checks" ON public.compliance_checks;
CREATE POLICY "Read own venue compliance checks" ON public.compliance_checks FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Read own venue compliance entries" ON public.compliance_entries;
CREATE POLICY "Read own venue compliance entries" ON public.compliance_entries FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Head office reads compliance templates" ON public.compliance_templates;
CREATE POLICY "Head office reads compliance templates" ON public.compliance_templates FOR SELECT TO authenticated USING ((SELECT public.compliance_head_office()));
DROP POLICY IF EXISTS "Head office reads compliance template checks" ON public.compliance_template_checks;
CREATE POLICY "Head office reads compliance template checks" ON public.compliance_template_checks FOR SELECT TO authenticated USING ((SELECT public.compliance_head_office()));

-- A User Admin chooses venues by brand on the Compliance pages, so reads every organisation's name (as the Super Admin; nothing else is in that table).
DROP POLICY IF EXISTS "User admins read organisations" ON public.organisations;
CREATE POLICY "User admins read organisations" ON public.organisations FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Photos: private bucket, JPG, PNG or WebP up to 2 MiB, stored as "<venue id>/<file>" ----
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('compliance-photos', 'compliance-photos', false, 2097152, ARRAY['image/webp', 'image/jpeg', 'image/png'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;
-- Read (signed links, made by the server with the caller's own session) and upload: whoever can see and complete that venue's sheet. No update or delete: a photo is evidence.
DROP POLICY IF EXISTS "Read compliance photos" ON storage.objects;
CREATE POLICY "Read compliance photos" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'compliance-photos' AND public.compliance_can(public.compliance_path_venue(name), false));
DROP POLICY IF EXISTS "Upload compliance photos" ON storage.objects;
CREATE POLICY "Upload compliance photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'compliance-photos' AND public.compliance_can(public.compliance_path_venue(name), false));

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Trigger functions are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_entries_append_only(), public.compliance_entries_result(), public.compliance_checks_venue_fixed() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.compliance_head_office(), public.compliance_can(uuid, boolean), public.compliance_path_venue(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_head_office(), public.compliance_can(uuid, boolean), public.compliance_path_venue(text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.compliance_period_start(text, int, int, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compliance_period_start(text, int, int, date, date) TO service_role;

-- ---- 0031_compliance_functions.sql ----
-- Compliance (Spec C) write functions: the only way into the tables of 0030. Security definer; the person, role and venue come from the session
-- (compliance_can, compliance_head_office), never from an argument. Plain 22023 messages for bad input, 42501 for not allowed (a missing row and a
-- forbidden one look the same). "Today" is the Europe/London date. Idempotent: CREATE OR REPLACE only.

-- A whole check's fields, cleaned: name (spaces collapsed, 1 to 200), how_to (1000), kind tick|reading; a reading's unit (20) and min/max (at least one, min <= max);
-- schedule daily|weekly|monthly|every_n_days with weekday 0-6, day_of_month 1-31 or every_n 1-365 as it needs (the others cleared); start_date when _with_start.
-- A tick's unit and range are cleared. Unknown keys and wrong types are refused (inventory_check_fields).
CREATE OR REPLACE FUNCTION public.compliance_clean_check(_f jsonb, _with_start boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = public
AS $$
DECLARE _name text; _how text; _kind text; _unit text; _min numeric; _max numeric; _sched text; _wd numeric; _dom numeric; _n numeric; _start date;
BEGIN
  PERFORM public.inventory_check_fields(_f, ARRAY['min', 'max', 'weekday', 'day_of_month', 'every_n'], ARRAY['name', 'how_to', 'kind', 'unit', 'schedule', 'start_date']);
  _name := btrim(regexp_replace(coalesce(_f ->> 'name', ''), '\s+', ' ', 'g'));
  IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  _how := nullif(btrim(coalesce(_f ->> 'how_to', '')), '');
  IF length(_how) > 1000 THEN RAISE EXCEPTION 'How to must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _kind := _f ->> 'kind';
  IF _kind IS NULL OR _kind NOT IN ('tick', 'reading') THEN RAISE EXCEPTION 'Choose tick or reading' USING ERRCODE = '22023'; END IF;
  IF _kind = 'reading' THEN
    _unit := nullif(btrim(coalesce(_f ->> 'unit', '')), '');
    IF length(_unit) > 20 THEN RAISE EXCEPTION 'Unit must be 20 characters or fewer' USING ERRCODE = '22023'; END IF;
    _min := (_f ->> 'min')::numeric;
    _max := (_f ->> 'max')::numeric;
    IF _min IS NULL AND _max IS NULL THEN RAISE EXCEPTION 'A reading needs a minimum, a maximum or both' USING ERRCODE = '22023'; END IF;
    IF _min > _max THEN RAISE EXCEPTION 'The minimum can''t be above the maximum' USING ERRCODE = '22023'; END IF;
  END IF;
  _sched := _f ->> 'schedule';
  IF _sched IS NULL OR _sched NOT IN ('daily', 'weekly', 'monthly', 'every_n_days') THEN RAISE EXCEPTION 'Choose a schedule' USING ERRCODE = '22023'; END IF;
  IF _sched = 'weekly' THEN
    _wd := (_f ->> 'weekday')::numeric;
    IF _wd IS NULL OR _wd <> trunc(_wd) OR _wd < 0 OR _wd > 6 THEN RAISE EXCEPTION 'Choose a day of the week' USING ERRCODE = '22023'; END IF;
  ELSIF _sched = 'monthly' THEN
    _dom := (_f ->> 'day_of_month')::numeric;
    IF _dom IS NULL OR _dom <> trunc(_dom) OR _dom < 1 OR _dom > 31 THEN RAISE EXCEPTION 'Day of the month must be 1 to 31' USING ERRCODE = '22023'; END IF;
  ELSIF _sched = 'every_n_days' THEN
    _n := (_f ->> 'every_n')::numeric;
    IF _n IS NULL OR _n <> trunc(_n) OR _n < 1 OR _n > 365 THEN RAISE EXCEPTION 'Every how many days must be 1 to 365' USING ERRCODE = '22023'; END IF;
  END IF;
  IF _with_start THEN
    BEGIN
      _start := (_f ->> 'start_date')::date;
    EXCEPTION WHEN others THEN _start := NULL;
    END;
    IF _start IS NULL OR to_char(_start, 'YYYY-MM-DD') <> (_f ->> 'start_date') THEN RAISE EXCEPTION 'Choose a start date' USING ERRCODE = '22023'; END IF;
  END IF;
  RETURN jsonb_build_object('name', _name, 'how_to', _how, 'kind', _kind, 'unit', _unit, 'min', _min, 'max', _max, 'schedule', _sched,
    'weekday', _wd, 'day_of_month', _dom, 'every_n', _n, 'start_date', _start);
END $$;

CREATE OR REPLACE FUNCTION public.compliance_today() RETURNS date
LANGUAGE sql STABLE SET search_path = public
AS $$ SELECT (now() AT TIME ZONE 'Europe/London')::date $$;

-- ---- Checks ----

-- A null _id adds a check at _venue; otherwise edits it (_venue, if given, must be its venue). Venue Manager or Supervisor at their own venue, head office at any.
-- An edit sends only the fields it changes; the result is validated whole. An archived check must be restored first; a check with entries keeps its kind. Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_check(_id uuid, _venue uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks; _f jsonb;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  BEGIN
    IF _id IS NULL THEN
      IF NOT public.compliance_can(_venue, true) THEN PERFORM public.inventory_deny(); END IF;
      _f := public.compliance_clean_check(_fields, true);
      INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, created_by, created_by_email)
      VALUES (_venue, _f ->> 'name', _f ->> 'how_to', _f ->> 'kind', _f ->> 'unit', (_f ->> 'min')::numeric, (_f ->> 'max')::numeric, _f ->> 'schedule',
        (_f ->> 'weekday')::smallint, (_f ->> 'day_of_month')::smallint, (_f ->> 'every_n')::smallint, (_f ->> 'start_date')::date, auth.uid(), public.inventory_email())
      RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.compliance_checks WHERE id = _id FOR UPDATE;
      IF NOT FOUND OR NOT public.compliance_can(_row.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
      IF _venue IS NOT NULL AND _venue <> _row.venue_id THEN RAISE EXCEPTION 'A check cannot move to another venue' USING ERRCODE = '22023'; END IF;
      IF _row.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this check before editing it' USING ERRCODE = '22023'; END IF;
      IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
      _f := public.compliance_clean_check(jsonb_build_object('name', _row.name, 'how_to', _row.how_to, 'kind', _row.kind, 'unit', _row.unit, 'min', _row.min_value, 'max', _row.max_value,
        'schedule', _row.schedule, 'weekday', _row.weekday, 'day_of_month', _row.day_of_month, 'every_n', _row.every_n, 'start_date', to_char(_row.start_date, 'YYYY-MM-DD')) || _fields, true);
      IF _f ->> 'kind' <> _row.kind AND EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.check_id = _id) THEN
        RAISE EXCEPTION 'A check with history can''t change between tick and reading' USING ERRCODE = '22023';
      END IF;
      UPDATE public.compliance_checks SET name = _f ->> 'name', how_to = _f ->> 'how_to', kind = _f ->> 'kind', unit = _f ->> 'unit', min_value = (_f ->> 'min')::numeric, max_value = (_f ->> 'max')::numeric,
        schedule = _f ->> 'schedule', weekday = (_f ->> 'weekday')::smallint, day_of_month = (_f ->> 'day_of_month')::smallint, every_n = (_f ->> 'every_n')::smallint,
        start_date = (_f ->> 'start_date')::date, updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Archive (true) or restore (false). Same people as save. History stays; a restore is refused while another active check has the name.
CREATE OR REPLACE FUNCTION public.archive_compliance_check(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.compliance_checks WHERE id = _id FOR UPDATE;
  IF _venue IS NULL OR NOT public.compliance_can(_venue, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  BEGIN
    UPDATE public.compliance_checks SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
END $$;

-- Every venue role at its own venue, head office at any. Records one entry for today's period (or, with _corrects, for the corrected entry's period) and returns its id.
-- A tick takes no reading; a reading must be finite and needs a note when out of range (the result is the database's, compliance_entries_result).
-- A photo must already be uploaded to compliance-photos under the check's venue. Entries are never changed: a mistake is put right with a correction.
CREATE OR REPLACE FUNCTION public.complete_compliance_check(_check uuid, _reading numeric, _note text, _photo_path text, _corrects uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  -- FOR SHARE: the check can't be archived or edited until this entry commits.
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This check is archived' USING ERRCODE = '22023'; END IF;
  IF _corrects IS NOT NULL THEN
    SELECT e.period_start INTO _period FROM public.compliance_entries e WHERE e.id = _corrects AND e.check_id = _check;
    IF NOT FOUND THEN RAISE EXCEPTION 'That entry isn''t one of this check''s' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _today < _c.start_date THEN RAISE EXCEPTION 'This check starts on %', to_char(_c.start_date, 'FMDD Mon YYYY') USING ERRCODE = '22023'; END IF;
    _period := public.compliance_period_start(_c.schedule, _c.weekday, _c.every_n, _c.start_date, _today);
  END IF;
  _note := nullif(btrim(coalesce(_note, '')), '');
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  IF _c.kind = 'tick' THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    IF NOT (_reading > '-Infinity'::numeric AND _reading < 'Infinity'::numeric) THEN RAISE EXCEPTION 'The reading must be a finite number' USING ERRCODE = '22023'; END IF;
    IF _note IS NULL AND ((_c.min_value IS NOT NULL AND _reading < _c.min_value) OR (_c.max_value IS NOT NULL AND _reading > _c.max_value)) THEN
      RAISE EXCEPTION 'That''s out of range. Add a note saying what you did' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF _photo_path IS NOT NULL THEN
    IF public.compliance_path_venue(_photo_path) IS DISTINCT FROM _c.venue_id
      OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'compliance-photos' AND o.name = _photo_path) THEN
      RAISE EXCEPTION 'That photo isn''t uploaded for this venue' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.compliance_entries (check_id, venue_id, done_by, done_by_email, period_start, reading, result, note, photo_path, corrects_entry_id)
  VALUES (_check, _c.venue_id, auth.uid(), public.inventory_email(), _period, _reading, 'ok', _note, _photo_path, _corrects)
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- ---- Brand templates: head office only ----

-- A null _id creates a template in _org; otherwise renames it (_org, if given, must be its organisation). Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_template(_id uuid, _org uuid, _name text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _clean text; _row_org uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  _clean := btrim(regexp_replace(coalesce(_name, ''), '\s+', ' ', 'g'));
  IF _clean = '' OR length(_clean) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such brand' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.compliance_templates (organisation_id, name) VALUES (_org, _clean) RETURNING id INTO _id;
    ELSE
      SELECT organisation_id INTO _row_org FROM public.compliance_templates WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row_org THEN RAISE EXCEPTION 'A template cannot move to another brand' USING ERRCODE = '22023'; END IF;
      UPDATE public.compliance_templates SET name = _clean, updated_at = now() WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A template with this name already exists for this brand' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

-- Deletes a template and its checks. Checks already added to venues stay, unlinked.
CREATE OR REPLACE FUNCTION public.delete_compliance_template(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  DELETE FROM public.compliance_templates WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
END $$;

-- A null _id adds a check to _template; otherwise edits it (whole fields, as save_compliance_check, with no start date). Returns the id.
CREATE OR REPLACE FUNCTION public.save_compliance_template_check(_id uuid, _template uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _f jsonb; _row_template uuid;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  _f := public.compliance_clean_check(_fields, false);
  BEGIN
    IF _id IS NULL THEN
      IF _template IS NULL OR NOT EXISTS (SELECT 1 FROM public.compliance_templates WHERE id = _template) THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.compliance_template_checks (template_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n)
      VALUES (_template, _f ->> 'name', _f ->> 'how_to', _f ->> 'kind', _f ->> 'unit', (_f ->> 'min')::numeric, (_f ->> 'max')::numeric, _f ->> 'schedule',
        (_f ->> 'weekday')::smallint, (_f ->> 'day_of_month')::smallint, (_f ->> 'every_n')::smallint)
      RETURNING id INTO _id;
    ELSE
      SELECT template_id INTO _row_template FROM public.compliance_template_checks WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such template check' USING ERRCODE = '22023'; END IF;
      IF _template IS NOT NULL AND _template <> _row_template THEN RAISE EXCEPTION 'A check cannot move to another template' USING ERRCODE = '22023'; END IF;
      UPDATE public.compliance_template_checks SET name = _f ->> 'name', how_to = _f ->> 'how_to', kind = _f ->> 'kind', unit = _f ->> 'unit', min_value = (_f ->> 'min')::numeric, max_value = (_f ->> 'max')::numeric,
        schedule = _f ->> 'schedule', weekday = (_f ->> 'weekday')::smallint, day_of_month = (_f ->> 'day_of_month')::smallint, every_n = (_f ->> 'every_n')::smallint, updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'This template already has a check with this name' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.delete_compliance_template_check(_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  DELETE FROM public.compliance_template_checks WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template check' USING ERRCODE = '22023'; END IF;
END $$;

-- Copies a template's checks onto venues of the template's brand, starting today. A name already active at a venue (ignoring case and spacing) is skipped.
-- Returns one object per venue, in the order sent (each venue once): {venue_id, venue_name, added, skipped: [names]}.
CREATE OR REPLACE FUNCTION public.add_template_to_venues(_template uuid, _venues uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid; _v uuid; _vname text; _t public.compliance_template_checks; _added int; _skipped text[]; _out jsonb := '[]'::jsonb; _today date := public.compliance_today();
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  SELECT organisation_id INTO _org FROM public.compliance_templates WHERE id = _template FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
  IF _venues IS NULL OR cardinality(_venues) = 0 THEN RAISE EXCEPTION 'Choose at least one venue' USING ERRCODE = '22023'; END IF;
  IF cardinality(_venues) > 500 THEN RAISE EXCEPTION 'Choose 500 venues or fewer' USING ERRCODE = '22023'; END IF;
  -- All or nothing: every venue must be a live venue of the template's brand before anything is added.
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _org) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) GROUP BY u.id ORDER BY min(u.n) LOOP
    SELECT name INTO _vname FROM public.venues WHERE id = _v FOR SHARE;
    _added := 0; _skipped := '{}';
    FOR _t IN SELECT * FROM public.compliance_template_checks WHERE template_id = _template ORDER BY name, id LOOP
      IF EXISTS (SELECT 1 FROM public.compliance_checks c WHERE c.venue_id = _v AND c.archived_at IS NULL AND public.inventory_norm_name(c.name) = public.inventory_norm_name(_t.name)) THEN
        _skipped := _skipped || _t.name;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, template_check_id, created_by, created_by_email)
        VALUES (_v, _t.name, _t.how_to, _t.kind, _t.unit, _t.min_value, _t.max_value, _t.schedule, _t.weekday, _t.day_of_month, _t.every_n, _today, _t.id, auth.uid(), public.inventory_email());
        _added := _added + 1;
      EXCEPTION WHEN unique_violation THEN
        _skipped := _skipped || _t.name; -- added by someone else meanwhile
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Internal helpers are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_clean_check(jsonb, boolean), public.compliance_today() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.save_compliance_check(uuid, uuid, jsonb), public.archive_compliance_check(uuid, boolean), public.complete_compliance_check(uuid, numeric, text, text, uuid),
  public.save_compliance_template(uuid, uuid, text), public.delete_compliance_template(uuid), public.save_compliance_template_check(uuid, uuid, jsonb), public.delete_compliance_template_check(uuid),
  public.add_template_to_venues(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_compliance_check(uuid, uuid, jsonb), public.archive_compliance_check(uuid, boolean), public.complete_compliance_check(uuid, numeric, text, text, uuid),
  public.save_compliance_template(uuid, uuid, text), public.delete_compliance_template(uuid), public.save_compliance_template_check(uuid, uuid, jsonb), public.delete_compliance_template_check(uuid),
  public.add_template_to_venues(uuid, uuid[]) TO authenticated, service_role;

-- ---- 0032_compliance_fixes.sql ----
-- Compliance review fixes (after 0030 and 0031). Idempotent: CREATE OR REPLACE, DROP POLICY IF EXISTS + CREATE; grants kept.
-- 1. save_compliance_check: once a check has entries its schedule and start date can't change (its periods would move under its history); archive it and add a new one.
-- 2. archive_compliance_check: a restore starts the check from today (never earlier than its own start), so it isn't overdue for the time it was archived.
-- 3. add_template_to_venues: inactive venues of the brand are skipped (left out of the result); deleted or other brands' venues are still refused as a whole.
-- 4. Photos: the person who uploaded a photo may delete it while no entry uses it, so a photo whose entry the database refused doesn't linger. A photo on an entry stays for good.

CREATE OR REPLACE FUNCTION public.save_compliance_check(_id uuid, _venue uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks; _f jsonb; _history boolean;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  BEGIN
    IF _id IS NULL THEN
      IF NOT public.compliance_can(_venue, true) THEN PERFORM public.inventory_deny(); END IF;
      _f := public.compliance_clean_check(_fields, true);
      INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, created_by, created_by_email)
      VALUES (_venue, _f ->> 'name', _f ->> 'how_to', _f ->> 'kind', _f ->> 'unit', (_f ->> 'min')::numeric, (_f ->> 'max')::numeric, _f ->> 'schedule',
        (_f ->> 'weekday')::smallint, (_f ->> 'day_of_month')::smallint, (_f ->> 'every_n')::smallint, (_f ->> 'start_date')::date, auth.uid(), public.inventory_email())
      RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.compliance_checks WHERE id = _id FOR UPDATE;
      IF NOT FOUND OR NOT public.compliance_can(_row.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
      IF _venue IS NOT NULL AND _venue <> _row.venue_id THEN RAISE EXCEPTION 'A check cannot move to another venue' USING ERRCODE = '22023'; END IF;
      IF _row.archived_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this check before editing it' USING ERRCODE = '22023'; END IF;
      IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
      _f := public.compliance_clean_check(jsonb_build_object('name', _row.name, 'how_to', _row.how_to, 'kind', _row.kind, 'unit', _row.unit, 'min', _row.min_value, 'max', _row.max_value,
        'schedule', _row.schedule, 'weekday', _row.weekday, 'day_of_month', _row.day_of_month, 'every_n', _row.every_n, 'start_date', to_char(_row.start_date, 'YYYY-MM-DD')) || _fields, true);
      _history := EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.check_id = _id);
      IF _history AND _f ->> 'kind' <> _row.kind THEN
        RAISE EXCEPTION 'A check with history can''t change between tick and reading' USING ERRCODE = '22023';
      END IF;
      IF _history AND (_f ->> 'schedule' IS DISTINCT FROM _row.schedule OR (_f ->> 'weekday')::smallint IS DISTINCT FROM _row.weekday
        OR (_f ->> 'day_of_month')::smallint IS DISTINCT FROM _row.day_of_month OR (_f ->> 'every_n')::smallint IS DISTINCT FROM _row.every_n
        OR (_f ->> 'start_date')::date IS DISTINCT FROM _row.start_date) THEN
        RAISE EXCEPTION 'This check has history, so its schedule and start date can''t change. Archive it and add a new one' USING ERRCODE = '22023';
      END IF;
      UPDATE public.compliance_checks SET name = _f ->> 'name', how_to = _f ->> 'how_to', kind = _f ->> 'kind', unit = _f ->> 'unit', min_value = (_f ->> 'min')::numeric, max_value = (_f ->> 'max')::numeric,
        schedule = _f ->> 'schedule', weekday = (_f ->> 'weekday')::smallint, day_of_month = (_f ->> 'day_of_month')::smallint, every_n = (_f ->> 'every_n')::smallint,
        start_date = (_f ->> 'start_date')::date, updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.archive_compliance_check(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.compliance_checks;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.compliance_checks WHERE id = _id FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_row.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  BEGIN
    IF _archived THEN
      UPDATE public.compliance_checks SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE id = _id;
    ELSIF _row.archived_at IS NOT NULL THEN
      UPDATE public.compliance_checks SET archived_at = NULL, start_date = greatest(start_date, public.compliance_today()), updated_at = now() WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'An active check with this name already exists at this venue' USING ERRCODE = '22023';
  END;
END $$;

CREATE OR REPLACE FUNCTION public.add_template_to_venues(_template uuid, _venues uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid; _v uuid; _vname text; _t public.compliance_template_checks; _added int; _skipped text[]; _out jsonb := '[]'::jsonb; _today date := public.compliance_today();
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  SELECT organisation_id INTO _org FROM public.compliance_templates WHERE id = _template FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
  IF _venues IS NULL OR cardinality(_venues) = 0 THEN RAISE EXCEPTION 'Choose at least one venue' USING ERRCODE = '22023'; END IF;
  IF cardinality(_venues) > 500 THEN RAISE EXCEPTION 'Choose 500 venues or fewer' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _org) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  -- Inactive venues are skipped: nobody works there to do the checks.
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) JOIN public.venues v ON v.id = u.id AND v.active GROUP BY u.id ORDER BY min(u.n) LOOP
    SELECT name INTO _vname FROM public.venues WHERE id = _v FOR SHARE;
    _added := 0; _skipped := '{}';
    FOR _t IN SELECT * FROM public.compliance_template_checks WHERE template_id = _template ORDER BY name, id LOOP
      IF EXISTS (SELECT 1 FROM public.compliance_checks c WHERE c.venue_id = _v AND c.archived_at IS NULL AND public.inventory_norm_name(c.name) = public.inventory_norm_name(_t.name)) THEN
        _skipped := _skipped || _t.name;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, template_check_id, created_by, created_by_email)
        VALUES (_v, _t.name, _t.how_to, _t.kind, _t.unit, _t.min_value, _t.max_value, _t.schedule, _t.weekday, _t.day_of_month, _t.every_n, _today, _t.id, auth.uid(), public.inventory_email());
        _added := _added + 1;
      EXCEPTION WHEN unique_violation THEN
        _skipped := _skipped || _t.name;
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Is a stored photo on any entry? Definer, so the storage policy sees every entry whatever the caller may read.
CREATE OR REPLACE FUNCTION public.compliance_photo_in_use(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.compliance_entries e WHERE e.photo_path = _name) $$;
REVOKE EXECUTE ON FUNCTION public.compliance_photo_in_use(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_photo_in_use(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Delete own unused compliance photos" ON storage.objects;
CREATE POLICY "Delete own unused compliance photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'compliance-photos' AND owner_id = (SELECT auth.uid()::text) AND NOT public.compliance_photo_in_use(name));

-- ===== Head office (6 Nov 2026): request reviews at any venue, the User Admin's purchasing and stock counts, the basket for a chosen venue =====
-- Migration 0033, unchanged. Additive: on an existing database run only from this section.

-- ---- 0033_head_office.sql ----
-- Head office (approved 6 Nov 2026). Super Admin and User Admin have no venue of their own and work at every venue through the venue dropdown:
--  * both review supply request lines at any venue (reverses "Super Admin read-only"); Venue Managers and Supervisors still review only their own venue's;
--  * a User Admin gets full purchasing with prices, as the Super Admin: orders, deliveries (invoice prices), spend, par, on order, the brand supplier list and
--    venue supplier details, plus stock counts (quantity, minimum, par) and prices on Stock. Still not: catalogue prices or items (update_venue_ingredient,
--    update_ingredient, add/remove/restore, item requests), venues, rename, backup restore, CSV import or reset (all unchanged here);
--  * head office sends a supply request for a venue it chooses (submit_venue_request's new _venue, honoured only for head office; staff never send for another venue).
-- Follows 0028 and 0030: the role is matched as text through is_user_admin() and compliance_head_office(); read policies are added alongside the existing ones
-- (permissive, so they OR together), with the helper in a scalar subquery so it runs once per query. Idempotent: CREATE OR REPLACE, DROP ... IF EXISTS + CREATE.

-- ---- Helpers ----

-- has_venue_role, plus a User Admin at any venue that isn't deleted (a Super Admin already passes has_venue_role everywhere).
CREATE OR REPLACE FUNCTION public.head_office_can(_venue uuid, _roles public.app_role[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT coalesce(_venue IS NOT NULL AND (
    public.has_venue_role(_venue, _roles)
    OR (public.is_user_admin() AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL))
  ), false)
$$;

-- inventory_lock_row (0012) with head_office_can: for stock counts, minimums and pars only. Catalogue writes keep inventory_lock_row, so a User Admin gets none of them.
CREATE OR REPLACE FUNCTION public.inventory_lock_row_ho(_vi uuid, _roles public.app_role[]) RETURNS public.venue_ingredients
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_ingredients;
BEGIN
  SELECT venue_id INTO _venue FROM public.venue_ingredients WHERE id = _vi;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, _roles) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_ingredients WHERE id = _vi FOR UPDATE;
  RETURN _row;
END $$;

-- ---- Reads: a User Admin reads what the Super Admin reads for stock and purchasing ----

DROP POLICY IF EXISTS "User admins read ingredients" ON public.ingredients;
CREATE POLICY "User admins read ingredients" ON public.ingredients FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read reference prices" ON public.ingredient_costs;
CREATE POLICY "User admins read reference prices" ON public.ingredient_costs FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read inventory" ON public.venue_ingredients;
CREATE POLICY "User admins read inventory" ON public.venue_ingredients FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read venue costs" ON public.venue_ingredient_costs;
CREATE POLICY "User admins read venue costs" ON public.venue_ingredient_costs FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read movements" ON public.stock_movements;
CREATE POLICY "User admins read movements" ON public.stock_movements FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read item requests" ON public.stock_item_requests;
CREATE POLICY "User admins read item requests" ON public.stock_item_requests FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read suppliers" ON public.suppliers;
CREATE POLICY "User admins read suppliers" ON public.suppliers FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read venue supplier details" ON public.venue_suppliers;
CREATE POLICY "User admins read venue supplier details" ON public.venue_suppliers FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read orders" ON public.purchase_orders;
CREATE POLICY "User admins read orders" ON public.purchase_orders FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read order lines" ON public.purchase_order_lines;
CREATE POLICY "User admins read order lines" ON public.purchase_order_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read receipts" ON public.goods_receipts;
CREATE POLICY "User admins read receipts" ON public.goods_receipts FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read receipt lines" ON public.goods_receipt_lines;
CREATE POLICY "User admins read receipt lines" ON public.goods_receipt_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read requests" ON public.venue_requests;
CREATE POLICY "User admins read requests" ON public.venue_requests FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins read request lines" ON public.venue_request_lines;
CREATE POLICY "User admins read request lines" ON public.venue_request_lines FOR SELECT TO authenticated USING ((SELECT public.is_user_admin()));

-- ---- Stock counts, minimums and pars (as 0012 and 0019, with inventory_lock_row_ho) ----

CREATE OR REPLACE FUNCTION public.adjust_stock(_vi uuid, _qty numeric, _reason text, _note text DEFAULT NULL, _expected numeric DEFAULT NULL, _check_expected boolean DEFAULT false) RETURNS numeric
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _qty IS NULL OR NOT (_qty >= 0 AND _qty < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Quantity must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _reason IS NULL OR _reason NOT IN ('count', 'adjustment') THEN RAISE EXCEPTION 'Reason must be count or adjustment' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing its stock' USING ERRCODE = '22023'; END IF;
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
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _min IS NOT NULL AND NOT (_min >= 0 AND _min < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Minimum must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _min IS NOT NULL AND _row.par_qty IS NOT NULL AND _min > _row.par_qty THEN RAISE EXCEPTION 'Minimum cannot be above the par' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET min_qty = _min, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'minimum ' || coalesce(_row.min_qty::text, 'none') || ' to ' || coalesce(_min::text, 'none'));
END $$;

CREATE OR REPLACE FUNCTION public.set_stock_par(_vi uuid, _par numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.venue_ingredients;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _row := public.inventory_lock_row_ho(_vi, ARRAY['venue_manager', 'supervisor']::public.app_role[]);
  IF _par IS NOT NULL AND NOT (_par >= 0 AND _par < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Par must be a finite number, zero or more' USING ERRCODE = '22023'; END IF;
  IF _row.removed_at IS NOT NULL THEN RAISE EXCEPTION 'Restore this item before changing it' USING ERRCODE = '22023'; END IF;
  IF _par IS NOT NULL AND _row.min_qty IS NOT NULL AND _par < _row.min_qty THEN RAISE EXCEPTION 'Par cannot be below the minimum' USING ERRCODE = '22023'; END IF;
  UPDATE public.venue_ingredients SET par_qty = _par, updated_at = now() WHERE id = _vi;
  PERFORM public.inventory_log(_vi, _row.venue_id, _row.qty, _row.qty, 'minimum', 'par ' || coalesce(_row.par_qty::text, 'none') || ' to ' || coalesce(_par::text, 'none'));
END $$;

-- ---- Suppliers (as 0019): the brand list for head office; venue details for head office and the venue's own Venue Manager ----

CREATE OR REPLACE FUNCTION public.save_supplier(_id uuid, _org uuid, _fields jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.suppliers; _name text;
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['name', 'phone', 'email', 'website', 'notes']);
  PERFORM public.purchasing_check_text('Phone', _fields ->> 'phone', 200);
  PERFORM public.purchasing_check_text('Email', _fields ->> 'email', 200);
  PERFORM public.purchasing_check_text('Website', _fields ->> 'website', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  IF _id IS NULL OR _fields ? 'name' THEN
    _name := btrim(regexp_replace(coalesce(_fields ->> 'name', ''), '\s+', ' ', 'g'));
    IF _name = '' OR length(_name) > 200 THEN RAISE EXCEPTION 'Name must be 1 to 200 characters' USING ERRCODE = '22023'; END IF;
  END IF;
  BEGIN
    IF _id IS NULL THEN
      IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.organisations WHERE id = _org) THEN RAISE EXCEPTION 'No such organisation' USING ERRCODE = '22023'; END IF;
      INSERT INTO public.suppliers (organisation_id, name, phone, email, website, notes)
      VALUES (_org, _name, _fields ->> 'phone', _fields ->> 'email', _fields ->> 'website', _fields ->> 'notes') RETURNING id INTO _id;
    ELSE
      SELECT * INTO _row FROM public.suppliers WHERE id = _id FOR UPDATE;
      IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
      IF _org IS NOT NULL AND _org <> _row.organisation_id THEN RAISE EXCEPTION 'A supplier cannot move to another organisation' USING ERRCODE = '22023'; END IF;
      UPDATE public.suppliers SET
        name = CASE WHEN _fields ? 'name' THEN _name ELSE name END,
        phone = CASE WHEN _fields ? 'phone' THEN _fields ->> 'phone' ELSE phone END,
        email = CASE WHEN _fields ? 'email' THEN _fields ->> 'email' ELSE email END,
        website = CASE WHEN _fields ? 'website' THEN _fields ->> 'website' ELSE website END,
        notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
        updated_at = now()
      WHERE id = _id;
    END IF;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'A supplier with this name already exists in this organisation' USING ERRCODE = '22023';
  END;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.archive_supplier(_id uuid, _archived boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.compliance_head_office() THEN PERFORM public.inventory_deny(); END IF;
  IF _archived IS NULL THEN RAISE EXCEPTION 'Archived must be true or false' USING ERRCODE = '22023'; END IF;
  UPDATE public.suppliers SET archived_at = CASE WHEN _archived THEN coalesce(archived_at, now()) ELSE NULL END, updated_at = now() WHERE id = _id;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such supplier' USING ERRCODE = '22023'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.save_venue_supplier(_venue uuid, _supplier uuid, _fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _org uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.inventory_check_fields(_fields, ARRAY[]::text[], ARRAY['account_number', 'contact', 'order_cutoff', 'delivery_days', 'notes']);
  PERFORM public.purchasing_check_text('Account number', _fields ->> 'account_number', 200);
  PERFORM public.purchasing_check_text('Contact', _fields ->> 'contact', 200);
  PERFORM public.purchasing_check_text('Order cut-off', _fields ->> 'order_cutoff', 200);
  PERFORM public.purchasing_check_text('Delivery days', _fields ->> 'delivery_days', 200);
  PERFORM public.purchasing_check_text('Notes', _fields ->> 'notes', 1000);
  SELECT v.organisation_id INTO _org FROM public.venues v WHERE v.id = _venue FOR SHARE;
  IF _org IS NULL OR NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.id = _supplier AND s.organisation_id = _org) THEN
    RAISE EXCEPTION 'No such supplier for this venue''s organisation' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_suppliers (venue_id, supplier_id) VALUES (_venue, _supplier) ON CONFLICT DO NOTHING;
  UPDATE public.venue_suppliers SET
    account_number = CASE WHEN _fields ? 'account_number' THEN _fields ->> 'account_number' ELSE account_number END,
    contact = CASE WHEN _fields ? 'contact' THEN _fields ->> 'contact' ELSE contact END,
    order_cutoff = CASE WHEN _fields ? 'order_cutoff' THEN _fields ->> 'order_cutoff' ELSE order_cutoff END,
    delivery_days = CASE WHEN _fields ? 'delivery_days' THEN _fields ->> 'delivery_days' ELSE delivery_days END,
    notes = CASE WHEN _fields ? 'notes' THEN _fields ->> 'notes' ELSE notes END,
    updated_at = now()
  WHERE venue_id = _venue AND supplier_id = _supplier;
END $$;

-- ---- Orders (as 0020): create, and every order function through purchasing_lock_order ----

CREATE OR REPLACE FUNCTION public.purchasing_lock_order(_order uuid) RETURNS public.purchase_orders
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _venue uuid; _row public.purchase_orders;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.purchase_orders WHERE id = _order;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.purchase_orders WHERE id = _order FOR UPDATE;
  RETURN _row;
END $$;

CREATE OR REPLACE FUNCTION public.create_purchase_order(_venue uuid, _supplier uuid, _notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _sup public.suppliers; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 1000);
  -- FOR SHARE keeps the supplier from being archived until the order commits.
  SELECT s.* INTO _sup FROM public.suppliers s JOIN public.venues v ON v.organisation_id = s.organisation_id WHERE s.id = _supplier AND v.id = _venue FOR SHARE OF s;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose one of this venue''s suppliers' USING ERRCODE = '22023'; END IF;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived and can''t take new orders', _sup.name USING ERRCODE = '22023'; END IF;
  INSERT INTO public.purchase_orders (venue_id, supplier_id, notes, created_by, created_by_email)
  VALUES (_venue, _supplier, _notes, auth.uid(), public.inventory_email()) RETURNING id INTO _id;
  RETURN _id;
END $$;

-- ---- Request lines (as 0023): head office reviews at any venue, Venue Managers and Supervisors at their own ----

CREATE OR REPLACE FUNCTION public.review_request_line(_line uuid, _approve boolean, _quantity numeric, _reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _row public.venue_request_lines; _req public.venue_requests; _qty numeric; _item record;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT venue_id INTO _venue FROM public.venue_request_lines WHERE id = _line;
  IF _venue IS NULL OR NOT public.head_office_can(_venue, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _row FROM public.venue_request_lines WHERE id = _line FOR UPDATE;
  SELECT * INTO _req FROM public.venue_requests WHERE id = _row.request_id FOR UPDATE;

  IF _row.order_line_id IS NOT NULL OR _row.status IN ('ordered', 'received') THEN RAISE EXCEPTION 'This line is already on an order, so it can''t be reviewed' USING ERRCODE = '22023'; END IF;
  IF _row.status <> 'pending' THEN RAISE EXCEPTION 'This line has already been reviewed' USING ERRCODE = '22023'; END IF;
  IF _req.status = 'cancelled' THEN RAISE EXCEPTION 'This request is cancelled' USING ERRCODE = '22023'; END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Reason', _reason, 1000);

  IF _approve THEN
    IF _row.venue_ingredient_id IS NULL THEN
      RAISE EXCEPTION '% isn''t on the venue''s list, so it can''t be approved; reject it or leave it as a note', _row.name USING ERRCODE = '22023';
    END IF;
    SELECT vi.removed_at, i.name INTO _item FROM public.venue_ingredients vi JOIN public.ingredients i ON i.id = vi.ingredient_id WHERE vi.id = _row.venue_ingredient_id;
    IF _item.removed_at IS NOT NULL THEN
      RAISE EXCEPTION '% has been removed from this venue''s list; restore it first to approve this line', _item.name USING ERRCODE = '22023';
    END IF;
    _qty := coalesce(_quantity, _row.qty_requested);
    IF _qty = 'NaN'::numeric OR _qty <= 0 OR _qty >= 'Infinity'::numeric OR _qty <> trunc(_qty) THEN
      RAISE EXCEPTION 'Quantities must be whole numbers above zero' USING ERRCODE = '22023';
    END IF;
    IF _qty > 999 THEN RAISE EXCEPTION 'Quantities must be between 1 and 999' USING ERRCODE = '22023'; END IF;
  END IF;

  UPDATE public.venue_request_lines
  SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END, qty_approved = CASE WHEN _approve THEN _qty END,
      reason = CASE WHEN btrim(_reason) = '' THEN NULL ELSE _reason END, reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now()
  WHERE id = _line;
  IF _req.status = 'submitted' THEN UPDATE public.venue_requests SET status = 'in_progress', updated_at = now() WHERE id = _req.id; END IF;
  IF NOT _approve THEN PERFORM public.purchasing_fulfil_request_ids(ARRAY[_req.id]); END IF;
END $$;

-- ---- The basket (as 0023), with the venue head office chooses. Staff: their own active venue only; a different _venue is refused. ----

DROP FUNCTION IF EXISTS public.submit_venue_request(jsonb, text, text);
CREATE OR REPLACE FUNCTION public.submit_venue_request(_items jsonb, _notes text, _client_key text, _venue uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _for uuid; _venue_name text; _e jsonb; _qty numeric;
  _kinds text[] := '{}'; _names text[] := '{}'; _qtys numeric[] := '{}'; _items_for text[] := '{}'; _copy jsonb := '[]'; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF public.compliance_head_office() THEN
    -- Head office has no venue: it names the one the request is for, which must be live.
    IF _venue IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Choose the venue this request is for.' USING ERRCODE = '22023'; END IF;
    SELECT v.id, v.name INTO _for, _venue_name FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL AND v.active;
    IF _for IS NULL THEN RAISE EXCEPTION 'That venue isn''t active. Choose another.' USING ERRCODE = '22023'; END IF;
  ELSE
    IF coalesce(public.my_role() = ANY('{venue_manager,supervisor,bartender}'::public.app_role[]), false) IS NOT TRUE THEN PERFORM public.inventory_deny(); END IF;
    _for := public.my_venue_id();
    IF _venue IS NOT NULL AND _venue IS DISTINCT FROM _for THEN PERFORM public.inventory_deny(); END IF;
    IF _for IS NULL THEN RAISE EXCEPTION 'Your account isn''t linked to an active venue. Ask the admin.' USING ERRCODE = '22023'; END IF;
    SELECT name INTO _venue_name FROM public.venues WHERE id = _for;
  END IF;

  IF _client_key IS NULL OR btrim(_client_key) = '' OR length(_client_key) > 200 THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
  PERFORM public.purchasing_check_text('Notes', _notes, 2000);
  IF _items IS NULL OR jsonb_typeof(_items) <> 'array' OR jsonb_array_length(_items) > 200 THEN RAISE EXCEPTION 'Invalid basket.' USING ERRCODE = '22023'; END IF;
  IF jsonb_array_length(_items) = 0 THEN RAISE EXCEPTION 'Your basket is empty.' USING ERRCODE = '22023'; END IF;
  FOR _e IN SELECT t.e FROM jsonb_array_elements(_items) WITH ORDINALITY AS t(e, n) ORDER BY t.n LOOP
    IF jsonb_typeof(_e) <> 'object' OR EXISTS (SELECT 1 FROM jsonb_object_keys(CASE WHEN jsonb_typeof(_e) = 'object' THEN _e ELSE '{}' END) k WHERE k <> ALL(ARRAY['kind', 'id', 'name', 'qty', 'detail', 'item_name']))
      OR coalesce(_e ->> 'kind', '') NOT IN ('ingredient', 'wine', 'cocktail')
      OR jsonb_typeof(_e -> 'id') IS DISTINCT FROM 'string' OR length(_e ->> 'id') > 200
      OR coalesce(jsonb_typeof(_e -> 'detail'), 'null') NOT IN ('string', 'null')
      OR coalesce(jsonb_typeof(_e -> 'item_name'), 'null') NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'Each item needs a kind (ingredient, wine or cocktail), an id, a name and a quantity, and may name a venue item' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(_e -> 'name') IS DISTINCT FROM 'string' OR btrim(_e ->> 'name') = '' THEN RAISE EXCEPTION 'Each item needs a name' USING ERRCODE = '22023'; END IF;
    PERFORM public.purchasing_check_text('Item name', _e ->> 'name', 200);
    PERFORM public.purchasing_check_text('Item detail', _e ->> 'detail', 1000);
    PERFORM public.purchasing_check_text('Venue item name', _e ->> 'item_name', 200);
    IF jsonb_typeof(_e -> 'qty') IS DISTINCT FROM 'number' THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _qty := (_e ->> 'qty')::numeric;
    IF _qty < 1 OR _qty > 999 OR _qty <> trunc(_qty) THEN RAISE EXCEPTION 'Quantities must be between 1 and 999.' USING ERRCODE = '22023'; END IF;
    _kinds := array_append(_kinds, _e ->> 'kind');
    _names := array_append(_names, _e ->> 'name');
    _qtys := array_append(_qtys, _qty);
    _items_for := array_append(_items_for, CASE WHEN _e ->> 'kind' = 'cocktail' THEN NULL ELSE _e ->> 'item_name' END);
    _copy := _copy || jsonb_build_array(_e - 'item_name');
  END LOOP;

  -- Recorded under the sender (user and email from the session), at the venue it is for.
  INSERT INTO public.venue_requests (venue_id, venue_name, user_id, user_email, notes, items, client_key)
  VALUES (_for, _venue_name, auth.uid(), public.inventory_email(), btrim(coalesce(_notes, '')), _copy, _client_key)
  ON CONFLICT (client_key) DO NOTHING RETURNING id INTO _id;
  IF _id IS NULL THEN
    SELECT id INTO _id FROM public.venue_requests WHERE client_key = _client_key AND user_id = auth.uid();
    IF _id IS NULL THEN RAISE EXCEPTION 'Invalid request.' USING ERRCODE = '22023'; END IF;
    RETURN _id;
  END IF;

  FOR _i IN 1 .. array_length(_kinds, 1) LOOP
    INSERT INTO public.venue_request_lines (request_id, venue_id, kind, name, venue_ingredient_id, qty_requested, position)
    VALUES (_id, _for, _kinds[_i], btrim(_names[_i]), public.purchasing_match_item(_for, _items_for[_i]), _qtys[_i], _i);
  END LOOP;
  RETURN _id;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. CREATE OR REPLACE keeps the other functions' grants; the new ones get theirs here.
REVOKE EXECUTE ON FUNCTION public.head_office_can(uuid, public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.head_office_can(uuid, public.app_role[]) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.inventory_lock_row_ho(uuid, public.app_role[]) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_request(jsonb, text, text, uuid) TO authenticated, service_role;

-- ===== Notifications (7 Nov 2026): the bell, expected delivery dates and which alerts each person has seen =====
-- Migrations 0034 and 0035, unchanged and in order. Additive: on an existing database run only from this section.

-- ---- 0034_order_expected_date.sql ----
-- Plan D (notifications), Task 1: the expected delivery date on an order.
--  * purchase_orders.expected_date (date, null allowed): when the supplier is expected to deliver.
--  * send_purchase_order gains an optional third argument, _expected. It is the only way to set the date: no other function touches it and direct
--    updates stay denied (no write policies on purchase_orders). When given, the date must be today or later in Europe/London, else 22023.
--    Old two-argument calls keep working (the default is null) and store no date. Every other rule is exactly 0020's send_purchase_order.
-- Idempotent: ADD COLUMN IF NOT EXISTS, DROP FUNCTION IF EXISTS + CREATE.

ALTER TABLE public.purchase_orders ADD COLUMN IF NOT EXISTS expected_date date;

DROP FUNCTION IF EXISTS public.send_purchase_order(uuid, int);
DROP FUNCTION IF EXISTS public.send_purchase_order(uuid, int, date);

-- Marks a draft as sent (the venue sends it the usual way), optionally with the date the delivery is expected. Refused for an archived supplier, an empty order,
-- or a line whose item has since been removed or moved to another supplier. Linked request lines become ordered. Returns the new version.
CREATE FUNCTION public.send_purchase_order(_order uuid, _version int, _expected date DEFAULT NULL) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _row public.purchase_orders; _sup public.suppliers; _name text; _new int;
BEGIN
  _row := public.purchasing_lock_order(_order);
  PERFORM public.purchasing_check_version(_row, _version);
  IF _row.status <> 'draft' THEN RAISE EXCEPTION 'Only a draft order can be sent (this order is %)', public.purchasing_status_text(_row.status) USING ERRCODE = '22023'; END IF;
  IF _expected IS NOT NULL AND _expected < (now() AT TIME ZONE 'Europe/London')::date THEN RAISE EXCEPTION 'The expected date can''t be in the past.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.purchase_order_lines WHERE order_id = _order) THEN RAISE EXCEPTION 'Add at least one line before sending this order' USING ERRCODE = '22023'; END IF;
  PERFORM 1 FROM public.venue_ingredients WHERE id IN (SELECT venue_ingredient_id FROM public.purchase_order_lines WHERE order_id = _order) ORDER BY id FOR SHARE;
  SELECT * INTO _sup FROM public.suppliers WHERE id = _row.supplier_id FOR SHARE;
  IF _sup.archived_at IS NOT NULL THEN RAISE EXCEPTION '% is archived, so this order can''t be sent', _sup.name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  WHERE l.order_id = _order AND vi.removed_at IS NOT NULL ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% has been removed from this venue''s list; restore it or take it off the order before sending', _name USING ERRCODE = '22023'; END IF;
  SELECT i.name INTO _name FROM public.purchase_order_lines l JOIN public.venue_ingredients vi ON vi.id = l.venue_ingredient_id JOIN public.ingredients i ON i.id = vi.ingredient_id
  LEFT JOIN public.venue_ingredient_costs c ON c.venue_ingredient_id = vi.id
  WHERE l.order_id = _order AND c.supplier_id IS DISTINCT FROM _row.supplier_id ORDER BY i.name LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '% is no longer supplied by %; take it off the order before sending', _name, _sup.name USING ERRCODE = '22023'; END IF;
  UPDATE public.purchase_orders SET status = 'sent', sent_by = auth.uid(), sent_by_email = public.inventory_email(), sent_at = now(), expected_date = _expected, version = version + 1, updated_at = now()
  WHERE id = _order RETURNING version INTO _new;
  UPDATE public.venue_request_lines SET status = 'ordered'
  WHERE order_line_id IN (SELECT id FROM public.purchase_order_lines WHERE order_id = _order) AND status = 'approved';
  RETURN _new;
END $$;

-- Follow 0005: execute revoked from PUBLIC and anon, granted to signed-in users and the service role.
REVOKE EXECUTE ON FUNCTION public.send_purchase_order(uuid, int, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_purchase_order(uuid, int, date) TO authenticated, service_role;

-- ---- 0035_notification_seen.sql ----
-- Plan D (notifications), Task 2: which alerts each user has already seen.
--  * notification_seen: one row per user (removed with the user): keys text[] and seen_at. At most 500 keys, each at most 200 characters (table CHECKs).
--  * RLS: a user reads only their own row. Signed-in users have no insert, update or delete rights; the row is written only by mark_notifications_seen.
--  * mark_notifications_seen(_keys): the user comes from the session. It replaces that user's keys with the ones sent and sets seen_at.
--    More than 500 keys is refused (22023); a Viewer (or an account with no role) is refused (42501, "Not allowed"). Anon cannot execute it.
-- Idempotent: IF NOT EXISTS, DROP POLICY IF EXISTS, CREATE OR REPLACE.

-- CHECK constraints cannot hold a subquery, so the per-key length rule lives in an immutable helper.
CREATE OR REPLACE FUNCTION public.notification_keys_ok(_keys text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$ SELECT NOT EXISTS (SELECT 1 FROM unnest(_keys) AS k WHERE k IS NULL OR char_length(k) > 200) $$;
REVOKE EXECUTE ON FUNCTION public.notification_keys_ok(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.notification_keys_ok(text[]) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.notification_seen (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  keys text[] NOT NULL DEFAULT '{}',
  seen_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notification_seen_keys_count CHECK (coalesce(cardinality(keys), 0) <= 500),
  CONSTRAINT notification_seen_keys_length CHECK (public.notification_keys_ok(keys))
);

ALTER TABLE public.notification_seen ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_seen FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.notification_seen TO authenticated;
GRANT ALL ON public.notification_seen TO service_role;

DROP POLICY IF EXISTS "Users read own seen keys" ON public.notification_seen;
CREATE POLICY "Users read own seen keys" ON public.notification_seen FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()));

-- Replaces the caller's seen keys. The user is auth.uid(), never an argument.
CREATE OR REPLACE FUNCTION public.mark_notifications_seen(_keys text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _uid uuid := auth.uid(); _role public.app_role := public.my_role();
BEGIN
  IF _uid IS NULL OR _role IS NULL OR _role = 'viewer' THEN RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501'; END IF;
  IF _keys IS NULL THEN _keys := '{}'; END IF;
  IF cardinality(_keys) > 500 THEN RAISE EXCEPTION 'Too many keys (at most 500)' USING ERRCODE = '22023'; END IF;
  IF NOT public.notification_keys_ok(_keys) THEN RAISE EXCEPTION 'Each key must be at most 200 characters' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.notification_seen (user_id, keys, seen_at) VALUES (_uid, _keys, now())
  ON CONFLICT (user_id) DO UPDATE SET keys = EXCLUDED.keys, seen_at = EXCLUDED.seen_at;
END $$;

REVOKE EXECUTE ON FUNCTION public.mark_notifications_seen(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_notifications_seen(text[]) TO authenticated, service_role;

-- ===== Compliance checklists (8 Nov 2026): the Bar Opening Checklist and the like, with weekly tasks and manager sign-off =====
-- Migration 0036, unchanged. Additive: on an existing database run only from this section. Then seed a brand's checklist with scripts/seed-opening-checklist.ts.

-- ---- 0036_compliance_checklists.sql ----
-- Compliance checklists (8 Nov 2026): a venue's list of ordinary compliance checks in sections (the Bar Opening Checklist), recorded one day at a time as a
-- submission that staff sign and a manager signs off, plus weekly tasks tracked on their own. Builds on 0030 to 0033: list items are compliance_checks and
-- each tick or reading is a compliance_entries row, so the append-only log, the database's own ok/failed result and compliance_can's venue rule all apply.
-- A brand template can be a checklist; adding it to a venue makes the venue's list and copies its items. Additive and idempotent: IF NOT EXISTS,
-- CREATE OR REPLACE, DROP ... IF EXISTS + CREATE. The role is matched as text, as 0028.
--
-- Rules:
-- * List items are daily (the day's checklist) or weekly ending Sunday (Monday-to-Sunday tasks, never in a daily submission). optional_weekdays (0 = Sunday)
--   are days a daily item isn't required but may still be ticked.
-- * A daily item's entries belong to that day's submission (one per list per London date, made by the first entry). A reading needs initials. An untick is
--   an entry with cleared = true. An out-of-range reading on a checklist is recorded and flagged; it doesn't need a note.
-- * Staff sign today's submission (any venue role who may complete checks), writing any shortages or issues. A Venue Manager, Supervisor or head office then
--   signs it off (never the person who signed it as staff). At sign-off the database works out completed and has_issues (checklist_summary) and stores them;
--   from then on the submission and its entries can't change, whoever asks (service key included).
-- * Venue Managers may add their own brand's templates to their own venue (enabling a checklist there); head office still adds to any venue.

-- ---- Lists ----

CREATE TABLE IF NOT EXISTS public.compliance_lists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id) ON DELETE RESTRICT,
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  instruction text CHECK (length(instruction) <= 1000),
  template_id uuid REFERENCES public.compliance_templates(id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_by uuid,
  created_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT compliance_lists_id_venue_key UNIQUE (id, venue_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS compliance_lists_venue_name_key ON public.compliance_lists (venue_id, lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))) WHERE archived_at IS NULL;

ALTER TABLE public.compliance_templates ADD COLUMN IF NOT EXISTS instruction text;
ALTER TABLE public.compliance_templates ADD COLUMN IF NOT EXISTS is_checklist boolean NOT NULL DEFAULT false;
ALTER TABLE public.compliance_templates DROP CONSTRAINT IF EXISTS compliance_templates_instruction_len;
ALTER TABLE public.compliance_templates ADD CONSTRAINT compliance_templates_instruction_len CHECK (length(instruction) <= 1000);

-- Section, order and optional weekdays, on template checks and venue checks alike.
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS position int;
ALTER TABLE public.compliance_template_checks ADD COLUMN IF NOT EXISTS optional_weekdays smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE public.compliance_template_checks DROP CONSTRAINT IF EXISTS compliance_template_checks_list_fields;
ALTER TABLE public.compliance_template_checks ADD CONSTRAINT compliance_template_checks_list_fields
  CHECK (length(section) <= 200 AND optional_weekdays <@ '{0,1,2,3,4,5,6}'::smallint[] AND cardinality(optional_weekdays) <= 7);

ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS list_id uuid;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS position int;
ALTER TABLE public.compliance_checks ADD COLUMN IF NOT EXISTS optional_weekdays smallint[] NOT NULL DEFAULT '{}';
ALTER TABLE public.compliance_checks DROP CONSTRAINT IF EXISTS compliance_checks_list_fkey;
-- A list item's list is at its own venue (the check's venue never changes, 0030).
ALTER TABLE public.compliance_checks ADD CONSTRAINT compliance_checks_list_fkey FOREIGN KEY (list_id, venue_id) REFERENCES public.compliance_lists (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.compliance_checks DROP CONSTRAINT IF EXISTS compliance_checks_list_fields;
ALTER TABLE public.compliance_checks ADD CONSTRAINT compliance_checks_list_fields
  CHECK (length(section) <= 200 AND optional_weekdays <@ '{0,1,2,3,4,5,6}'::smallint[] AND cardinality(optional_weekdays) <= 7
    AND (list_id IS NULL OR schedule = 'daily' OR (schedule = 'weekly' AND weekday = 0)));
CREATE INDEX IF NOT EXISTS compliance_checks_list_idx ON public.compliance_checks (list_id);

-- ---- Submissions: one per list per London date ----

CREATE TABLE IF NOT EXISTS public.compliance_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  list_id uuid NOT NULL,
  venue_id uuid NOT NULL,
  on_date date NOT NULL,
  started_by uuid,
  started_by_email text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issues text CHECK (length(issues) <= 2000),
  staff_signed_by uuid,
  staff_signed_email text,
  staff_signed_at timestamptz,
  manager_signed_by uuid,
  manager_signed_email text,
  manager_signed_at timestamptz,
  completed boolean,
  has_issues boolean,
  CONSTRAINT compliance_submissions_list_fkey FOREIGN KEY (list_id, venue_id) REFERENCES public.compliance_lists (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT compliance_submissions_list_date_key UNIQUE (list_id, on_date),
  CONSTRAINT compliance_submissions_id_venue_key UNIQUE (id, venue_id),
  CONSTRAINT compliance_submissions_staff CHECK ((staff_signed_at IS NULL) = (staff_signed_by IS NULL)),
  CONSTRAINT compliance_submissions_manager CHECK ((manager_signed_at IS NULL) = (manager_signed_by IS NULL)
    AND (manager_signed_at IS NULL OR (staff_signed_at IS NOT NULL AND manager_signed_by <> staff_signed_by AND completed IS NOT NULL AND has_issues IS NOT NULL)))
);
CREATE INDEX IF NOT EXISTS compliance_submissions_venue_date_idx ON public.compliance_submissions (venue_id, on_date);

-- Signed off means fixed: no update once a manager has signed, and no delete or truncate ever (history for inspections).
CREATE OR REPLACE FUNCTION public.compliance_submissions_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.manager_signed_at IS NULL THEN
    IF NEW.list_id IS DISTINCT FROM OLD.list_id OR NEW.venue_id IS DISTINCT FROM OLD.venue_id OR NEW.on_date IS DISTINCT FROM OLD.on_date THEN
      RAISE EXCEPTION 'A checklist can''t move to another list, venue or day' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
  RAISE EXCEPTION 'Checklists are kept for good' USING ERRCODE = '42501';
END $$;
DROP TRIGGER IF EXISTS compliance_submissions_no_change ON public.compliance_submissions;
CREATE TRIGGER compliance_submissions_no_change BEFORE UPDATE OR DELETE ON public.compliance_submissions FOR EACH ROW EXECUTE FUNCTION public.compliance_submissions_guard();
DROP TRIGGER IF EXISTS compliance_submissions_no_truncate ON public.compliance_submissions;
CREATE TRIGGER compliance_submissions_no_truncate BEFORE TRUNCATE ON public.compliance_submissions FOR EACH STATEMENT EXECUTE FUNCTION public.compliance_submissions_guard();

-- ---- Entries: the submission, initials and unticks ----

ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS submission_id uuid;
ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS initials text;
ALTER TABLE public.compliance_entries ADD COLUMN IF NOT EXISTS cleared boolean NOT NULL DEFAULT false;
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_submission_fkey;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_submission_fkey FOREIGN KEY (submission_id, venue_id) REFERENCES public.compliance_submissions (id, venue_id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_list_fields;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_list_fields
  CHECK ((initials IS NULL OR initials ~ '^[A-Z]{1,5}$') AND (NOT cleared OR (reading IS NULL AND corrects_entry_id IS NULL)));
-- 0030 required a note on every failed entry. A checklist's out-of-range reading is flagged to the manager instead, so it may have none.
ALTER TABLE public.compliance_entries DROP CONSTRAINT IF EXISTS compliance_entries_failed_note;
ALTER TABLE public.compliance_entries ADD CONSTRAINT compliance_entries_failed_note CHECK (result <> 'failed' OR btrim(coalesce(note, '')) <> '' OR submission_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS compliance_entries_submission_idx ON public.compliance_entries (submission_id, seq);

-- 0030's result trigger, now also for unticks (always ok, no reading), and refusing entries on a signed-off submission or another list's submission.
CREATE OR REPLACE FUNCTION public.compliance_entries_result() RETURNS trigger
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _s public.compliance_submissions;
BEGIN
  SELECT * INTO _c FROM public.compliance_checks WHERE id = NEW.check_id;
  IF NOT FOUND THEN RETURN NEW; END IF; -- the foreign key refuses it
  IF NEW.submission_id IS NOT NULL THEN
    SELECT * INTO _s FROM public.compliance_submissions WHERE id = NEW.submission_id;
    IF FOUND THEN
      IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
      IF _c.list_id IS DISTINCT FROM _s.list_id OR _c.schedule <> 'daily' THEN RAISE EXCEPTION 'That item isn''t on this checklist' USING ERRCODE = '22023'; END IF;
    END IF;
  END IF;
  IF NEW.cleared THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'An untick takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSIF _c.kind = 'tick' THEN
    IF NEW.reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
    NEW.result := 'ok';
  ELSE
    IF NEW.reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    NEW.result := CASE WHEN (_c.min_value IS NOT NULL AND NEW.reading < _c.min_value) OR (_c.max_value IS NOT NULL AND NEW.reading > _c.max_value) THEN 'failed' ELSE 'ok' END;
  END IF;
  RETURN NEW;
END $$;

-- ---- Grants and reads: as compliance_checks (0030) ----
ALTER TABLE public.compliance_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.compliance_lists, public.compliance_submissions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.compliance_lists, public.compliance_submissions TO authenticated;
GRANT ALL ON public.compliance_lists TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.compliance_submissions TO service_role;

DROP POLICY IF EXISTS "Read own venue compliance lists" ON public.compliance_lists;
CREATE POLICY "Read own venue compliance lists" ON public.compliance_lists FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));
DROP POLICY IF EXISTS "Read own venue compliance submissions" ON public.compliance_submissions;
CREATE POLICY "Read own venue compliance submissions" ON public.compliance_submissions FOR SELECT TO authenticated
  USING ((SELECT public.compliance_head_office()) OR (venue_id = (SELECT public.my_venue_id()) AND (SELECT public.my_role()) = ANY('{venue_manager,supervisor,bartender,viewer}'::public.app_role[])));

-- A Venue Manager reads their own brand's checklist templates (to turn one on at their venue); other templates stay head office's. Definer helper: the organisation of the caller's own active venue.
CREATE OR REPLACE FUNCTION public.compliance_my_org() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT v.organisation_id FROM public.venues v WHERE v.id = public.my_venue_id() AND v.deleted_at IS NULL $$;
DROP POLICY IF EXISTS "Venue managers read own brand compliance templates" ON public.compliance_templates;
CREATE POLICY "Venue managers read own brand compliance templates" ON public.compliance_templates FOR SELECT TO authenticated
  USING (is_checklist AND (SELECT public.my_role())::text = 'venue_manager' AND organisation_id = (SELECT public.compliance_my_org()));

-- ---- Functions ----

-- completed: every daily item of the list that had started by that date, isn't archived and isn't optional on that weekday has a latest entry in the
-- submission that isn't an untick. has_issues: any latest daily reading out of range, or shortages / issues written. Mirrors checklistCompletion.
CREATE OR REPLACE FUNCTION public.checklist_summary(_submission uuid) RETURNS TABLE (completed boolean, has_issues boolean)
LANGUAGE sql STABLE SET search_path = public
AS $$
  WITH s AS (SELECT * FROM public.compliance_submissions WHERE id = _submission),
  latest AS (
    SELECT DISTINCT ON (e.check_id) e.check_id, e.cleared, e.result
    FROM public.compliance_entries e JOIN s ON e.submission_id = s.id
    ORDER BY e.check_id, e.seq DESC
  ),
  required AS (
    SELECT c.id FROM public.compliance_checks c JOIN s ON c.list_id = s.list_id
    WHERE c.schedule = 'daily' AND c.archived_at IS NULL AND c.start_date <= s.on_date AND NOT (extract(dow FROM s.on_date)::smallint = ANY (c.optional_weekdays))
  )
  SELECT
    NOT EXISTS (SELECT 1 FROM required r LEFT JOIN latest l ON l.check_id = r.id WHERE l.check_id IS NULL OR l.cleared),
    EXISTS (SELECT 1 FROM latest l WHERE NOT l.cleared AND l.result = 'failed') OR EXISTS (SELECT 1 FROM s WHERE btrim(coalesce(s.issues, '')) <> '')
  FROM s
$$;

-- Today's submission for a list, made if there isn't one yet, locked for this transaction.
CREATE OR REPLACE FUNCTION public.checklist_today_submission(_list public.compliance_lists) RETURNS public.compliance_submissions
LANGUAGE plpgsql SET search_path = public
AS $$
DECLARE _s public.compliance_submissions; _today date := public.compliance_today();
BEGIN
  INSERT INTO public.compliance_submissions (list_id, venue_id, on_date, started_by, started_by_email)
  VALUES (_list.id, _list.venue_id, _today, auth.uid(), public.inventory_email())
  ON CONFLICT (list_id, on_date) DO NOTHING;
  SELECT * INTO _s FROM public.compliance_submissions WHERE list_id = _list.id AND on_date = _today FOR UPDATE;
  RETURN _s;
END $$;

-- Tick, untick (_cleared) or record a reading for a list item, today. Every venue role at its own venue, head office at any (compliance_can).
-- Daily items go on today's submission (refused once signed off); weekly items on this week. A reading needs initials. Returns the entry id.
CREATE OR REPLACE FUNCTION public.checklist_record_item(_check uuid, _reading numeric, _initials text, _note text, _cleared boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _l public.compliance_lists; _s public.compliance_submissions; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NULL THEN RAISE EXCEPTION 'That check isn''t on a checklist' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _c.list_id FOR SHARE;
  IF _l.archived_at IS NOT NULL OR _c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This item is archived' USING ERRCODE = '22023'; END IF;
  IF _today < _c.start_date THEN RAISE EXCEPTION 'This item starts on %', to_char(_c.start_date, 'FMDD Mon YYYY') USING ERRCODE = '22023'; END IF;
  IF _cleared IS NULL THEN RAISE EXCEPTION 'Cleared must be true or false' USING ERRCODE = '22023'; END IF;
  _note := nullif(btrim(coalesce(_note, '')), '');
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _initials := nullif(upper(btrim(coalesce(_initials, ''))), '');
  IF _initials IS NOT NULL AND _initials !~ '^[A-Z]{1,5}$' THEN RAISE EXCEPTION 'Initials are 1 to 5 letters' USING ERRCODE = '22023'; END IF;
  IF _cleared THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'An untick takes no reading' USING ERRCODE = '22023'; END IF;
  ELSIF _c.kind = 'tick' THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'A tick takes no reading' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _reading IS NULL OR NOT (_reading > '-Infinity'::numeric AND _reading < 'Infinity'::numeric) THEN RAISE EXCEPTION 'Enter the temperature' USING ERRCODE = '22023'; END IF;
    IF _initials IS NULL THEN RAISE EXCEPTION 'Enter your initials' USING ERRCODE = '22023'; END IF;
  END IF;
  IF _c.schedule = 'daily' THEN
    _s := public.checklist_today_submission(_l);
    IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
    _period := _today;
  ELSE
    _period := public.compliance_period_start(_c.schedule, _c.weekday, _c.every_n, _c.start_date, _today);
  END IF;
  INSERT INTO public.compliance_entries (check_id, venue_id, done_by, done_by_email, period_start, reading, result, note, submission_id, initials, cleared)
  VALUES (_check, _c.venue_id, auth.uid(), public.inventory_email(), _period, CASE WHEN _cleared THEN NULL ELSE _reading END, 'ok', _note, _s.id, _initials, _cleared)
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- Staff signature on today's checklist, with any shortages, issues or maintenance needed. The signer is the opening staff member. Signing again before the
-- manager signs off replaces the signature and the text (the latest signer stands). Returns the submission id.
CREATE OR REPLACE FUNCTION public.checklist_staff_sign(_list uuid, _issues text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists; _s public.compliance_submissions;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _l.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is archived' USING ERRCODE = '22023'; END IF;
  _issues := nullif(btrim(coalesce(_issues, '')), '');
  IF length(_issues) > 2000 THEN RAISE EXCEPTION 'Shortages and issues must be 2000 characters or fewer' USING ERRCODE = '22023'; END IF;
  _s := public.checklist_today_submission(_l);
  IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is signed off and can''t be changed' USING ERRCODE = '42501'; END IF;
  UPDATE public.compliance_submissions SET issues = _issues, staff_signed_by = auth.uid(), staff_signed_email = public.inventory_email(), staff_signed_at = clock_timestamp()
  WHERE id = _s.id;
  RETURN _s.id;
END $$;

-- Manager sign-off: Venue Manager or Supervisor at the venue, or head office (compliance_can manage), never the staff signer. Any day's staff-signed
-- checklist. Stores the database's own completed and has_issues; the submission and its entries are then fixed.
CREATE OR REPLACE FUNCTION public.checklist_manager_sign(_submission uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.compliance_submissions; _sum record;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.compliance_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_s.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _s.manager_signed_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is already signed off' USING ERRCODE = '22023'; END IF;
  IF _s.staff_signed_at IS NULL THEN RAISE EXCEPTION 'The opening staff member signs first' USING ERRCODE = '22023'; END IF;
  IF _s.staff_signed_by = auth.uid() THEN RAISE EXCEPTION 'Someone else must sign off your checklist' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _sum FROM public.checklist_summary(_submission);
  UPDATE public.compliance_submissions SET manager_signed_by = auth.uid(), manager_signed_email = public.inventory_email(), manager_signed_at = clock_timestamp(),
    completed = _sum.completed, has_issues = _sum.has_issues
  WHERE id = _submission;
END $$;

-- Add an item to a list: the check fields of save_compliance_check (starting today) plus its section, place and optional weekdays. Daily, or weekly
-- (ending Sunday). Venue Manager or Supervisor at the list's venue, head office at any. Returns the id.
CREATE OR REPLACE FUNCTION public.checklist_add_item(_list uuid, _fields jsonb, _section text, _position int, _optional smallint[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _l.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This checklist is archived' USING ERRCODE = '22023'; END IF;
  IF _fields IS NULL OR jsonb_typeof(_fields) <> 'object' THEN RAISE EXCEPTION 'Fields must be an object' USING ERRCODE = '22023'; END IF;
  IF coalesce(_fields ->> 'schedule', '') NOT IN ('daily', 'weekly') THEN RAISE EXCEPTION 'A checklist item is daily or weekly' USING ERRCODE = '22023'; END IF;
  _id := public.save_compliance_check(NULL, _l.venue_id, (_fields - 'weekday' - 'start_date') || jsonb_build_object('start_date', to_char(public.compliance_today(), 'YYYY-MM-DD'))
    || CASE WHEN _fields ->> 'schedule' = 'weekly' THEN '{"weekday": 0}'::jsonb ELSE '{}'::jsonb END);
  PERFORM public.checklist_place_item(_id, _section, _position, _optional, _list);
  RETURN _id;
END $$;

-- An item's section, place and optional weekdays (_list: only when adding). Same people as checklist_add_item.
CREATE OR REPLACE FUNCTION public.checklist_place_item(_check uuid, _section text, _position int, _optional smallint[], _list uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NULL AND _list IS NULL THEN RAISE EXCEPTION 'That check isn''t on a checklist' USING ERRCODE = '22023'; END IF;
  IF _c.list_id IS NOT NULL AND _list IS NOT NULL AND _list <> _c.list_id THEN RAISE EXCEPTION 'An item cannot move to another checklist' USING ERRCODE = '22023'; END IF;
  _section := nullif(btrim(regexp_replace(coalesce(_section, ''), '\s+', ' ', 'g')), '');
  IF length(_section) > 200 THEN RAISE EXCEPTION 'Section must be 200 characters or fewer' USING ERRCODE = '22023'; END IF;
  IF _position IS NOT NULL AND (_position < 0 OR _position > 100000) THEN RAISE EXCEPTION 'Position must be 0 to 100000' USING ERRCODE = '22023'; END IF;
  _optional := coalesce(_optional, '{}');
  IF NOT (_optional <@ '{0,1,2,3,4,5,6}'::smallint[]) THEN RAISE EXCEPTION 'Optional days are 0 (Sunday) to 6' USING ERRCODE = '22023'; END IF;
  UPDATE public.compliance_checks SET list_id = coalesce(_c.list_id, _list), section = _section, position = _position,
    optional_weekdays = ARRAY(SELECT DISTINCT d FROM unnest(_optional) d ORDER BY d), updated_at = now()
  WHERE id = _check;
END $$;

-- Turn a checklist off at a venue: the list and its items are archived (history stays). Same people as checklist_add_item. Adding the template again makes a new list.
CREATE OR REPLACE FUNCTION public.archive_compliance_list(_list uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _l public.compliance_lists;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _l FROM public.compliance_lists WHERE id = _list FOR UPDATE;
  IF NOT FOUND OR NOT public.compliance_can(_l.venue_id, true) THEN PERFORM public.inventory_deny(); END IF;
  UPDATE public.compliance_checks SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE list_id = _list AND archived_at IS NULL;
  UPDATE public.compliance_lists SET archived_at = coalesce(archived_at, now()), updated_at = now() WHERE id = _list;
END $$;

-- Ordinary checks are done with complete_compliance_check (0031); list items only through checklist_record_item.
CREATE OR REPLACE FUNCTION public.complete_compliance_check(_check uuid, _reading numeric, _note text, _photo_path text, _corrects uuid DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _c public.compliance_checks; _today date := public.compliance_today(); _period date; _id uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _c FROM public.compliance_checks WHERE id = _check FOR SHARE;
  IF NOT FOUND OR NOT public.compliance_can(_c.venue_id, false) THEN PERFORM public.inventory_deny(); END IF;
  IF _c.list_id IS NOT NULL THEN RAISE EXCEPTION 'Record this on its checklist' USING ERRCODE = '22023'; END IF;
  IF _c.archived_at IS NOT NULL THEN RAISE EXCEPTION 'This check is archived' USING ERRCODE = '22023'; END IF;
  IF _corrects IS NOT NULL THEN
    SELECT e.period_start INTO _period FROM public.compliance_entries e WHERE e.id = _corrects AND e.check_id = _check;
    IF NOT FOUND THEN RAISE EXCEPTION 'That entry isn''t one of this check''s' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _today < _c.start_date THEN RAISE EXCEPTION 'This check starts on %', to_char(_c.start_date, 'FMDD Mon YYYY') USING ERRCODE = '22023'; END IF;
    _period := public.compliance_period_start(_c.schedule, _c.weekday, _c.every_n, _c.start_date, _today);
  END IF;
  _note := nullif(btrim(coalesce(_note, '')), '');
  IF length(_note) > 1000 THEN RAISE EXCEPTION 'Note must be 1000 characters or fewer' USING ERRCODE = '22023'; END IF;
  IF _c.kind = 'tick' THEN
    IF _reading IS NOT NULL THEN RAISE EXCEPTION 'A tick check takes no reading' USING ERRCODE = '22023'; END IF;
  ELSE
    IF _reading IS NULL THEN RAISE EXCEPTION 'Enter the reading' USING ERRCODE = '22023'; END IF;
    IF NOT (_reading > '-Infinity'::numeric AND _reading < 'Infinity'::numeric) THEN RAISE EXCEPTION 'The reading must be a finite number' USING ERRCODE = '22023'; END IF;
    IF _note IS NULL AND ((_c.min_value IS NOT NULL AND _reading < _c.min_value) OR (_c.max_value IS NOT NULL AND _reading > _c.max_value)) THEN
      RAISE EXCEPTION 'That''s out of range. Add a note saying what you did' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF _photo_path IS NOT NULL THEN
    IF public.compliance_path_venue(_photo_path) IS DISTINCT FROM _c.venue_id
      OR NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'compliance-photos' AND o.name = _photo_path) THEN
      RAISE EXCEPTION 'That photo isn''t uploaded for this venue' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.compliance_entries (check_id, venue_id, done_by, done_by_email, period_start, reading, result, note, photo_path, corrects_entry_id)
  VALUES (_check, _c.venue_id, auth.uid(), public.inventory_email(), _period, _reading, 'ok', _note, _photo_path, _corrects)
  RETURNING id INTO _id;
  RETURN _id;
END $$;

-- 0032's add_template_to_venues, plus: a Venue Manager may add their own brand's template to their own venue; a checklist template makes the venue's
-- list (skipped, with every item, when the venue already has an active list from that template or of that name) and copies the items into it in order.
CREATE OR REPLACE FUNCTION public.add_template_to_venues(_template uuid, _venues uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _tpl public.compliance_templates; _v uuid; _vname text; _t public.compliance_template_checks; _added int; _skipped text[]; _out jsonb := '[]'::jsonb;
  _today date := public.compliance_today(); _list uuid;
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF NOT public.compliance_head_office() AND NOT (public.my_role()::text = 'venue_manager' AND public.my_venue_id() IS NOT NULL AND _venues IS NOT NULL
    AND cardinality(_venues) > 0 AND NOT EXISTS (SELECT 1 FROM unnest(_venues) u(id) WHERE u.id IS DISTINCT FROM public.my_venue_id())) THEN
    PERFORM public.inventory_deny();
  END IF;
  SELECT * INTO _tpl FROM public.compliance_templates WHERE id = _template FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such template' USING ERRCODE = '22023'; END IF;
  IF _venues IS NULL OR cardinality(_venues) = 0 THEN RAISE EXCEPTION 'Choose at least one venue' USING ERRCODE = '22023'; END IF;
  IF cardinality(_venues) > 500 THEN RAISE EXCEPTION 'Choose 500 venues or fewer' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(_venues) u(id) LEFT JOIN public.venues v ON v.id = u.id WHERE u.id IS NULL OR v.id IS NULL OR v.deleted_at IS NOT NULL OR v.organisation_id IS DISTINCT FROM _tpl.organisation_id) THEN
    RAISE EXCEPTION 'Every venue must be a venue of this template''s brand' USING ERRCODE = '22023';
  END IF;
  FOR _v IN SELECT u.id FROM unnest(_venues) WITH ORDINALITY u(id, n) JOIN public.venues v ON v.id = u.id AND v.active GROUP BY u.id ORDER BY min(u.n) LOOP
    SELECT name INTO _vname FROM public.venues WHERE id = _v FOR SHARE;
    _added := 0; _skipped := '{}'; _list := NULL;
    IF _tpl.is_checklist THEN
      IF EXISTS (SELECT 1 FROM public.compliance_lists l WHERE l.venue_id = _v AND l.archived_at IS NULL
        AND (l.template_id = _template OR public.inventory_norm_name(l.name) = public.inventory_norm_name(_tpl.name))) THEN
        _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', 0,
          'skipped', to_jsonb(ARRAY(SELECT t.name FROM public.compliance_template_checks t WHERE t.template_id = _template ORDER BY t.position NULLS LAST, t.name)));
        CONTINUE;
      END IF;
      INSERT INTO public.compliance_lists (venue_id, name, instruction, template_id, created_by, created_by_email)
      VALUES (_v, _tpl.name, _tpl.instruction, _template, auth.uid(), public.inventory_email()) RETURNING id INTO _list;
    END IF;
    FOR _t IN SELECT * FROM public.compliance_template_checks WHERE template_id = _template ORDER BY position NULLS LAST, name, id LOOP
      IF EXISTS (SELECT 1 FROM public.compliance_checks c WHERE c.venue_id = _v AND c.archived_at IS NULL AND public.inventory_norm_name(c.name) = public.inventory_norm_name(_t.name)) THEN
        _skipped := _skipped || _t.name;
        CONTINUE;
      END IF;
      BEGIN
        INSERT INTO public.compliance_checks (venue_id, name, how_to, kind, unit, min_value, max_value, schedule, weekday, day_of_month, every_n, start_date, template_check_id,
          created_by, created_by_email, list_id, section, position, optional_weekdays)
        VALUES (_v, _t.name, _t.how_to, _t.kind, _t.unit, _t.min_value, _t.max_value, _t.schedule, _t.weekday, _t.day_of_month, _t.every_n, _today, _t.id,
          auth.uid(), public.inventory_email(), _list, CASE WHEN _list IS NULL THEN NULL ELSE _t.section END, CASE WHEN _list IS NULL THEN NULL ELSE _t.position END,
          CASE WHEN _list IS NULL THEN '{}'::smallint[] ELSE _t.optional_weekdays END);
        _added := _added + 1;
      EXCEPTION WHEN unique_violation OR check_violation THEN
        _skipped := _skipped || _t.name; -- added by someone else meanwhile, or not daily / weekly-by-Sunday for a list
      END;
    END LOOP;
    _out := _out || jsonb_build_object('venue_id', _v, 'venue_name', _vname, 'added', _added, 'skipped', to_jsonb(_skipped));
  END LOOP;
  RETURN _out;
END $$;

-- Follow 0005: fixed search_path above; execute revoked from PUBLIC and anon. Internal helpers and trigger functions are nobody's to call.
REVOKE EXECUTE ON FUNCTION public.compliance_submissions_guard(), public.checklist_today_submission(public.compliance_lists) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.checklist_summary(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checklist_summary(uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.compliance_my_org() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.compliance_my_org() TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.checklist_record_item(uuid, numeric, text, text, boolean), public.checklist_staff_sign(uuid, text), public.checklist_manager_sign(uuid),
  public.checklist_add_item(uuid, jsonb, text, int, smallint[]), public.checklist_place_item(uuid, text, int, smallint[], uuid), public.archive_compliance_list(uuid),
  public.complete_compliance_check(uuid, numeric, text, text, uuid), public.add_template_to_venues(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checklist_record_item(uuid, numeric, text, text, boolean), public.checklist_staff_sign(uuid, text), public.checklist_manager_sign(uuid),
  public.checklist_add_item(uuid, jsonb, text, int, smallint[]), public.checklist_place_item(uuid, text, int, smallint[], uuid), public.archive_compliance_list(uuid),
  public.complete_compliance_check(uuid, numeric, text, text, uuid), public.add_template_to_venues(uuid, uuid[]) TO authenticated, service_role;

-- ===== More to Sip (8 Nov 2026): drinks guests order as they are, on the QR menu while in stock =====
-- Migration 0037, unchanged. Additive: on an existing database run only from this section.

-- ---- 0037_more_to_sip.sql ----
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

-- ===== More to Sip by category (9 Nov 2026): customer-facing drinks listed automatically while in stock =====
-- Migration 0038, unchanged. Additive: on an existing database run only from this section.

-- ---- 0038_more_to_sip_by_category.sql ----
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

-- ===== More to Sip menus (9 Nov 2026): menu filters on the More to Sip page =====
-- Migration 0039, unchanged. Additive: on an existing database run only from this section.

-- ---- 0039_more_to_sip_menus.sql ----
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

-- ===== Venue menu edits (9 Nov 2026): one venue's own additions and removals on its menus =====
-- Migration 0040, unchanged. Additive: on an existing database run only from this section.

-- ---- 0040_venue_menu_edits.sql ----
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

-- ===== Venue More to Sip edits (9 Nov 2026): one venue's own additions and removals of other drinks =====
-- Migration 0041, unchanged. Additive: on an existing database run only from this section.

-- ---- 0041_venue_sip_edits.sql ----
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

-- ===== User Admin manages venues (9 Nov 2026): the whole Venues page for head office =====
-- Migration 0042, unchanged. Additive: on an existing database run only from this section.

-- ---- 0042_user_admin_venues.sql ----
-- User Admin manages venues (9 Nov 2026): head office gets the whole Venues page, as the Super Admin has it, so it can run every venue's menus
-- (switch them on or off, the venue's own Edit Menu) and its venues (add, rename, deactivate, archive or delete), at every venue, now and in future.
--  * venues: a User Admin may insert, update and delete, beside the Super Admin's "Admins manage venues". It already reads every venue (0028).
--  * Nothing else changes for anyone: staff links still go only through the server's staff rules (src/lib/users.server.ts setStaffVenueAs, checkStaffChange),
--    which never let a User Admin touch a Super Admin or another User Admin; venue_members keeps no write policy for a User Admin. Prices stay hidden from
--    it in the app and on the server (seeCosts), as before.
-- Idempotent: DROP POLICY IF EXISTS, CREATE POLICY.

DROP POLICY IF EXISTS "User admins add venues" ON public.venues;
CREATE POLICY "User admins add venues" ON public.venues FOR INSERT TO authenticated WITH CHECK ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins change venues" ON public.venues;
CREATE POLICY "User admins change venues" ON public.venues FOR UPDATE TO authenticated USING ((SELECT public.is_user_admin())) WITH CHECK ((SELECT public.is_user_admin()));
DROP POLICY IF EXISTS "User admins remove venues" ON public.venues;
CREATE POLICY "User admins remove venues" ON public.venues FOR DELETE TO authenticated USING ((SELECT public.is_user_admin()));

-- ===== User Admin full access (9 Nov 2026): every page and feature, prices included; accounts still protected =====
-- Migration 0043, unchanged. Additive: on an existing database run only from this section.

-- ---- 0043_user_admin_full_access.sql ----
-- User Admin has full access (9 Nov 2026): every page and feature at every venue, prices included, exactly as the Super Admin, now and for anything added
-- later. Accounts stay protected: a User Admin still can't change or remove a Super Admin or another User Admin.
--  * has_role(_user, 'admin') is the one Super Admin check behind every policy and function (has_venue_role, has_org_role, bar_state, save_bar_state,
--    bar_state_for_editing, the inventory, purchasing and More to Sip functions, cocktail images...). It now also answers yes for a User Admin, so all of
--    them, and any written later the same way, include it. Asking for any other role is unchanged.
--  * is_super_admin(): the strict check, the Super Admin alone, for what must stay theirs: direct writes to staff links (venue_members), which for a
--    User Admin go only through the server's staff rules (setStaffVenueAs, checkStaffChange). user_roles has no write policy for anyone (unchanged).
--  * my_role() is unchanged ("user_admin"), so the server's staff rules still tell the two apart.
-- Idempotent: CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.is_super_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = auth.uid() AND r.role = 'admin') $$;
REVOKE EXECUTE ON FUNCTION public.is_super_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = _user_id AND (role = _role OR (_role = 'admin' AND role = 'user_admin'))
  )
$$;

DROP POLICY IF EXISTS "Admins manage members" ON public.venue_members;
CREATE POLICY "Admins manage members" ON public.venue_members FOR ALL TO authenticated
  USING ((SELECT public.is_super_admin())) WITH CHECK ((SELECT public.is_super_admin()));

-- ===== Classics requests (9 Nov 2026): a venue asks for a drink on its own Classics menu; head office approves or rejects =====
-- Migration 0044, unchanged. Additive: on an existing database run only from this section.

-- ---- 0044_classics_requests.sql ----
-- Classics requests (9 Nov 2026): a Venue Manager or Supervisor asks for a drink from the bar's cocktail list to go on their own venue's Classics menu;
-- head office (Super Admin, User Admin) approves or rejects it. Approval changes only that venue: it records the drink as added to Classics in
-- venues.menu_added (and drops a removal of it from Classics in venues.menu_removed), the same per-venue edit as Venues -> Edit Menu (0040), so the
-- bar's cocktail list, the drink's own menus and every other venue are untouched, and the venue's QR menu lists it straight away.
--  * classics_requests: one row per request, never deleted (no delete policy or function), so history stays. cocktail_name is a copy taken when it was
--    asked for, so a later rename or deletion of the drink doesn't change the record. One pending request per venue and drink.
--  * Read: head office every venue; Venue Managers and Supervisors their own active venue (has_venue_role). No direct writes for anyone.
--  * request_classics_cocktail(_cocktail, _note): Venue Manager or Supervisor, own active venue from the session, which must have Classics switched on;
--    the drink must be in the bar's cocktail list. Person, email, role and venue come from the session.
--  * review_classics_request(_request, _approve, _note): head office only (has_role admin, which includes the User Admin since 0043); pending only. An
--    approval needs the drink still in the cocktail list and the venue live with Classics switched on.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already decided. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE TABLE IF NOT EXISTS public.classics_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id),
  cocktail_id text NOT NULL CHECK (btrim(cocktail_id) <> '' AND char_length(cocktail_id) <= 200),
  cocktail_name text NOT NULL CHECK (btrim(cocktail_name) <> '' AND char_length(cocktail_name) <= 200),
  note text CHECK (note IS NULL OR char_length(note) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL,
  requester_email text NOT NULL DEFAULT '',
  requester_role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 1000),
  CONSTRAINT classics_requests_reviewed CHECK ((status = 'pending') = (reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS classics_requests_one_pending ON public.classics_requests (venue_id, cocktail_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS classics_requests_venue_created ON public.classics_requests (venue_id, created_at DESC);

ALTER TABLE public.classics_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Head office and venue managers read classics requests" ON public.classics_requests;
CREATE POLICY "Head office and venue managers read classics requests" ON public.classics_requests FOR SELECT TO authenticated
  USING ((SELECT public.has_venue_role(venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[])));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.classics_requests FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.request_classics_cocktail(_cocktail text, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _name text; _id uuid; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.menus @> ARRAY['Classics']) THEN
    RAISE EXCEPTION 'Your venue doesn''t have the Classics menu switched on. Ask head office.' USING ERRCODE = '22023';
  END IF;
  SELECT btrim(c ->> 'name') INTO _name FROM public.bar_state b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.data -> 'cocktails') = 'array' THEN b.data -> 'cocktails' ELSE '[]'::jsonb END) c
    WHERE b.id = 1 AND c ->> 'id' = _cocktail LIMIT 1;
  IF _name IS NULL OR _name = '' THEN RAISE EXCEPTION 'That drink is no longer in the cocktail list.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.classics_requests r WHERE r.venue_id = _venue AND r.cocktail_id = _cocktail AND r.status = 'pending') THEN
    RAISE EXCEPTION 'This drink has already been requested for your venue.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.classics_requests (venue_id, cocktail_id, cocktail_name, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _cocktail, left(_name, 200), _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.review_classics_request(_request uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _r public.classics_requests; _v public.venues; _edit jsonb; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _r FROM public.classics_requests WHERE id = _request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That request wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _r.status <> 'pending' THEN RAISE EXCEPTION 'This request has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve THEN
    SELECT * INTO _v FROM public.venues WHERE id = _r.venue_id FOR UPDATE;
    IF _v.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023'; END IF;
    IF NOT (_v.menus @> ARRAY['Classics']) THEN
      RAISE EXCEPTION '% has the Classics menu switched off. Switch it on on the Venues page first.', _v.name USING ERRCODE = '22023';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.bar_state b, jsonb_array_elements(CASE WHEN jsonb_typeof(b.data -> 'cocktails') = 'array' THEN b.data -> 'cocktails' ELSE '[]'::jsonb END) c
                   WHERE b.id = 1 AND c ->> 'id' = _r.cocktail_id) THEN
      RAISE EXCEPTION 'That drink is no longer in the cocktail list, so it can only be rejected.' USING ERRCODE = '22023';
    END IF;
    _edit := jsonb_build_object('cocktailId', _r.cocktail_id, 'menu', 'Classics');
    UPDATE public.venues SET
      menu_removed = (SELECT coalesce(jsonb_agg(e ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(menu_removed) WITH ORDINALITY AS q(e, n)
                      WHERE NOT (e ->> 'cocktailId' = _r.cocktail_id AND e ->> 'menu' = 'Classics')),
      menu_added = CASE WHEN menu_added @> jsonb_build_array(_edit) THEN menu_added ELSE menu_added || jsonb_build_array(_edit) END
      WHERE id = _r.venue_id;
  END IF;
  UPDATE public.classics_requests SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _request;
END $$;

REVOKE EXECUTE ON FUNCTION public.request_classics_cocktail(text, text), public.review_classics_request(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_classics_cocktail(text, text), public.review_classics_request(uuid, boolean, text) TO authenticated, service_role;

-- ===== Bartenders' Favourites (9 Nov 2026): a venue's own cocktails, approved by head office onto that venue's Classics only =====
-- Migration 0045, unchanged. Additive: on an existing database run only from this section.

-- ---- 0045_bartenders_favourites.sql ----
-- Bartenders' Favourites (9 Nov 2026): a cocktail a venue's bartenders created, which the Venue Manager or Supervisor submits for that venue's own
-- menu; head office (Super Admin, User Admin) approves or rejects it. An approved one is served on that venue's Classics menu only: the server adds it
-- to that venue's view and QR menu from this table (src/lib/favourites.ts favouriteCocktail). It never goes into bar_state, so the bar's cocktail
-- list and every other venue are untouched.
--  * venue_cocktail_submissions: one row per submission, never deleted (history), with the recipe as submitted (name, created_by: the bartender(s)
--    credited, recipe: glass, method, garnish, steps, ingredients). One pending submission per venue and name, ignoring case and spacing.
--  * Read: head office every venue; Venue Managers and Supervisors their own active venue (has_venue_role). No direct writes for anyone.
--  * submit_venue_cocktail(_name, _created_by, _recipe, _note): Venue Manager or Supervisor, own active venue from the session, which must have
--    Classics switched on. Person, email, role and venue come from the session. The server validates the recipe in full first (favourites.ts);
--    this checks its shape and size again.
--  * review_venue_cocktail(_submission, _approve, _note): head office only (has_role admin, which includes the User Admin since 0043); pending only
--    (BB409 otherwise). An approval needs the venue live with Classics switched on.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already decided. Idempotent: IF NOT EXISTS, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.venue_cocktail_recipe_ok(_r jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT jsonb_typeof(_r) = 'object'
     AND pg_column_size(_r) <= 20000
     AND jsonb_typeof(_r -> 'ingredients') = 'array'
     AND jsonb_array_length(_r -> 'ingredients') BETWEEN 1 AND 30
     AND NOT EXISTS (
       SELECT 1 FROM jsonb_array_elements(_r -> 'ingredients') AS i
       WHERE jsonb_typeof(i) <> 'object' OR jsonb_typeof(i -> 'name') IS DISTINCT FROM 'string' OR btrim(i ->> 'name') = '' OR char_length(i ->> 'name') > 200
          OR jsonb_typeof(i -> 'amount') IS DISTINCT FROM 'number' OR jsonb_typeof(i -> 'unit') IS DISTINCT FROM 'string'
     )
$$;
REVOKE EXECUTE ON FUNCTION public.venue_cocktail_recipe_ok(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.venue_cocktail_recipe_ok(jsonb) TO authenticated, service_role;

CREATE TABLE IF NOT EXISTS public.venue_cocktail_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  venue_id uuid NOT NULL REFERENCES public.venues(id),
  name text NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  created_by text NOT NULL CHECK (btrim(created_by) <> '' AND char_length(created_by) <= 200),
  recipe jsonb NOT NULL CHECK (public.venue_cocktail_recipe_ok(recipe)),
  note text CHECK (note IS NULL OR char_length(note) <= 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by uuid NOT NULL,
  requester_email text NOT NULL DEFAULT '',
  requester_role public.app_role NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid,
  reviewer_email text,
  reviewed_at timestamptz,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 1000),
  CONSTRAINT venue_cocktail_submissions_reviewed CHECK ((status = 'pending') = (reviewed_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS venue_cocktail_submissions_one_pending ON public.venue_cocktail_submissions (venue_id, public.inventory_norm_name(name)) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS venue_cocktail_submissions_venue_created ON public.venue_cocktail_submissions (venue_id, created_at DESC);

ALTER TABLE public.venue_cocktail_submissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Head office and venue managers read venue cocktails" ON public.venue_cocktail_submissions;
CREATE POLICY "Head office and venue managers read venue cocktails" ON public.venue_cocktail_submissions FOR SELECT TO authenticated
  USING ((SELECT public.has_venue_role(venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[])));
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.venue_cocktail_submissions FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_venue_cocktail(_name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _id uuid;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Say which bartender created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.menus @> ARRAY['Classics']) THEN
    RAISE EXCEPTION 'Your venue doesn''t have the Classics menu switched on. Ask head office.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.venue_id = _venue AND s.status = 'pending' AND public.inventory_norm_name(s.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'A cocktail with this name is already waiting for head office.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, recipe, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _n, _by, _recipe, _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.review_venue_cocktail(_submission uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _v public.venues; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That submission wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status <> 'pending' THEN RAISE EXCEPTION 'This submission has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve THEN
    SELECT * INTO _v FROM public.venues WHERE id = _s.venue_id;
    IF _v.deleted_at IS NOT NULL THEN RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023'; END IF;
    IF NOT (_v.menus @> ARRAY['Classics']) THEN
      RAISE EXCEPTION '% has the Classics menu switched off. Switch it on on the Venues page first.', _v.name USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _submission;
END $$;

REVOKE EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text), public.review_venue_cocktail(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text), public.review_venue_cocktail(uuid, boolean, text) TO authenticated, service_role;

-- ===== Bartenders' Favourites, head office additions (9 Nov 2026): add straight to a venue; favourites no longer need Classics =====
-- Migration 0046, unchanged. Additive: on an existing database run only from this section.

-- ---- 0046_favourites_head_office.sql ----
-- Bartenders' Favourites, head office additions (9 Nov 2026). A venue's Bartenders' Favourites are now its own collection, shown in a Bartenders'
-- Favourites section of that venue's staff screens and QR menu (src/lib/favourites.ts), not under Classics. So:
--  * add_venue_favourite(_venue, _name, _created_by, _recipe, _note): head office (has_role admin, which includes the User Admin since 0043) adds a
--    cocktail straight to one venue's collection, any live (not deleted) venue. It is stored like an approved submission (status approved, reviewed by
--    the same person at the same time) with added_directly true, so the venue's page and QR menu show it at once, and nothing else changes.
--  * submit_venue_cocktail and review_venue_cocktail as 0045, without the Classics check: the collection doesn't depend on any menu being switched on.
--    Who may submit (Venue Manager or Supervisor, own venue) and review (head office, pending only) is unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS added_directly boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION public.submit_venue_cocktail(_name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _id uuid;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Say which bartender created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.venue_id = _venue AND s.status = 'pending' AND public.inventory_norm_name(s.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'A cocktail with this name is already waiting for head office.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, recipe, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _n, _by, _recipe, _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

CREATE OR REPLACE FUNCTION public.review_venue_cocktail(_submission uuid, _approve boolean, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF _approve IS NULL THEN RAISE EXCEPTION 'Choose approve or reject.' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That submission wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status <> 'pending' THEN RAISE EXCEPTION 'This submission has already been decided. Reload and try again.' USING ERRCODE = 'BB409'; END IF;
  IF _approve AND EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _s.venue_id AND v.deleted_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That venue has been removed.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.venue_cocktail_submissions SET status = CASE WHEN _approve THEN 'approved' ELSE 'rejected' END,
    reviewed_by = auth.uid(), reviewer_email = public.inventory_email(), reviewed_at = now(), review_note = _clean
    WHERE id = _submission;
END $$;

CREATE OR REPLACE FUNCTION public.add_venue_favourite(_venue uuid, _name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid; _email text := public.inventory_email();
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL) THEN RAISE EXCEPTION 'That venue wasn''t found. Choose another.' USING ERRCODE = '22023'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Say who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, recipe, note, status, requested_by, requester_email, requester_role,
      reviewed_by, reviewer_email, reviewed_at, added_directly)
    VALUES (_venue, _n, _by, _recipe, _clean, 'approved', auth.uid(), _email, public.my_role(), auth.uid(), _email, now(), true) RETURNING id INTO _id;
  RETURN _id;
END $$;

REVOKE EXECUTE ON FUNCTION public.add_venue_favourite(uuid, text, text, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_venue_favourite(uuid, text, text, jsonb, text) TO authenticated, service_role;

-- ===== Bartenders' Favourites creator attribution (9 Nov 2026): name and title required, shown on the QR menu =====
-- Migration 0047, unchanged. On an existing database run only from this section (it refuses while any favourite has no title).

-- ---- 0047_favourites_creator_title.sql ----
-- Bartenders' Favourites creator attribution (9 Nov 2026): every cocktail in a venue's Bartenders' Favourites carries who created it and their title
-- (e.g. "Bartender", "Head Bartender"), shown on that venue's QR menu as "Created by <name> · <title>".
--  * venue_cocktail_submissions.created_by_title: required (1 to 100 characters) on every row, like created_by. The migration refuses if any row has
--    none yet (fill those in by hand first); live had no rows when this was written.
--  * submit_venue_cocktail and add_venue_favourite gain a last argument _created_by_title (default null, so a call from code without it gets a plain
--    22023 message rather than a missing-function error), and refuse a missing or too long one. Who may call them is unchanged.
-- Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraint, DROP FUNCTION IF EXISTS for the old argument lists.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS created_by_title text;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions WHERE created_by_title IS NULL OR btrim(created_by_title) = '') THEN
    RAISE EXCEPTION 'Some Bartenders'' Favourites have no creator title yet. Fill them in by hand, then run this again.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_cocktail_submissions_title_ok') THEN
    ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_title_ok CHECK (btrim(created_by_title) <> '' AND char_length(created_by_title) <= 100);
  END IF;
END $$;
ALTER TABLE public.venue_cocktail_submissions ALTER COLUMN created_by_title SET NOT NULL;

DROP FUNCTION IF EXISTS public.submit_venue_cocktail(text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.submit_venue_cocktail(_name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL, _created_by_title text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _venue uuid; _role public.app_role; _id uuid;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  _role := public.my_role();
  _venue := public.my_venue_id();
  IF _role IS NULL OR _role NOT IN ('venue_manager', 'supervisor') OR _venue IS NULL THEN PERFORM public.inventory_deny(); END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.venue_id = _venue AND s.status = 'pending' AND public.inventory_norm_name(s.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'A cocktail with this name is already waiting for head office.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, created_by_title, recipe, note, requested_by, requester_email, requester_role)
    VALUES (_venue, _n, _by, _title, _recipe, _clean, auth.uid(), public.inventory_email(), _role) RETURNING id INTO _id;
  RETURN _id;
END $$;

DROP FUNCTION IF EXISTS public.add_venue_favourite(uuid, text, text, jsonb, text);
CREATE OR REPLACE FUNCTION public.add_venue_favourite(_venue uuid, _name text, _created_by text, _recipe jsonb, _note text DEFAULT NULL, _created_by_title text DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _id uuid; _email text := public.inventory_email();
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.venues v WHERE v.id = _venue AND v.deleted_at IS NULL) THEN RAISE EXCEPTION 'That venue wasn''t found. Choose another.' USING ERRCODE = '22023'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.venue_cocktail_submissions (venue_id, name, created_by, created_by_title, recipe, note, status, requested_by, requester_email, requester_role,
      reviewed_by, reviewer_email, reviewed_at, added_directly)
    VALUES (_venue, _n, _by, _title, _recipe, _clean, 'approved', auth.uid(), _email, public.my_role(), auth.uid(), _email, now(), true) RETURNING id INTO _id;
  RETURN _id;
END $$;

REVOKE EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text, text), public.add_venue_favourite(uuid, text, text, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_venue_cocktail(text, text, jsonb, text, text), public.add_venue_favourite(uuid, text, text, jsonb, text, text) TO authenticated, service_role;

-- ===== Bartenders' Favourites photos (9 Nov 2026): one photo per venue entry, in that venue's folder =====
-- Migration 0048, unchanged. Additive: on an existing database run only from this section.

-- ---- 0048_favourites_photos.sql ----
-- Bartenders' Favourites photos (9 Nov 2026): each entry in a venue's Bartenders' Favourites can have its own photo, shown beside it on that venue's QR
-- menu and pages. The photo belongs to that one entry (venue_cocktail_submissions.photo_path), so the same cocktail at another venue keeps its own.
--  * Stored in the existing private cocktail-images bucket under favourites/<venue id>/<file>.webp (the browser shrinks it to WebP first, as for
--    cocktail photos). photo_path must sit under its own row's venue folder (constraint), so a photo can't be shared across venues.
--  * Storage: head office already reads, uploads and deletes anything in the bucket (0004 + 0029). Venue Managers and Supervisors may also read and
--    upload in their own venue's favourites folder, and delete a file there only while no entry uses it (so replacing or removing goes: point the entry
--    at the new photo or none, then delete the old file).
--  * set_venue_favourite_photo(_submission, _path): head office at any venue, a Venue Manager or Supervisor at their own; _path null removes the photo.
--    The file must already be uploaded under that entry's venue folder. Returns the previous path, for the page to delete.
-- Errors: 42501 not allowed, 22023 a plain message. Idempotent: ADD COLUMN IF NOT EXISTS, guarded constraint, CREATE OR REPLACE, DROP POLICY IF EXISTS.

CREATE OR REPLACE FUNCTION public.favourite_path_venue(_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = public
AS $$
  SELECT CASE WHEN _name ~ '^favourites/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_-]{1,100}\.webp$' THEN split_part(_name, '/', 2)::uuid END
$$;
REVOKE EXECUTE ON FUNCTION public.favourite_path_venue(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.favourite_path_venue(text) TO authenticated, service_role;

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS photo_path text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'venue_cocktail_submissions_photo_ok') THEN
    ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_photo_ok
      CHECK (photo_path IS NULL OR public.favourite_path_venue(photo_path) = venue_id);
  END IF;
END $$;

-- Whether any entry uses this file (security definer: the delete policy must see every row, not only the caller's).
CREATE OR REPLACE FUNCTION public.favourite_photo_in_use(_name text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$ SELECT EXISTS (SELECT 1 FROM public.venue_cocktail_submissions s WHERE s.photo_path = _name) $$;
REVOKE EXECUTE ON FUNCTION public.favourite_photo_in_use(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.favourite_photo_in_use(text) TO authenticated, service_role;

DROP POLICY IF EXISTS "Venue managers read favourite photos" ON storage.objects;
CREATE POLICY "Venue managers read favourite photos" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[]));
DROP POLICY IF EXISTS "Venue managers upload favourite photos" ON storage.objects;
CREATE POLICY "Venue managers upload favourite photos" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[]));
DROP POLICY IF EXISTS "Venue managers delete unused favourite photos" ON storage.objects;
CREATE POLICY "Venue managers delete unused favourite photos" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'cocktail-images' AND public.has_venue_role(public.favourite_path_venue(name), ARRAY['venue_manager', 'supervisor']::public.app_role[])
         AND NOT public.favourite_photo_in_use(name));

CREATE OR REPLACE FUNCTION public.set_venue_favourite_photo(_submission uuid, _path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _p text := nullif(btrim(coalesce(_path, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF NOT public.has_venue_role(_s.venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  IF _p IS NOT NULL THEN
    IF public.favourite_path_venue(_p) IS DISTINCT FROM _s.venue_id THEN RAISE EXCEPTION 'That photo isn''t in this venue''s folder.' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'cocktail-images' AND o.name = _p) THEN
      RAISE EXCEPTION 'Upload the photo first.' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET photo_path = _p WHERE id = _submission;
  RETURN _s.photo_path;
END $$;
REVOKE EXECUTE ON FUNCTION public.set_venue_favourite_photo(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_venue_favourite_photo(uuid, text) TO authenticated, service_role;

-- ===== Bartenders' Favourites: head office edits and deletes (9 Nov 2026) =====
-- Migration 0049, unchanged. On an existing database run only from this section.

-- ---- 0049_favourites_edit_remove.sql ----
-- Bartenders' Favourites: head office edits and deletes (9 Nov 2026). On the Bartenders' Favourites page the Super Admin and User Admin can edit any
-- venue's entry (name, creator and title, recipe, note; the photo has its own function, 0048) or delete it. Only that venue's entry changes: the
-- bar's drinks list (bar_state) never holds favourites, and other venues have their own rows.
--  * Delete is a removal, not a row delete: status 'removed' with who removed it and when, so the venue's collection and QR menu drop it at once (only
--    approved rows are listed there) while the record stays as history, like every other row in this table. A removed entry can't be edited, reviewed
--    or given a photo.
--  * edit_venue_favourite(_submission, _name, _created_by, _created_by_title, _recipe, _note): head office, any status but removed; the same checks as
--    adding (name 200, creator name 200 and title 100 both required, recipe 1 to 30 ingredients, note 1000). Records updated_at and updater_email.
--  * remove_venue_favourite(_submission): head office, any status but removed.
-- Errors: 42501 not allowed, 22023 a plain message, BB409 already removed. Idempotent: guarded constraints, ADD COLUMN IF NOT EXISTS, CREATE OR REPLACE.

ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS updated_at timestamptz;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS updater_email text;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS removed_by uuid;
ALTER TABLE public.venue_cocktail_submissions ADD COLUMN IF NOT EXISTS remover_email text;

ALTER TABLE public.venue_cocktail_submissions DROP CONSTRAINT IF EXISTS venue_cocktail_submissions_status_check;
ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'removed'));
-- Pending has no review; approved and rejected have one; a removed entry may have been either (it keeps what it had) and must say when it was removed.
ALTER TABLE public.venue_cocktail_submissions DROP CONSTRAINT IF EXISTS venue_cocktail_submissions_reviewed;
ALTER TABLE public.venue_cocktail_submissions ADD CONSTRAINT venue_cocktail_submissions_reviewed CHECK (
  (status = 'pending' AND reviewed_at IS NULL AND removed_at IS NULL)
  OR (status IN ('approved', 'rejected') AND reviewed_at IS NOT NULL AND removed_at IS NULL)
  OR (status = 'removed' AND removed_at IS NOT NULL));

CREATE OR REPLACE FUNCTION public.edit_venue_favourite(_submission uuid, _name text, _created_by text, _created_by_title text, _recipe jsonb, _note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions;
  _n text := btrim(coalesce(_name, '')); _by text := btrim(coalesce(_created_by, '')); _title text := btrim(coalesce(_created_by_title, ''));
  _clean text := nullif(btrim(coalesce(_note, '')), '');
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has been deleted from the venue''s Bartenders'' Favourites. Reload the page.' USING ERRCODE = 'BB409'; END IF;
  IF _n = '' OR char_length(_n) > 200 THEN RAISE EXCEPTION 'Give the cocktail a name of up to 200 characters.' USING ERRCODE = '22023'; END IF;
  IF _by = '' OR char_length(_by) > 200 THEN RAISE EXCEPTION 'Enter the name of the bartender who created it (up to 200 characters).' USING ERRCODE = '22023'; END IF;
  IF _title = '' OR char_length(_title) > 100 THEN RAISE EXCEPTION 'Enter their title, such as Bartender or Head Bartender (up to 100 characters).' USING ERRCODE = '22023'; END IF;
  IF _clean IS NOT NULL AND char_length(_clean) > 1000 THEN RAISE EXCEPTION 'Keep the note to 1000 characters.' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(public.venue_cocktail_recipe_ok(_recipe), false) THEN RAISE EXCEPTION 'The recipe needs 1 to 30 ingredients, each with a name and an amount.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'pending' AND EXISTS (SELECT 1 FROM public.venue_cocktail_submissions o WHERE o.venue_id = _s.venue_id AND o.id <> _s.id AND o.status = 'pending'
      AND public.inventory_norm_name(o.name) = public.inventory_norm_name(_n)) THEN
    RAISE EXCEPTION 'Another cocktail with this name is already waiting at this venue.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.venue_cocktail_submissions SET name = _n, created_by = _by, created_by_title = _title, recipe = _recipe, note = _clean,
    updated_at = now(), updater_email = public.inventory_email()
    WHERE id = _submission;
END $$;

CREATE OR REPLACE FUNCTION public.remove_venue_favourite(_submission uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions;
BEGIN
  IF auth.uid() IS NULL OR NOT public.has_role(auth.uid(), 'admin') THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has already been deleted. Reload the page.' USING ERRCODE = 'BB409'; END IF;
  UPDATE public.venue_cocktail_submissions SET status = 'removed', removed_at = now(), removed_by = auth.uid(), remover_email = public.inventory_email()
    WHERE id = _submission;
END $$;

-- As 0048, but a deleted entry can't be given a photo (it can still lose one, so nothing is left behind).
CREATE OR REPLACE FUNCTION public.set_venue_favourite_photo(_submission uuid, _path text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _s public.venue_cocktail_submissions; _p text := nullif(btrim(coalesce(_path, '')), '');
BEGIN
  IF auth.uid() IS NULL THEN PERFORM public.inventory_deny(); END IF;
  SELECT * INTO _s FROM public.venue_cocktail_submissions WHERE id = _submission FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That cocktail wasn''t found.' USING ERRCODE = '22023'; END IF;
  IF NOT public.has_venue_role(_s.venue_id, ARRAY['venue_manager', 'supervisor']::public.app_role[]) THEN PERFORM public.inventory_deny(); END IF;
  IF _p IS NOT NULL THEN
    IF _s.status = 'removed' THEN RAISE EXCEPTION 'This cocktail has been deleted, so it can''t have a new photo.' USING ERRCODE = '22023'; END IF;
    IF public.favourite_path_venue(_p) IS DISTINCT FROM _s.venue_id THEN RAISE EXCEPTION 'That photo isn''t in this venue''s folder.' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM storage.objects o WHERE o.bucket_id = 'cocktail-images' AND o.name = _p) THEN
      RAISE EXCEPTION 'Upload the photo first.' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.venue_cocktail_submissions SET photo_path = _p WHERE id = _submission;
  RETURN _s.photo_path;
END $$;

REVOKE EXECUTE ON FUNCTION public.edit_venue_favourite(uuid, text, text, text, jsonb, text), public.remove_venue_favourite(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.edit_venue_favourite(uuid, text, text, text, jsonb, text), public.remove_venue_favourite(uuid) TO authenticated, service_role;
